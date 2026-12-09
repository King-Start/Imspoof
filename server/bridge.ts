import type { Express, Request, Response } from "express";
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
import { getBridgeStore, hasDatabaseConfig, type BridgeSessionRow } from "./bridge-store";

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

function publicSession(row: BridgeSessionRow) {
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
): Promise<BridgeSessionRow | null> {
  const store = getBridgeStore();
  const token = bearerToken(req.headers.authorization);
  const sessionId = String(req.params.sessionId || "");
  if (!token || !sessionId) {
    res.status(401).json({ error: "Sesi tidak sah atau sudah berakhir." });
    return null;
  }
  let row: BridgeSessionRow | null;
  try {
    row = await store.findById(sessionId);
  } catch {
    res.status(503).json({ error: "Layanan pairing belum siap." });
    return null;
  }
  const storedHash = side === "app" ? row?.appTokenHash : row?.pluginTokenHash;
  if (!row || row.status !== "paired" || row.expiresAt.getTime() <= Date.now() || !storedHash || !matchesSecret(token, storedHash)) {
    res.status(401).json({ error: "Sesi tidak sah atau sudah berakhir." });
    return null;
  }
  return row;
}

export function registerBridgeRoutes(app: Express): void {
  app.get(`${APP_BASE}/health`, async (_req, res) => {
    const store = getBridgeStore();
    const dbConfigured = hasDatabaseConfig();
    let dbOk = false;
    let dbError: string | null = null;
    try {
      await store.ping();
      dbOk = true;
    } catch (error) {
      const e = error as { code?: string; cause?: { code?: string } };
      dbError = String(e.cause?.code ?? e.code ?? (error instanceof Error ? error.message : "UNKNOWN"));
    }
    res.json({
      ok: true,
      service: "ispoofermotion-bridge",
      storage: store.mode,
      dbConfigured,
      dbOk,
      dbError,
    });
  });

  app.post(`${APP_BASE}/sessions`, async (req, res) => {
    try {
      if (rateLimited(req, res, "start", START_LIMIT)) return;
      const store = getBridgeStore();
      const now = Date.now();
      try {
        await store.cleanupExpired(now, EXPIRED_RETENTION_MS);
      } catch (error) {
        console.warn("[bridge] failed to clean expired sessions:", (error as Error)?.message ?? error);
      }

      const sessionId = createId();
      const pairingCode = createPairingCode();
      const appToken = createBearerToken();
      const expiresAt = new Date(now + PAIRING_WINDOW_MS);
      try {
        await store.insertWaitingSession({
          id: sessionId,
          pairingCodeHash: hashSecret(pairingCode),
          appTokenHash: hashSecret(appToken),
          expiresAt,
        });
      } catch (error) {
        console.warn("[bridge] failed to create session:", (error as Error)?.message ?? error);
        return res.status(503).json({ error: "Layanan pairing belum siap." });
      }
      return res.status(201).json({ sessionId, pairingCode, appToken, expiresAt: expiresAt.toISOString() });
    } catch {
      return res.status(500).json({ error: "Tidak dapat membuat sesi pairing." });
    }
  });

  app.get(`${APP_BASE}/app/:sessionId/status`, async (req, res) => {
    try {
      const store = getBridgeStore();
      const token = bearerToken(req.headers.authorization);
      const sessionId = String(req.params.sessionId || "");
      if (!token || !sessionId) return res.status(401).json({ error: "Sesi tidak sah atau sudah berakhir." });
      let row: BridgeSessionRow | null;
      try {
        row = await store.findById(sessionId);
      } catch {
        return res.status(503).json({ error: "Layanan pairing belum siap." });
      }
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
      const store = getBridgeStore();
      const batchId = createId();
      const sentAt = new Date();
      // Compare-and-set the empty pending slot so concurrent submitters cannot overwrite one another.
      let reserved = false;
      try {
        reserved = await store.setPendingBatch(row.id, { batchId, mappingsJson: JSON.stringify(mappings), sentAt });
      } catch {
        return res.status(503).json({ error: "Layanan pairing belum siap." });
      }
      if (!reserved) {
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
      const store = getBridgeStore();
      const pairingCode = normalizePairingCode(req.body?.pairingCode);
      if (pairingCode.length !== 16) return res.status(400).json({ error: "Kode pairing tidak valid." });
      let row: BridgeSessionRow | null;
      try {
        row = await store.findByPairingCodeHash(hashSecret(pairingCode));
      } catch {
        return res.status(503).json({ error: "Layanan pairing belum siap." });
      }
      if (!row || row.status !== "waiting" || row.expiresAt.getTime() <= Date.now()) {
        return res.status(401).json({ error: "Kode salah, sudah dipakai, atau kedaluwarsa." });
      }

      const pluginToken = createBearerToken();
      const expiresAt = new Date(Date.now() + SESSION_WINDOW_MS);
      let claimed: BridgeSessionRow | null;
      try {
        claimed = await store.claimWaiting(row.id, pluginToken, hashSecret(pluginToken), expiresAt);
      } catch {
        return res.status(503).json({ error: "Layanan pairing belum siap." });
      }
      if (!claimed) {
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
      const store = getBridgeStore();
      const scanId = createId();
      try {
        await store.saveScan(row.id, { scanId, scanJson, scannedAt: new Date(scan.scannedAt) });
      } catch {
        return res.status(503).json({ error: "Layanan pairing belum siap." });
      }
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
      const store = getBridgeStore();
      const appliedAt = new Date();
      try {
        await store.clearBatch(row.id, batchId, appliedAt);
      } catch {
        return res.status(503).json({ error: "Layanan pairing belum siap." });
      }
      return res.json({ ok: true, appliedAt: appliedAt.toISOString() });
    } catch {
      return res.status(500).json({ error: "Tidak dapat menyelesaikan batch." });
    }
  });

  app.delete(`${APP_BASE}/app/:sessionId`, async (req, res) => {
    try {
      const store = getBridgeStore();
      const token = bearerToken(req.headers.authorization);
      const sessionId = String(req.params.sessionId || "");
      let row: BridgeSessionRow | null;
      try {
        row = await store.findById(sessionId);
      } catch {
        return res.status(503).json({ error: "Layanan pairing belum siap." });
      }
      if (!row || !token || !matchesSecret(token, row.appTokenHash)) return res.status(401).json({ error: "Sesi tidak sah." });
      await store.revoke(sessionId);
      return res.json({ ok: true });
    } catch {
      return res.status(500).json({ error: "Tidak dapat mengakhiri sesi." });
    }
  });
}
