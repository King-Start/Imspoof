import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

export type IdMapping = { from: string; to: string };
export type ScannedAsset = { id: string; name: string; assetTypeName: "Animation" | "Audio"; confirmed: boolean };
export type PluginScan = {
  kind: "animation" | "audio" | "both";
  placeId: string | null;
  gameId: string | null;
  scannedAt: number;
  assets: ScannedAsset[];
};

export const MAX_MAPPINGS_PER_BATCH = 250;
export const MAX_SCAN_ASSETS = 500;
export const PAIRING_WINDOW_MS = 10 * 60 * 1000;
export const SESSION_WINDOW_MS = 60 * 60 * 1000;
export const EXPIRED_RETENTION_MS = 24 * 60 * 60 * 1000;

export function createId(): string {
  return randomUUID();
}

export function createPairingCode(): string {
  // 64 bits of entropy; the server stores only its SHA-256 hash.
  return randomBytes(8).toString("hex").toUpperCase();
}

export function createBearerToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashSecret(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function matchesSecret(candidate: string, expectedHash: string): boolean {
  if (!candidate || !expectedHash) return false;
  const actual = Buffer.from(hashSecret(candidate), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function normalizePairingCode(value: unknown): string {
  return typeof value === "string" ? value.replace(/[^a-f\d]/gi, "").toUpperCase() : "";
}

export function normalizeId(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const normalized = String(value).trim();
  if (!/^\d{7,20}$/.test(normalized) || /^0+$/.test(normalized)) return null;
  return normalized;
}

export function validateMappings(input: unknown): IdMapping[] | null {
  if (!Array.isArray(input) || input.length < 1 || input.length > MAX_MAPPINGS_PER_BATCH) return null;

  const seen = new Set<string>();
  const mappings: IdMapping[] = [];
  for (const item of input) {
    if (!item || typeof item !== "object") return null;
    const candidate = item as Record<string, unknown>;
    const from = normalizeId(candidate.from);
    const to = normalizeId(candidate.to);
    if (!from || !to || from === to || seen.has(from)) return null;
    seen.add(from);
    mappings.push({ from, to });
  }
  return mappings;
}

export function validatePluginScan(input: unknown): PluginScan | null {
  if (!input || typeof input !== "object") return null;
  const body = input as Record<string, unknown>;
  if (body.kind !== "animation" && body.kind !== "audio" && body.kind !== "both") return null;
  // Roblox's HttpService:JSONEncode serializes an empty Lua table as `{}` and
  // may emit arrays as objects with numeric keys. Accept both shapes and
  // validate each entry strictly instead of rejecting the whole scan.
  const rawAssets: unknown = body.assets;
  let assetList: unknown[];
  if (Array.isArray(rawAssets)) {
    assetList = rawAssets;
  } else if (rawAssets !== null && typeof rawAssets === "object") {
    assetList = Object.values(rawAssets as Record<string, unknown>);
  } else {
    return null;
  }
  if (assetList.length > MAX_SCAN_ASSETS) return null;
  // An invalid Place ID / Game ID must not fail the whole scan; keep the
  // candidates and treat the context as absent instead.
  const placeIdRaw = body.placeId;
  const gameIdRaw = body.gameId;
  const placeId = placeIdRaw == null || placeIdRaw === "" ? null : normalizeId(placeIdRaw);
  const gameId = gameIdRaw == null || gameIdRaw === "" ? null : normalizeId(gameIdRaw);

  const unique = new Map<string, ScannedAsset>();
  for (const item of assetList) {
    if (!item || typeof item !== "object") return null;
    const asset = item as Record<string, unknown>;
    const id = normalizeId(asset.id);
    if (!id || (asset.assetTypeName !== "Animation" && asset.assetTypeName !== "Audio")) return null;
    const key = `${asset.assetTypeName}:${id}`;
    if (unique.has(key)) continue;
    const name = typeof asset.name === "string" ? asset.name.trim().slice(0, 100) : "";
    unique.set(key, { id, name, assetTypeName: asset.assetTypeName, confirmed: asset.confirmed === true });
  }
  const scannedAt = typeof body.scannedAt === "number" && Number.isFinite(body.scannedAt)
    ? Math.min(Math.max(Math.floor(body.scannedAt), 0), Date.now() + 60_000)
    : Date.now();
  return { kind: body.kind, placeId, gameId, scannedAt, assets: [...unique.values()] };
}

export function bearerToken(header: unknown): string | null {
  if (typeof header !== "string") return null;
  const match = header.match(/^Bearer\s+([A-Za-z0-9_-]{32,})$/i);
  return match?.[1] ?? null;
}
