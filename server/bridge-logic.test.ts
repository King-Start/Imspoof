import { describe, expect, it } from "vitest";
import {
  bearerToken,
  createBearerToken,
  createPairingCode,
  hashSecret,
  matchesSecret,
  normalizePairingCode,
  validateMappings,
  validatePluginScan,
} from "./bridge-logic";

describe("bridge pairing logic", () => {
  it("creates one-time pairing codes and bearer tokens with high entropy", () => {
    expect(createPairingCode()).toMatch(/^[A-F0-9]{16}$/);
    expect(createBearerToken()).toMatch(/^[A-Za-z0-9_-]{40,}$/);
  });

  it("normalizes pasted pairing codes", () => {
    expect(normalizePairingCode("ab12-cd34 ef56-7890")).toBe("AB12CD34EF567890");
  });

  it("validates unique numeric mappings and rejects unsafe inputs", () => {
    expect(validateMappings([{ from: "1234567", to: "7654321" }])).toEqual([
      { from: "1234567", to: "7654321" },
    ]);
    expect(validateMappings([{ from: "123456", to: "7654321" }])).toBeNull();
    expect(validateMappings([{ from: "0000000", to: "7654321" }])).toBeNull();
    expect(validateMappings([{ from: "123", to: "123" }])).toBeNull();
    expect(validateMappings([{ from: "123", to: "456" }, { from: "123", to: "789" }])).toBeNull();
    expect(validateMappings([{ from: "12x", to: "456" }])).toBeNull();
    expect(validateMappings([])).toBeNull();
  });

  it("hashes secrets and compares them in constant time", () => {
    const hash = hashSecret("sample-secret");
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(matchesSecret("sample-secret", hash)).toBe(true);
    expect(matchesSecret("wrong-secret", hash)).toBe(false);
  });

  it("parses only sufficiently long bearer tokens", () => {
    const token = createBearerToken();
    expect(bearerToken(`Bearer ${token}`)).toBe(token);
    expect(bearerToken("Bearer short")).toBeNull();
  });

  it("validates bounded plugin scans and removes duplicate IDs", () => {
    const scan = validatePluginScan({
      kind: "animation",
      placeId: "765432109",
      gameId: "123456789",
      scannedAt: Date.now(),
      assets: [
        { id: "123456789", name: "Walk", assetTypeName: "Animation", confirmed: true },
        { id: "123456789", name: "Duplicate", assetTypeName: "Animation", confirmed: false },
      ],
    });
    expect(scan?.assets).toEqual([{ id: "123456789", name: "Walk", assetTypeName: "Animation", confirmed: true }]);
    expect(validatePluginScan({ kind: "animation", assets: [{ id: "123", name: "bad", assetTypeName: "Animation" }] })).toBeNull();
    expect(validatePluginScan({ kind: "animation", assets: [{ id: "123456789", name: "bad", assetTypeName: "Image" }] })).toBeNull();
    expect(validatePluginScan({ kind: "animation", assets: [] })?.assets).toEqual([]);
    // Roblox JSONEncode turns an empty Lua table into `{}`; must not be rejected.
    expect(validatePluginScan({ kind: "both", assets: {} })?.assets).toEqual([]);
    // ...and may emit an array as an object with numeric keys.
    expect(validatePluginScan({
      kind: "both",
      assets: { 1: { id: "123456789", name: "Walk", assetTypeName: "Animation", confirmed: true } },
    })?.assets).toEqual([{ id: "123456789", name: "Walk", assetTypeName: "Animation", confirmed: true }]);
    // A short/invalid Place ID must not sink the whole scan.
    expect(validatePluginScan({
      kind: "both",
      placeId: "123456",
      assets: [{ id: "123456789", name: "Walk", assetTypeName: "Animation", confirmed: true }],
    })?.placeId).toBeNull();
  });

  it("deduplicates scanned IDs within the same type but preserves type-specific candidates", () => {
    const scan = validatePluginScan({
      kind: "both",
      assets: [
        { id: "123456789", name: "Walk", assetTypeName: "Animation", confirmed: true },
        { id: "123456789", name: "Duplicate walk", assetTypeName: "Animation", confirmed: false },
        { id: "123456789", name: "Sound", assetTypeName: "Audio", confirmed: true },
      ],
    });
    expect(scan?.assets).toEqual([
      { id: "123456789", name: "Walk", assetTypeName: "Animation", confirmed: true },
      { id: "123456789", name: "Sound", assetTypeName: "Audio", confirmed: true },
    ]);
  });
});
