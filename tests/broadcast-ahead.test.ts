import { afterEach, describe, expect, it, vi } from "vitest";
import { followBroadcast } from "../lib/audio/broadcast-ahead";
import {
  type BroadcastPiece,
  readBroadcast,
} from "../lib/audio/broadcast-reader";
import { findSound } from "../lib/audio/sound-match";

const RATE = 16_000;

/** Noise in syllables: like speech, no stretch of it repeats. */
function speech(seconds: number, seed: number): Float32Array {
  let state = seed * 1_000_003;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
  const out = new Float32Array(seconds * RATE);
  let level = 0;
  let smooth = 0;
  for (let i = 0; i < out.length; i += 1) {
    if (i % 1_600 === 0) level = random() * 0.5;
    smooth += 0.3 * (random() * 2 - 1 - smooth);
    out[i] = smooth * level;
  }
  return out;
}

const wait = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("finding the tab's sound in a stream", () => {
  const stream = speech(20, 1);

  it("tells the place, whatever the volume", () => {
    const part = stream.slice(70_003, 70_003 + 3 * RATE).map((x) => x * 0.3);
    const match = findSound(part, stream, RATE);
    expect(match?.score).toBeGreaterThan(0.9);
    expect(Math.abs((match?.at ?? 0) - 70_003)).toBeLessThanOrEqual(4);
  });

  it("does not take other sound or silence for it", () => {
    expect(findSound(speech(3, 2), stream, RATE)).toBeNull();
    expect(findSound(new Float32Array(3 * RATE), stream, RATE)).toBeNull();
  });
});

describe("following the broadcast of a player", () => {
  const sound = speech(40, 3);
  const at = (ms: number, lengthMs: number) =>
    sound.slice((ms / 1000) * RATE, ((ms + lengthMs) / 1000) * RATE);

  function setup(urls: string[]) {
    const pieces = new Map<string, (piece: BroadcastPiece) => void>();
    const signals = new Map<string, AbortSignal>();
    const failures = new Map<string, (error: Error) => void>();
    const given: [number, number][] = [];
    const onEncrypted = vi.fn();
    const sink = {
      accepts: true,
      ended: 0,
      pushAhead(samples: Float32Array, startMs: number) {
        if (!this.accepts) return false;
        given.push([
          Math.round(startMs),
          Math.round(startMs + samples.length / 16),
        ]);
        return true;
      },
      endAhead() {
        this.ended += 1;
      },
    };
    const follower = followBroadcast(async () => urls, sink, {
      signal: new AbortController().signal,
      authorizeUrl: async () => true,
      onEncrypted,
      read: (url, options) => {
        pieces.set(url, options.onPiece);
        signals.set(url, options.signal);
        return new Promise<void>((_, reject) => {
          failures.set(url, reject);
        });
      },
    });
    /** Plays the sound, whose time in the page is `shiftMs` later. */
    const hear = (
      fromMs: number,
      toMs: number,
      shiftMs = 0,
      from: (ms: number, lengthMs: number) => Float32Array = at,
    ) => {
      for (let ms = fromMs; ms < toMs; ms += 100) {
        follower.hear(from(ms, 100), ms + shiftMs);
      }
    };
    return {
      follower,
      pieces,
      signals,
      failures,
      given,
      sink,
      hear,
      onEncrypted,
    };
  }

  const A = "https://live.example/a/list.m3u8";
  const B = "https://live.example/b/list.m3u8";

  it("uses the stream that sounds like the tab, at the player's time", async () => {
    const { pieces, signals, given, hear } = setup([A, B]);
    hear(5_000, 5_100, 1_000);
    await wait();
    // The container's clock has nothing to do with the player's.
    pieces.get(A)?.({ samples: speech(12, 9), startMs: 700_000 });
    pieces.get(B)?.({ samples: at(0, 12_000), startMs: 900_000 });
    hear(5_100, 9_000, 1_000);
    expect(signals.get(A)?.aborted).toBe(true);
    expect(signals.get(B)?.aborted).toBe(false);
    expect(given).toHaveLength(1);
    expect(given[0]?.[1]).toBeGreaterThanOrEqual(12_999);
    expect(given[0]?.[1]).toBeLessThanOrEqual(13_001);

    pieces.get(B)?.({ samples: at(12_000, 2_000), startMs: 912_000 });
    expect(given[1]?.[0]).toBeCloseTo(13_000, -1);
    // Another clock after an advert goes on where the last piece ended.
    pieces.get(B)?.({ samples: at(14_000, 2_000), startMs: 5_000 });
    expect(given[2]?.[0]).toBeCloseTo(15_000, -1);
  });

  it("reports an encrypted stream only while no other one is the player's", async () => {
    const drm = new Error("audioUnsupportedDrm");
    const first = setup([A, B]);
    first.hear(0, 100);
    await wait();
    first.failures.get(B)?.(new Error("timeout"));
    await wait();
    expect(first.onEncrypted).not.toHaveBeenCalled();
    first.failures.get(A)?.(drm);
    await wait();
    expect(first.onEncrypted).toHaveBeenCalledTimes(1);

    const found = setup([A, B]);
    found.hear(0, 100);
    await wait();
    found.pieces.get(B)?.({ samples: at(0, 12_000), startMs: 0 });
    found.hear(100, 4_000);
    found.failures.get(A)?.(drm);
    await wait();
    expect(found.onEncrypted).not.toHaveBeenCalled();
  });

  it("gives nothing when no stream sounds like the tab, and stops reading", async () => {
    const { pieces, signals, given, hear } = setup([A]);
    hear(0, 100);
    await wait();
    pieces.get(A)?.({ samples: speech(12, 9), startMs: 0 });
    hear(100, 30_000);
    expect(given).toEqual([]);
    expect(signals.get(A)?.aborted).toBe(true);
  });

  it("returns to the tab when the sound no longer fits", async () => {
    const { pieces, given, sink, hear } = setup([A]);
    hear(0, 100);
    await wait();
    pieces.get(A)?.({ samples: at(0, 40_000), startMs: 0 });
    hear(100, 5_000);
    expect(given).toHaveLength(1);
    const other = speech(40, 11);
    hear(5_000, 30_000, 0, (ms, length) =>
      other.slice((ms / 1000) * RATE, ((ms + length) / 1000) * RATE),
    );
    expect(sink.ended).toBeGreaterThan(0);
    expect(given).toHaveLength(1);
  });

  it("stops reading when the viewer pauses or the stream fails", async () => {
    const paused = setup([A]);
    paused.hear(0, 100);
    await wait();
    paused.pieces.get(A)?.({ samples: at(0, 8_000), startMs: 0 });
    paused.hear(100, 5_000);
    paused.sink.accepts = false;
    paused.pieces.get(A)?.({ samples: at(8_000, 2_000), startMs: 8_000 });
    expect(paused.signals.get(A)?.aborted).toBe(true);
    expect(paused.sink.ended).toBe(1);

    const failing = setup([A]);
    failing.hear(0, 100);
    await wait();
    failing.pieces.get(A)?.({ samples: at(0, 8_000), startMs: 0 });
    failing.hear(100, 5_000);
    failing.failures.get(A)?.(new Error("mediaFetchFailed"));
    await wait();
    expect(failing.sink.ended).toBe(1);
  });
});

describe("reading a broadcast", () => {
  const URL_ = "https://live.example/list.m3u8";
  afterEach(() => vi.unstubAllGlobals());

  function serve(playlists: string[], segment = new Uint8Array(400).fill(71)) {
    const requested: string[] = [];
    let turn = 0;
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requested.push(url.split("/").at(-1) ?? "");
      const body = url.endsWith(".m3u8")
        ? (playlists[Math.min(turn++, playlists.length - 1)] ?? "")
        : segment;
      const response = new Response(body, { status: 200 });
      Object.defineProperty(response, "url", { value: url });
      return response;
    }) as unknown as typeof fetch;
    return { requested, fetchImpl };
  }
  const playlist = (first: number, count: number, extra = "") =>
    [
      "#EXTM3U",
      "#EXT-X-TARGETDURATION:6",
      `#EXT-X-MEDIA-SEQUENCE:${first}`,
      extra,
      ...Array.from({ length: count }, (_, i) => [
        "#EXTINF:6,",
        `s${first + i}.ts`,
      ]).flat(),
    ].join("\n");
  const run = async (
    playlists: string[],
    segment?: Uint8Array<ArrayBuffer>,
  ) => {
    const { requested, fetchImpl } = serve(playlists, segment);
    const stop = new AbortController();
    let polls = 0;
    const pieces: number[] = [];
    await readBroadcast(URL_, {
      signal: stop.signal,
      fetchImpl,
      authorizeUrl: async () => true,
      decodeSegment: async () => ({
        samples: new Float32Array(10),
        startMs: 0,
      }),
      onPiece: () => pieces.push(1),
      wait: async () => {
        polls += 1;
        if (polls >= playlists.length) stop.abort();
      },
    });
    return requested.filter((name) => name.endsWith(".ts"));
  };

  it("reads what the player may still need, then each new segment once", async () => {
    expect(await run([playlist(100, 8), playlist(102, 8)])).toEqual([
      "s103.ts",
      "s104.ts",
      "s105.ts",
      "s106.ts",
      "s107.ts",
      "s108.ts",
      "s109.ts",
    ]);
  });

  it("refuses encrypted broadcasts before any segment is read", async () => {
    for (const method of ["AES-128", "SAMPLE-AES"]) {
      const { requested, fetchImpl } = serve([
        playlist(1, 3, `#EXT-X-KEY:METHOD=${method},URI="k.bin"`),
      ]);
      await expect(
        readBroadcast(URL_, {
          signal: new AbortController().signal,
          fetchImpl,
          authorizeUrl: async () => true,
          onPiece: () => undefined,
        }),
      ).rejects.toThrow("audioUnsupportedDrm");
      expect(requested).toEqual(["list.m3u8"]);
    }
  });

  it("goes on while segments arrive, though one is missing at every look", async () => {
    const playlists = Array.from({ length: 8 }, (_, i) =>
      playlist(100 + i * 2, 2),
    );
    const { fetchImpl } = serve(playlists);
    const stop = new AbortController();
    let polls = 0;
    let pieces = 0;
    await readBroadcast(URL_, {
      signal: stop.signal,
      authorizeUrl: async () => true,
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) =>
        /s\d*[13579]\.ts$/.test(String(input))
          ? new Response("", { status: 404 })
          : fetchImpl(input, init)) as typeof fetch,
      decodeSegment: async () => ({
        samples: new Float32Array(10),
        startMs: 0,
      }),
      onPiece: () => {
        pieces += 1;
      },
      wait: async () => {
        polls += 1;
        if (polls >= playlists.length) stop.abort();
      },
    });
    expect(pieces).toBe(playlists.length);
  });

  it("leaves recordings to the reader for files", async () => {
    expect(await run([`${playlist(0, 3)}\n#EXT-X-ENDLIST`])).toEqual([]);
  });
});
