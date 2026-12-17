import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { detectAudioResource, isReplayableAudio } from "../lib/audio/detector";
import {
  extractAudioFromBuffer,
  extractAudioFromFile,
  MAX_AUDIO_INPUT_BYTES,
  releaseExtractedAudio,
} from "../lib/audio/extractor";
import { fetchAudioResource } from "../lib/audio/fetcher";
import {
  addAudioResource,
  clearTabAudioResources,
  findAudioResource,
  getTabAudioResources,
  sanitizeAudioEntry,
} from "../lib/audio/storage";
import { isExtensionMessage } from "../lib/messaging";
import {
  type AudioBufferLike,
  type BrowserDecodeAdapter,
  createSyntheticToneFixture,
  decodePcm16WavToMono,
} from "../lib/stt-poc/audio";
import type { AudioEntry } from "../types/audio";

function makeDeterministicWavAdapter(): BrowserDecodeAdapter {
  return {
    async decodeAudioData(buffer: ArrayBuffer): Promise<AudioBufferLike> {
      const decoded = decodePcm16WavToMono(buffer);
      return {
        sampleRate: decoded.sampleRate,
        length: decoded.samples.length,
        duration: decoded.samples.length / decoded.sampleRate,
        numberOfChannels: decoded.channels,
        getChannelData: () => decoded.samples,
      };
    },
    async resampleToMono(
      decoded: AudioBufferLike,
      targetSampleRate: number,
    ): Promise<Float32Array> {
      const src = decoded.getChannelData(0);
      if (decoded.sampleRate === targetSampleRate) {
        return new Float32Array(src);
      }
      const ratio = decoded.sampleRate / targetSampleRate;
      const outLen = Math.max(1, Math.round(src.length / ratio));
      const out = new Float32Array(outLen);
      for (let i = 0; i < outLen; i += 1) {
        out[i] = src[Math.min(src.length - 1, Math.round(i * ratio))] ?? 0;
      }
      return out;
    },
  };
}

describe("audio resource discovery (#71)", () => {
  it("distinguishes standalone audio, muxed media, and unsupported streams", () => {
    const mp3 = detectAudioResource(
      "https://cdn.example.com/media/lecture.mp3#t=12.5",
      "audio/mpeg",
      "1048576",
    );
    expect(mp3).toMatchObject({
      format: "mp3",
      kind: "standalone",
      name: "lecture.mp3",
      contentLength: 1_048_576,
      timelineOffsetMs: 12_500,
    });
    expect(mp3?.unsupportedReason).toBeUndefined();

    const muxed = detectAudioResource(
      "https://cdn.example.com/video/talk.mp4#t=00:01:30",
      "video/mp4",
      "65536",
      "bytes 0-65535/4194304",
    );
    expect(muxed).toMatchObject({
      format: "mp4",
      kind: "muxed",
      contentLength: 4_194_304,
      timelineOffsetMs: 90_000,
    });

    const hls = detectAudioResource(
      "https://cdn.example.com/vod/master.m3u8",
      "application/vnd.apple.mpegurl",
    );
    expect(hls).toMatchObject({
      format: "m3u8",
      kind: "hls-manifest",
    });
    expect(hls?.unsupportedReason).toBeUndefined();

    const dash = detectAudioResource(
      "https://cdn.example.com/vod/manifest.mpd",
      "application/dash+xml",
    );
    expect(dash?.kind).toBe("dash-manifest");

    const rawSegment = detectAudioResource(
      "https://cdn.example.com/vod/seg01.m4s",
      "audio/iso.segment",
    );
    expect(rawSegment).toMatchObject({
      kind: "unsupported-stream",
      unsupportedReason: "segmented_stream",
    });

    const ytUmp = detectAudioResource(
      "https://rr1---sn.googlevideo.com/videoplayback?expire=1770000000&id=abc&ump=1",
      "application/vnd.yt-ump",
    );
    expect(ytUmp).toMatchObject({
      kind: "unsupported-stream",
      unsupportedReason: "segmented_stream",
    });

    const oversized = detectAudioResource(
      "https://cdn.example.com/vod/huge.mp4",
      "video/mp4",
      String(MAX_AUDIO_INPUT_BYTES + 1),
    );
    expect(oversized?.unsupportedReason).toBe("oversized");
  });

  it("ignores subtitles, images, non-http URLs, and credentialed URLs", () => {
    expect(
      detectAudioResource("https://cdn.example.com/sub.vtt", "text/vtt"),
    ).toBeNull();
    expect(
      detectAudioResource("https://cdn.example.com/poster.jpg", "image/jpeg"),
    ).toBeNull();
    expect(
      detectAudioResource("blob:https://example.com/123", "audio/mpeg"),
    ).toBeNull();
    expect(
      detectAudioResource("https://user:pass@example.com/a.mp3", "audio/mpeg"),
    ).toBeNull();
    expect(isReplayableAudio("GET", 206, "media")).toBe(true);
    expect(isReplayableAudio("POST", 200, "media")).toBe(false);
    expect(isReplayableAudio("GET", 403, "media")).toBe(false);
  });

  it("validates AUTHORIZE_AUDIO_FETCH messages strictly", () => {
    expect(
      isExtensionMessage({
        type: "AUTHORIZE_AUDIO_FETCH",
        tabId: 1,
        id: "audio-1",
      }),
    ).toBe(true);
    expect(
      isExtensionMessage({
        type: "AUTHORIZE_AUDIO_FETCH",
        tabId: -1,
        id: "audio-1",
      }),
    ).toBe(false);
    expect(
      isExtensionMessage({
        type: "AUTHORIZE_AUDIO_FETCH",
        tabId: 1,
        id: "",
      }),
    ).toBe(false);
  });
});

describe("audio tab storage isolation (#71)", () => {
  const session = new Map<string, unknown>();
  const sampleEntry = (id: string, url: string): AudioEntry => ({
    id,
    url,
    name: `${id}.mp3`,
    format: "mp3",
    kind: "standalone",
    contentType: "audio/mpeg",
    contentLength: 1024,
    timelineOffsetMs: 0,
    detectedAt: 1,
    pageOrigin: "https://video.example",
  });

  beforeEach(() => {
    session.clear();
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          get: vi.fn(async (key: string | null) =>
            key === null
              ? Object.fromEntries(session)
              : session.has(key)
                ? { [key]: session.get(key) }
                : {},
          ),
          set: vi.fn(async (values: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(values)) session.set(k, v);
          }),
          remove: vi.fn(async (key: string) => {
            session.delete(key);
          }),
        },
      },
    });
  });

  it("keeps audio resources isolated per tab, deduplicated, and sanitized without signed URLs", async () => {
    expect(
      await addAudioResource(
        1,
        sampleEntry("a1", "https://cdn.example/track.mp3?token=secret"),
      ),
    ).toBe(true);
    expect(
      await addAudioResource(
        1,
        sampleEntry("a2", "https://cdn.example/track.mp3?token=secret"),
      ),
    ).toBe(false);
    expect(
      await addAudioResource(
        2,
        sampleEntry("b1", "https://cdn.example/track.mp3?token=secret"),
      ),
    ).toBe(true);

    const found = await findAudioResource(1, "a1");
    expect(found?.id).toBe("a1");
    if (found) {
      const sanitized = sanitizeAudioEntry(found);
      expect("url" in sanitized).toBe(false);
      expect(sanitized.name).toBe("a1.mp3");
    }

    await clearTabAudioResources(1);
    expect(await getTabAudioResources(1)).toEqual([]);
    expect((await getTabAudioResources(2)).map((e) => e.id)).toEqual(["b1"]);
  });
});

describe("authorized audio fetcher and offline extractor (#71)", () => {
  it("fetches only authorized bounded audio and rejects unauthorized/oversized/stream responses", async () => {
    const fixture = createSyntheticToneFixture({
      durationSec: 2,
      segments: [{ startSec: 0.3, endSec: 1.4 }],
    });
    const wavBytes = new Uint8Array(fixture.wavBuffer);

    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        expect(init?.credentials).toBe("omit");
        expect(init?.referrerPolicy).toBe("no-referrer");
        expect(init?.redirect).toBe("error");
        return new Response(wavBytes, {
          status: 200,
          headers: {
            "content-type": "audio/wav",
            "content-length": String(wavBytes.byteLength),
          },
        });
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    const fetched = await fetchAudioResource("https://cdn.example/clip.wav");
    expect(fetched.byteLength).toBe(wavBytes.byteLength);

    // Oversized cap rejection
    await expect(
      fetchAudioResource("https://cdn.example/clip.wav", undefined, 16),
    ).rejects.toThrow("audioTooLarge");

    // 403 auth failure
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 403 })),
    );
    await expect(
      fetchAudioResource("https://cdn.example/clip.wav"),
    ).rejects.toThrow("http403");

    // Unsupported HLS stream
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("#EXTM3U", {
            status: 200,
            headers: { "content-type": "application/vnd.apple.mpegurl" },
          }),
      ),
    );
    await expect(
      fetchAudioResource("https://cdn.example/master.m3u8"),
    ).rejects.toThrow("audioUnsupportedStream");

    // Cancellation
    const controller = new AbortController();
    controller.abort();
    await expect(
      fetchAudioResource("https://cdn.example/clip.wav", controller.signal),
    ).rejects.toThrow("audioCancelled");
  });

  it("decodes authorized WAV fixtures offline, preserves media-time offsets, supports local import, and zeroes buffers on release", async () => {
    const wavPath = resolve(process.cwd(), "tests/fixtures/stt/en-short.wav");
    const raw = readFileSync(wavPath);
    const arrayBuffer = raw.buffer.slice(
      raw.byteOffset,
      raw.byteOffset + raw.byteLength,
    );

    const adapter = makeDeterministicWavAdapter();
    const extracted = await extractAudioFromBuffer(
      arrayBuffer,
      {
        id: "audio-res-1",
        sourceType: "detected-resource",
        name: "en-short.wav",
        format: "wav",
        kind: "standalone",
        pageOrigin: "https://video.example",
        timelineOffsetMs: 10_000,
      },
      { adapter },
    );

    expect(extracted.sampleRate).toBe(16_000);
    expect(extracted.durationMs).toBeGreaterThan(5_000);
    expect(extracted.timelineOffsetMs).toBe(10_000);
    expect(extracted.speechIntervalCount).toBeGreaterThan(0);
    expect(extracted.silenceIntervalCount).toBeGreaterThan(0);
    expect(extracted.intervals[0]?.startMs).toBe(10_000);

    // Local file import works without network
    const local = await extractAudioFromFile(
      {
        name: "imported-lecture.wav",
        type: "audio/wav",
        size: arrayBuffer.byteLength,
        arrayBuffer: async () => arrayBuffer,
      },
      { adapter },
    );
    expect(local.sourceType).toBe("local-file");
    expect(local.timelineOffsetMs).toBe(0);
    expect(local.speechIntervalCount).toBeGreaterThan(0);

    // Release zeroes PCM buffer
    releaseExtractedAudio(local);
    expect(local.samples.every((sample) => sample === 0)).toBe(true);

    // Unsupported codec failure
    const failingAdapter: BrowserDecodeAdapter = {
      decodeAudioData: async () => {
        throw new DOMException("Unable to decode audio data", "EncodingError");
      },
      resampleToMono: async () => new Float32Array(0),
    };
    await expect(
      extractAudioFromBuffer(
        new ArrayBuffer(64),
        {
          id: "bad-codec",
          sourceType: "local-file",
          name: "broken.aac",
          format: "aac",
          kind: "local-file",
        },
        { adapter: failingAdapter },
      ),
    ).rejects.toThrow("audioUnsupportedCodec");
  });

  it("rejects incomplete HTTP 206 responses and truncated audio bodies before decoding", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(new Uint8Array(128), {
          status: 206,
          headers: { "content-type": "audio/mpeg" },
        }),
      ),
    );
    await expect(
      fetchAudioResource("https://cdn.example.com/media/partial.mp3"),
    ).rejects.toThrow("audioUnsupportedStream");

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(new Uint8Array(64), {
          status: 200,
          headers: {
            "content-type": "audio/mpeg",
            "content-length": "512",
          },
        }),
      ),
    );
    await expect(
      fetchAudioResource("https://cdn.example.com/media/truncated.mp3"),
    ).rejects.toThrow("audioUnsupportedStream");
    vi.unstubAllGlobals();
  });
});
