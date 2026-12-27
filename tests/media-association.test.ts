import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  describeVideoElementMedia,
  detectAudioResource,
  hashMediaUrl,
  isSegmentedMediaRequestUrl,
} from "../lib/audio/detector";
import { addAudioResource, getTabAudioResources } from "../lib/audio/storage";
import { assessTabMediaAvailability } from "../lib/video/media-association";
import {
  isProtectionElsewhere,
  selectPreferredVideoPlayer,
  type VideoPlayer,
} from "../lib/video/players";
import type { AudioEntry, AudioResourceSummary } from "../types/audio";

describe("video-to-audio association and segmented stream handling", () => {
  it("classifies YouTube/GoogleVideo videoplayback and query byte-range chunks as segmented streams", () => {
    const ytAudioUrl =
      "https://rr2---sn-example.googlevideo.com/videoplayback?expire=1700000000&itag=251&mime=audio%2Fwebm&range=0-65535";
    expect(isSegmentedMediaRequestUrl(new URL(ytAudioUrl))).toBe(true);

    const detected = detectAudioResource(ytAudioUrl, "audio/webm", "65536");
    expect(detected).toMatchObject({
      kind: "unsupported-stream",
      unsupportedReason: "segmented_stream",
      format: "webm",
    });

    const queryChunk = detectAudioResource(
      "https://cdn.example.com/stream/audio.mp4?bytestart=0&byteend=65535",
      "audio/mp4",
      "65536",
    );
    expect(queryChunk?.kind).toBe("unsupported-stream");
    expect(queryChunk?.unsupportedReason).toBe("segmented_stream");

    const ytUmp = detectAudioResource(
      "https://rr6---sn-example.googlevideo.com/videoplayback?expire=1700000000",
      "application/vnd.yt-ump",
    );
    expect(ytUmp?.kind).toBe("unsupported-stream");
    expect(ytUmp?.unsupportedReason).toBe("segmented_stream");
  });

  it("deduplicates repeated segmented chunk requests by canonical endpoint and format", async () => {
    const session = new Map<string, unknown>();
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

    const mkChunk = (id: string, range: string): AudioEntry => ({
      id,
      url: `https://rr2.googlevideo.com/videoplayback?itag=251&range=${range}`,
      canonicalPath: "https://rr2.googlevideo.com/videoplayback",
      urlHash: hashMediaUrl(
        `https://rr2.googlevideo.com/videoplayback?itag=251&range=${range}`,
      ),
      name: "videoplayback",
      format: "webm",
      kind: "unsupported-stream",
      unsupportedReason: "segmented_stream",
      contentType: "audio/webm",
      contentLength: 65536,
      timelineOffsetMs: 0,
      detectedAt: Date.now(),
      pageOrigin: "https://www.youtube.com",
    });

    expect(await addAudioResource(7, mkChunk("c1", "0-65535"))).toBe(true);
    expect(await addAudioResource(7, mkChunk("c2", "65536-131071"))).toBe(
      false,
    );
    expect(await getTabAudioResources(7)).toHaveLength(1);
  });

  it("reads a player's own source as a file, whatever its address looks like", async () => {
    const session = new Map<string, unknown>();
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          get: async (key: string | null) =>
            key === null
              ? Object.fromEntries(session)
              : { [key]: session.get(key) },
          set: async (values: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(values)) session.set(k, v);
          },
        },
      },
    });
    const url = "https://media.example.com/videoplayback?id=7&itag=18";
    const entry = (
      candidate: ReturnType<typeof detectAudioResource>,
      id: string,
    ): AudioEntry => {
      if (!candidate) throw new Error("not detected");
      return { ...candidate, id, url, contentType: "", detectedAt: 1 };
    };
    // The request was seen first and, on its own, looks like a part.
    const request = entry(detectAudioResource(url, "video/mp4"), "request");
    expect(request.kind).toBe("unsupported-stream");
    expect(await addAudioResource(8, request)).toBe(true);
    const source = entry(describeVideoElementMedia(url), "source");
    expect(await addAudioResource(8, source)).toBe(true);
    expect(await addAudioResource(8, { ...request, id: "again" })).toBe(false);

    const audioResources = await getTabAudioResources(8);
    expect(audioResources.map(({ id }) => id)).toEqual(["source"]);
    expect(
      assessTabMediaAvailability({
        audioResources,
        selectedPlayer: {
          id: "doc:1",
          duration: 120,
          width: 640,
          height: 360,
          paused: true,
          srcKind: "direct",
          srcHash: hashMediaUrl(url),
        },
      }),
    ).toMatchObject({ kind: "accessible", resource: { id: "source" } });
  });

  describe("assessTabMediaAvailability", () => {
    const directUrl = "https://cdn.example.com/videos/lecture.mp4";
    const directResource: AudioResourceSummary = {
      id: "res-1",
      urlHash: hashMediaUrl(directUrl),
      canonicalPath: directUrl,
      name: "lecture.mp4",
      format: "mp4",
      kind: "muxed",
      contentType: "video/mp4",
      contentLength: 2_000_000,
      timelineOffsetMs: 0,
      detectedAt: 1,
      pageOrigin: "https://cdn.example.com",
    };

    const otherResource: AudioResourceSummary = {
      id: "res-2",
      urlHash: hashMediaUrl("https://cdn.example.com/videos/ad.mp4"),
      canonicalPath: "https://cdn.example.com/videos/ad.mp4",
      name: "ad.mp4",
      format: "mp4",
      kind: "muxed",
      contentType: "video/mp4",
      contentLength: 500_000,
      timelineOffsetMs: 0,
      detectedAt: 2,
      pageOrigin: "https://cdn.example.com",
    };

    beforeEach(() => {
      vi.restoreAllMocks();
    });

    it("matches an exact direct video player even when another audio resource is present", () => {
      const player: VideoPlayer = {
        id: "doc:1",
        duration: 120,
        width: 1280,
        height: 720,
        paused: false,
        visible: true,
        srcKind: "direct",
        srcHash: hashMediaUrl(directUrl),
        srcCanonicalPath: directUrl,
      };
      const result = assessTabMediaAvailability({
        audioResources: [otherResource, directResource],
        selectedPlayer: player,
      });
      expect(result).toEqual({
        kind: "accessible",
        resource: directResource,
        matchConfidence: "exact_player",
      });
    });

    it("never auto-associates audio resources to an MSE blob video player", () => {
      const msePlayer: VideoPlayer = {
        id: "doc:yt",
        duration: 300,
        width: 1280,
        height: 720,
        paused: false,
        visible: true,
        srcKind: "blob",
      };
      const result = assessTabMediaAvailability({
        audioResources: [directResource],
        selectedPlayer: msePlayer,
      });
      expect(result).toEqual({
        kind: "ambiguous",
        candidates: [directResource],
      });
      expect(
        assessTabMediaAvailability({
          audioResources: [],
          selectedPlayer: msePlayer,
        }),
      ).toEqual({ kind: "unresolved" });
      // The file of another player, or a short sound, is no candidate.
      const other: VideoPlayer = {
        ...msePlayer,
        id: "doc:ad",
        srcKind: "direct",
        srcHash: directResource.urlHash as string,
      };
      expect(
        assessTabMediaAvailability({
          audioResources: [
            directResource,
            { ...directResource, id: "ding", urlHash: "x", contentLength: 900 },
          ],
          selectedPlayer: msePlayer,
          players: [msePlayer, other],
        }),
      ).toEqual({ kind: "unresolved" });

      // Neither are the parts of a stream, though each has a file's name.
      expect(
        assessTabMediaAvailability({
          audioResources: [1, 2, 3, 4].map((part) => ({
            ...directResource,
            id: `part-${part}`,
            urlHash: `part-${part}`,
            name: `segment-${part}.mp4`,
          })),
          selectedPlayer: msePlayer,
        }),
      ).toEqual({ kind: "unresolved" });

      const vodManifest: AudioResourceSummary = {
        ...directResource,
        id: "res-vod",
        urlHash: hashMediaUrl("https://cdn.example.com/vod/master.m3u8"),
        canonicalPath: "https://cdn.example.com/vod/master.m3u8",
        name: "master.m3u8",
        format: "m3u8",
        kind: "hls-manifest",
      };
      expect(
        assessTabMediaAvailability({
          audioResources: [vodManifest],
          selectedPlayer: msePlayer,
        }),
      ).toEqual({ kind: "ambiguous", candidates: [vodManifest] });
    });

    it("never treats pathname match with different query parameters or a single unverified resource as exact proof", () => {
      const playerWithQuery: VideoPlayer = {
        id: "doc:q1",
        duration: 120,
        width: 1280,
        height: 720,
        paused: false,
        visible: true,
        srcKind: "direct",
        srcHash: hashMediaUrl(
          "https://cdn.example.com/media/play.mp4?id=videoA",
        ),
        srcCanonicalPath: "https://cdn.example.com/media/play.mp4",
      };
      const differentQueryResource: AudioResourceSummary = {
        ...directResource,
        id: "res-q2",
        urlHash: hashMediaUrl(
          "https://cdn.example.com/media/play.mp4?id=videoB",
        ),
        canonicalPath: "https://cdn.example.com/media/play.mp4",
      };
      expect(
        assessTabMediaAvailability({
          audioResources: [differentQueryResource],
          selectedPlayer: playerWithQuery,
        }).kind,
      ).toBe("ambiguous");

      // Single arbitrary resource without a matched direct player must require explicit selection.
      expect(
        assessTabMediaAvailability({
          audioResources: [directResource],
          selectedPlayer: null,
        }).kind,
      ).toBe("ambiguous");
    });

    it("reports ambiguous when multiple accessible resources exist without a unique player match", () => {
      const result = assessTabMediaAvailability({
        audioResources: [directResource, otherResource],
        selectedPlayer: null,
      });
      expect(result.kind).toBe("ambiguous");
      if (result.kind === "ambiguous") {
        expect(result.candidates).toHaveLength(2);
      }
    });

    it("distinguishes DRM, live, segmented, and no media", () => {
      expect(
        assessTabMediaAvailability({
          audioResources: [],
          selectedPlayer: {
            id: "drm",
            duration: 100,
            width: 640,
            height: 360,
            paused: false,
            drmProtected: true,
          },
        }),
      ).toEqual({ kind: "unsupported_drm" });

      expect(
        assessTabMediaAvailability({
          audioResources: [],
          selectedPlayer: {
            id: "live",
            duration: null,
            width: 640,
            height: 360,
            paused: false,
            isLive: true,
          },
        }),
      ).toEqual({ kind: "live" });

      expect(
        assessTabMediaAvailability({
          audioResources: [
            {
              ...directResource,
              kind: "unsupported-stream",
              unsupportedReason: "segmented_stream",
            },
          ],
          selectedPlayer: null,
        }),
      ).toEqual({ kind: "unsupported_segmented" });

      expect(
        assessTabMediaAvailability({
          audioResources: [],
          selectedPlayer: null,
        }),
      ).toEqual({ kind: "no_media" });
    });
  });

  it("prefers the visible playing video when multiple players exist", () => {
    const hiddenPlaying: VideoPlayer = {
      id: "p1",
      duration: 60,
      width: 640,
      height: 360,
      paused: false,
      visible: false,
      visibleArea: 0,
    };
    const visiblePaused: VideoPlayer = {
      id: "p2",
      duration: 120,
      width: 1280,
      height: 720,
      paused: true,
      visible: true,
      visibleArea: 1280 * 720,
    };
    const visiblePlaying: VideoPlayer = {
      id: "p3",
      duration: 90,
      width: 640,
      height: 360,
      paused: false,
      visible: true,
      visibleArea: 640 * 360,
    };
    expect(
      selectPreferredVideoPlayer([hiddenPlaying, visiblePaused, visiblePlaying])
        ?.id,
    ).toBe("p3");
    expect(selectPreferredVideoPlayer([hiddenPlaying, visiblePaused])?.id).toBe(
      "p2",
    );
  });
});

describe("protection that belongs to another player", () => {
  const playing: VideoPlayer = {
    id: "doc:1",
    duration: 20,
    currentTimeMs: 5_000,
    width: 640,
    height: 360,
    paused: false,
    srcKind: "blob",
  };
  const keyed: VideoPlayer = { ...playing, id: "doc:2", drmProtected: true };

  it.each([
    ["another player holds keys", playing, [playing, keyed], true],
    ["no player holds keys", playing, [playing], false],
    ["the chosen one holds keys", keyed, [playing, keyed], false],
    [
      "both hold keys",
      keyed,
      [{ ...playing, drmProtected: true }, keyed],
      false,
    ],
    ["nothing plays yet", { ...playing, currentTimeMs: 0 }, [keyed], false],
    ["the chosen one is paused", { ...playing, paused: true }, [keyed], false],
    ["it is in another frame", playing, [{ ...keyed, frameId: 3 }], false],
  ])("%s", (_name, selected, players, expected) => {
    expect(isProtectionElsewhere(selected, players)).toBe(expected);
  });
});
