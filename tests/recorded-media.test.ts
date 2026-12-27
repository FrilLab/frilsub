import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createDemuxedWindowedSource } from "../lib/audio/demuxed-source";
import { describeVideoElementMedia } from "../lib/audio/detector";
import {
  openAuthorizedByteReader,
  parseContentRange,
} from "../lib/audio/range-reader";
import { matchManifestToDuration } from "../lib/audio/segmented-vod";

const URL_A = "https://cdn.example/clip.mp4";
const allow = async () => true;

function rangeServer(
  bytes: Uint8Array,
  overrides: { etag?: () => string; url?: string } = {},
) {
  return vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const range = new Headers(init?.headers).get("range") ?? "";
    const [, from, to] = /bytes=(\d+)-(\d+)/.exec(range) ?? [];
    const start = Number(from);
    const end = Math.min(Number(to), bytes.length - 1);
    const response = new Response(bytes.slice(start, end + 1), {
      status: 206,
      headers: {
        "content-range": `bytes ${start}-${end}/${bytes.length}`,
        etag: overrides.etag?.() ?? "v1",
      },
    });
    if (overrides.url) {
      Object.defineProperty(response, "url", { value: overrides.url });
    }
    return response;
  });
}
const asFetch = (mock: unknown) => mock as typeof fetch;

describe("authorized range reader", () => {
  const bytes = Uint8Array.from({ length: 600_000 }, (_, i) => i % 251);

  it("reads only requested ranges without credentials or referrer", async () => {
    const server = rangeServer(bytes);
    const reader = await openAuthorizedByteReader(URL_A, {
      authorizeUrl: allow,
      fetchImpl: asFetch(server),
    });
    expect(reader).toMatchObject({ size: 600_000, ranged: true });
    expect(await reader.read(500_000, 500_010)).toEqual(
      bytes.slice(500_000, 500_010),
    );
    expect(server).toHaveBeenCalledTimes(2);
    for (const [, init] of server.mock.calls) {
      expect(init).toMatchObject({
        credentials: "omit",
        referrerPolicy: "no-referrer",
        cache: "no-store",
      });
    }
  });

  it("stops when access is revoked or a redirect leaves authorized hosts", async () => {
    let granted = true;
    const reader = await openAuthorizedByteReader(URL_A, {
      authorizeUrl: async () => granted,
      fetchImpl: asFetch(rangeServer(bytes)),
    });
    granted = false;
    await expect(reader.read(500_000, 500_010)).rejects.toThrow(
      "permissionDenied",
    );

    await expect(
      openAuthorizedByteReader(URL_A, {
        authorizeUrl: async (url) => url === URL_A,
        fetchImpl: asFetch(
          rangeServer(bytes, { url: "https://other.example/clip.mp4" }),
        ),
      }),
    ).rejects.toThrow("permissionDenied");
  });

  it("rejects malformed, mismatched and changed range responses", async () => {
    expect(parseContentRange("bytes 0-9/*")).toBeNull();
    expect(parseContentRange("bytes 5-4/10")).toBeNull();
    const respond = (body: Uint8Array, headers: Record<string, string>) =>
      openAuthorizedByteReader(URL_A, {
        authorizeUrl: allow,
        fetchImpl: asFetch(
          async () =>
            new Response(body.slice().buffer, { status: 206, headers }),
        ),
      });
    await expect(respond(bytes.slice(0, 9), {})).rejects.toThrow(
      "audioUnsupportedStream",
    );
    await expect(
      respond(bytes.slice(0, 9), { "content-range": "bytes 100-108/600" }),
    ).rejects.toThrow("audioUnsupportedStream");
    await expect(
      respond(bytes.slice(0, 5), { "content-range": "bytes 0-8/600" }),
    ).rejects.toThrow("audioUnavailable");

    let version = 1;
    const reader = await openAuthorizedByteReader(URL_A, {
      authorizeUrl: allow,
      fetchImpl: asFetch(rangeServer(bytes, { etag: () => `v${version}` })),
    });
    version = 2;
    await expect(reader.read(500_000, 500_010)).rejects.toThrow(
      "audioUnavailable",
    );
  });

  it("buffers a small file when ranges are ignored and refuses a large one", async () => {
    const reader = await openAuthorizedByteReader(URL_A, {
      authorizeUrl: allow,
      fetchImpl: asFetch(async () => new Response(bytes)),
    });
    expect(reader.ranged).toBe(false);
    expect(await reader.read(599_990, 600_000)).toEqual(bytes.slice(599_990));
    await expect(
      openAuthorizedByteReader(URL_A, {
        authorizeUrl: allow,
        fetchImpl: asFetch(
          async () =>
            new Response(bytes, {
              headers: { "content-length": String(51 * 1024 * 1024) },
            }),
        ),
      }),
    ).rejects.toThrow("audioTooLarge");
    // Truncated body: shorter than the declared length.
    await expect(
      openAuthorizedByteReader(URL_A, {
        authorizeUrl: allow,
        fetchImpl: asFetch(
          async () =>
            new Response(bytes.slice(0, 100), {
              headers: { "content-length": "600000" },
            }),
        ),
      }),
    ).rejects.toThrow("audioUnavailable");
  });

  it("reports HTTP failures and cancellation, and rejects unsafe URLs", async () => {
    const open = (url: string, status: number, signal?: AbortSignal) =>
      openAuthorizedByteReader(url, {
        authorizeUrl: allow,
        ...(signal ? { signal } : {}),
        fetchImpl: asFetch(async (_: RequestInfo | URL, init?: RequestInit) => {
          init?.signal?.throwIfAborted();
          return new Response(null, { status });
        }),
      });
    await expect(open(URL_A, 403)).rejects.toThrow("http403");
    await expect(open("file:///etc/passwd", 200)).rejects.toThrow("invalidUrl");
    await expect(open("https://u:p@cdn.example/a.mp4", 200)).rejects.toThrow(
      "invalidUrl",
    );
    await expect(open(URL_A, 200, AbortSignal.abort())).rejects.toThrow(
      "audioCancelled",
    );
  });
});

describe("demuxed windowed source", () => {
  it("decodes only the requested window and zeroes it on release", async () => {
    const bytes = new Uint8Array(
      readFileSync(resolve("tests/fixtures/stt/en-short.wav")),
    );
    const reader = await openAuthorizedByteReader("https://cdn.example/a.wav", {
      authorizeUrl: allow,
      fetchImpl: asFetch(rangeServer(bytes)),
    });
    const { source, fingerprint } = await createDemuxedWindowedSource(reader, {
      id: "a",
      sourceType: "detected-resource",
      name: "a.wav",
      format: "wav",
      kind: "standalone",
      timelineOffsetMs: 0,
    });
    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
    source.planWindow?.(0, 2_000);
    const window = await source.decodeWindow(0);
    expect(window.isSilence).toBe(false);
    expect(window.samples.length).toBe(
      Math.round((window.durationMs / 1000) * window.sampleRate),
    );
    source.releaseWindow(window);
    expect(window.samples.every((sample) => sample === 0)).toBe(true);
    source.releaseAll();
  });

  it("leaves compressed audio to the full-file decoder before Chrome 106", async () => {
    const bytes = new Uint8Array(
      readFileSync(resolve("tests/fixtures/stt/en-short.mp3")),
    );
    const open = async () =>
      createDemuxedWindowedSource(
        await openAuthorizedByteReader("https://cdn.example/a.mp3", {
          authorizeUrl: allow,
          fetchImpl: asFetch(rangeServer(bytes)),
        }),
        {
          id: "a",
          sourceType: "detected-resource",
          name: "a.mp3",
          format: "mp3",
          kind: "standalone",
          timelineOffsetMs: 0,
        },
      );
    const isConfigSupported = async (config: AudioDecoderConfig) => ({
      supported: true,
      config,
    });
    try {
      // Chrome 102–105: WebCodecs exists but AudioDecoder is no EventTarget.
      vi.stubGlobal(
        "AudioDecoder",
        Object.assign(function legacyDecoder() {}, { isConfigSupported }),
      );
      await expect(open()).rejects.toThrow("audioUnsupportedCodec");

      vi.stubGlobal(
        "AudioDecoder",
        class extends EventTarget {
          static isConfigSupported = isConfigSupported;
        },
      );
      const { source } = await open();
      source.releaseAll();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("media recovered from the page", () => {
  it("accepts an extensionless video source but not an unsafe URL", () => {
    expect(
      describeVideoElementMedia("https://site.example/stream?id=1"),
    ).toMatchObject({ kind: "muxed", format: "unknown", name: "stream" });
    expect(describeVideoElementMedia("blob:https://site.example/x")).toBeNull();
  });

  it("matches a blob player to one stream by length, never by guessing", async () => {
    const media = (seconds: number) =>
      `#EXTM3U\n#EXTINF:${seconds},\ns.ts\n#EXT-X-ENDLIST`;
    const files: Record<string, string> = {
      "https://v.example/master.m3u8":
        "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow.m3u8",
      "https://v.example/low.m3u8": media(300),
      "https://v.example/ad.m3u8": media(30),
      "https://v.example/other.m3u8": media(300),
      "https://v.example/live.m3u8": media(300).replace("#EXT-X-ENDLIST", ""),
      "https://v.example/locked.m3u8": media(300).replace(
        "#EXTINF",
        '#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF',
      ),
      "https://v.example/keyed.m3u8": media(300).replace(
        "#EXTINF",
        '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="k",KEYFORMAT="com.example.drm"\n#EXTINF',
      ),
    };
    const match = (...names: string[]) => matchLength(300_000, ...names);
    const matchLength = (lengthMs: number | null, ...names: string[]) =>
      matchManifestToDuration(
        names.map((name) => ({
          id: name,
          url: `https://v.example/${name}.m3u8`,
          kind: "hls-manifest" as const,
        })),
        lengthMs,
        {
          authorizeUrl: allow,
          fetchImpl: asFetch(
            async (url: string) => new Response(files[url] ?? ""),
          ),
        },
      );
    expect(await match("master", "low", "ad")).toEqual({
      kind: "match",
      id: "master",
    });
    expect(await match("ad")).toEqual({ kind: "none" });
    expect(await match("master", "other")).toEqual({ kind: "none" });
    expect(await match("ad", "locked")).toEqual({
      kind: "unsupported",
      reason: "drm",
    });
    // A broadcast is not read, but it can be listened to.
    expect(await match("ad", "live")).toEqual({ kind: "none" });
    expect(await matchLength(null, "low")).toEqual({ kind: "none" });
    expect(await matchLength(null, "live", "locked")).toEqual({
      kind: "unsupported",
      reason: "drm",
    });
    // Pages can decrypt AES-128 themselves, so any player may be playing it.
    expect(await matchLength(null, "live", "keyed", "locked")).toEqual({
      kind: "unsupported",
      reason: "drm",
    });
    expect(await matchLength(null, "live", "keyed")).toEqual({
      kind: "unsupported",
      reason: "drm",
      besideOpenBroadcast: true,
    });
    // Without an open broadcast, the chosen player can be the encrypted one.
    expect(await matchLength(null, "ad", "keyed")).toEqual({
      kind: "unsupported",
      reason: "drm",
    });
    // An encrypted advert does not hide the readable video.
    expect(await match("low", "locked")).toEqual({ kind: "match", id: "low" });
  });
});
