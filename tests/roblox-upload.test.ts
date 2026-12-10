import { describe, expect, it } from "vitest";
import { uploadRobloxAnimation, uploadRobloxAsset } from "../lib/roblox-upload";

const COOKIE = "local-cookie-secret";
const API_KEY = "local-open-cloud-secret";
const SOURCE_ID = "123456789";
const COPIED_ID = "987654321";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function xmlResponse(xml = '<roblox version="4"><Item class="KeyframeSequence" /></roblox>'): Response {
  return new Response(xml, { status: 200, headers: { "content-type": "application/octet-stream" } });
}

type RequestRecord = { url: string; init: RequestInit | undefined };

function createFetch(
  responder: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
): { fetchImpl: typeof fetch; requests: RequestRecord[] } {
  const requests: RequestRecord[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    requests.push({ url, init });
    return responder(url, init);
  };
  return { fetchImpl, requests };
}

function headersFor(request: RequestRecord): Headers {
  return new Headers(request.init?.headers);
}

describe("uploadRobloxAnimation", () => {
  it("accepts a short authenticated user ID, downloads XML, and uploads a new animation", async () => {
    const { fetchImpl, requests } = createFetch((url, init) => {
      if (url === "https://users.roblox.com/v1/users/authenticated") {
        return jsonResponse({ id: 1234 });
      }
      if (url.startsWith("https://assetdelivery.roblox.com/v1/asset/")) {
        return xmlResponse();
      }
      if (url === "https://apis.roblox.com/assets/v1/assets") {
        const form = init?.body as FormData;
        expect(form.get("request")).toBe(
          JSON.stringify({
            assetType: "Animation",
            displayName: "Walk Cycle",
            description: "Placeholder",
            creationContext: { creator: { userId: "1234" } },
          }),
        );
        expect(form.get("fileContent")).toBeInstanceOf(Blob);
        return jsonResponse({ done: true, response: { assetId: COPIED_ID } });
      }
      throw new Error("Unexpected URL");
    });
    const progress: string[] = [];

    const result = await uploadRobloxAnimation({
      assetId: SOURCE_ID,
      roblosecurity: COOKIE,
      apiKey: API_KEY,
      displayName: "Walk Cycle",
      placeId: "765432109",
      fetchImpl,
      onProgress: (event) => progress.push(event.status),
    });

    expect(result).toEqual({ assetId: COPIED_ID });
    expect(progress).toEqual(["download", "upload", "processing", "completed"]);
    expect(requests[1]?.url).toBe("https://assetdelivery.roblox.com/v2/assets/batch");
    expect(requests.some(({ url }) => url === "https://assetdelivery.roblox.com/v1/asset/?id=123456789&placeId=765432109")).toBe(true);
    expect(requests.at(-1)?.url).toBe("https://apis.roblox.com/assets/v1/assets");
    expect(headersFor(requests[0]!).get("cookie")).toBe(`.ROBLOSECURITY=${COOKIE}`);
    expect(headersFor(requests[1]!).get("cookie")).toBe(`.ROBLOSECURITY=${COOKIE}`);
    expect(headersFor(requests[1]!).get("roblox-place-id")).toBe("765432109");
    expect(headersFor(requests[1]!).get("user-agent")).toBe("RobloxStudio/WinInet");
    expect(headersFor(requests[1]!).get("roblox-browser-asset-request")).toBe("false");
    expect(headersFor(requests.at(-1)!).get("x-api-key")).toBe(API_KEY);
    expect(headersFor(requests.at(-1)!).get("cookie")).toBeNull();
  });

  it("rejects invalid IDs before making any request", async () => {
    const { fetchImpl, requests } = createFetch(() => jsonResponse({}));

    await expect(
      uploadRobloxAnimation({
        assetId: "12345",
        roblosecurity: COOKIE,
        apiKey: API_KEY,
        displayName: "Walk",
        fetchImpl,
      }),
    ).rejects.toThrow("Asset ID must contain 7 to 20 digits.");
    expect(requests).toHaveLength(0);
  });

  it("rejects non-animation payloads without attempting Open Cloud upload", async () => {
    const { fetchImpl, requests } = createFetch((url) => {
      if (url === "https://users.roblox.com/v1/users/authenticated") {
        return jsonResponse({ id: 12345678 });
      }
      if (url.startsWith("https://assetdelivery.roblox.com/")) {
        return new Response("<html>not an animation</html>", { status: 200 });
      }
      throw new Error("Open Cloud upload must not be reached");
    });

    await expect(
      uploadRobloxAnimation({
        assetId: SOURCE_ID,
        roblosecurity: COOKIE,
        apiKey: API_KEY,
        displayName: "Walk",
        fetchImpl,
      }),
    ).rejects.toThrow("Downloaded asset is not a Roblox animation payload.");
    expect(requests.some(({ url }) => url === "https://apis.roblox.com/assets/v1/assets")).toBe(false);
  });

  it("uses groupId as creator without making an authenticated-user request", async () => {
    const { fetchImpl, requests } = createFetch((url, init) => {
      if (url.startsWith("https://assetdelivery.roblox.com/")) return xmlResponse();
      if (url === "https://apis.roblox.com/assets/v1/assets") {
        const form = init?.body as FormData;
        expect(form.get("request")).toBe(
          JSON.stringify({
            assetType: "Animation",
            displayName: "Group Animation",
            description: "Placeholder",
            creationContext: { creator: { groupId: "22345678" } },
          }),
        );
        return jsonResponse({ done: true, response: { assetId: COPIED_ID } });
      }
      throw new Error("Unexpected URL");
    });

    await expect(
      uploadRobloxAnimation({
        assetId: SOURCE_ID,
        roblosecurity: COOKIE,
        apiKey: API_KEY,
        displayName: "Group Animation",
        groupId: "22345678",
        fetchImpl,
      }),
    ).resolves.toEqual({ assetId: COPIED_ID });
    expect(requests.some(({ url }) => url === "https://users.roblox.com/v1/users/authenticated")).toBe(false);
  });

  it("does not expose the Open Cloud key in errors", async () => {
    const { fetchImpl } = createFetch((url) => {
      if (url === "https://users.roblox.com/v1/users/authenticated") {
        return jsonResponse({ id: 12345678 });
      }
      if (url.startsWith("https://assetdelivery.roblox.com/")) return xmlResponse();
      if (url === "https://apis.roblox.com/assets/v1/assets") {
        return jsonResponse({ message: `invalid key ${API_KEY}` }, 403);
      }
      throw new Error("Unexpected URL");
    });

    let message = "";
    try {
      await uploadRobloxAnimation({
        assetId: SOURCE_ID,
        roblosecurity: COOKIE,
        apiKey: API_KEY,
        displayName: "Walk",
        fetchImpl,
      });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toBe("Open Cloud upload failed (403).");
    expect(message).not.toContain(API_KEY);
  });
});

describe("uploadRobloxAsset Audio", () => {
  const formats = [
    { name: "OGG", bytes: [0x4f, 0x67, 0x67, 0x53, 0x00], mime: "audio/ogg", extension: "ogg" },
    { name: "MP3 with ID3", bytes: [0x49, 0x44, 0x33, 0x04], mime: "audio/mpeg", extension: "mp3" },
    { name: "MP3 frame sync", bytes: [0xff, 0xfb, 0x90, 0x64], mime: "audio/mpeg", extension: "mp3" },
    { name: "WAV", bytes: [0x52, 0x49, 0x46, 0x46, 0x04, 0, 0, 0, 0x57, 0x41, 0x56, 0x45], mime: "audio/wav", extension: "wav" },
    { name: "FLAC", bytes: [0x66, 0x4c, 0x61, 0x43, 0x00], mime: "audio/flac", extension: "flac" },
  ];

  for (const format of formats) {
    it(`detects ${format.name} and uploads with matching MIME type and extension`, async () => {
      const audio = new Uint8Array(format.bytes);
      const { fetchImpl, requests } = createFetch((url, init) => {
        if (url === "https://users.roblox.com/v1/users/authenticated") return jsonResponse({ id: 1234 });
        if (url.startsWith("https://assetdelivery.roblox.com/")) {
          return new Response(audio.slice().buffer, { status: 200 });
        }
        if (url === "https://apis.roblox.com/assets/v1/assets") {
          const form = init?.body as FormData;
          expect(form.get("request")).toBe(
            JSON.stringify({
              assetType: "Audio",
              displayName: "Source Audio",
              description: "Placeholder",
              creationContext: { creator: { userId: "1234" } },
            }),
          );
          const file = form.get("fileContent") as File;
          expect(file).toBeInstanceOf(Blob);
          expect(file.type).toBe(format.mime);
          expect(file.name).toBe(`audio.${format.extension}`);
          return jsonResponse({ done: true, response: { assetId: COPIED_ID } });
        }
        throw new Error("Unexpected URL");
      });

      await expect(
        uploadRobloxAsset({
          assetId: SOURCE_ID,
          assetType: "Audio",
          roblosecurity: COOKIE,
          apiKey: API_KEY,
          displayName: "Source Audio",
          placeId: "765432109",
          fetchImpl,
        }),
      ).resolves.toEqual({ assetId: COPIED_ID });

      expect(headersFor(requests[0]!).get("cookie")).toBe(`.ROBLOSECURITY=${COOKIE}`);
      expect(headersFor(requests[1]!).get("cookie")).toBe(`.ROBLOSECURITY=${COOKIE}`);
      expect(headersFor(requests[1]!).get("roblox-place-id")).toBe("765432109");
      expect(headersFor(requests[1]!).get("user-agent")).toBe("RobloxStudio/WinInet");
      expect(headersFor(requests[1]!).get("roblox-browser-asset-request")).toBe("false");
      expect(headersFor(requests.at(-1)!).get("cookie")).toBeNull();
      expect(headersFor(requests.at(-1)!).get("x-api-key")).toBe(API_KEY);
      expect(requests[1]!.init?.headers).not.toHaveProperty("x-api-key");
    });
  }

  it.each([
    ["HTML", "<html>not audio</html>"],
    ["JSON", JSON.stringify({ error: "not audio" })],
    ["unknown bytes", "not an audio file"],
  ])("rejects %s without attempting Open Cloud upload", async (_name, payload) => {
    const { fetchImpl, requests } = createFetch((url) => {
      if (url === "https://users.roblox.com/v1/users/authenticated") return jsonResponse({ id: 1234 });
      if (url.startsWith("https://assetdelivery.roblox.com/")) {
        return new Response(payload, { status: 200 });
      }
      throw new Error("Open Cloud upload must not be reached");
    });

    await expect(
      uploadRobloxAsset({
        assetId: SOURCE_ID,
        assetType: "Audio",
        roblosecurity: COOKIE,
        apiKey: API_KEY,
        displayName: "Invalid audio",
        fetchImpl,
      }),
    ).rejects.toThrow("Downloaded asset is not a supported audio payload.");
    expect(requests.some(({ url }) => url === "https://apis.roblox.com/assets/v1/assets")).toBe(false);
  });

  it("rejects an oversized Content-Length before reading or uploading the body", async () => {
    let bodyRead = false;
    const { fetchImpl, requests } = createFetch((url) => {
      if (url === "https://users.roblox.com/v1/users/authenticated") return jsonResponse({ id: 1234 });
      if (url.startsWith("https://assetdelivery.roblox.com/")) {
        const response = new Response("", {
          status: 200,
          headers: { "content-length": String(20 * 1024 * 1024 + 1) },
        });
        response.arrayBuffer = async () => {
          bodyRead = true;
          return new ArrayBuffer(0);
        };
        return response;
      }
      throw new Error("Open Cloud upload must not be reached");
    });

    await expect(
      uploadRobloxAsset({
        assetId: SOURCE_ID,
        assetType: "Audio",
        roblosecurity: COOKIE,
        apiKey: API_KEY,
        displayName: "Large audio",
        fetchImpl,
      }),
    ).rejects.toThrow("Audio source exceeds the 20 MB limit.");
    expect(bodyRead).toBe(false);
    expect(requests.some(({ url }) => url === "https://apis.roblox.com/assets/v1/assets")).toBe(false);
  });

  it("uses the place-aware batch resolver and never forwards credentials to its CDN URL", async () => {
    const cdnUrl = "https://t1.rbxcdn.com/asset/audio.ogg";
    const audio = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00, 0x01, 0x02]);
    const { fetchImpl, requests } = createFetch((url) => {
      if (url === "https://users.roblox.com/v1/users/authenticated") return jsonResponse({ id: 1234 });
      if (url === "https://assetdelivery.roblox.com/v2/assets/batch") {
        return jsonResponse([{ requestId: SOURCE_ID, locations: [{ location: cdnUrl }] }]);
      }
      if (url === cdnUrl) return new Response(audio.buffer, { status: 200 });
      if (url === "https://apis.roblox.com/assets/v1/assets") {
        return jsonResponse({ done: true, response: { assetId: COPIED_ID } });
      }
      throw new Error("Unexpected URL");
    });

    await expect(uploadRobloxAsset({
      assetId: SOURCE_ID,
      assetType: "Audio",
      roblosecurity: COOKIE,
      apiKey: API_KEY,
      displayName: "Resolved audio",
      placeId: "765432109",
      fetchImpl,
    })).resolves.toEqual({ assetId: COPIED_ID });

    const batchRequest = requests.find(({ url }) => url.endsWith("/v2/assets/batch"))!;
    const cdnRequest = requests.find(({ url }) => url === cdnUrl)!;
    expect(headersFor(batchRequest).get("cookie")).toBe(`.ROBLOSECURITY=${COOKIE}`);
    expect(headersFor(batchRequest).get("x-api-key")).toBeNull();
    expect(headersFor(cdnRequest).get("cookie")).toBeNull();
    expect(headersFor(cdnRequest).get("x-api-key")).toBeNull();
  });

  it("continues to the next direct Asset Delivery URL after a 403", async () => {
    const fallbackUrl = "https://assetdelivery.roblox.com/v1/asset/?id=123456789&expectedAssetType=Audio&placeId=765432109";
    const audio = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00, 0x01, 0x02]);
    const { fetchImpl, requests } = createFetch((url) => {
      if (url === "https://users.roblox.com/v1/users/authenticated") return jsonResponse({ id: 1234 });
      if (url === "https://assetdelivery.roblox.com/v2/assets/batch") return jsonResponse({ error: "batch unavailable" }, 503);
      if (url.startsWith("https://assetdelivery.roblox.com/v1/asset?id=") || url === "https://assetdelivery.roblox.com/v1/asset/?id=123456789&placeId=765432109") {
        return new Response("Forbidden", { status: 403 });
      }
      if (url === fallbackUrl) return new Response(audio.buffer, { status: 200 });
      if (url === "https://apis.roblox.com/assets/v1/assets") return jsonResponse({ done: true, response: { assetId: COPIED_ID } });
      throw new Error("Unexpected URL");
    });

    await expect(uploadRobloxAsset({
      assetId: SOURCE_ID,
      assetType: "Audio",
      roblosecurity: COOKIE,
      apiKey: API_KEY,
      displayName: "Fallback audio",
      placeId: "765432109",
      fetchImpl,
    })).resolves.toEqual({ assetId: COPIED_ID });
    expect(requests.some(({ url }) => url === fallbackUrl)).toBe(true);
  });

  it("explains when Roblox denies access to a private source ID", async () => {
    const { fetchImpl, requests } = createFetch((url) => {
      if (url === "https://users.roblox.com/v1/users/authenticated") return jsonResponse({ id: 1234 });
      if (url.startsWith("https://assetdelivery.roblox.com/")) return jsonResponse({ errors: [] }, 403);
      throw new Error("Open Cloud must not be reached after source access is denied");
    });

    await expect(
      uploadRobloxAsset({
        assetId: SOURCE_ID,
        assetType: "Audio",
        roblosecurity: COOKIE,
        apiKey: API_KEY,
        displayName: "Private audio",
        placeId: "765432109",
        fetchImpl,
      }),
    ).rejects.toThrow("Roblox menolak akses ke sumber Audio (403)");
    expect(requests.some(({ url }) => url === "https://apis.roblox.com/assets/v1/assets")).toBe(false);
  });

  it("rejects audio larger than 20 MiB after reading even when Content-Length is absent", async () => {
    const oversized = new Uint8Array(20 * 1024 * 1024 + 1);
    oversized.set([0x4f, 0x67, 0x67, 0x53]);
    const { fetchImpl, requests } = createFetch((url) => {
      if (url === "https://users.roblox.com/v1/users/authenticated") return jsonResponse({ id: 1234 });
      if (url.startsWith("https://assetdelivery.roblox.com/")) {
        return new Response(oversized.buffer, { status: 200 });
      }
      throw new Error("Open Cloud upload must not be reached");
    });

    await expect(
      uploadRobloxAsset({
        assetId: SOURCE_ID,
        assetType: "Audio",
        roblosecurity: COOKIE,
        apiKey: API_KEY,
        displayName: "Large audio",
        fetchImpl,
      }),
    ).rejects.toThrow("Audio source exceeds the 20 MB limit.");
    expect(requests.some(({ url }) => url === "https://apis.roblox.com/assets/v1/assets")).toBe(false);
  });

  it("polls an Open Cloud operation for the resulting audio asset", async () => {
    const { fetchImpl, requests } = createFetch((url) => {
      if (url === "https://users.roblox.com/v1/users/authenticated") return jsonResponse({ id: "7" });
      if (url.startsWith("https://assetdelivery.roblox.com/")) {
        return new Response(new Uint8Array([0x66, 0x4c, 0x61, 0x43]).buffer, { status: 200 });
      }
      if (url === "https://apis.roblox.com/assets/v1/assets") {
        return jsonResponse({ path: "operations/audio-operation" });
      }
      if (url === "https://apis.roblox.com/operations/audio-operation") {
        return jsonResponse({ done: true, response: { assetId: COPIED_ID } });
      }
      throw new Error("Unexpected URL");
    });

    await expect(
      uploadRobloxAsset({
        assetId: SOURCE_ID,
        assetType: "Audio",
        roblosecurity: COOKIE,
        apiKey: API_KEY,
        displayName: "Polled audio",
        fetchImpl,
      }),
    ).resolves.toEqual({ assetId: COPIED_ID });
    expect(requests.map(({ url }) => url)).toContain("https://apis.roblox.com/operations/audio-operation");
    const operationRequest = requests.find(({ url }) => url.endsWith("/operations/audio-operation"))!;
    expect(headersFor(operationRequest).get("x-api-key")).toBe(API_KEY);
    expect(headersFor(operationRequest).get("cookie")).toBeNull();
  });
});
