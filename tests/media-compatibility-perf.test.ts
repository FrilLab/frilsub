import { describe, expect, it, vi } from "vitest";
import { TranslatorSessionPool } from "../lib/ai/session-pool";
import {
  buildContextBatchPrompt,
  parseContextBatchOutput,
  translateSubtitleTrack,
} from "../lib/ai/translation-job";
import type { ChromeAIGlobalScope } from "../lib/ai/types";
import {
  createSegmentedVodWindowedSource,
  loadSegmentedVodWindowedSource,
  parseDashManifest,
  parseHlsManifest,
} from "../lib/audio/segmented-vod";
import {
  createSyntheticToneFixture,
  decodePcm16WavToMono,
} from "../lib/stt-poc/audio";
import { createDerivedTimedTrack } from "../lib/subtitles/serializer";
import { resolveTabMediaCapability } from "../lib/video/media-capability";
import type { AudioResourceSummary } from "../types/audio";

describe("shared media capability resolution layer", () => {
  it("prioritizes existing subtitles over audio STT and resolves VOD HLS/DASH and iframe players", () => {
    const hlsResource: AudioResourceSummary = {
      id: "hls-1",
      name: "master.m3u8",
      format: "m3u8",
      kind: "hls-manifest",
      contentType: "application/vnd.apple.mpegurl",
      contentLength: null,
      timelineOffsetMs: 0,
      detectedAt: 100,
    };
    const msePlayer = {
      id: "doc:1",
      duration: 120,
      width: 640,
      height: 360,
      paused: false,
      srcKind: "blob" as const,
      frameId: 2,
      frameOrigin: "https://player.example.com",
    };

    // Existing subtitles ALWAYS take priority over STT.
    const withSubtitles = resolveTabMediaCapability({
      origin: "https://watch.example.com",
      subtitles: [
        {
          id: "sub-1",
          url: "https://watch.example.com/en.vtt",
          name: "English",
          format: "vtt",
          contentType: "text/vtt",
          detectedAt: 100,
          pageOrigin: "https://watch.example.com",
        },
      ],
      audioResources: [hlsResource],
      players: [msePlayer],
      selectedPlayer: msePlayer,
    });
    expect(withSubtitles.primaryStrategy).toBe("existing_subtitles");
    expect(withSubtitles.prioritizeSubtitles).toBe(true);
    expect(withSubtitles.hasAuthorizedIframePlayer).toBe(true);

    // An MSE blob player has no proof linking it to the manifest, so require an explicit choice.
    const vodHls = resolveTabMediaCapability({
      origin: "https://watch.example.com",
      subtitles: [],
      audioResources: [hlsResource],
      players: [msePlayer],
      selectedPlayer: msePlayer,
    });
    expect(vodHls.primaryStrategy).toBe("ambiguous_audio");
    expect(vodHls.mediaAvailability.kind).toBe("ambiguous");

    // Fallback adapter is only called when standard discovery yields nothing.
    const adapterSpy = vi.fn(() => ({
      additionalSubtitles: [
        {
          id: "adapter-sub",
          url: "https://custom.example.com/cap.vtt",
          name: "Adapter Caption",
          format: "vtt" as const,
          contentType: "text/vtt",
          detectedAt: 100,
          pageOrigin: "https://custom.example.com",
        },
      ],
    }));
    const withFallback = resolveTabMediaCapability({
      origin: "https://custom.example.com",
      subtitles: [],
      audioResources: [],
      players: [],
      adapters: [
        {
          id: "custom-fallback",
          matchesOrigin: (o) => o === "https://custom.example.com",
          discoverFallback: adapterSpy,
        },
      ],
    });
    expect(adapterSpy).toHaveBeenCalledTimes(1);
    expect(withFallback.primaryStrategy).toBe("existing_subtitles");
  });
});

describe("unencrypted on-demand HLS and DASH audio pipeline", () => {
  it("parses HLS master & VOD media playlists, rejects DRM/live, and decodes only requested windows", async () => {
    const master = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",DEFAULT=YES,URI="audio/en.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=1200000,AUDIO="aud"
video/720p.m3u8`;
    const masterRes = parseHlsManifest(
      master,
      "https://vod.example/master.m3u8",
    );
    expect(masterRes).toEqual({
      ok: true,
      kind: "master",
      variantUrl: "https://vod.example/audio/en.m3u8",
    });

    // Reject encrypted HLS.
    const encrypted = `#EXTM3U
#EXT-X-KEY:METHOD=AES-128,URI="https://vod.example/key"
#EXTINF:6.0,
seg0.aac
#EXT-X-ENDLIST`;
    const encRes = parseHlsManifest(encrypted, "https://vod.example/enc.m3u8");
    expect(encRes.ok).toBe(false);
    if (!encRes.ok) expect(encRes.errorKey).toBe("audioUnsupportedDrm");

    // Reject live HLS (missing #EXT-X-ENDLIST).
    const live = `#EXTM3U
#EXTINF:6.0,
seg0.aac`;
    const liveRes = parseHlsManifest(live, "https://vod.example/live.m3u8");
    expect(liveRes.ok).toBe(false);
    if (!liveRes.ok) expect(liveRes.errorKey).toBe("audioUnsupportedLive");

    // Valid unencrypted VOD HLS playlist -> windowed source fetches ONLY active window's segments!
    const vod = `#EXTM3U
#EXTINF:10.0,
seg0.wav
#EXTINF:10.0,
seg1.wav
#EXTINF:10.0,
seg2.wav
#EXTINF:10.0,
seg3.wav
#EXT-X-ENDLIST`;
    const vodRes = parseHlsManifest(vod, "https://vod.example/vod.m3u8");
    expect(vodRes.ok && vodRes.kind === "media").toBe(true);
    if (!vodRes.ok || vodRes.kind !== "media") return;
    expect(vodRes.plan.totalDurationMs).toBe(40_000);

    const tone = createSyntheticToneFixture({
      durationSec: 1,
      segments: [{ startSec: 0.1, endSec: 0.9 }],
    });
    const fetchedUrls: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      fetchedUrls.push(String(input));
      return new Response(tone.wavBuffer.slice(0), {
        status: 200,
        headers: { "content-type": "audio/wav" },
      });
    }) as unknown as typeof fetch;

    const source = createSegmentedVodWindowedSource(
      vodRes.plan,
      {
        id: "vod-hls-1",
        name: "vod.m3u8",
        format: "m3u8",
        kind: "hls-manifest",
      },
      {
        decodeSegment: async (bytes) =>
          decodePcm16WavToMono(bytes.buffer).samples,
        fetchImpl: mockFetch,
        authorizeUrl: async () => true,
      },
    );
    // Only 20-40 s is wanted, so seg0 and seg1 must not be fetched.
    const planned = source.planWindow?.(20_000, 40_000);
    const w1 = await source.decodeWindow(planned?.index ?? -1);
    expect(fetchedUrls).toEqual([
      "https://vod.example/seg2.wav",
      "https://vod.example/seg3.wav",
    ]);
    expect(w1.samples.length).toBeGreaterThan(0);
    // A window at the same place needs no second download.
    const again = source.planWindow?.(30_000, 40_000);
    await source.decodeWindow(again?.index ?? -1);
    expect(fetchedUrls).toHaveLength(2);
    source.releaseWindow(w1);
    expect(w1.samples.every((s) => s === 0)).toBe(true);
    source.releaseAll();
  });

  it("checks host authorization before fetching every manifest-derived URL", async () => {
    const manifestUrl = "https://media.example/master.m3u8";
    const variantUrl = "https://cdn.example/audio/index.m3u8";
    const masterText = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=64000
${variantUrl}`;
    const fetchImpl = vi.fn(
      async () =>
        new Response(masterText, {
          status: 200,
          headers: { "content-type": "application/vnd.apple.mpegurl" },
        }),
    ) as unknown as typeof fetch;

    await expect(
      loadSegmentedVodWindowedSource(
        manifestUrl,
        "hls-manifest",
        {
          id: "auth-vod",
          name: "master.m3u8",
          format: "m3u8",
        },
        {
          fetchImpl,
          authorizeUrl: async (url) => url === manifestUrl,
        },
      ),
    ).rejects.toThrow("permissionDenied");
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const mediaPlaylist = parseHlsManifest(
      `#EXTM3U
#EXT-X-MAP:URI="https://cdn.example/init.mp4"
#EXTINF:4.0,
https://media.example/segment.m4s
#EXT-X-ENDLIST`,
      "https://media.example/media.m3u8",
    );
    if (!mediaPlaylist.ok || mediaPlaylist.kind !== "media") {
      throw new Error("expected HLS media plan");
    }
    const derivedFetch = vi.fn() as unknown as typeof fetch;
    const initSource = createSegmentedVodWindowedSource(
      mediaPlaylist.plan,
      {
        id: "auth-init",
        name: "media.m3u8",
        format: "m3u8",
        kind: "hls-manifest",
      },
      {
        fetchImpl: derivedFetch,
        authorizeUrl: async (url) => url.startsWith("https://media.example/"),
      },
    );
    initSource.planWindow?.(0, 4_000);
    await expect(initSource.decodeWindow(0)).rejects.toThrow(
      "permissionDenied",
    );
    expect(derivedFetch).not.toHaveBeenCalled();

    const segmentPlaylist = parseHlsManifest(
      `#EXTM3U
#EXTINF:4.0,
https://cdn.example/segment.wav
#EXT-X-ENDLIST`,
      "https://media.example/media.m3u8",
    );
    if (!segmentPlaylist.ok || segmentPlaylist.kind !== "media") {
      throw new Error("expected HLS media plan");
    }
    const segmentSource = createSegmentedVodWindowedSource(
      segmentPlaylist.plan,
      {
        id: "auth-segment",
        name: "media.m3u8",
        format: "m3u8",
        kind: "hls-manifest",
      },
      {
        fetchImpl: derivedFetch,
        authorizeUrl: async (url) => url.startsWith("https://media.example/"),
      },
    );
    segmentSource.planWindow?.(0, 4_000);
    await expect(segmentSource.decodeWindow(0)).rejects.toThrow(
      "permissionDenied",
    );
    expect(derivedFetch).not.toHaveBeenCalled();
  });

  it("tells recordings apart when only the segment query names them", async () => {
    const open = async (
      video: string,
      token: string,
      { ranges = true, fail = false } = {},
    ) => {
      const playlist = `#EXTM3U
#EXTINF:6.0,
/segment?video=${video}&part=1&sig=${token}
#EXTINF:6.0,
/segment?video=${video}&part=2&sig=${token}
#EXT-X-ENDLIST`;
      const fetchImpl = (async (url: string, init?: RequestInit) => {
        if (url.includes(".m3u8")) return new Response(playlist);
        if (fail) return new Response(null, { status: 503 });
        const query = new URL(url).searchParams;
        const body = new TextEncoder().encode(
          `${query.get("video")}:${query.get("part")}:`.repeat(40_000),
        );
        const range = /bytes=(\d+)-(\d+)/.exec(
          new Headers(init?.headers).get("range") ?? "",
        );
        return ranges && range
          ? new Response(body.slice(Number(range[1]), Number(range[2]) + 1), {
              status: 206,
            })
          : new Response(body);
      }) as typeof fetch;
      const { fingerprint } = await loadSegmentedVodWindowedSource(
        "https://vod.example/index.m3u8",
        "hls-manifest",
        { id: "vod", name: "index.m3u8", format: "m3u8" },
        { fetchImpl, authorizeUrl: async () => true },
      );
      return fingerprint;
    };

    const first = await open("A", "one");
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(await open("B", "one")).not.toBe(first);
    // A renewed signature, or a server ignoring Range, is the same recording.
    expect(await open("A", "two")).toBe(first);
    expect(await open("A", "one", { ranges: false })).toBe(first);
    // Segments that cannot be sampled must never look like another recording.
    expect(await open("A", "one", { fail: true })).not.toBe(
      await open("B", "one", { fail: true }),
    );
  });

  it("parses static unencrypted DASH MPD and rejects DRM or dynamic live manifests", () => {
    const drmMpd = `<MPD type="static" mediaPresentationDuration="PT30S"><Period><AdaptationSet mimeType="audio/mp4"><ContentProtection schemeIdUri="urn:uuid:edef8ba9"/></AdaptationSet></Period></MPD>`;
    const drmRes = parseDashManifest(drmMpd, "https://dash.example/drm.mpd");
    expect(drmRes.ok).toBe(false);
    if (!drmRes.ok) expect(drmRes.errorKey).toBe("audioUnsupportedDrm");

    const liveMpd = `<MPD type="dynamic"><Period><AdaptationSet mimeType="audio/mp4"/></Period></MPD>`;
    const liveRes = parseDashManifest(liveMpd, "https://dash.example/live.mpd");
    expect(liveRes.ok).toBe(false);
    if (!liveRes.ok) expect(liveRes.errorKey).toBe("audioUnsupportedLive");

    const staticMpd = `<MPD type="static" mediaPresentationDuration="PT12S">
  <Period>
    <AdaptationSet mimeType="audio/mp4">
      <Representation id="aud64" bandwidth="64000">
        <SegmentTemplate timescale="1000" initialization="init-$RepresentationID$.mp4" media="chunk-$RepresentationID$-$Number$.m4s" startNumber="1">
          <SegmentTimeline>
            <S t="0" d="4000" r="2"/>
          </SegmentTimeline>
        </SegmentTemplate>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;
    const okRes = parseDashManifest(staticMpd, "https://dash.example/vod.mpd");
    expect(okRes.ok && okRes.kind === "media").toBe(true);
    if (!okRes.ok || okRes.kind !== "media") return;
    expect(okRes.plan.initSegmentUrl).toBe(
      "https://dash.example/init-aud64.mp4",
    );
    expect(okRes.plan.segments).toHaveLength(3);
    expect(okRes.plan.segments[2]?.url).toBe(
      "https://dash.example/chunk-aud64-3.m4s",
    );
    expect(okRes.plan.totalDurationMs).toBe(12_000);

    const representationBaseMpd = `<MPD type="static" mediaPresentationDuration="PT4S">
  <Period>
    <AdaptationSet mimeType="audio/mp4">
      <Representation id="audio">
        <BaseURL>audio/</BaseURL>
        <SegmentTemplate initialization="init.mp4" media="chunk-$Number$.m4s" duration="4000" timescale="1000"/>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;
    const baseRes = parseDashManifest(
      representationBaseMpd,
      "https://dash.example/vod/manifest.mpd",
    );
    expect(baseRes.ok && baseRes.kind === "media").toBe(true);
    if (!baseRes.ok || baseRes.kind !== "media") return;
    expect(baseRes.plan.initSegmentUrl).toBe(
      "https://dash.example/vod/audio/init.mp4",
    );
    expect(baseRes.plan.segments[0]?.url).toBe(
      "https://dash.example/vod/audio/chunk-1.m4s",
    );
  });

  it("expands negative DASH timeline repeats to a known boundary or rejects them", () => {
    const boundedRepeat = `<MPD type="static" mediaPresentationDuration="PT12S">
  <Period>
    <AdaptationSet mimeType="audio/mp4">
      <Representation id="audio">
        <SegmentTemplate timescale="1" initialization="init.mp4" media="chunk-$Time$.m4s">
          <SegmentTimeline><S t="0" d="4" r="-1"/></SegmentTimeline>
        </SegmentTemplate>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;
    const repeatRes = parseDashManifest(
      boundedRepeat,
      "https://dash.example/vod/manifest.mpd",
    );
    expect(repeatRes.ok && repeatRes.kind === "media").toBe(true);
    if (!repeatRes.ok || repeatRes.kind !== "media") return;
    expect(repeatRes.plan.segments).toHaveLength(3);
    expect(repeatRes.plan.totalDurationMs).toBe(12_000);

    const nextStartRepeat = `<MPD type="static">
  <Period>
    <AdaptationSet mimeType="audio/mp4">
      <Representation id="audio">
        <SegmentTemplate timescale="1" media="chunk-$Time$.m4s">
          <SegmentTimeline>
            <S t="0" d="4" r="-1"/>
            <S t="12" d="4"/>
          </SegmentTimeline>
        </SegmentTemplate>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;
    const nextStartRes = parseDashManifest(
      nextStartRepeat,
      "https://dash.example/vod/manifest.mpd",
    );
    expect(nextStartRes.ok && nextStartRes.kind === "media").toBe(true);
    if (!nextStartRes.ok || nextStartRes.kind !== "media") return;
    expect(nextStartRes.plan.segments).toHaveLength(4);
    expect(nextStartRes.plan.totalDurationMs).toBe(16_000);

    const unboundedRepeat = `<MPD type="static">
  <Period>
    <AdaptationSet mimeType="audio/mp4">
      <Representation id="audio">
        <SegmentTemplate timescale="1" media="chunk-$Time$.m4s">
          <SegmentTimeline><S t="0" d="4" r="-1"/></SegmentTimeline>
        </SegmentTemplate>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;
    expect(
      parseDashManifest(
        unboundedRepeat,
        "https://dash.example/vod/manifest.mpd",
      ),
    ).toMatchObject({ ok: false, errorKey: "audioUnsupportedStream" });
  });
});

describe("model reuse and context-aware batched translation", () => {
  it("reuses pooled Chrome Translator sessions across jobs and batches contiguous cues with strict 1:1 alignment", async () => {
    const built = createDerivedTimedTrack({
      id: "ctx-1",
      origin: "generated",
      language: "en",
      cues: [
        { id: "c0", startMs: 0, endMs: 1500, text: "Hello there." },
        { id: "c1", startMs: 1500, endMs: 3000, text: "How are you?" },
        { id: "c2", startMs: 3000, endMs: 4500, text: "Nice to meet you." },
      ],
    });
    if (!built.ok) throw new Error(built.error);

    let createCalls = 0;
    let translateCalls = 0;
    const scope: ChromeAIGlobalScope = {
      Translator: {
        availability: async () => "available",
        create: async () => {
          createCalls += 1;
          return {
            translate: async (text: string) => {
              translateCalls += 1;
              return text
                .split("\n")
                .map((line) =>
                  line.replace(/^(\[\[F\d+\]\] )(.*)$/, "$1[KO] $2"),
                )
                .join("\n");
            },
            destroy: () => undefined,
          };
        },
      },
    };

    const pool = new TranslatorSessionPool({ maxEntries: 2 });

    // Run 1: all 3 cues translate in ONE context-aware batch call!
    const r1 = await translateSubtitleTrack(
      built.track,
      { sourceLanguage: "en", targetLanguage: "ko" },
      {
        signal: new AbortController().signal,
        scope,
        sessionPool: pool,
        contextAwareBatching: true,
      },
    );
    expect(createCalls).toBe(1);
    expect(translateCalls).toBe(1);
    expect(
      r1.track.timing === "timed" ? r1.track.cues.map((c) => c.text) : [],
    ).toEqual([
      "[KO] Hello there.",
      "[KO] How are you?",
      "[KO] Nice to meet you.",
    ]);
    // Exact timestamps preserved 1:1.
    expect(r1.track.timing === "timed" ? r1.track.cues[1]?.startMs : -1).toBe(
      1500,
    );

    // Run 2 on the same pair reuses the pooled model (createCalls stays 1!).
    await translateSubtitleTrack(
      built.track,
      { sourceLanguage: "en", targetLanguage: "ko" },
      {
        signal: new AbortController().signal,
        scope,
        sessionPool: pool,
        contextAwareBatching: true,
      },
    );
    expect(createCalls).toBe(1);
    expect(pool.stats.hits).toBe(1);
    pool.clear();
  });

  it("falls back safely to per-cue translation if batch markers are malformed", async () => {
    expect(buildContextBatchPrompt(["A", "B"])).toBe("[[F0]] A\n[[F1]] B");
    expect(parseContextBatchOutput("[[F0]] A\n[[F1]] B", 2)).toEqual([
      "A",
      "B",
    ]);
    // Missing or reordered markers strictly return null.
    expect(parseContextBatchOutput("[[F1]] B\n[[F0]] A", 2)).toBeNull();
    expect(parseContextBatchOutput("[[F0]] Only one", 2)).toBeNull();

    const built = createDerivedTimedTrack({
      id: "ctx-fallback",
      origin: "generated",
      language: "en",
      cues: [
        { id: "c0", startMs: 0, endMs: 1000, text: "First" },
        { id: "c1", startMs: 1000, endMs: 2000, text: "Second" },
      ],
    });
    if (!built.ok) throw new Error(built.error);

    const scope: ChromeAIGlobalScope = {
      Translator: {
        availability: async () => "available",
        create: async () => ({
          translate: async (text: string) => {
            // Strip markers on batch input to force fallback
            if (text.includes("[[F0]]")) return "merged output without markers";
            return `[KO] ${text}`;
          },
          destroy: () => undefined,
        }),
      },
    };

    const res = await translateSubtitleTrack(
      built.track,
      { sourceLanguage: "en", targetLanguage: "ko" },
      {
        signal: new AbortController().signal,
        scope,
        contextAwareBatching: true,
      },
    );
    expect(res.failedIds).toEqual([]);
    expect(
      res.track.timing === "timed" ? res.track.cues.map((c) => c.text) : [],
    ).toEqual(["[KO] First", "[KO] Second"]);
  });
});
