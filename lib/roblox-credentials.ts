import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";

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
  return { cookie: cookie ?? "", apiKey: apiKey ?? "", groupId: groupId ?? "" };
}

export async function writeRobloxCredentials(value: RobloxCredentials): Promise<void> {
  const normalized = {
    cookie: value.cookie.trim().replace(/^\.ROBLOSECURITY=/i, ""),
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
