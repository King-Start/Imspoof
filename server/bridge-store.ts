/**
 * Storage layer for the Studio-link pairing bridge.
 *
 * Two backends are supported, selected automatically at first use:
 *
 * 1. MySQL (via drizzle) when DATABASE_URL / MYSQL_URL / MYSQL_PUBLIC_URL is set.
 *    This is the original production path and remains the recommended option for
 *    multi-instance deployments or when the pairing data must survive redeploys.
 *
 * 2. Embedded file store otherwise. The production Docker image has no MySQL by
 *    default, which previously made POST /api/bridge/sessions fail with 503
 *    ("Layanan pairing belum siap.") and the Android app could never show a
 *    pairing code even though the HTTPS link was reachable. The embedded store
 *    persists sessions to a JSON file (BRIDGE_STORE_PATH, default
 *    ./data/bridge-sessions.json) so the bridge works out of the box on a single
 *    instance. Pairing codes live only ~10 minutes, so ephemeral storage is an
 *    acceptable trade-off; mount a volume at BRIDGE_STORE_PATH's directory (or
 *    configure MySQL) for persistence across redeploys.
 *
 * Writes are serialized through an in-process queue and applied atomically
 * (write temp file + rename) to avoid corrupting the data file.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { and, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { bridgeSessions } from "../drizzle/schema";
import { getDb } from "./db";
import { matchesSecret } from "./bridge-logic";

export type BridgeStatus = "waiting" | "paired" | "revoked";

export interface BridgeSessionRow {
  id: string;
  pairingCodeHash: string;
  appTokenHash: string;
  pluginTokenHash: string | null;
  status: BridgeStatus;
  expiresAt: Date;
  createdAt: Date;
  scanId: string | null;
  scanJson: string | null;
  scannedAt: Date | null;
  batchId: string | null;
  mappingsJson: string | null;
  sentAt: Date | null;
  appliedAt: Date | null;
}

export interface BridgeStore {
  readonly mode: "mysql" | "embedded";
  /** Throws when the backend is not usable; used by the health endpoint. */
  ping(): Promise<void>;
  /** Delete sessions that expired longer than `retentionMs` ago. */
  cleanupExpired(nowMs: number, retentionMs: number): Promise<void>;
  insertWaitingSession(input: {
    id: string;
    pairingCodeHash: string;
    appTokenHash: string;
    expiresAt: Date;
  }): Promise<void>;
  findById(id: string): Promise<BridgeSessionRow | null>;
  findByPairingCodeHash(pairingCodeHash: string): Promise<BridgeSessionRow | null>;
  /** waiting + unexpired → paired. Returns the claimed row, or null on conflict. */
  claimWaiting(id: string, pluginToken: string, pluginTokenHash: string, expiresAt: Date): Promise<BridgeSessionRow | null>;
  /** Set the pending batch only when none exists; resolves true on success. */
  setPendingBatch(id: string, batch: { batchId: string; mappingsJson: string; sentAt: Date }): Promise<boolean>;
  /** Best-effort conditional update of the Studio scan payload. */
  saveScan(id: string, scan: { scanId: string; scanJson: string; scannedAt: Date }): Promise<void>;
  /** Clear the pending batch only if it still matches `batchId`. */
  clearBatch(id: string, batchId: string, appliedAt: Date): Promise<void>;
  /** Revoke a session and scrub secrets/batch state. */
  revoke(id: string): Promise<void>;
}

/* ------------------------------------------------------------------ */
/* Embedded (file-backed) implementation                               */
/* ------------------------------------------------------------------ */

type StoredBridgeSessionRow = Omit<BridgeSessionRow, "expiresAt" | "createdAt" | "scannedAt" | "sentAt" | "appliedAt"> & {
  expiresAt: string;
  createdAt: string;
  scannedAt: string | null;
  sentAt: string | null;
  appliedAt: string | null;
};

function toStored(row: BridgeSessionRow): StoredBridgeSessionRow {
  return {
    ...row,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    scannedAt: row.scannedAt?.toISOString() ?? null,
    sentAt: row.sentAt?.toISOString() ?? null,
    appliedAt: row.appliedAt?.toISOString() ?? null,
  };
}

function fromStored(value: unknown): BridgeSessionRow | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || typeof row.pairingCodeHash !== "string" || typeof row.appTokenHash !== "string") return null;
  if (row.status !== "waiting" && row.status !== "paired" && row.status !== "revoked") return null;
  const expiresAt = new Date(String(row.expiresAt ?? ""));
  const createdAt = new Date(String(row.createdAt ?? ""));
  if (Number.isNaN(expiresAt.getTime()) || Number.isNaN(createdAt.getTime())) return null;
  const optionalDate = (v: unknown): Date | null => {
    if (v == null) return null;
    const d = new Date(String(v));
    return Number.isNaN(d.getTime()) ? null : d;
  };
  return {
    id: row.id,
    pairingCodeHash: row.pairingCodeHash,
    appTokenHash: row.appTokenHash,
    pluginTokenHash: typeof row.pluginTokenHash === "string" ? row.pluginTokenHash : null,
    status: row.status,
    expiresAt,
    createdAt,
    scanId: typeof row.scanId === "string" ? row.scanId : null,
    scanJson: typeof row.scanJson === "string" ? row.scanJson : null,
    scannedAt: optionalDate(row.scannedAt),
    batchId: typeof row.batchId === "string" ? row.batchId : null,
    mappingsJson: typeof row.mappingsJson === "string" ? row.mappingsJson : null,
    sentAt: optionalDate(row.sentAt),
    appliedAt: optionalDate(row.appliedAt),
  };
}

class EmbeddedBridgeStore implements BridgeStore {
  readonly mode = "embedded" as const;
  private readonly filePath: string;
  private rows = new Map<string, BridgeSessionRow>();
  private loaded = false;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    let raw: string | null = null;
    try {
      raw = await fs.readFile(this.filePath, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code && code !== "ENOENT") {
        console.warn("[bridge-store] cannot read data file; starting fresh:", code);
      }
    }
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as unknown;
        const items = Array.isArray(parsed) ? parsed : [];
        for (const item of items) {
          const row = fromStored(item);
          if (row) this.rows.set(row.id, row);
        }
      } catch {
        // Quarantine a corrupt file instead of crashing the service.
        try {
          await fs.rename(this.filePath, `${this.filePath}.corrupt-${Date.now()}`);
        } catch {
          /* best effort */
        }
        console.warn("[bridge-store] data file was not valid JSON; starting with an empty store");
      }
    }
    this.loaded = true;
  }

  private persist(): Promise<void> {
    const snapshot = JSON.stringify([...this.rows.values()].map(toStored));
    this.writeQueue = this.writeQueue.then(async () => {
      const dir = path.dirname(this.filePath);
      await fs.mkdir(dir, { recursive: true });
      const tmp = `${this.filePath}.${process.pid}.tmp`;
      const handle = await fs.open(tmp, "w");
      try {
        await handle.writeFile(snapshot, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await fs.rename(tmp, this.filePath);
    });
    // Avoid unhandled rejection warnings; callers await the returned promise.
    return this.writeQueue;
  }

  async ping(): Promise<void> {
    await this.load();
    await this.persist();
  }

  async cleanupExpired(nowMs: number, retentionMs: number): Promise<void> {
    await this.load();
    const cutoff = nowMs - retentionMs;
    let changed = false;
    for (const [id, row] of [...this.rows]) {
      if (row.expiresAt.getTime() < cutoff) {
        this.rows.delete(id);
        changed = true;
      }
    }
    if (changed) await this.persist();
  }

  async insertWaitingSession(input: { id: string; pairingCodeHash: string; appTokenHash: string; expiresAt: Date }): Promise<void> {
    await this.load();
    this.rows.set(input.id, {
      id: input.id,
      pairingCodeHash: input.pairingCodeHash,
      appTokenHash: input.appTokenHash,
      pluginTokenHash: null,
      status: "waiting",
      expiresAt: input.expiresAt,
      createdAt: new Date(),
      scanId: null,
      scanJson: null,
      scannedAt: null,
      batchId: null,
      mappingsJson: null,
      sentAt: null,
      appliedAt: null,
    });
    await this.persist();
  }

  async findById(id: string): Promise<BridgeSessionRow | null> {
    await this.load();
    return this.rows.get(id) ?? null;
  }

  async findByPairingCodeHash(pairingCodeHash: string): Promise<BridgeSessionRow | null> {
    await this.load();
    for (const row of this.rows.values()) {
      if (row.pairingCodeHash === pairingCodeHash) return row;
    }
    return null;
  }

  async claimWaiting(id: string, pluginToken: string, pluginTokenHash: string, expiresAt: Date): Promise<BridgeSessionRow | null> {
    await this.load();
    const row = this.rows.get(id);
    if (!row || row.status !== "waiting" || row.expiresAt.getTime() <= Date.now()) return null;
    row.status = "paired";
    row.pluginTokenHash = pluginTokenHash;
    row.expiresAt = expiresAt;
    await this.persist();
    if (!matchesSecret(pluginToken, row.pluginTokenHash ?? "")) return null;
    return row;
  }

  async setPendingBatch(id: string, batch: { batchId: string; mappingsJson: string; sentAt: Date }): Promise<boolean> {
    await this.load();
    const row = this.rows.get(id);
    if (!row || row.status !== "paired" || row.expiresAt.getTime() <= Date.now()) return false;
    if (row.batchId !== null || row.mappingsJson !== null) return false;
    row.batchId = batch.batchId;
    row.mappingsJson = batch.mappingsJson;
    row.sentAt = batch.sentAt;
    row.appliedAt = null;
    await this.persist();
    return true;
  }

  async saveScan(id: string, scan: { scanId: string; scanJson: string; scannedAt: Date }): Promise<void> {
    await this.load();
    const row = this.rows.get(id);
    if (!row || row.status !== "paired" || row.expiresAt.getTime() <= Date.now()) return;
    row.scanId = scan.scanId;
    row.scanJson = scan.scanJson;
    row.scannedAt = scan.scannedAt;
    await this.persist();
  }

  async clearBatch(id: string, batchId: string, appliedAt: Date): Promise<void> {
    await this.load();
    const row = this.rows.get(id);
    if (!row || row.batchId !== batchId) return;
    row.batchId = null;
    row.mappingsJson = null;
    row.appliedAt = appliedAt;
    await this.persist();
  }

  async revoke(id: string): Promise<void> {
    await this.load();
    const row = this.rows.get(id);
    if (!row) return;
    row.status = "revoked";
    row.pluginTokenHash = null;
    row.mappingsJson = null;
    row.batchId = null;
    row.scanId = null;
    row.scanJson = null;
    row.scannedAt = null;
    await this.persist();
  }
}

/* ------------------------------------------------------------------ */
/* MySQL (drizzle) implementation                                      */
/* ------------------------------------------------------------------ */

function toRow(row: typeof bridgeSessions.$inferSelect): BridgeSessionRow {
  return {
    id: row.id,
    pairingCodeHash: row.pairingCodeHash,
    appTokenHash: row.appTokenHash,
    pluginTokenHash: row.pluginTokenHash ?? null,
    status: row.status,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    scanId: row.scanId ?? null,
    scanJson: row.scanJson ?? null,
    scannedAt: row.scannedAt ?? null,
    batchId: row.batchId ?? null,
    mappingsJson: row.mappingsJson ?? null,
    sentAt: row.sentAt ?? null,
    appliedAt: row.appliedAt ?? null,
  };
}

class MysqlBridgeStore implements BridgeStore {
  readonly mode = "mysql" as const;

  private async db() {
    const db = await getDb();
    if (!db) throw new Error("DATABASE_URL is not configured.");
    return db;
  }

  async ping(): Promise<void> {
    const db = await this.db();
    await db.execute(sql`select 1`);
    await db.select().from(bridgeSessions).limit(1);
  }

  async cleanupExpired(nowMs: number, retentionMs: number): Promise<void> {
    const db = await this.db();
    await db.delete(bridgeSessions).where(lt(bridgeSessions.expiresAt, new Date(nowMs - retentionMs)));
  }

  async insertWaitingSession(input: { id: string; pairingCodeHash: string; appTokenHash: string; expiresAt: Date }): Promise<void> {
    const db = await this.db();
    await db.insert(bridgeSessions).values({
      id: input.id,
      pairingCodeHash: input.pairingCodeHash,
      appTokenHash: input.appTokenHash,
      status: "waiting",
      expiresAt: input.expiresAt,
    });
  }

  async findById(id: string): Promise<BridgeSessionRow | null> {
    const db = await this.db();
    const rows = await db.select().from(bridgeSessions).where(eq(bridgeSessions.id, id)).limit(1);
    return rows[0] ? toRow(rows[0]) : null;
  }

  async findByPairingCodeHash(pairingCodeHash: string): Promise<BridgeSessionRow | null> {
    const db = await this.db();
    const rows = await db.select().from(bridgeSessions).where(eq(bridgeSessions.pairingCodeHash, pairingCodeHash)).limit(1);
    return rows[0] ? toRow(rows[0]) : null;
  }

  async claimWaiting(id: string, pluginToken: string, pluginTokenHash: string, expiresAt: Date): Promise<BridgeSessionRow | null> {
    const db = await this.db();
    await db.update(bridgeSessions).set({ status: "paired", pluginTokenHash, expiresAt })
      .where(and(
        eq(bridgeSessions.id, id),
        eq(bridgeSessions.status, "waiting"),
        gt(bridgeSessions.expiresAt, new Date()),
      ));
    const claimed = await this.findById(id);
    if (!claimed || claimed.status !== "paired" || !matchesSecret(pluginToken, claimed.pluginTokenHash ?? "")) {
      return null;
    }
    return claimed;
  }

  async setPendingBatch(id: string, batch: { batchId: string; mappingsJson: string; sentAt: Date }): Promise<boolean> {
    const db = await this.db();
    await db.update(bridgeSessions).set({ batchId: batch.batchId, mappingsJson: batch.mappingsJson, sentAt: batch.sentAt, appliedAt: null })
      .where(and(
        eq(bridgeSessions.id, id),
        eq(bridgeSessions.status, "paired"),
        gt(bridgeSessions.expiresAt, new Date()),
        isNull(bridgeSessions.batchId),
        isNull(bridgeSessions.mappingsJson),
      ));
    const savedRows = await db.select({ batchId: bridgeSessions.batchId }).from(bridgeSessions).where(eq(bridgeSessions.id, id)).limit(1);
    return savedRows[0]?.batchId === batch.batchId;
  }

  async saveScan(id: string, scan: { scanId: string; scanJson: string; scannedAt: Date }): Promise<void> {
    const db = await this.db();
    await db.update(bridgeSessions).set({ scanId: scan.scanId, scanJson: scan.scanJson, scannedAt: scan.scannedAt })
      .where(and(
        eq(bridgeSessions.id, id),
        eq(bridgeSessions.status, "paired"),
        gt(bridgeSessions.expiresAt, new Date()),
      ));
  }

  async clearBatch(id: string, batchId: string, appliedAt: Date): Promise<void> {
    const db = await this.db();
    await db.update(bridgeSessions).set({ batchId: null, mappingsJson: null, appliedAt })
      .where(and(eq(bridgeSessions.id, id), eq(bridgeSessions.batchId, batchId)));
  }

  async revoke(id: string): Promise<void> {
    const db = await this.db();
    await db.update(bridgeSessions).set({ status: "revoked", pluginTokenHash: null, mappingsJson: null, batchId: null, scanId: null, scanJson: null, scannedAt: null })
      .where(eq(bridgeSessions.id, id));
  }
}

/* ------------------------------------------------------------------ */
/* Singleton selection                                                 */
/* ------------------------------------------------------------------ */

let store: BridgeStore | null = null;

export function hasDatabaseConfig(): boolean {
  return Boolean(process.env.DATABASE_URL || process.env.MYSQL_URL || process.env.MYSQL_PUBLIC_URL);
}

export function getBridgeStore(): BridgeStore {
  if (store) return store;
  if (hasDatabaseConfig()) {
    store = new MysqlBridgeStore();
  } else {
    const filePath = process.env.BRIDGE_STORE_PATH || path.join(process.cwd(), "data", "bridge-sessions.json");
    store = new EmbeddedBridgeStore(filePath);
  }
  return store;
}
