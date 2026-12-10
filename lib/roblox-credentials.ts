import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import { normalizeRobloxCookie } from "./roblox-session";

export type RobloxCredentials = {
  cookie: string;
  apiKey: string;
  groupId: string;
};

const COOKIE_KEY = "ispoofermotion.roblox.cookie.v1";
const API_KEY = "ispoofermotion.roblox.open-cloud-key.v1";
const GROUP_KEY = "ispoofermotion.roblox.group-id.v1";
let webCredentials: RobloxCredentials = { cookie: "", apiKey: "", groupId: "" };

export async function readRobloxCredentials(): Promise<RobloxCredentials> {
  if (Platform.OS === "web") return { ...webCredentials };
  const [cookie, apiKey, groupId] = await Promise.all([
    SecureStore.getItemAsync(COOKIE_KEY),
    SecureStore.getItemAsync(API_KEY),
    SecureStore.getItemAsync(GROUP_KEY),
  ]);
  return { cookie: normalizeRobloxCookie(cookie ?? ""), apiKey: apiKey ?? "", groupId: groupId ?? "" };
}

export async function writeRobloxCredentials(value: RobloxCredentials): Promise<void> {
  const normalized = {
    cookie: normalizeRobloxCookie(value.cookie),
    apiKey: value.apiKey.trim(),
    groupId: value.groupId.replace(/\D/g, ""),
  };
  if (Platform.OS === "web") {
    webCredentials = normalized;
    return;
  }
  const operations = [
    [COOKIE_KEY, normalized.cookie],
    [API_KEY, normalized.apiKey],
    [GROUP_KEY, normalized.groupId],
  ] as const;
  await Promise.all(operations.map(([key, entry]) =>
    entry ? SecureStore.setItemAsync(key, entry) : SecureStore.deleteItemAsync(key),
  ));
}

export async function clearRobloxCredentials(): Promise<void> {
  if (Platform.OS === "web") {
    webCredentials = { cookie: "", apiKey: "", groupId: "" };
    return;
  }
  await Promise.all([
    SecureStore.deleteItemAsync(COOKIE_KEY),
    SecureStore.deleteItemAsync(API_KEY),
    SecureStore.deleteItemAsync(GROUP_KEY),
  ]);
}

export async function writeRotatedRobloxCookie(cookie: string): Promise<void> {
  const normalized = normalizeRobloxCookie(cookie);
  if (!normalized) return;
  if (Platform.OS === "web") {
    webCredentials = { ...webCredentials, cookie: normalized };
    return;
  }
  await SecureStore.setItemAsync(COOKIE_KEY, normalized);
}
