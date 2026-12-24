import { describe, expect, it, vi } from "vitest";
import type { WindowedAudioSource } from "../lib/audio/windowed-decoder";
import {
  computeTrackContentRevision,
  type GeneratedTranscriptRecord,
} from "../lib/stt/history";
import { runProgressiveWindowedSubtitleJob } from "../lib/stt/progressive-pipeline";
import { prepareReadyExportSave } from "../lib/subtitles/export-coverage";
import { createUntimedSubtitleTrack } from "../lib/subtitles/serializer";
import {
  createEmptyTabPanelState,
  isCurrentPanel,
  mediaSessionIdentityForState,
  panelHostFrameId,
  returnPanelToPage,
  type TabExportIntent,
  type TabPanelState,
  withPanelOwner,
} from "../lib/video/panel-state";
import type { LocalSttEngine } from "../types/stt";
import type { TimedSubtitleTrack } from "../types/subtitle";

function timedTrack(
  id: string,
  origin: "generated" | "detected" | "translated",
  language: string,
  texts: readonly string[],
  sourceTrackId?: string,
): TimedSubtitleTrack {
  return {
    id,
    origin,
    timing: "timed",
    format: "vtt",
    language,
    ...(sourceTrackId ? { sourceTrackId } : {}),
    cues: texts.map((text, index) => ({
      id: `c-${index}`,
      sourceIndex: index,
      startMs: index * 2_000,
      endMs: index * 2_000 + 1_500,
      text,
    })),
    plainText: texts.join("\n"),
    diagnostics: [],
  };
}

describe("release hardening: save-time export validation", () => {
  const player = {
    id: "p1",
    width: 1280,
    height: 720,
    duration: 60,
    paused: false,
    currentTimeMs: 0,
    frameId: 0,
    srcKind: "direct" as const,
    srcHash: "media-hash-1",
  };

  it("refuses serialization failure (untimed SRT/VTT) without consuming the ready export", () => {
    const untimed = createUntimedSubtitleTrack({
      id: "sub-untimed",
      text: "Hello world",
      origin: "detected",
      language: "en",
    });
    const state: TabPanelState = {
      ...createEmptyTabPanelState(1, 2, "https://example.test", "ko", "doc-1"),
      selectedPlayerId: "p1",
      players: [player],
      selectedSourceKind: "detected",
      selectedSourceId: "sub-untimed",
      selectedFilename: "clip.vtt",
      recognizedOriginalTrack: untimed,
      originalTrack: untimed,
    };
    const intent: TabExportIntent = {
      id: "exp:1:untimed",
      tabRevision: 2,
      mediaIdentity: mediaSessionIdentityForState(state),
      sourceId: "sub-untimed",
      sourceTrackRevision: computeTrackContentRevision(untimed),
      sourceLanguage: "",
      targetLanguage: "ko",
      view: "original",
      format: "srt",
      status: "ready",
      updatedAt: 100,
    };

    const res = prepareReadyExportSave({
      intent,
      state,
      generatedRecords: [],
    });
    expect(res).toEqual({ ok: false, reason: "serialization_failed" });
    // Intent object itself remains untouched and retryable (e.g. as TXT).
    expect(intent.status).toBe("ready");
  });

  it("never forces partial=false without verified complete coverage at save time", () => {
    const original = timedTrack("gen-1", "generated", "en", ["One", "Two"]);
    const partialRecord: GeneratedTranscriptRecord = {
      id: "gen-1",
      filename: "clip.vtt",
      createdAt: 1,
      updatedAt: 2,
      recognizedTrack: original,
      status: "partial",
      completedRanges: [[0, 30_000]],
      cacheIdentity: {
        sourceType: "detected-resource",
        pageOrigin: "https://example.test",
        sourceAudioId: "audio-1",
        audioFingerprint: "fp-1",
        timelineOffsetMs: 0,
        durationMs: 60_000,
        engineId: "whisper-base-q8",
        modelRevision: "rev",
        requestedLanguage: "auto",
        outputLanguage: "en",
      },
    };
    const state: TabPanelState = {
      ...createEmptyTabPanelState(1, 2, "https://example.test", "ko", "doc-1"),
      selectedPlayerId: "p1",
      players: [player],
      selectedSourceKind: "generated",
      selectedSourceId: "gen-1",
      selectedFilename: "clip.vtt",
      recognizedOriginalTrack: original,
      originalTrack: original,
    };
    const intent: TabExportIntent = {
      id: "exp:1:partial",
      tabRevision: 2,
      mediaIdentity: mediaSessionIdentityForState(state),
      sourceId: "gen-1",
      sourceTrackRevision: computeTrackContentRevision(original),
      sourceLanguage: "",
      targetLanguage: "ko",
      view: "original",
      format: "srt",
      status: "ready",
      updatedAt: 100,
    };

    expect(
      prepareReadyExportSave({
        intent,
        state,
        generatedRecords: [partialRecord],
      }),
    ).toEqual({ ok: false, reason: "incomplete_coverage" });

    // Once all 60s are covered with 0 failures, save-time validation passes.
    const completeRecord: GeneratedTranscriptRecord = {
      ...partialRecord,
      status: "complete",
      completedRanges: [[0, 60_000]],
    };
    const okRes = prepareReadyExportSave({
      intent,
      state,
      generatedRecords: [completeRecord],
    });
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.file.filename).toBe("clip.generated.srt");
      expect(okRes.file.content).toContain("00:00:00,000 --> 00:00:01,500");
    }
  });

  it("blocks save when cue timing errors exist or target/media/revision drifted", () => {
    const original = timedTrack("sub-1", "detected", "en", ["Hello"]);
    const translated = timedTrack(
      "sub-1:translated:ko",
      "translated",
      "ko",
      ["안녕"],
      "sub-1",
    );
    const state: TabPanelState = {
      ...createEmptyTabPanelState(1, 5, "https://example.test", "ko", "doc-1"),
      selectedPlayerId: "p1",
      players: [player],
      selectedSourceKind: "detected",
      selectedSourceId: "sub-1",
      selectedFilename: "video.vtt",
      recognizedOriginalTrack: original,
      originalTrack: original,
      translatedTrack: translated,
    };
    const intent: TabExportIntent = {
      id: "exp:1:ok",
      tabRevision: 5,
      mediaIdentity: mediaSessionIdentityForState(state),
      sourceId: "sub-1",
      sourceTrackRevision: computeTrackContentRevision(original),
      sourceLanguage: "",
      targetLanguage: "ko",
      view: "translated",
      format: "vtt",
      status: "ready",
      updatedAt: 200,
    };

    expect(
      prepareReadyExportSave({
        intent,
        state,
        generatedRecords: [],
        hasCueTimingErrors: true,
      }),
    ).toEqual({ ok: false, reason: "timing_errors" });

    // Different target language -> rejected
    expect(
      prepareReadyExportSave({
        intent,
        state: { ...state, targetLanguage: "ja" },
        generatedRecords: [],
      }),
    ).toEqual({ ok: false, reason: "stale_intent" });

    // Different video hash -> rejected
    expect(
      prepareReadyExportSave({
        intent,
        state: {
          ...state,
          players: [{ ...player, srcHash: "other-video-hash" }],
        },
        generatedRecords: [],
      }),
    ).toEqual({ ok: false, reason: "stale_intent" });

    // Matching state -> passes
    const res = prepareReadyExportSave({
      intent,
      state,
      generatedRecords: [],
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.file.filename).toBe("video.ko.vtt");
      expect(res.file.content).toContain("안녕");
    }
  });
});

describe("release hardening: fullscreen round-trip ownership and resource disposal", () => {
  it("maintains exactly one logical panel owner across 12 rapid fullscreen round trips and language switches", () => {
    const iframePlayer = {
      id: "iframe-p1",
      width: 1280,
      height: 720,
      duration: 600,
      paused: false,
      currentTimeMs: 12_000,
      frameId: 7,
      frameOrigin: "https://player.example.test",
      srcKind: "direct" as const,
      srcHash: "hash-iframe",
    };
    let state: TabPanelState = {
      ...createEmptyTabPanelState(2, 1, "https://site.example.test", "ko", "d"),
      selectedPlayerId: iframePlayer.id,
      players: [iframePlayer],
      panelOpen: true,
      panelInPlayerFrame: false,
      panelHandover: 0,
    };

    for (let round = 1; round <= 12; round += 1) {
      // Enter iframe fullscreen
      const entering: TabPanelState = {
        ...state,
        panelInPlayerFrame: true,
        panelHandover: (state.panelHandover ?? 0) + 1,
      };
      state = withPanelOwner(state, entering);
      expect(panelHostFrameId(state)).toBe(7);
      // Old page-frame panel (frame 0, earlier handover) is rejected!
      expect(
        isCurrentPanel(state, 0, {
          revision: 1,
          closedEpoch: 0,
          handover: (state.panelHandover ?? 0) - 1,
        }),
      ).toBe(false);
      // Active iframe panel is accepted!
      expect(
        isCurrentPanel(state, 7, {
          revision: 1,
          closedEpoch: 0,
          handover: state.panelHandover ?? 0,
        }),
      ).toBe(true);

      // Language switch (KO -> JA) during fullscreen keeps iframe owner intact!
      const langUpdate: TabPanelState = {
        ...state,
        targetLanguage: round % 2 === 0 ? "ko" : "ja",
      };
      state = withPanelOwner(state, langUpdate);
      expect(panelHostFrameId(state)).toBe(7);

      // Exit fullscreen back to page
      state = returnPanelToPage(state);
      expect(panelHostFrameId(state)).toBe(0);
      // Stale iframe panel clicks are immediately rejected after exit!
      expect(
        isCurrentPanel(state, 7, {
          revision: 1,
          closedEpoch: 0,
          handover: (state.panelHandover ?? 0) - 1,
        }),
      ).toBe(false);
    }
  });

  it("releases every decoded audio window and calls releaseAll across repeated start/stop cycles", async () => {
    let decodedCount = 0;
    let releasedCount = 0;
    let releaseAllCount = 0;
    let sessionDestroyedCount = 0;

    for (let cycle = 0; cycle < 5; cycle += 1) {
      const controller = new AbortController();
      const planned: {
        index: number;
        sourceStartMs: number;
        sourceEndMs: number;
        durationMs: number;
      }[] = [];
      const source: WindowedAudioSource = {
        meta: {
          id: `cycle-${cycle}`,
          sourceType: "detected-resource",
          name: `cycle-${cycle}.mp4`,
          format: "mp4",
          kind: "muxed",
          timelineOffsetMs: 0,
          durationMs: 120_000,
          sampleRate: 100,
          byteLength: 1024,
          decodingStrategy: "demuxed-windowed",
        },
        windows: planned,
        planWindow(startMs, endMs) {
          const desc = {
            index: planned.length,
            sourceStartMs: startMs,
            sourceEndMs: endMs,
            durationMs: endMs - startMs,
          };
          planned.push(desc);
          return desc;
        },
        async decodeWindow(index) {
          const desc = planned[index];
          if (!desc) throw new RangeError("missing window");
          decodedCount += 1;
          const samples = new Float32Array(
            Math.max(1, Math.round((desc.durationMs / 1000) * 100)),
          ).fill(0.2);
          return {
            ...desc,
            samples,
            sampleRate: 100,
            isSilence: false,
            rms: 0.2,
            ownsSamples: true,
          };
        },
        readProbeSamples: async () => new Float32Array(100).fill(0.2),
        releaseWindow: () => {
          releasedCount += 1;
        },
        releaseAll: () => {
          releaseAllCount += 1;
        },
      };

      const engine: LocalSttEngine = {
        id: "mock-resource",
        checkAvailability: async () => ({
          state: "ready",
          engineId: "mock-resource",
          timingProvenance: "accurate",
        }),
        prepare: async () => ({
          ok: true,
          session: {
            engineId: "mock-resource:cpu",
            timingProvenance: "accurate",
            transcribeChunk: async (chunk) => {
              if (cycle < 4 && chunk.chunkIndex >= 1) {
                controller.abort();
              }
              return {
                timingProvenance: "accurate",
                segments: [
                  { startOffsetMs: 0, endOffsetMs: 1_000, text: "Sample" },
                ],
              };
            },
            destroy: vi.fn(async () => {
              sessionDestroyedCount += 1;
            }),
          },
        }),
      };

      await runProgressiveWindowedSubtitleJob(source, {
        engine,
        jobId: `cycle-${cycle}`,
        mode: "generate-only",
        sourceLanguage: "en",
        targetLanguage: "ko",
        signal: controller.signal,
      });
    }

    expect(decodedCount).toBeGreaterThan(0);
    expect(releasedCount).toBe(decodedCount);
    expect(releaseAllCount).toBe(5);
    expect(sessionDestroyedCount).toBe(5);
  });
});
