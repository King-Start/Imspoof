import { extractRotatedRobloxCookie, isRobloxCookieHost, normalizeRobloxCookie } from "./roblox-session";

const ASSET_DELIVERY_ORIGIN = "https://assetdelivery.roblox.com";
const USERS_ORIGIN = "https://users.roblox.com";
const OPEN_CLOUD_ORIGIN = "https://apis.roblox.com";
const ASSET_DOWNLOAD_PATH = "/v1/asset/";
const AUTHENTICATED_USER_PATH = "/v1/users/authenticated";
const ASSET_UPLOAD_PATH = "/assets/v1/assets";
const MAX_RETRIES = 3;
const MAX_POLL_ATTEMPTS = 12;
const RETRY_BASE_DELAY_MS = 250;
const POLL_INTERVAL_MS = 1_000;
const MAX_AUDIO_BYTES = 20 * 1024 * 1024;

export type RobloxUploadStatus = "download" | "upload" | "processing" | "completed";
export type RobloxAssetType = "Animation" | "Audio";

export interface RobloxUploadProgress {
  status: RobloxUploadStatus;
}

interface RobloxUploadCommonOptions {
  /** Numeric Roblox asset ID to copy. */
  assetId: string;
  /** Raw value of the local .ROBLOSECURITY cookie (not the cookie name). */
  roblosecurity: string;
  /** Local Open Cloud API key; it is sent only to apis.roblox.com. */
  apiKey: string;
  displayName: string;
  /** When omitted, creator userId is resolved using the authenticated-user endpoint. */
  groupId?: string;
  /** Optional place ID from the scan that found the source asset. */
  placeId?: string;
  onProgress?: (progress: RobloxUploadProgress) => void;
  onCookieRotated?: (cookie: string) => void | Promise<void>;
  /** Optional fetch replacement for tests or an explicitly controlled runtime. */
  fetchImpl?: typeof fetch;
}

/** Options retained for callers of the original animation-only API. */
export interface RobloxUploadOptions extends RobloxUploadCommonOptions {}

export interface RobloxUploadAssetOptions extends RobloxUploadCommonOptions {
  assetType: RobloxAssetType;
}

export interface RobloxUploadResult {
  assetId: string;
}

interface OperationResponse {
  done?: boolean;
  path?: string;
  response?: unknown;
  error?: unknown;
  assetId?: unknown;
}

interface AudioFormat {
  extension: string;
  mimeType: string;
}

function isNumericId(value: string): boolean {
  return /^\d{7,20}$/.test(value);
}

function isNumericUserId(value: string): boolean {
  return /^\d{1,20}$/.test(value) && !/^0+$/.test(value);
}

function sanitizeDisplayName(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
    .replace(/[<>]/g, "")
    .trim()
    .slice(0, 100);
}

function emit(onProgress: RobloxUploadCommonOptions["onProgress"], status: RobloxUploadStatus): void {
  onProgress?.({ status });
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function requestWith429Retries(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<Response> {
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    let response: Response;
    try {
      response = await fetchImpl(url, init);
    } catch {
      throw new Error("Roblox request failed.");
    }

    if (response.status !== 429) return response;
    if (attempt === MAX_RETRIES) throw new Error("Roblox request was rate limited.");
    await delay(RETRY_BASE_DELAY_MS * 2 ** attempt);
  }
  throw new Error("Roblox request failed.");
}

async function requestWithRobloxSession(fetchImpl: typeof fetch, url: string, init: RequestInit, state: { value: string }, onCookieRotated?: RobloxUploadCommonOptions["onCookieRotated"]): Promise<Response> {
  let refreshed = false;
  for (let attempt = 0; attempt <= MAX_RETRIES + 1; attempt += 1) {
    const headers = new Headers(init.headers);
    if (isRobloxCookieHost(url)) headers.set("Cookie", `.ROBLOSECURITY=${state.value}`);
    else headers.delete("Cookie");
    const response = await fetchImpl(url, { ...init, headers });
    const rotated = extractRotatedRobloxCookie(response.headers);
    const changed = Boolean(rotated && rotated !== state.value);
    if (rotated) state.value = rotated;
    if (changed) await onCookieRotated?.(state.value);
    if (response.status === 401 && changed && !refreshed) { refreshed = true; continue; }
    if (response.status !== 429) return response;
    if (attempt === MAX_RETRIES) throw new Error("Roblox request was rate limited.");
    await delay(RETRY_BASE_DELAY_MS * 2 ** attempt);
  }
  throw new Error("Roblox request failed.");
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    throw new Error("Roblox returned an invalid response.");
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function getAssetId(value: unknown): string | null {
  const record = asRecord(value);
  const response = asRecord(record?.response);
  const candidate = response?.assetId ?? record?.assetId;
  if (typeof candidate === "string" && isNumericId(candidate)) return candidate;
  if (typeof candidate === "number" && Number.isSafeInteger(candidate)) {
    const asString = String(candidate);
    if (isNumericId(asString)) return asString;
  }
  return null;
}

function isRobloxAnimationPayload(bytes: Uint8Array): boolean {
  const binaryPrefix = "<roblox!";
  if (bytes.length >= binaryPrefix.length) {
    let matchesBinaryPrefix = true;
    for (let index = 0; index < binaryPrefix.length; index += 1) {
      if (bytes[index] !== binaryPrefix.charCodeAt(index)) {
        matchesBinaryPrefix = false;
        break;
      }
    }
    if (matchesBinaryPrefix) return true;
  }

  const prefixLength = Math.min(bytes.length, 512);
  let prefix = "";
  for (let index = 0; index < prefixLength; index += 1) {
    prefix += String.fromCharCode(bytes[index] ?? 0);
  }
  // XML declarations are allowed, but arbitrary HTML/JSON payloads are not.
  return /^\uFEFF?\s*(?:<\?xml\b[^>]*\?>\s*)?<roblox(?:\s|>)/i.test(prefix);
}

function detectAudioFormat(bytes: Uint8Array): AudioFormat | null {
  if (bytes.length >= 4 && bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
    return { extension: "ogg", mimeType: "audio/ogg" };
  }
  if (bytes.length >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    return { extension: "mp3", mimeType: "audio/mpeg" };
  }
  if (
    bytes.length >= 2 &&
    bytes[0] === 0xff &&
    (bytes[1]! & 0xe0) === 0xe0 &&
    (bytes[1]! & 0x06) !== 0
  ) {
    return { extension: "mp3", mimeType: "audio/mpeg" };
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45
  ) {
    return { extension: "wav", mimeType: "audio/wav" };
  }
  if (bytes.length >= 4 && bytes[0] === 0x66 && bytes[1] === 0x4c && bytes[2] === 0x61 && bytes[3] === 0x43) {
    return { extension: "flac", mimeType: "audio/flac" };
  }
  return null;
}

function safeOperationUrl(path: unknown): string {
  if (typeof path !== "string" || path.length === 0 || path.length > 512) {
    throw new Error("Roblox returned an invalid operation path.");
  }
  // Operation paths may be returned with or without the leading slash. Never
  // accept an absolute URL, query, fragment, backslash, or path traversal.
  const normalized = path.startsWith("/") ? path.slice(1) : path;
  if (
    normalized.startsWith("/") ||
    normalized.includes("\\") ||
    normalized.includes("?") ||
    normalized.includes("#") ||
    normalized.split("/").some((part) => part === "" || part === "." || part === "..") ||
    !/^(?:assets\/v1\/)?operations\/[A-Za-z0-9._~-]+$/.test(normalized)
  ) {
    throw new Error("Roblox returned an invalid operation path.");
  }
  return `${OPEN_CLOUD_ORIGIN}/${normalized}`;
}

async function pollOperation(
  fetchImpl: typeof fetch,
  initial: OperationResponse,
  apiKey: string,
): Promise<string> {
  let operation: OperationResponse = initial;

  for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt += 1) {
    if (operation.done === true) {
      if (operation.error !== undefined) throw new Error("Roblox could not process the asset.");
      const finalAssetId = getAssetId(operation);
      if (finalAssetId) return finalAssetId;
      throw new Error("Roblox completed the operation without an asset ID.");
    }

    if (attempt > 0 || !operation.path) await delay(POLL_INTERVAL_MS);
    const pollUrl = safeOperationUrl(operation.path);
    const response = await requestWith429Retries(fetchImpl, pollUrl, {
      method: "GET",
      headers: { "x-api-key": apiKey },
    });
    if (!response.ok) throw new Error(`Roblox operation polling failed (${response.status}).`);
    const parsed = await readJson(response);
    const nextOperation = asRecord(parsed);
    if (!nextOperation) throw new Error("Roblox returned an invalid operation response.");
    operation = nextOperation as OperationResponse;
  }

  throw new Error("Roblox asset processing timed out.");
}

async function uploadRobloxAssetInternal(
  options: RobloxUploadCommonOptions & { assetType: RobloxAssetType },
): Promise<RobloxUploadResult> {
  const {
    assetId,
    roblosecurity,
    apiKey,
    groupId,
    placeId,
    onProgress,
    fetchImpl = fetch,
    onCookieRotated,
    assetType,
  } = options;
  const displayName = sanitizeDisplayName(options.displayName);

  if (!isNumericId(assetId)) throw new Error("Asset ID must contain 7 to 20 digits.");
  if (groupId !== undefined && groupId !== "" && !isNumericId(groupId)) {
    throw new Error("Group ID must contain 7 to 20 digits.");
  }
  if (placeId !== undefined && placeId !== "" && !isNumericId(placeId)) {
    throw new Error("Place ID must contain 7 to 20 digits.");
  }
  if (!displayName) throw new Error("Display name is required.");
  const cookieState = { value: normalizeRobloxCookie(roblosecurity) };
  if (!cookieState.value || !apiKey) throw new Error("Roblox credentials are required.");
  emit(onProgress, "download");

  let creatorUserId = "";
  if (!groupId) {
    const userResponse = await requestWithRobloxSession(fetchImpl, `${USERS_ORIGIN}${AUTHENTICATED_USER_PATH}`, { method: "GET" }, cookieState, onCookieRotated);
    if (!userResponse.ok) throw new Error(`Authenticated user lookup failed (${userResponse.status}).`);
    const user = asRecord(await readJson(userResponse));
    const userId = user?.id;
    if (typeof userId === "number" && Number.isSafeInteger(userId) && userId > 0) creatorUserId = String(userId);
    else if (typeof userId === "string" && isNumericUserId(userId)) creatorUserId = userId;
    if (!isNumericUserId(creatorUserId)) throw new Error("Authenticated Roblox user ID is invalid.");
  }

  const downloadHeaders: Record<string, string> = {
    "User-Agent": "RobloxStudio/WinInet",
    "Roblox-Browser-Asset-Request": "false",
  };
  if (placeId) downloadHeaders["Roblox-Place-Id"] = placeId;

  let downloadResponse: Response | null = null;
  let downloadedBytes: ArrayBuffer | null = null;
  let lastStatus = 0;
  let sawForbidden = false;
  let malformedPayload = false;
  const downloadUrls: string[] = [];

  // Match the desktop client: first resolve the authorized place-aware CDN URL.
  if (placeId) {
    try {
      const batchResponse = await requestWithRobloxSession(
        fetchImpl,
        `${ASSET_DELIVERY_ORIGIN}/v2/assets/batch`,
        {
          method: "POST",
          headers: { ...downloadHeaders, "Content-Type": "application/json" },
          body: JSON.stringify([{ requestId: assetId, assetId: Number(assetId), placeId, serverPlaceId: placeId }]),
        },
        cookieState,
        onCookieRotated,
      );
      lastStatus = batchResponse.status;
      if (batchResponse.status === 401 || batchResponse.status === 403) sawForbidden = true;
      if (batchResponse.ok) {
        const batchBody: unknown = await batchResponse.json().catch(() => null);
        if (Array.isArray(batchBody)) {
          const item = batchBody.map(asRecord).find((entry) => entry?.requestId === assetId);
          const locations = Array.isArray(item?.locations) ? item.locations : [];
          const location = locations.map(asRecord).find((entry) => typeof entry?.location === "string")?.location;
          if (typeof location === "string") {
            try {
              const resolved = new URL(location, ASSET_DELIVERY_ORIGIN);
              const host = resolved.hostname.toLowerCase();
              if (resolved.protocol === "https:" && (host === "roblox.com" || host.endsWith(".roblox.com") || host.endsWith(".rbxcdn.com"))) {
                downloadUrls.push(resolved.toString());
              }
            } catch { /* ignore unsafe resolver locations */ }
          }
        }
      }
    } catch { /* try the desktop direct-URL fallbacks below */ }
  }

  const encodedId = encodeURIComponent(assetId);
  const expectedType = encodeURIComponent(assetType);
  if (placeId) {
    const encodedPlace = encodeURIComponent(placeId);
    downloadUrls.push(
      `${ASSET_DELIVERY_ORIGIN}/v1/asset?id=${encodedId}&placeId=${encodedPlace}`,
      `${ASSET_DELIVERY_ORIGIN}/v1/asset/?id=${encodedId}&placeId=${encodedPlace}`,
      `${ASSET_DELIVERY_ORIGIN}/v1/asset/?id=${encodedId}&expectedAssetType=${expectedType}&placeId=${encodedPlace}`,
    );
  }
  downloadUrls.push(
    `${ASSET_DELIVERY_ORIGIN}/v1/asset?id=${encodedId}`,
    `${ASSET_DELIVERY_ORIGIN}/v1/asset/?id=${encodedId}`,
    `${ASSET_DELIVERY_ORIGIN}/v1/asset/?id=${encodedId}&expectedAssetType=${expectedType}`,
  );

  for (const url of [...new Set(downloadUrls)]) {
    try {
      const isRobloxHost = isRobloxCookieHost(url);
      const response = await requestWithRobloxSession(
        fetchImpl,
        url,
        { method: "GET", headers: isRobloxHost ? downloadHeaders : {} },
        cookieState,
        onCookieRotated,
      );
      lastStatus = response.status;
      if (response.status === 401 || response.status === 403) sawForbidden = true;
      if (!response.ok) continue;
      if (assetType === "Audio") {
        const length = Number(response.headers.get("content-length"));
        if (Number.isFinite(length) && length > MAX_AUDIO_BYTES) throw new Error("Audio source exceeds the 20 MB limit.");
      }
      const data = await response.arrayBuffer();
      const candidateBytes = new Uint8Array(data);
      if (assetType === "Audio" ? Boolean(detectAudioFormat(candidateBytes)) : isRobloxAnimationPayload(candidateBytes)) {
        downloadResponse = response;
        downloadedBytes = data;
        break;
      }
      malformedPayload = true;
    } catch (error) {
      if (error instanceof Error && error.message === "Audio source exceeds the 20 MB limit.") throw error;
    }
  }

  if (!downloadResponse || !downloadedBytes) {
    if (malformedPayload) throw new Error(assetType === "Audio" ? "Downloaded asset is not a supported audio payload." : "Downloaded asset is not a Roblox animation payload.");
    if (sawForbidden) throw new Error(`Roblox menolak akses ke sumber ${assetType} (403). Pastikan akun dan place hasil scan memiliki izin Roblox atas aset ini; fallback resmi Asset Delivery juga ditolak, aplikasi tidak melewati izin akses.`);
    throw new Error(`${assetType === "Audio" ? "Audio" : "Animation"} download failed (${lastStatus || "network"}).`);
  }

  if (assetType === "Audio") {
    const contentLengthHeader = downloadResponse.headers.get("content-length");
    if (contentLengthHeader !== null) {
      const contentLength = Number(contentLengthHeader);
      if (Number.isFinite(contentLength) && contentLength > MAX_AUDIO_BYTES) {
        throw new Error("Audio source exceeds the 20 MB limit.");
      }
    }
  }

  const bytes = new Uint8Array(downloadedBytes);

  let fileContent: Blob;
  let fileName: string;
  if (assetType === "Animation") {
    if (!isRobloxAnimationPayload(bytes)) {
      throw new Error("Downloaded asset is not a Roblox animation payload.");
    }
    fileContent = new Blob([downloadedBytes], { type: "application/octet-stream" });
    fileName = "animation.rbxm";
  } else {
    if (bytes.byteLength > MAX_AUDIO_BYTES) throw new Error("Audio source exceeds the 20 MB limit.");
    const format = detectAudioFormat(bytes);
    if (!format) throw new Error("Downloaded asset is not a supported audio payload.");
    fileContent = new Blob([downloadedBytes], { type: format.mimeType });
    fileName = `audio.${format.extension}`;
  }

  const creationContext = groupId
    ? { creator: { groupId } }
    : { creator: { userId: creatorUserId } };
  const requestBody = {
    assetType,
    displayName,
    description: "Placeholder",
    creationContext,
  };
  const formData = new FormData();
  formData.append("request", JSON.stringify(requestBody));
  formData.append("fileContent", fileContent, fileName);

  emit(onProgress, "upload");
  const uploadResponse = await requestWith429Retries(
    fetchImpl,
    `${OPEN_CLOUD_ORIGIN}${ASSET_UPLOAD_PATH}`,
    { method: "POST", headers: { "x-api-key": apiKey }, body: formData },
  );
  if (!uploadResponse.ok) throw new Error(`Open Cloud upload failed (${uploadResponse.status}).`);

  const parsedUpload = asRecord(await readJson(uploadResponse));
  if (!parsedUpload) throw new Error("Roblox returned an invalid upload response.");
  emit(onProgress, "processing");

  let finalAssetId = getAssetId(parsedUpload);
  if (!finalAssetId) {
    if (parsedUpload.done === true) {
      if (parsedUpload.error !== undefined) throw new Error("Roblox could not process the asset.");
      throw new Error("Roblox completed the operation without an asset ID.");
    }
    finalAssetId = await pollOperation(fetchImpl, parsedUpload as OperationResponse, apiKey);
  }

  emit(onProgress, "completed");
  return { assetId: finalAssetId };
}

/** Uploads an Animation or supported audio source as a new Open Cloud asset. */
export async function uploadRobloxAsset(options: RobloxUploadAssetOptions): Promise<RobloxUploadResult> {
  return uploadRobloxAssetInternal(options);
}

/** Downloads an existing Roblox animation and creates a new Animation asset via Open Cloud. */
export async function uploadRobloxAnimation(
  options: RobloxUploadOptions,
): Promise<RobloxUploadResult> {
  return uploadRobloxAssetInternal({ ...options, assetType: "Animation" });
}
