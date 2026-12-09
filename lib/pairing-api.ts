import { getApiBaseUrl } from "@/constants/oauth";

export type Mapping = { from: string; to: string };
export type ScannedAsset = { id: string; name: string; assetTypeName: "Animation" | "Audio"; confirmed: boolean };
export type PluginScan = {
  scanId: string;
  kind: "animation" | "audio" | "both";
  placeId: string | null;
  gameId: string | null;
  scannedAt: number;
  assets: ScannedAsset[];
};
export type BridgeCredentials = { sessionId: string; appToken: string; expiresAt: string };
export type PairingSessionCreated = BridgeCredentials & { pairingCode: string };
export type BridgeStatus = {
  sessionId: string;
  status: "waiting" | "paired" | "revoked";
  expiresAt: string;
  hasPendingBatch: boolean;
  sentAt: string | null;
  appliedAt: string | null;
};

function apiOrigin(override?: string): string {
  const value = (override || getApiBaseUrl()).trim();
  if (!value) throw new Error("Alamat API belum tersedia. Masukkan alamat HTTPS server bridge.");
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("Alamat server harus berupa origin HTTPS yang valid.");
  }
  if (parsed.protocol !== "https:" && parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1" && parsed.hostname !== "[::1]") {
    throw new Error("Koneksi bridge harus menggunakan HTTPS.");
  }
  if (parsed.username || parsed.password || (parsed.pathname !== "/" && parsed.pathname !== "") || parsed.search || parsed.hash) {
    throw new Error("Masukkan alamat server saja, tanpa path, query, atau kredensial.");
  }
  return parsed.origin;
}

async function request<T>(path: string, options: RequestInit = {}, override?: string): Promise<T> {
  const origin = apiOrigin(override);
  let response: Response;
  try {
    response = await fetch(`${origin}/api/bridge${path}`, {
      ...options,
      headers: {
        Accept: "application/json",
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...options.headers,
      },
    });
  } catch {
    throw new Error("Tidak dapat menjangkau server bridge. Periksa alamat HTTPS dan koneksi internet.");
  }
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(typeof body.error === "string" ? body.error : `Permintaan gagal (${response.status}).`);
  }
  return body as T;
}

export function normalizeApiOrigin(value: string): string {
  if (!value.trim()) return "";
  return apiOrigin(value);
}

export function createPairingSession(apiOriginOverride?: string) {
  return request<PairingSessionCreated>("/sessions", { method: "POST", body: "{}" }, apiOriginOverride);
}

export function getPairingStatus(credentials: BridgeCredentials, apiOriginOverride?: string) {
  return request<BridgeStatus>(`/app/${encodeURIComponent(credentials.sessionId)}/status`, {
    headers: { Authorization: `Bearer ${credentials.appToken}` },
  }, apiOriginOverride);
}

export function submitMappings(credentials: BridgeCredentials, mappings: Mapping[], apiOriginOverride?: string) {
  return request<{ batchId: string; acceptedCount: number; sentAt: string }>(
    `/app/${encodeURIComponent(credentials.sessionId)}/mappings`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${credentials.appToken}` },
      body: JSON.stringify({ mappings }),
    },
    apiOriginOverride,
  );
}

export function getPluginScan(credentials: BridgeCredentials, apiOriginOverride?: string) {
  return request<{ scan: PluginScan | null }>(`/app/${encodeURIComponent(credentials.sessionId)}/scan`, {
    headers: { Authorization: `Bearer ${credentials.appToken}` },
  }, apiOriginOverride);
}

export function revokePairing(credentials: BridgeCredentials, apiOriginOverride?: string) {
  return request<{ ok: boolean }>(`/app/${encodeURIComponent(credentials.sessionId)}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${credentials.appToken}` },
  }, apiOriginOverride);
}
