import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { detectAudioResource, hashMediaUrl } from "../lib/audio/detector";
import { openPageBlobReader, readBlobInDocument } from "../lib/audio/page-blob";
import {
  extractManifestSubtitleRenditions,
  matchManifestToDuration,
} from "../lib/audio/segmented-vod";
import {
  isAudioDurationCompatible,
  isAudioResourceScopedToPlayer,
} from "../lib/audio/validation";
import { addSubtitle, getTabSubtitles } from "../lib/storage";
import {
  findResumableGeneratedRecord,
  type GeneratedCacheIdentity,
  type GeneratedTranscriptRecord,
} from "../lib/stt/history";
import { parseSubtitleTrack } from "../lib/subtitles/parser";
import { createDerivedTimedTrack } from "../lib/subtitles/serializer";
import {
  assessSubtitleOwnership,
  evaluateSubtitleCandidate,
  isSubtitleTimelineCompatible,
  validateNativeSubtitleTrack,
  validateParsedSubtitleContent,
} from "../lib/subtitles/validation";
import { assessTabMediaAvailability } from "../lib/video/media-association";
import {
  filterGeneratedTranscriptsForPlayer,
  filterSubtitlesForPlayer,
} from "../lib/video/media-capability";
import type { VideoPlayer } from "../lib/video/players";
import type { AudioResourceSummary } from "../types/audio";
import type { SubtitleEntry } from "../types/subtitle";

function makePlayer(overrides: Partial<VideoPlayer> = {}): VideoPlayer {
  return {
    id: "docA:1",
    duration: 120,
    width: 1280,
    height: 720,
    paused: false,
    visible: true,
    srcKind: "direct",
    srcHash: hashMediaUrl("https://cdn.example/videos/lecture-01.mp4"),
    srcCanonicalPath: "https://cdn.example/videos/lecture-01.mp4",
    frameId: 0,
    frameOrigin: "https://watch.example",
    ...overrides,
  };
}

function makeSubEntry(overrides: Partial<SubtitleEntry> = {}): SubtitleEntry {
  return {
    id: "sub-1",
    url: "https://cdn.example/videos/lecture-01.vtt",
    name: "lecture-01.vtt",
    format: "vtt",
    contentType: "text/vtt",
    detectedAt: 100,
    pageOrigin: "https://watch.example",
    frameId: 0,
    documentId: "docA",
    documentRevision: 1,
    sourceKind: "network",
    ...overrides,
  };
}

function makeGeneratedRecord(
  id: string,
  identityOverrides: Partial<GeneratedCacheIdentity> = {},
  status: "complete" | "partial" = "complete",
): GeneratedTranscriptRecord {
  const built = createDerivedTimedTrack({
    id,
    origin: "generated",
    language: "en",
    generated: {
      engineId: "whisper-base-q8",
      sourceAudioId: identityOverrides.sourceAudioId ?? "aud-1",
      sourceAudioName: "video.mp4",
      sourceType: "detected-resource",
      timingProvenance: "accurate",
      timingBasis: identityOverrides.timingBasis ?? "media-time",
      timelineOffsetMs: identityOverrides.timelineOffsetMs ?? 0,
      partialFailureCount: 0,
      generatedAt: 100,
    },
    cues: [{ id: "c0", startMs: 0, endMs: 2_000, text: "Hello world" }],
  });
  if (!built.ok) throw new Error(built.error);
  return {
    id,
    filename: `${id}.vtt`,
    createdAt: 100,
    updatedAt: 100,
    recognizedTrack: built.track,
    status,
    completedRanges: [[0, 30_000]],
    cacheIdentity: {
      sourceType: "detected-resource",
      pageOrigin: "https://watch.example",
      sourceAudioId: "aud-1",
      audioFingerprint: "fp-1",
      timelineOffsetMs: 0,
      durationMs: 120_000,
      engineId: "whisper-base-q8",
      modelRevision: "rev-1",
      requestedLanguage: "auto",
      outputLanguage: "en",
      playerId: "docA:1",
      playerMediaKey: hashMediaUrl("https://cdn.example/videos/lecture-01.mp4"),
      frameId: 0,
      documentId: "docA",
      documentRevision: 1,
      timingBasis: "media-time",
      ...identityOverrides,
    },
  };
}

describe("P0 subtitle content validation and ownership", () => {
  it("rejects HTML error pages, WebVTT chapters/metadata, JSON payloads, thumbnails, and empty files", () => {
    const html = "<!doctype html><html><body>404 Not Found</body></html>";
    expect(
      validateParsedSubtitleContent(parseSubtitleTrack(html, "vtt"), {
        rawText: html,
      }),
    ).toMatchObject({
      valid: false,
      status: "invalid",
      reason: "html_payload",
    });

    const chaptersVtt =
      "WEBVTT\nKind: chapters\n\n00:00:00.000 --> 00:05:00.000\nIntroduction\n";
    expect(
      validateParsedSubtitleContent(parseSubtitleTrack(chaptersVtt, "vtt"), {
        rawText: chaptersVtt,
      }),
    ).toMatchObject({ valid: false, status: "chapters", reason: "chapters" });

    const metadataVtt =
      "WEBVTT\nKind: metadata\n\n00:00:00.000 --> 00:01:00.000\nmarker\n";
    expect(
      validateParsedSubtitleContent(parseSubtitleTrack(metadataVtt, "vtt"), {
        rawText: metadataVtt,
      }),
    ).toMatchObject({ valid: false, status: "metadata", reason: "metadata" });

    const rawJson = '{"error":"unauthorized","code":403}';
    expect(
      validateParsedSubtitleContent(parseSubtitleTrack(rawJson, "json"), {
        rawText: rawJson,
      }),
    ).toMatchObject({
      valid: false,
      status: "metadata",
      reason: "json_payload",
    });

    const thumbVtt =
      "WEBVTT\n\n00:00:00.000 --> 00:00:05.000\nsprite.webp#xywh=0,0,160,90\n";
    expect(
      validateParsedSubtitleContent(parseSubtitleTrack(thumbVtt, "vtt"), {
        rawText: thumbVtt,
      }),
    ).toMatchObject({ valid: false, status: "thumbnail", reason: "thumbnail" });

    expect(
      validateParsedSubtitleContent(parseSubtitleTrack("WEBVTT\n\n", "vtt")),
    ).toMatchObject({ valid: false, status: "empty", reason: "empty" });
  });

  it("supports partial captions and trailing/leading silence while rejecting incompatible timelines", () => {
    // Partial captions: 120s video with captions only between 0s–25s (trailing silence)
    const partial = parseSubtitleTrack(
      "WEBVTT\n\n00:00:02.000 --> 00:00:05.000\nOpening line\n\n00:00:20.000 --> 00:00:25.000\nFinal spoken line\n",
      "vtt",
    );
    expect(
      validateParsedSubtitleContent(partial, { playerDurationMs: 120_000 }),
    ).toMatchObject({ valid: true, status: "valid", timelineCompatible: true });

    // Leading silence: captions only near the end of a 120s video
    const lateStart = parseSubtitleTrack(
      "WEBVTT\n\n00:01:40.000 --> 00:01:55.000\nEnding narration\n",
      "vtt",
    );
    expect(
      validateParsedSubtitleContent(lateStart, { playerDurationMs: 120_000 }),
    ).toMatchObject({ valid: true, status: "valid", timelineCompatible: true });

    // Incompatible: 10-minute movie subtitles applied to a 30-second video
    const longTrack = parseSubtitleTrack(
      [
        "WEBVTT",
        "",
        "00:00:05.000 --> 00:00:10.000",
        "Line 1",
        "",
        "00:02:00.000 --> 00:02:05.000",
        "Line 2",
        "",
        "00:05:00.000 --> 00:05:05.000",
        "Line 3",
      ].join("\n"),
      "vtt",
    );
    expect(
      validateParsedSubtitleContent(longTrack, { playerDurationMs: 30_000 }),
    ).toMatchObject({
      valid: false,
      status: "unrelated",
      reason: "timeline_incompatible",
      timelineCompatible: false,
    });

    // Native tracks are validated with the same rules
    if (longTrack.kind === "timed") {
      expect(
        isSubtitleTimelineCompatible(longTrack.track, 30_000).compatible,
      ).toBe(false);
      expect(validateNativeSubtitleTrack(longTrack.track, 30_000).valid).toBe(
        false,
      );
    }
  });

  it("distinguishes detected, validated, associated, and ready and refuses unowned auto-selection", () => {
    const player = makePlayer();
    const unrelatedEntry = makeSubEntry({
      id: "sub-other",
      url: "https://cdn.example/videos/completely-different.vtt",
      name: "completely-different.vtt",
      sourceKind: "network",
    });
    const parsedGood = parseSubtitleTrack(
      "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nValid text from another video\n",
      "vtt",
    );
    const content = validateParsedSubtitleContent(parsedGood, {
      playerDurationMs: 120_000,
    });

    // Valid content + compatible duration alone MUST NOT grant ownership!
    const evalUnrelated = evaluateSubtitleCandidate(unrelatedEntry, content, {
      selectedPlayer: player,
      allPlayers: [player],
      documentId: "docA",
      documentRevision: 1,
    });
    expect(evalUnrelated.stage).toBe("validated");
    expect(evalUnrelated.ownership.owned).toBe(false);
    expect(evalUnrelated.readyForAutoSelect).toBe(false);

    // Explicit <track> on the same player + media identity reaches "ready"
    const trackEntry = makeSubEntry({
      id: "sub-track",
      playerId: player.id,
      ...(player.srcHash ? { playerMediaKey: player.srcHash } : {}),
      sourceKind: "track-element",
    });
    const evalOwned = evaluateSubtitleCandidate(trackEntry, content, {
      selectedPlayer: player,
      allPlayers: [player],
      documentId: "docA",
      documentRevision: 1,
    });
    expect(evalOwned.stage).toBe("ready");
    expect(evalOwned.ownership.evidence).toBe("explicit_track_element");
    expect(evalOwned.readyForAutoSelect).toBe(true);

    // Reused <video> element playing a new video (srcHash changed) rejects old track!
    const replacedPlayer = makePlayer({
      srcHash: hashMediaUrl("https://cdn.example/videos/lecture-02.mp4"),
      srcCanonicalPath: "https://cdn.example/videos/lecture-02.mp4",
    });
    expect(
      assessSubtitleOwnership(trackEntry, {
        selectedPlayer: replacedPlayer,
        documentId: "docA",
        documentRevision: 1,
      }),
    ).toMatchObject({ owned: false, reason: "media_identity_changed" });

    // Different frame or stale revision rejected
    expect(
      assessSubtitleOwnership(makeSubEntry({ frameId: 5 }), {
        selectedPlayer: player,
      }),
    ).toMatchObject({ owned: false, reason: "different_frame" });
    expect(
      assessSubtitleOwnership(makeSubEntry({ documentRevision: 1 }), {
        selectedPlayer: player,
        documentRevision: 2,
      }),
    ).toMatchObject({ owned: false, reason: "stale_revision" });

    // Corroborated media stem & YouTube video ID match
    expect(
      assessSubtitleOwnership(
        makeSubEntry({
          url: "https://cdn.example/videos/lecture-01.en.vtt",
          sourceKind: "network",
        }),
        { selectedPlayer: player, documentId: "docA", documentRevision: 1 },
      ),
    ).toMatchObject({ owned: true, evidence: "corroborated_media" });

    expect(
      assessSubtitleOwnership(
        makeSubEntry({
          url: "https://www.youtube.com/api/timedtext?v=abc123XYZ00&lang=en",
          sourceKind: "network",
        }),
        {
          selectedPlayer: makePlayer({ srcKind: "blob", srcHash: "blob1" }),
          tabUrl: "https://www.youtube.com/watch?v=abc123XYZ00",
          documentId: "docA",
          documentRevision: 1,
        },
      ),
    ).toMatchObject({ owned: true, evidence: "corroborated_media" });

    // Different YouTube video ID is NOT owned
    expect(
      assessSubtitleOwnership(
        makeSubEntry({
          url: "https://www.youtube.com/api/timedtext?v=OTHERVIDEO1&lang=en",
          sourceKind: "network",
        }),
        {
          selectedPlayer: makePlayer({ srcKind: "blob", srcHash: "blob1" }),
          tabUrl: "https://www.youtube.com/watch?v=abc123XYZ00",
          documentId: "docA",
          documentRevision: 1,
        },
      ),
    ).toMatchObject({ owned: false, reason: "unverified_ownership" });

    // requireOwnership filters out unassociated network files
    expect(
      filterSubtitlesForPlayer([unrelatedEntry, trackEntry], player, {
        requireOwnership: true,
        documentId: "docA",
        documentRevision: 1,
      }).map((e) => e.id),
    ).toEqual(["sub-track"]);
  });

  it("upgrades ownership metadata in storage when <track> corroborates an earlier network request", async () => {
    const store = new Map<string, unknown>();
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          get: async (k: string | null) =>
            k === null
              ? Object.fromEntries(store.entries())
              : store.has(k)
                ? { [k]: store.get(k) }
                : {},
          set: async (vals: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(vals)) store.set(k, v);
          },
          remove: async (k: string) => {
            store.delete(k);
          },
        },
      },
    });
    try {
      const url = "https://cdn.example/sub.vtt";
      // Network request arrives first without playerId
      expect(
        await addSubtitle(
          1,
          makeSubEntry({ id: "net-1", url, sourceKind: "network" }),
        ),
      ).toBe(true);
      // Later <track> discovery binds that exact URL to player2
      expect(
        await addSubtitle(
          1,
          makeSubEntry({
            id: "trk-2",
            url,
            playerId: "docA:2",
            playerMediaKey: "hash-p2",
            language: "en",
            sourceKind: "track-element",
          }),
        ),
      ).toBe(true);
      const list = await getTabSubtitles(1);
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({
        id: "net-1",
        playerId: "docA:2",
        playerMediaKey: "hash-p2",
        language: "en",
        sourceKind: "track-element",
      });
      // Now player 1 strictly excludes it!
      expect(
        filterSubtitlesForPlayer(list, makePlayer({ id: "docA:1" })),
      ).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("P0 audio validation, manifest matching, and scoping", () => {
  it("validates audio duration with offsets and format tolerances while rejecting mismatches", () => {
    expect(
      isAudioDurationCompatible({
        mediaDurationMs: 120_800,
        playerDurationMs: 120_000,
        format: "mp4",
      }).compatible,
    ).toBe(true);

    // Media fragment offset (#t=15)
    expect(
      isAudioDurationCompatible({
        mediaDurationMs: 135_000,
        playerDurationMs: 120_000,
        timelineOffsetMs: 15_000,
        format: "mp4",
      }).compatible,
    ).toBe(true);

    // Non-zero container start timestamp
    expect(
      isAudioDurationCompatible({
        mediaDurationMs: 123_000,
        playerDurationMs: 120_000,
        firstTimestampMs: 3_000,
        format: "mp4",
      }).compatible,
    ).toBe(true);

    // Wrong duration (15s ad for 120s video) rejected
    expect(
      isAudioDurationCompatible({
        mediaDurationMs: 15_000,
        playerDurationMs: 120_000,
        format: "mp4",
      }),
    ).toEqual({ compatible: false, reason: "duration_mismatch" });
  });

  it("scopes audio resources by frame, document, and revision", () => {
    const player = makePlayer({ id: "docA:1", frameId: 2 });
    const wrongFrame: AudioResourceSummary = {
      id: "aud-top",
      ...(player.srcHash ? { urlHash: player.srcHash } : {}),
      name: "lecture-01.mp4",
      format: "mp4",
      kind: "muxed",
      contentType: "video/mp4",
      contentLength: 1_000_000,
      timelineOffsetMs: 0,
      detectedAt: 1,
      frameId: 0,
      documentId: "docA",
      documentRevision: 1,
    };
    expect(
      isAudioResourceScopedToPlayer(wrongFrame, player, {
        documentId: "docA",
        documentRevision: 1,
      }),
    ).toEqual({ ok: false, reason: "wrong_frame" });

    expect(
      assessTabMediaAvailability({
        audioResources: [wrongFrame],
        selectedPlayer: player,
        documentId: "docA",
        documentRevision: 1,
      }),
    ).toEqual({ kind: "no_media" });
  });

  it("extracts HLS and DASH manifest subtitle renditions and resolves equal-duration manifests via observed requests", async () => {
    const hlsMaster = [
      "#EXTM3U",
      '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",DEFAULT=YES,URI="subs/en.vtt"',
      '#EXT-X-STREAM-INF:BANDWIDTH=800000,SUBTITLES="subs"',
      "a.m3u8",
    ].join("\n");
    expect(
      extractManifestSubtitleRenditions(
        hlsMaster,
        "https://vod.example/master.m3u8",
        "hls-manifest",
      ),
    ).toEqual([
      {
        url: "https://vod.example/subs/en.vtt",
        manifestUrl: "https://vod.example/master.m3u8",
        label: "English",
        language: "en",
        isDefault: true,
        format: "vtt",
      },
    ]);

    const dashMpd = `<MPD type="static" mediaPresentationDuration="PT60S"><Period><AdaptationSet contentType="text" mimeType="text/vtt" lang="ko"><BaseURL>ko.vtt</BaseURL></AdaptationSet></Period></MPD>`;
    expect(
      extractManifestSubtitleRenditions(
        dashMpd,
        "https://vod.example/manifest.mpd",
        "dash-manifest",
      ),
    ).toMatchObject([
      { url: "https://vod.example/ko.vtt", language: "ko", format: "vtt" },
    ]);

    // Two equal-duration HLS streams: disambiguated only when observedUrls shows which one played
    const files: Record<string, string> = {
      "https://vod.example/s1.m3u8":
        "#EXTM3U\n#EXTINF:60,\ns1-part1.m4s\n#EXT-X-ENDLIST",
      "https://vod.example/s2.m3u8":
        "#EXTM3U\n#EXTINF:60,\ns2-part1.m4s\n#EXT-X-ENDLIST",
    };
    const manifests = [
      {
        id: "m1",
        url: "https://vod.example/s1.m3u8",
        kind: "hls-manifest" as const,
      },
      {
        id: "m2",
        url: "https://vod.example/s2.m3u8",
        kind: "hls-manifest" as const,
      },
    ];
    const fetchImpl = (async (url: string) =>
      new Response(files[url] ?? "")) as typeof fetch;

    // Without observedUrls -> ambiguous ("none")
    expect(
      await matchManifestToDuration(manifests, 60_000, {
        authorizeUrl: async () => true,
        fetchImpl,
      }),
    ).toEqual({ kind: "none" });

    // With observed segment from s2 -> uniquely matches m2!
    expect(
      await matchManifestToDuration(manifests, 60_000, {
        authorizeUrl: async () => true,
        fetchImpl,
        selection: { observedUrls: ["https://vod.example/s2-part1.m4s"] },
      }),
    ).toEqual({ kind: "match", id: "m2" });
  });
});

describe("P0 stale media and cache identity isolation", () => {
  it("prevents a previous SPA video's transcript from matching a replaced blob URL or reused <video> element", () => {
    const oldBlobHash = hashMediaUrl("blob:https://spa.example/video-1");
    const newBlobHash = hashMediaUrl("blob:https://spa.example/video-2");
    const oldRecord = makeGeneratedRecord("gen-old", {
      sourceAudioId: "hls-1",
      playerId: "docA:1",
      playerMediaKey: oldBlobHash,
      durationMs: 120_000,
    });

    // SPA replaces the blob URL on the exact same <video> element (even with same duration!)
    const newBlobPlayer = makePlayer({
      id: "docA:1",
      srcKind: "blob",
      srcHash: newBlobHash,
      duration: 120,
    });
    expect(
      filterGeneratedTranscriptsForPlayer([oldRecord], newBlobPlayer, [], 1, {
        documentId: "docA",
        documentRevision: 1,
      }),
    ).toEqual([]);

    // Same video after seek or ABR quality change (same blob srcHash, different resolution) stays reusable!
    const sameVideoHigherRes = makePlayer({
      id: "docA:1",
      srcKind: "blob",
      srcHash: oldBlobHash,
      width: 1920,
      height: 1080,
      currentTimeMs: 45_000,
      duration: 120,
    });
    expect(
      filterGeneratedTranscriptsForPlayer(
        [oldRecord],
        sameVideoHigherRes,
        [],
        1,
        { documentId: "docA", documentRevision: 1 },
      ).map((r) => r.id),
    ).toEqual(["gen-old"]);
  });

  it("refuses resuming a partial transcript against a replaced blob video or different frame", () => {
    const partial = makeGeneratedRecord(
      "part-1",
      {
        playerId: "docA:1",
        playerMediaKey: "blob-hash-1",
        frameId: 0,
        documentId: "docA",
        durationMs: 120_000,
      },
      "partial",
    );
    const baseQuery = {
      sourceType: "detected-resource" as const,
      pageOrigin: "https://watch.example",
      durationMs: 120_000,
      timelineOffsetMs: 0,
      modelRevision: "rev-1",
      requestedLanguage: "auto",
      timingBasis: "media-time" as const,
      playerId: "docA:1",
      frameId: 0,
      documentId: "docA",
    };

    // Different blob mediaKey refuses resume
    expect(
      findResumableGeneratedRecord([partial], "part-1", {
        ...baseQuery,
        playerMediaKey: "blob-hash-2",
        allowMediaKeyQualityChange: false,
      }),
    ).toBeNull();

    // Different frame refuses resume
    expect(
      findResumableGeneratedRecord([partial], "part-1", {
        ...baseQuery,
        playerMediaKey: "blob-hash-1",
        frameId: 3,
      }),
    ).toBeNull();

    // Same blob mediaKey & frame resumes cleanly
    expect(
      findResumableGeneratedRecord([partial], "part-1", {
        ...baseQuery,
        playerMediaKey: "blob-hash-1",
      })?.id,
    ).toBe("part-1");
  });
});

describe("P0 detection reliability (extensionless media & 200 OK blobs)", () => {
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => vi.restoreAllMocks());

  it("detects extensionless media requests initiated by video/audio elements while excluding chunks", () => {
    expect(
      detectAudioResource(
        "https://media.example/stream/42",
        "application/octet-stream",
        undefined,
        undefined,
        { initiatorType: "media" },
      ),
    ).toMatchObject({ kind: "muxed", format: "unknown" });

    expect(
      detectAudioResource(
        "https://media.example/audio/42",
        "",
        undefined,
        undefined,
        { initiatorType: "audio" },
      ),
    ).toMatchObject({ kind: "standalone", format: "unknown" });

    // Segmented MSE range chunks remain unsupported-stream
    expect(
      detectAudioResource(
        "https://media.example/videoplayback?range=0-65535",
        "",
        undefined,
        undefined,
        { initiatorType: "media" },
      ),
    ).toMatchObject({
      kind: "unsupported-stream",
      unsupportedReason: "segmented_stream",
    });
  });

  it("reads ordinary document-local Blob files even when fetch returns 200 OK instead of 206", async () => {
    const file = Uint8Array.from({ length: 4096 }, (_, i) => (i + 7) % 251);
    vi.stubGlobal("location", { origin: "https://site.example" });
    vi.stubGlobal("__frilsubPlayers", {
      blobs: new Map([["blobhash", "blob:https://site.example/file-1"]]),
    });
    vi.stubGlobal("fetch", async () => new Response(file, { status: 200 }));

    const reader = await openPageBlobReader((start, end) =>
      readBlobInDocument("https://site.example", "blobhash", start, end),
    );
    expect(reader.size).toBe(4096);
    expect(await reader.read(100, 120)).toEqual(file.slice(100, 120));
    reader.release();
  });
});
