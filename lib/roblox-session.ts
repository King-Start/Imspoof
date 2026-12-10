export const ROBLOX_COOKIE_ROLLOUT_URL =
  "https://devforum.roblox.com/t/upcoming-roblosecurity-cookie-format-changes/4328913";

export function normalizeRobloxCookie(rawCookie: string): string {
  let normalized = rawCookie.trim().replace(/^['"]+|['"]+$/g, "");
  normalized = normalized.replace(/^Cookie:\s*/i, "");
  const namedCookie = normalized.match(/(?:^|;\s*)\.ROBLOSECURITY=([^;]+)/i);
  if (namedCookie?.[1]) normalized = namedCookie[1].trim();
  else normalized = normalized.replace(/^\.ROBLOSECURITY=/i, "");
  return normalized.replace(/[;\r\n]+$/g, "").trim();
}

export function buildRobloxCookieHeader(rawCookie: string): string {
  const value = normalizeRobloxCookie(rawCookie);
  return value ? `.ROBLOSECURITY=${value}` : "";
}

export function extractRotatedRobloxCookie(headers: Headers): string | null {
  const extended = headers as Headers & { getSetCookie?: () => string[] };
  const values = [
    ...(typeof extended.getSetCookie === "function" ? extended.getSetCookie() : []),
    headers.get("set-cookie") ?? "",
  ].filter(Boolean);

  for (const header of values) {
    const matches = header.matchAll(/(?:^|,\s*)\.ROBLOSECURITY=([^;,\r\n]+)/gi);
    for (const match of matches) {
      const cookie = normalizeRobloxCookie(match[1] ?? "");
      if (cookie) return cookie;
    }
  }
  return null;
}

export function isRobloxCookieHost(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" &&
      (parsed.hostname === "roblox.com" || parsed.hostname.endsWith(".roblox.com"));
  } catch {
    return false;
  }
}
