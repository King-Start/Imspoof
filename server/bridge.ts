import { createHash } from "node:crypto";
import { and, eq, gt, isNull, lt } from "drizzle-orm";
import type { Express, Request, Response } from "express";
import { bridgeSessions } from "../drizzle/schema";
import { getDb } from "./db";
import {
  bearerToken,
  createBearerToken,
  createId,
  createPairingCode,
  EXPIRED_RETENTION_MS,
  hashSecret,
  MAX_MAPPINGS_PER_BATCH,
  matchesSecret,
  normalizePairingCode,
  PAIRING_WINDOW_MS,
  SESSION_WINDOW_MS,
  validateMappings,
  validatePluginScan,
} from "./bridge-logic";

const APP_BASE = "/api/bridge";
const RATE_WINDOW_MS = 60_000;
const START_LIMIT = 8;
const CLAIM_LIMIT = 12;
const rateBuckets = new Map<string, { count: number; resetsAt: number }>();

type Side = "app" | "plugin";

function rateLimited(req: Request, res: Response, action: string, limit: number): boolean {
  const now = Date.now();
  const ip = req.ip || req.socket.remoteAddress || "unknown";
  const key = `${action}:${ip}`;
  const bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetsAt <= now) {
    rateBuckets.set(key, { count: 1, resetsAt: now + RATE_WINDOW_MS });
    if (rateBuckets.size > 2000) {
      for (const [candidate, value] of rateBuckets) {
        if (value.resetsAt <= now) rateBuckets.delete(candidate);
      }
    }
    return false;
  }
  bucket.count += 1;
  if (bucket.count > limit) {
    res.setHeader("Retry-After", String(Math.max(1, Math.ceil((bucket.resetsAt - now) / 1000))));
    res.status(429).json({ error: "Terlalu banyak percobaan. Coba lagi sebentar." });
    return true;
  }
  return false;
}

function publicSession(row: typeof bridgeSessions.$inferSelect) {
  return {
    sessionId: row.id,
    status: row.status,
    expiresAt: row.expiresAt.toISOString(),
    hasPendingBatch: Boolean(row.mappingsJson),
    sentAt: row.sentAt?.toISOString() ?? null,
    appliedAt: row.appliedAt?.toISOString() ?? null,
  };
}

async function authenticateSession(
  req: Request,
  res: Response,
  side: Side,
): Promise<typeof bridgeSessions.$inferSelect | null> {
  const db = await getDb();
  if (!db) {
    res.status(503).json({ error: "Layanan pairing belum siap." });
    return null;
  }
  const token = bearerToken(req.headers.authorization);
  const sessionId = String(req.params.sessionId || "");
  if (!token || !sessionId) {
    res.status(401).json({ error: "Sesi tidak sah atau sudah berakhir." });
    return null;
  }
  const rows = await db.select().from(bridgeSessions).where(eq(bridgeSessions.id, sessionId)).limit(1);
  const row = rows[0];
  const storedHash = side === "app" ? row?.appTokenHash : row?.pluginTokenHash;
  if (!row || row.status !== "paired" || row.expiresAt.getTime() <= Date.now() || !storedHash || !matchesSecret(token, storedHash)) {
    res.status(401).json({ error: "Sesi tidak sah atau sudah berakhir." });
    return null;
  }
  return row;
}

export function registerBridgeRoutes(app: Express): void {
  app.get(`${APP_BASE}/health`, (_req, res) => {
    res.json({ ok: true, service: "ispoofermotion-bridge" });
  });

  app.post(`${APP_BASE}/sessions`, async (req, res) => {
    try {
      if (rateLimited(req, res, "start", START_LIMIT)) return;
      const db = await getDb();
      if (!db) return res.status(503).json({ error: "Layanan pairing belum siap." });

      const now = Date.now();
      await db.delete(bridgeSessions).where(lt(bridgeSessions.expiresAt, new Date(now - EXPIRED_RETENTION_MS)));

      const sessionId = createId();
      const pairingCode = createPairingCode();
      const appToken = createBearerToken();
      const expiresAt = new Date(now + PAIRING_WINDOW_MS);
      await db.insert(bridgeSessions).values({
        id: sessionId,
        pairingCodeHash: hashSecret(pairingCode),
        appTokenHash: hashSecret(appToken),
        status: "waiting",
        expiresAt,
      });
      return res.status(201).json({ sessionId, pairingCode, appToken, expiresAt: expiresAt.toISOString() });
    } catch {
      return res.status(500).json({ error: "Tidak dapat membuat sesi pairing." });
    }
  });

  app.get(`${APP_BASE}/app/:sessionId/status`, async (req, res) => {
    try {
      const db = await getDb();
      const token = bearerToken(req.headers.authorization);
      const sessionId = String(req.params.sessionId || "");
      if (!db) return res.status(503).json({ error: "Layanan pairing belum siap." });
      if (!token || !sessionId) return res.status(401).json({ error: "Sesi tidak sah atau sudah berakhir." });
      const rows = await db.select().from(bridgeSessions).where(eq(bridgeSessions.id, sessionId)).limit(1);
      const row = rows[0];
      if (!row || row.status === "revoked" || row.expiresAt.getTime() <= Date.now() || !matchesSecret(token, row.appTokenHash)) {
        return res.status(401).json({ error: "Sesi tidak sah atau sudah berakhir." });
      }
      return res.json(publicSession(row));
    } catch {
      return res.status(500).json({ error: "Tidak dapat membaca status sesi." });
    }
  });

  app.get(`${APP_BASE}/app/:sessionId/scan`, async (req, res) => {
    try {
      const row = await authenticateSession(req, res, "app");
      if (!row) return;
      if (!row.scanJson || !row.scanId || !row.scannedAt) return res.json({ scan: null });
      const scan = JSON.parse(row.scanJson) as Record<string, unknown>;
      return res.json({ scan: { scanId: row.scanId, ...scan } });
    } catch {
      return res.status(500).json({ error: "Tidak dapat membaca hasil scan Studio." });
    }
  });

  app.post(`${APP_BASE}/app/:sessionId/mappings`, async (req, res) => {
    try {
      const row = await authenticateSession(req, res, "app");
      if (!row) return;
      if (row.mappingsJson) return res.status(409).json({ error: "Selesaikan batch sebelumnya sebelum mengirim batch baru." });
      const mappings = validateMappings(req.body?.mappings);
      if (!mappings) return res.status(400).json({ error: `Mapping tidak valid. Maksimum ${MAX_MAPPINGS_PER_BATCH} pasangan ID unik.` });
      const db = await getDb();
      if (!db) return res.status(503).json({ error: "Layanan pairing belum siap." });
      const batchId = createId();
      const sentAt = new Date();
      // Compare-and-set the empty pending slot so concurrent submitters cannot overwrite one another.
      await db.update(bridgeSessions).set({ batchId, mappingsJson: JSON.stringify(mappings), sentAt, appliedAt: null })
        .where(and(
          eq(bridgeSessions.id, row.id),
          eq(bridgeSessions.status, "paired"),
          gt(bridgeSessions.expiresAt, new Date()),
          isNull(bridgeSessions.batchId),
          isNull(bridgeSessions.mappingsJson),
        ));
      const savedRows = await db.select({ batchId: bridgeSessions.batchId }).from(bridgeSessions)
        .where(eq(bridgeSessions.id, row.id)).limit(1);
      if (savedRows[0]?.batchId !== batchId) {
        return res.status(409).json({ error: "Batch sebelumnya belum selesai atau sesi sudah berakhir." });
      }
      return res.status(202).json({ batchId, acceptedCount: mappings.length, sentAt: sentAt.toISOString() });
    } catch {
      return res.status(500).json({ error: "Mapping gagal dikirim." });
    }
  });

  app.post(`${APP_BASE}/plugin/claim`, async (req, res) => {
    try {
      if (rateLimited(req, res, "claim", CLAIM_LIMIT)) return;
      const db = await getDb();
      if (!db) return res.status(503).json({ error: "Layanan pairing belum siap." });
      const pairingCode = normalizePairingCode(req.body?.pairingCode);
      if (pairingCode.length !== 16) return res.status(400).json({ error: "Kode pairing tidak valid." });
      const rows = await db.select().from(bridgeSessions).where(eq(bridgeSessions.pairingCodeHash, hashSecret(pairingCode))).limit(1);
      const row = rows[0];
      if (!row || row.status !== "waiting" || row.expiresAt.getTime() <= Date.now()) {
        return res.status(401).json({ error: "Kode salah, sudah dipakai, atau kedaluwarsa." });
      }

      const pluginToken = createBearerToken();
      const expiresAt = new Date(Date.now() + SESSION_WINDOW_MS);
      await db.update(bridgeSessions).set({
        status: "paired",
        pluginTokenHash: hashSecret(pluginToken),
        expiresAt,
      }).where(and(
        eq(bridgeSessions.id, row.id),
        eq(bridgeSessions.status, "waiting"),
        gt(bridgeSessions.expiresAt, new Date()),
      ));

      const claimedRows = await db.select().from(bridgeSessions).where(eq(bridgeSessions.id, row.id)).limit(1);
      const claimed = claimedRows[0];
      if (!claimed || claimed.status !== "paired" || !matchesSecret(pluginToken, claimed.pluginTokenHash || "")) {
        return res.status(409).json({ error: "Kode pairing sudah digunakan." });
      }
      return res.json({ sessionId: claimed.id, pluginToken, expiresAt: claimed.expiresAt.toISOString() });
    } catch {
      return res.status(500).json({ error: "Tidak dapat memasangkan plugin." });
    }
  });

  app.post(`${APP_BASE}/plugin/:sessionId/scan`, async (req, res) => {
    try {
      if (rateLimited(req, res, "scan", 20)) return;
      const row = await authenticateSession(req, res, "plugin");
      if (!row) return;
      const scan = validatePluginScan(req.body);
      if (!scan) return res.status(400).json({ error: "Hasil scan tidak valid atau melebihi batas 500 aset." });
      const scanJson = JSON.stringify(scan);
      if (Buffer.byteLength(scanJson, "utf8") > 60_000) {
        return res.status(413).json({ error: "Hasil scan terlalu besar. Batasi hingga 500 aset dengan nama singkat." });
      }
      const db = await getDb();
      if (!db) return res.status(503).json({ error: "Layanan pairing belum siap." });
      const scanId = createId();
      await db.update(bridgeSessions).set({ scanId, scanJson, scannedAt: new Date(scan.scannedAt) })
        .where(and(
          eq(bridgeSessions.id, row.id),
          eq(bridgeSessions.status, "paired"),
          gt(bridgeSessions.expiresAt, new Date()),
        ));
      return res.status(202).json({ scanId, acceptedCount: scan.assets.length, scannedAt: new Date(scan.scannedAt).toISOString() });
    } catch {
      return res.status(500).json({ error: "Hasil scan Studio gagal disimpan." });
    }
  });

  app.get(`${APP_BASE}/plugin/:sessionId/pending`, async (req, res) => {
    try {
      const row = await authenticateSession(req, res, "plugin");
      if (!row) return;
      if (!row.mappingsJson || !row.batchId) return res.json({ pending: false });
      const mappings = JSON.parse(row.mappingsJson) as Array<{ from: string; to: string }>;
      return res.json({ pending: true, batchId: row.batchId, mappings, count: mappings.length });
    } catch {
      return res.status(500).json({ error: "Tidak dapat mengambil mapping." });
    }
  });

  app.post(`${APP_BASE}/plugin/:sessionId/ack`, async (req, res) => {
    try {
      const row = await authenticateSession(req, res, "plugin");
      if (!row) return;
      const batchId = String(req.body?.batchId || "");
      if (!row.batchId || row.batchId !== batchId) return res.status(409).json({ error: "Batch tidak cocok atau sudah diselesaikan." });
      const db = await getDb();
      if (!db) return res.status(503).json({ error: "Layanan pairing belum siap." });
      const appliedAt = new Date();
      await db.update(bridgeSessions).set({ batchId: null, mappingsJson: null, appliedAt })
        .where(and(eq(bridgeSessions.id, row.id), eq(bridgeSessions.batchId, batchId)));
      return res.json({ ok: true, appliedAt: appliedAt.toISOString() });
    } catch {
      return res.status(500).json({ error: "Tidak dapat menyelesaikan batch." });
    }
  });

  app.delete(`${APP_BASE}/app/:sessionId`, async (req, res) => {
    try {
      const db = await getDb();
      if (!db) return res.status(503).json({ error: "Layanan pairing belum siap." });
      const token = bearerToken(req.headers.authorization);
      const sessionId = String(req.params.sessionId || "");
      const rows = await db.select().from(bridgeSessions).where(eq(bridgeSessions.id, sessionId)).limit(1);
      const row = rows[0];
      if (!row || !token || !matchesSecret(token, row.appTokenHash)) return res.status(401).json({ error: "Sesi tidak sah." });
      await db.update(bridgeSessions).set({ status: "revoked", pluginTokenHash: null, mappingsJson: null, batchId: null, scanId: null, scanJson: null, scannedAt: null })
        .where(eq(bridgeSessions.id, sessionId));
      return res.json({ ok: true });
    } catch {
      return res.status(500).json({ error: "Tidak dapat mengakhiri sesi." });
    }
  });
}
