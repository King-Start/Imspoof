import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import type { BridgeCredentials } from "@/lib/pairing-api";

const SESSION_KEY = "ispoofermotion.bridge.session.v1";
const API_ORIGIN_KEY = "ispoofermotion.bridge.api-origin.v1";
const PAIRING_CODE_KEY = "ispoofermotion.bridge.pending-code.v1";
let webSession: BridgeCredentials | null = null;
let webApiOrigin = "";
let webPendingPairing: { sessionId: string; code: string } | null = null;

export async function readBridgeSession(): Promise<BridgeCredentials | null> {
  if (Platform.OS === "web") return webSession;
  const raw = await SecureStore.getItemAsync(SESSION_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as BridgeCredentials;
  } catch {
    await SecureStore.deleteItemAsync(SESSION_KEY);
    return null;
  }
}

export async function writeBridgeSession(value: BridgeCredentials | null): Promise<void> {
  if (Platform.OS === "web") {
    webSession = value;
    return;
  }
  if (value) await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(value));
  else await SecureStore.deleteItemAsync(SESSION_KEY);
}

export async function readPendingPairing(): Promise<{ sessionId: string; code: string } | null> {
  if (Platform.OS === "web") return webPendingPairing;
  const raw = await SecureStore.getItemAsync(PAIRING_CODE_KEY);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as { sessionId?: unknown; code?: unknown };
    if (typeof value.sessionId === "string" && /^[0-9a-f]{16}$/i.test(String(value.code ?? ""))) {
      return { sessionId: value.sessionId, code: String(value.code) };
    }
  } catch { /* discard corrupt one-time code */ }
  await SecureStore.deleteItemAsync(PAIRING_CODE_KEY);
  return null;
}

export async function writePendingPairing(value: { sessionId: string; code: string } | null): Promise<void> {
  if (Platform.OS === "web") {
    webPendingPairing = value;
    return;
  }
  if (value) await SecureStore.setItemAsync(PAIRING_CODE_KEY, JSON.stringify(value));
  else await SecureStore.deleteItemAsync(PAIRING_CODE_KEY);
}

export async function readApiOrigin(): Promise<string> {
  if (Platform.OS === "web") return webApiOrigin;
  return (await SecureStore.getItemAsync(API_ORIGIN_KEY)) || "";
}

export async function writeApiOrigin(value: string): Promise<void> {
  if (Platform.OS === "web") {
    webApiOrigin = value;
    return;
  }
  if (value) await SecureStore.setItemAsync(API_ORIGIN_KEY, value);
  else await SecureStore.deleteItemAsync(API_ORIGIN_KEY);
}
