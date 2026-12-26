import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LanguageFields } from "../components/language-fields";
import { SettingsView } from "../components/settings-view";
import { StartAction } from "../components/start-action";
import { SubtitleToolbar } from "../components/subtitle-toolbar";
import type { ChromeAIGlobalScope } from "../lib/ai/types";
import {
  NO_END,
  type WindowedAudioSource,
} from "../lib/audio/windowed-decoder";
import { isExtensionMessage } from "../lib/messaging";
import {
  computeTrackContentRevision,
  type GeneratedTranscriptRecord,
} from "../lib/stt/history";
import { missingRanges } from "../lib/stt/playback-schedule";
import { runProgressiveWindowedSubtitleJob } from "../lib/stt/progressive-pipeline";
import {
  evaluateTabExportCoverage,
  exportCoverage,
  normalizeRangesForCoverage,
} from "../lib/subtitles/export-coverage";
import { buildExportFile } from "../lib/subtitles/export-file";
import {
  parseSubtitleTrack,
  readOriginalSubtitleBytes,
} from "../lib/subtitles/parser";
import {
  buildFloatingPanelPayload,
  shouldShowOverlayTranslateAction,
} from "../lib/video/panel-payload";
import {
  createEmptyTabPanelState,
  DEFAULT_FLOATING_PANEL_POSITION,
  findCachedTabTranslation,
  isExportIntentValidForState,
  isTranslationIncomplete,
  mediaSessionIdentityForState,
  rememberPartialTranslation,
  requiresSpeechRerecognition,
  resetTabPanelStateWriteCache,
  resolveGeneratedAudioResourceId,
  saveTabPanelState,
  shouldAutoTranslateAfterLanguageChange,
  shouldStopJobOnOverlayClose,
  type TabExportIntent,
  type TabPanelState,
  translatedTexts,
  upsertCachedTabTranslation,
} from "../lib/video/panel-state";
import type { LocalSttEngine } from "../types/stt";
import type { SubtitleTrack, TimedSubtitleTrack } from "../types/subtitle";

function loadLocaleCatalog(locale: "en" | "ko" | "ja") {
  const filePath = resolve(
    process.cwd(),
    `public/_locales/${locale}/messages.json`,
  );
  return JSON.parse(readFileSync(filePath, "utf8")) as Record<
    string,
    { message: string }
  >;
}

function stubLocaleChrome(locale: "en" | "ko" | "ja") {
  const catalog = loadLocaleCatalog(locale);
  const session = new Map<string, unknown>();
  vi.stubGlobal("chrome", {
    i18n: {
      getMessage: (key: string, sub?: string | string[]) => {
        const raw = catalog[key]?.message ?? key;
        if (typeof sub === "string") return raw.replace("$1", sub);
        if (Array.isArray(sub)) {
          return sub.reduce(
            (acc, val, idx) => acc.replace(`$${idx + 1}`, val),
            raw,
          );
        }
        return raw;
      },
      getUILanguage: () => locale,
    },
    storage: {
      session: {
        get: vi.fn(async (keys: string | string[]) => {
          const list = Array.isArray(keys) ? keys : [keys];
          const out: Record<string, unknown> = {};
          for (const k of list) {
            if (session.has(k)) out[k] = session.get(k);
          }
          return out;
        }),
        set: vi.fn(async (obj: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(obj)) session.set(k, v);
        }),
        remove: vi.fn(async (keys: string | string[]) => {
          const list = Array.isArray(keys) ? keys : [keys];
          for (const k of list) session.delete(k);
        }),
      },
    },
  });
  return { session };
}

function makeTimedTrack(
  id: string,
  cues: readonly { startMs: number; endMs: number; text: string }[],
  options: {
    origin?: SubtitleTrack["origin"];
    language?: string;
    sourceTrackId?: string;
    timelineOffsetMs?: number;
    outputLanguage?: string;
    languageMode?: "auto" | "manual";
    partialFailureCount?: number;
  } = {},
): TimedSubtitleTrack {
  const origin = options.origin ?? "generated";
  return {
    id,
    origin,
    timing: "timed",
    format: "vtt",
    ...(options.language ? { language: options.language } : {}),
    ...(options.sourceTrackId ? { sourceTrackId: options.sourceTrackId } : {}),
    ...(origin === "generated"
      ? {
          generated: {
            engineId: "whisper-base-q8",
            sourceAudioId: "audio-1",
            sourceAudioName: "lecture.mp4",
            sourceType: "detected-resource",
            timingProvenance: "accurate",
            timingBasis: "media-time",
            timelineOffsetMs: options.timelineOffsetMs ?? 0,
            partialFailureCount: options.partialFailureCount ?? 0,
            generatedAt: 1_000,
            ...(options.outputLanguage
              ? { outputLanguage: options.outputLanguage }
              : {}),
            ...(options.languageMode
              ? { languageMode: options.languageMode }
              : {}),
          },
        }
      : {}),
    cues: cues.map((cue, index) => ({
      id: `cue-${index}`,
      sourceIndex: index,
      startMs: cue.startMs,
      endMs: cue.endMs,
      text: cue.text,
    })),
    plainText: cues.map((c) => c.text).join("\n"),
    diagnostics: [],
  };
}

/**
 * Creates a lightweight synthetic direct-media WindowedAudioSource of any
 * duration (5 min, 60 min, etc.) with configurable silent windows and timeline
 * offset. Allocates tiny reusable buffers so 60-minute runs finish in ms.
 */
function makeDirectMediaFixture(params: {
  readonly durationMs: number;
  readonly timelineOffsetMs?: number;
  readonly silentWindowPredicate?: (startMs: number, endMs: number) => boolean;
}): WindowedAudioSource {
  const {
    durationMs,
    timelineOffsetMs = 0,
    silentWindowPredicate = () => false,
  } = params;
  const sampleRate = 100;
  const maxSamples = Math.ceil((30_000 / 1000) * sampleRate);
  const speechSamples = new Float32Array(maxSamples).fill(0.2);
  const silentSamples = new Float32Array(maxSamples).fill(0);
  const planned: {
    index: number;
    sourceStartMs: number;
    sourceEndMs: number;
    durationMs: number;
  }[] = [];

  return {
    meta: {
      id: `direct-${durationMs}`,
      sourceType: "detected-resource",
      name: `fixture-${Math.round(durationMs / 60_000)}m.mp4`,
      format: "mp4",
      kind: "muxed",
      pageOrigin: "https://example.test",
      timelineOffsetMs,
      durationMs,
      sampleRate,
      byteLength: 1024,
      decodingStrategy: "demuxed-windowed",
    },
    windows: planned,
    planWindow(startMs: number, endMs: number) {
      const desc = {
        index: planned.length,
        sourceStartMs: startMs,
        sourceEndMs: endMs,
        durationMs: endMs - startMs,
      };
      planned.push(desc);
      return desc;
    },
    async decodeWindow(index: number) {
      const desc = planned[index];
      if (!desc) throw new RangeError(`Missing window ${index}`);
      const isSilence = silentWindowPredicate(
        desc.sourceStartMs,
        desc.sourceEndMs,
      );
      const sampleCount = Math.max(
        1,
        Math.round((desc.durationMs / 1000) * sampleRate),
      );
      return {
        ...desc,
        samples: (isSilence ? silentSamples : speechSamples).subarray(
          0,
          Math.min(sampleCount, maxSamples),
        ),
        sampleRate,
        isSilence,
        rms: isSilence ? 0 : 0.2,
        ownsSamples: false,
      };
    },
    readProbeSamples: async () => speechSamples,
    releaseWindow: () => undefined,
    releaseAll: () => undefined,
  };
}

function makeFastMockEngine(
  recognizedRanges: [number, number][],
): LocalSttEngine {
  return {
    id: "mock-fast",
    checkAvailability: async () => ({
      state: "ready",
      engineId: "mock-fast",
      timingProvenance: "accurate",
    }),
    prepare: async () => ({
      ok: true,
      session: {
        engineId: "mock-fast:cpu",
        timingProvenance: "accurate",
        detectLanguage: async () => ({
          status: "detected" as const,
          language: "en",
          probability: 0.96,
          mixedOrUncertain: false,
          candidates: [{ language: "en", probability: 0.96 }],
        }),
        transcribeChunk: async (chunk) => {
          recognizedRanges.push([chunk.sourceStartMs, chunk.sourceEndMs]);
          return {
            timingProvenance: "accurate",
            segments: [
              {
                startOffsetMs: 100,
                endOffsetMs: Math.min(2_100, chunk.durationMs),
                text: `Line at ${chunk.sourceStartMs}`,
              },
            ],
          };
        },
        destroy: async () => undefined,
      },
    }),
  };
}

function makeMockTranslatorScope(): ChromeAIGlobalScope {
  return {
    Translator: {
      availability: vi.fn(async () => "available" as const),
      create: vi.fn(async ({ targetLanguage }: { targetLanguage: string }) => ({
        translate: async (text: string) => `[${targetLanguage}] ${text}`,
        destroy: () => undefined,
      })),
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetTabPanelStateWriteCache();
});

describe("export coverage prerequisites and edge cases", () => {
  const original = makeTimedTrack(
    "gen-1",
    [
      { startMs: 15_500, endMs: 17_500, text: "First line" },
      { startMs: 45_000, endMs: 47_000, text: "Second line" },
    ],
    { language: "en", timelineOffsetMs: 15_000 },
  );

  it("never requires an existing translated cue before requesting complete translation export", () => {
    const cov = exportCoverage({
      original,
      translated: null,
      targetLanguage: "ko",
    });
    expect(cov.complete).toBe(false);
  });

  it("never reports failed ranges or failed translation cues as complete", () => {
    expect(
      exportCoverage({
        original,
        ranges: [[0, 60_000]],
        durationMs: 60_000,
        failedCount: 1,
      }).complete,
    ).toBe(false);

    const translated = makeTimedTrack(
      "gen-1:translated:ko",
      [
        { startMs: 15_500, endMs: 17_500, text: "첫 번째" },
        { startMs: 45_000, endMs: 47_000, text: "두 번째" },
      ],
      { origin: "translated", language: "ko", sourceTrackId: "gen-1" },
    );
    expect(
      exportCoverage({
        original,
        translated,
        targetLanguage: "ko",
        failedCount: 1,
      }).complete,
    ).toBe(false);
  });

  it("does not mistake seek-driven disjoint ranges for continuous coverage", () => {
    const cov = exportCoverage({
      original,
      ranges: [
        [0, 15_000],
        [150_000, 180_000],
      ],
      durationMs: 300_000,
    });
    expect(cov.complete).toBe(false);
    expect(cov.readyMs).toBe(45_000);
    expect(cov.totalMs).toBe(300_000);
  });

  it("normalizes timeline offsets accurately while preserving actual cue timestamps", () => {
    const offsetRanges = normalizeRangesForCoverage(
      [
        [15_000, 45_000],
        [45_000, 75_000],
      ],
      15_000,
      60_000,
    );
    expect(offsetRanges).toEqual([[0, 60_000]]);

    const cov = exportCoverage({
      original,
      ranges: [[15_000, 75_000]],
      timelineOffsetMs: 15_000,
      durationMs: 60_000,
    });
    expect(cov.complete).toBe(true);

    // Exported SRT preserves actual cue timestamps (15.5s, 45s) untouched.
    const srt = buildExportFile({
      original,
      format: "srt",
      sourceName: "lecture.mp4",
      targetLanguage: "ko",
      generated: true,
      edited: false,
      partial: false,
    });
    expect(srt?.content).toContain("00:00:15,500 --> 00:00:17,500");
    expect(srt?.content).toContain("00:00:45,000 --> 00:00:47,000");
  });

  it("treats existing subtitle files as complete without requiring speech generation at edges", () => {
    const detected = makeTimedTrack(
      "sub-1",
      [{ startMs: 120_000, endMs: 125_000, text: "Mid-video caption only" }],
      { origin: "detected", language: "en" },
    );
    const state: TabPanelState = {
      ...createEmptyTabPanelState(1, 0, "https://example.test", "ko", "doc-1"),
      selectedSourceKind: "detected",
      selectedSourceId: "sub-1",
      recognizedOriginalTrack: detected,
      originalTrack: detected,
    };

    const origEval = evaluateTabExportCoverage(state, [], "original");
    expect(origEval.isGenerated).toBe(false);
    expect(origEval.coverage.complete).toBe(true);

    const trEval = evaluateTabExportCoverage(state, [], "translated");
    expect(trEval.coverage.complete).toBe(false);
  });

  it("never promises unplayed audio for selected-tab listening or live broadcasts", () => {
    const broadcastRecord: GeneratedTranscriptRecord = {
      id: "gen-live",
      filename: "live.vtt",
      createdAt: 1,
      updatedAt: 2,
      recognizedTrack: original,
      status: "complete",
      completedRanges: [[0, 30_000]],
      cacheIdentity: {
        sourceType: "detected-resource",
        pageOrigin: "https://example.test",
        sourceAudioId: "tab-audio:p1",
        audioFingerprint: "fp-live",
        timelineOffsetMs: 0,
        durationMs: NO_END,
        engineId: "whisper-base-q8",
        modelRevision: "rev",
        requestedLanguage: "auto",
        outputLanguage: "en",
      },
    };
    const state: TabPanelState = {
      ...createEmptyTabPanelState(1, 0, "https://example.test", "ko", "doc-1"),
      selectedSourceKind: "generated",
      selectedSourceId: "gen-live",
      recognizedOriginalTrack: original,
      originalTrack: original,
    };
    const res = evaluateTabExportCoverage(state, [broadcastRecord], "original");
    expect(res.isTabListening).toBe(true);
    expect(res.coverage.complete).toBe(false);
    expect(res.coverage.readyMs).toBe(30_000);
    expect(res.coverage.totalMs).toBeNull();
  });
});

describe("tab-scoped export intent binding and lifecycle isolation", () => {
  it("validates REQUEST_TAB_EXPORT and CLEAR_EXPORT_INTENT messages", () => {
    expect(
      isExtensionMessage({
        type: "REQUEST_TAB_EXPORT",
        tabId: 1,
        revision: 2,
        format: "srt",
        view: "translated",
      }),
    ).toBe(true);
    expect(
      isExtensionMessage({
        type: "REQUEST_TAB_EXPORT",
        tabId: 1,
        revision: 2,
        format: "pdf",
        view: "original",
      }),
    ).toBe(false);
    expect(
      isExtensionMessage({
        type: "CLEAR_EXPORT_INTENT",
        tabId: 1,
        intentId: "exp:1:abc",
      }),
    ).toBe(true);
  });

  it("rejects stale, wrong-video, wrong-language, and edited export intents", async () => {
    stubLocaleChrome("en");
    const track = makeTimedTrack(
      "gen-1",
      [{ startMs: 0, endMs: 2_000, text: "Hello" }],
      { language: "en" },
    );
    const player = {
      id: "p1",
      width: 1280,
      height: 720,
      duration: 300,
      paused: false,
      currentTimeMs: 0,
      frameId: 0,
      srcKind: "direct" as const,
      srcHash: "video-hash-1",
    };
    const state: TabPanelState = {
      ...createEmptyTabPanelState(7, 3, "https://example.test", "ko", "doc-A"),
      selectedPlayerId: "p1",
      players: [player],
      selectedSourceKind: "generated",
      selectedSourceId: "gen-1",
      recognizedOriginalTrack: track,
      originalTrack: track,
    };

    const intent: TabExportIntent = {
      id: "exp:7:1",
      tabRevision: 3,
      mediaIdentity: mediaSessionIdentityForState(state),
      sourceId: "gen-1",
      sourceTrackRevision: computeTrackContentRevision(track),
      sourceLanguage: "",
      targetLanguage: "ko",
      view: "translated",
      format: "srt",
      status: "ready",
      readyFilename: "lecture.generated-ko.srt",
      updatedAt: 100,
    };

    // Persists cleanly in session storage across popup dismissal/reopen.
    const saved = await saveTabPanelState(7, {
      ...state,
      exportIntent: intent,
    });
    expect(saved.ok).toBe(true);
    expect(isExportIntentValidForState(intent, saved.state)).toBe(true);

    // Wrong tab revision -> invalid
    expect(
      isExportIntentValidForState(intent, { ...saved.state, revision: 4 }),
    ).toBe(false);
    // Wrong video (different media hash) -> invalid
    expect(
      isExportIntentValidForState(intent, {
        ...saved.state,
        players: [{ ...player, srcHash: "video-hash-2" }],
      }),
    ).toBe(false);
    // Wrong target language -> invalid
    expect(
      isExportIntentValidForState(intent, {
        ...saved.state,
        targetLanguage: "ja",
      }),
    ).toBe(false);
    // Edited track changes sourceTrackRevision -> invalid
    const edited = makeTimedTrack(
      "gen-1",
      [{ startMs: 0, endMs: 2_000, text: "Hello edited" }],
      { language: "en" },
    );
    expect(
      isExportIntentValidForState(intent, {
        ...saved.state,
        editedOriginalTrack: edited,
        originalTrack: edited,
      }),
    ).toBe(false);
  });

  it("stops viewing-only jobs and tab-listening on explicit overlay close, but preserves active complete export", () => {
    const base = createEmptyTabPanelState(
      1,
      0,
      "https://example.test",
      "ko",
      "doc-1",
    );
    const genJob = {
      jobId: "gen:1:a",
      kind: "generate-and-translate" as const,
      tabRevision: 0,
      documentId: "doc-1",
      playerId: "p1",
      sourceId: "audio-1",
      sourceLanguage: "",
      targetLanguage: "ko",
      status: "generating" as const,
      updatedAt: 1,
    };
    const viewingGen: TabPanelState = {
      ...base,
      activeJob: genJob,
    };
    expect(shouldStopJobOnOverlayClose(viewingGen)).toBe(true);

    // Tab listening ALWAYS stops when overlay closes.
    const listeningState: TabPanelState = {
      ...viewingGen,
      activeJob: {
        ...genJob,
        sourceId: "tab-audio:p1",
      },
    };
    expect(shouldStopJobOnOverlayClose(listeningState)).toBe(true);

    // Explicitly requested complete export for direct media survives overlay close!
    const exportingState: TabPanelState = {
      ...viewingGen,
      exportIntent: {
        id: "exp:1:x",
        tabRevision: 0,
        mediaIdentity: mediaSessionIdentityForState(viewingGen),
        sourceId: "gen-1",
        sourceTrackRevision: "rev1",
        sourceLanguage: "",
        targetLanguage: "ko",
        view: "translated",
        format: "vtt",
        status: "preparing",
        updatedAt: 1,
      },
    };
    expect(shouldStopJobOnOverlayClose(exportingState)).toBe(false);

    // The close button says that it stops work exactly when it does.
    stubLocaleChrome("en");
    const catalog = loadLocaleCatalog("en");
    const closeLabel = (state: TabPanelState) =>
      buildFloatingPanelPayload(state, DEFAULT_FLOATING_PANEL_POSITION).labels
        .close;
    const stops = catalog.closePanelAndStop?.message;
    const closes = catalog.closePanel?.message;
    expect(stops).toBeTruthy();
    expect(closeLabel(viewingGen)).toBe(stops);
    expect(closeLabel(listeningState)).toBe(stops);
    expect(closeLabel(exportingState)).toBe(closes);
    expect(closeLabel(base)).toBe(closes);
  });
});

describe("automatic language application, re-recognition rules, and rapid cache reuse", () => {
  it("auto-translates on language change without requiring an open panel or Translate button", () => {
    const track = makeTimedTrack(
      "sub-1",
      [{ startMs: 0, endMs: 1_000, text: "Hello" }],
      { origin: "detected", language: "en" },
    );
    const before: TabPanelState = {
      ...createEmptyTabPanelState(1, 0, "https://example.test", "ko", "doc-1"),
      panelOpen: false,
      selectedSourceKind: "detected",
      selectedSourceId: "sub-1",
      originalTrack: track,
      recognizedOriginalTrack: track,
      translatedTrack: null,
    };
    const after: TabPanelState = { ...before, targetLanguage: "ja" };

    expect(
      shouldAutoTranslateAfterLanguageChange(before, after, undefined),
    ).toBe(true);
    // Complete cache hit skips redundant translation job.
    expect(
      shouldAutoTranslateAfterLanguageChange(before, after, "complete"),
    ).toBe(false);
  });

  it("never reruns STT on target change, but flags re-recognition when generated source language is corrected", () => {
    const genTrack = makeTimedTrack(
      "gen-1",
      [{ startMs: 0, endMs: 2_000, text: "Hello" }],
      {
        origin: "generated",
        language: "en",
        outputLanguage: "en",
        languageMode: "auto",
      },
    );
    const state: TabPanelState = {
      ...createEmptyTabPanelState(1, 0, "https://example.test", "ko", "doc-1"),
      selectedSourceKind: "generated",
      selectedSourceId: "gen-1",
      recognizedOriginalTrack: genTrack,
      originalTrack: genTrack,
      detectedSourceLanguage: "en",
    };

    // Target change only -> source unchanged -> no re-recognition
    expect(requiresSpeechRerecognition(state, "")).toBe(false);
    // Explicitly picking same detected language -> no re-recognition
    expect(requiresSpeechRerecognition(state, "en")).toBe(false);
    // Correcting spoken language to Japanese -> genuinely requires re-recognition
    expect(requiresSpeechRerecognition(state, "ja")).toBe(true);

    // Detected subtitle file never requires STT re-recognition
    const detectedState: TabPanelState = {
      ...state,
      selectedSourceKind: "detected",
    };
    expect(requiresSpeechRerecognition(detectedState, "ja")).toBe(false);

    // Standalone translate job's sourceId is a subtitle ID, not the audio ID.
    expect(
      resolveGeneratedAudioResourceId({
        activeJob: {
          jobId: "tr:1:x",
          kind: "translate",
          tabRevision: 0,
          documentId: "doc-1",
          playerId: "p1",
          sourceId: "gen-1",
          sourceLanguage: "",
          targetLanguage: "ko",
          status: "translating",
          updatedAt: 1,
        },
        recognizedOriginalTrack: genTrack,
      }),
    ).toBe("audio-1");
  });

  it("reuses cached translations cleanly across rapid target switches (KO -> JA -> KO)", () => {
    const original = makeTimedTrack(
      "sub-1",
      [{ startMs: 0, endMs: 1_500, text: "Good morning" }],
      { origin: "detected", language: "en" },
    );
    const koTrack = makeTimedTrack(
      "sub-1:translated:ko",
      [{ startMs: 0, endMs: 1_500, text: "좋은 아침" }],
      { origin: "translated", language: "ko", sourceTrackId: "sub-1" },
    );
    const jaTrack = makeTimedTrack(
      "sub-1:translated:ja",
      [{ startMs: 0, endMs: 1_500, text: "おはようございます" }],
      { origin: "translated", language: "ja", sourceTrackId: "sub-1" },
    );
    let state: TabPanelState = {
      ...createEmptyTabPanelState(1, 0, "https://example.test", "ko", "doc-1"),
      selectedSourceKind: "detected",
      selectedSourceId: "sub-1",
      recognizedOriginalTrack: original,
      originalTrack: original,
      translatedTrack: koTrack,
      translationRouteKind: "direct",
    };
    const sessionId = mediaSessionIdentityForState(state);
    state = {
      ...state,
      cachedTranslations: upsertCachedTabTranslation(
        rememberPartialTranslation(state),
        "sub-1",
        original,
        {
          sourceTrackRevision: computeTrackContentRevision(original),
          sourceLanguage: "en",
          targetLanguage: "ko",
          routeKind: "direct",
          status: "complete",
          failedIds: [],
          translatedTrack: koTrack,
          updatedAt: 100,
        },
        sessionId,
      ),
    };
    state = {
      ...state,
      targetLanguage: "ja",
      translatedTrack: jaTrack,
      cachedTranslations: upsertCachedTabTranslation(
        state.cachedTranslations,
        "sub-1",
        original,
        {
          sourceTrackRevision: computeTrackContentRevision(original),
          sourceLanguage: "en",
          targetLanguage: "ja",
          routeKind: "direct",
          status: "complete",
          failedIds: [],
          translatedTrack: jaTrack,
          updatedAt: 200,
        },
        sessionId,
      ),
    };

    const hitKo = findCachedTabTranslation(
      state,
      "sub-1",
      original,
      "ko",
      "en",
    );
    const hitJa = findCachedTabTranslation(
      state,
      "sub-1",
      original,
      "ja",
      "en",
    );
    expect(hitKo?.translatedTrack.plainText).toBe("좋은 아침");
    expect(hitJa?.translatedTrack.plainText).toBe("おはようございます");
  });
});

describe("5-minute and 60-minute direct media complete export coverage benchmarks", () => {
  it("achieves 100% beginning-to-end coverage on a 5-minute fixture after mid-video seek, with silent ranges and TXT/SRT/VTT outputs", async () => {
    vi.stubGlobal("Translator", makeMockTranslatorScope().Translator);
    const DURATION_MS = 5 * 60 * 1000; // 5 minutes
    const OFFSET_MS = 10_000;
    const recognizedRanges: [number, number][] = [];
    const source = makeDirectMediaFixture({
      durationMs: DURATION_MS,
      timelineOffsetMs: OFFSET_MS,
      // Silent stretch (0:45 - 1:45) ensures at least one full window is pure silence!
      silentWindowPredicate: (s, e) => s >= 45_000 && e <= 105_000,
    });
    const engine = makeFastMockEngine(recognizedRanges);

    const t0 = performance.now();
    const res = await runProgressiveWindowedSubtitleJob(source, {
      engine,
      jobId: "bench-5m",
      mode: "generate-and-translate",
      sourceLanguage: "auto",
      targetLanguage: "ko",
      getPriorityStartMs: () => 150_000, // Seeked to 2:30 (middle of 5-min video)
    });
    const elapsedMs = performance.now() - t0;

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.isPartial).toBe(false);
    expect(missingRanges(DURATION_MS, res.completedRanges)).toEqual([]);
    expect(res.snapshot.skippedSilenceChunks).toBeGreaterThan(0);

    const origCov = exportCoverage({
      original: res.track,
      ranges: res.completedRanges,
      durationMs: DURATION_MS,
      failedCount: res.failedSttChunkIndices.length,
    });
    const trCov = exportCoverage({
      original: res.track,
      translated: res.translatedTrack,
      targetLanguage: "ko",
      ranges: res.completedRanges,
      durationMs: DURATION_MS,
      failedCount:
        res.failedSttChunkIndices.length + res.failedTranslationCueIds.length,
    });
    expect(origCov.complete).toBe(true);
    expect(origCov.readyMs).toBe(DURATION_MS);
    expect(trCov.complete).toBe(true);
    expect(elapsedMs).toBeLessThan(5_000);

    // Complete TXT, SRT, and VTT outputs preserve actual offset timestamps.
    for (const format of ["txt", "srt", "vtt"] as const) {
      const file = buildExportFile({
        original: res.track,
        translated: res.translatedTrack,
        format,
        sourceName: "fixture-5m.mp4",
        targetLanguage: "ko",
        generated: true,
        edited: false,
        partial: false,
      });
      expect(file).not.toBeNull();
      expect(file?.filename).toBe(`fixture-5m.generated-ko.${format}`);
      expect(file?.content).toContain("[ko]");
      if (format === "srt") {
        expect(file?.content).toContain("00:00:10,100 -->");
      }
      if (format === "vtt") {
        expect(file?.content).toContain("WEBVTT");
        expect(file?.content).toContain("00:00:10.100 -->");
      }
    }
  });

  it("resumes an interrupted 5-minute generation cleanly to 100% without re-recognizing cached ranges", async () => {
    const DURATION_MS = 5 * 60 * 1000;
    const firstRecognized: [number, number][] = [];
    const controller = new AbortController();
    const source1 = makeDirectMediaFixture({ durationMs: DURATION_MS });
    const engine1: LocalSttEngine = {
      ...makeFastMockEngine(firstRecognized),
      prepare: async () => ({
        ok: true,
        session: {
          engineId: "mock-fast:cpu",
          timingProvenance: "accurate",
          transcribeChunk: async (chunk) => {
            firstRecognized.push([chunk.sourceStartMs, chunk.sourceEndMs]);
            if (firstRecognized.length >= 3) {
              controller.abort();
            }
            return {
              timingProvenance: "accurate",
              segments: [
                {
                  startOffsetMs: 100,
                  endOffsetMs: 2_000,
                  text: `Part1 ${chunk.sourceStartMs}`,
                },
              ],
            };
          },
          destroy: async () => undefined,
        },
      }),
    };

    const interrupted = await runProgressiveWindowedSubtitleJob(source1, {
      engine: engine1,
      jobId: "resume-1",
      mode: "generate-only",
      sourceLanguage: "en",
      targetLanguage: "ko",
      getPriorityStartMs: () => 120_000,
      signal: controller.signal,
    });
    expect(interrupted.ok).toBe(true);
    if (!interrupted.ok) return;
    expect(interrupted.isPartial).toBe(true);
    expect(interrupted.completedRanges.length).toBeGreaterThan(0);

    // Resume from cached completedRanges for complete Original export (no translation).
    const resumedRecognized: [number, number][] = [];
    const source2 = makeDirectMediaFixture({ durationMs: DURATION_MS });
    const completed = await runProgressiveWindowedSubtitleJob(source2, {
      engine: makeFastMockEngine(resumedRecognized),
      jobId: "resume-2",
      mode: "generate-only",
      sourceLanguage: "en",
      targetLanguage: "ko",
      initialCues:
        interrupted.track.timing === "timed" ? interrupted.track.cues : [],
      completedRanges: interrupted.completedRanges,
    });
    expect(completed.ok).toBe(true);
    if (!completed.ok) return;
    expect(completed.isPartial).toBe(false);
    expect(missingRanges(DURATION_MS, completed.completedRanges)).toEqual([]);
    // Completed ranges from the first run were NOT re-recognized!
    for (const [doneStart, doneEnd] of interrupted.completedRanges) {
      for (const [rStart, rEnd] of resumedRecognized) {
        const overlap = Math.min(doneEnd, rEnd) - Math.max(doneStart, rStart);
        expect(overlap).toBeLessThanOrEqual(50);
      }
    }
  });

  it("achieves 100% beginning-to-end coverage on a 60-minute direct media fixture after mid-video seek", async () => {
    const DURATION_MS = 60 * 60 * 1000; // 60 minutes (3,600,000 ms)
    const recognizedRanges: [number, number][] = [];
    const source = makeDirectMediaFixture({
      durationMs: DURATION_MS,
      silentWindowPredicate: (s, e) => s >= 1_200_000 && e <= 1_320_000,
    });

    const t0 = performance.now();
    const res = await runProgressiveWindowedSubtitleJob(source, {
      engine: makeFastMockEngine(recognizedRanges),
      jobId: "bench-60m",
      mode: "generate-only",
      sourceLanguage: "en",
      targetLanguage: "ko",
      getPriorityStartMs: () => 1_800_000, // Seeked to 30:00
    });
    const elapsedMs = performance.now() - t0;

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.isPartial).toBe(false);
    expect(missingRanges(DURATION_MS, res.completedRanges)).toEqual([]);
    expect(res.snapshot.skippedSilenceChunks).toBeGreaterThan(0);

    const cov = exportCoverage({
      original: res.track,
      ranges: res.completedRanges,
      durationMs: DURATION_MS,
      failedCount: res.failedSttChunkIndices.length,
    });
    expect(cov.complete).toBe(true);
    expect(cov.readyMs).toBe(DURATION_MS);
    expect(cov.totalMs).toBe(DURATION_MS);
    expect(elapsedMs).toBeLessThan(10_000);

    const vtt = buildExportFile({
      original: res.track,
      format: "vtt",
      sourceName: "fixture-60m.mp4",
      targetLanguage: "ko",
      generated: true,
      edited: false,
      partial: false,
    });
    expect(vtt?.filename).toBe("fixture-60m.generated.vtt");
    expect(vtt?.content).toContain("00:00:00.100 -->");
    expect(vtt?.content).toContain("00:59:");
  });
});

describe("UI simplification, Settings layout, and single language control across EN/KO/JA", () => {
  for (const locale of ["en", "ko", "ja"] as const) {
    it(`renders refined Settings with left title, right Back, 4 groups, and compact icon actions (${locale})`, () => {
      stubLocaleChrome(locale);
      const catalog = loadLocaleCatalog(locale);
      const html = renderToStaticMarkup(
        createElement(SettingsView, {
          preferences: {
            globalTarget: "ko",
            bySource: {},
            fixedTarget: null,
            autoDetectSource: true,
            defaultSourceLanguage: "",
            autoReloadRecovery: false,
          },
          currentSourceLanguage: "en",
          currentTargetLanguage: "ko",
          modelCached: true,
          storedModelBytes: 76 * 1024 * 1024,
          isGenerating: false,
          onUpdatePreferences: () => undefined,
          onDeleteModel: () => undefined,
          onPreparePair: async () => true,
          onClose: () => undefined,
        }),
      );

      const msg = (key: string) => catalog[key]?.message ?? "";
      const titleIdx = html.indexOf(msg("settingsTitle"));
      const backIdx = html.indexOf(msg("settingsBack"));
      expect(titleIdx).toBeGreaterThan(-1);
      expect(backIdx).toBeGreaterThan(titleIdx);

      // Appearance, translation language, local models and general settings.
      expect(html).toContain(msg("settingsGroupAppearance"));
      expect(html).toContain(msg("settingsUiLanguage"));
      expect(html).toContain("English");
      expect(html).toContain("日本語");
      expect(html).toContain("한국어");
      expect(html).toContain(msg("settingsGroupLanguage"));
      expect(html).toContain(msg("settingsGroupModels"));
      expect(html).toContain(msg("settingsGroupGeneral"));
      // Preserves model size & readiness + compact icon delete button (no verbose text)
      expect(html).toContain("76 MB");
      expect(html).toContain(`aria-label="${msg("modelDelete")}"`);
      // Detailed explanations moved behind accessible help buttons, not inline paragraphs
      expect(html).not.toContain(msg("settingsPrivacySummary"));
      expect(html).not.toContain(msg("settingsAutoReloadRecoveryNote"));
      expect(html).toContain(msg("settingsPrivacyLocalOnly"));
    });
  }

  it("renders the compact header action with an accessible label and disclosure reference", () => {
    const html = renderToStaticMarkup(
      createElement(StartAction, {
        action: "Generate subtitles",
        disabled: false,
        active: false,
        describedBy: "start-disclosure",
        onAction: () => undefined,
      }),
    );
    expect(html).toContain('aria-label="Generate subtitles"');
    expect(html).toContain('title="Generate subtitles"');
    expect(html).toContain('aria-describedby="start-disclosure"');
    expect(html).toContain("panel-toggle-btn");
    expect(html).not.toContain("bg-primary");
    expect(html).not.toContain('aria-label="Language settings"');
  });

  it("enforces one unified language control in SubtitleToolbar (no separate Globe + Translate buttons)", () => {
    stubLocaleChrome("en");
    const htmlWithLang = renderToStaticMarkup(
      createElement(SubtitleToolbar, {
        view: "original",
        onChangeView: () => undefined,
        hasTranslation: false,
        sourceLanguage: "",
        detectedSourceLanguage: "en",
        targetLanguage: "ko",
        onChangeSourceLanguage: () => undefined,
        onChangeTargetLanguage: () => undefined,
        translating: false,
        showLanguageControl: true,
        canCopy: true,
        onCopy: () => undefined,
        canExport: true,
        canExportTimed: true,
        onExport: () => undefined,
        hasTimedCues: true,
        editorMode: "text",
        onToggleEditorMode: () => undefined,
        isEdited: false,
        onRevertEdits: () => undefined,
        players: [],
        selectedPlayerId: null,
        onSelectPlayer: () => undefined,
      }),
    );
    expect(
      (htmlWithLang.match(/aria-label="Language settings"/g) ?? []).length,
    ).toBe(1);
    expect(htmlWithLang).not.toContain('aria-label="Translate"');

    // When StartAction owns language control before subtitles exist, toolbar hides its trigger.
    const htmlWithoutLang = renderToStaticMarkup(
      createElement(SubtitleToolbar, {
        view: "original",
        onChangeView: () => undefined,
        hasTranslation: false,
        sourceLanguage: "",
        detectedSourceLanguage: "",
        targetLanguage: "ko",
        onChangeSourceLanguage: () => undefined,
        onChangeTargetLanguage: () => undefined,
        translating: false,
        showLanguageControl: false,
        canCopy: false,
        onCopy: () => undefined,
        canExport: false,
        canExportTimed: false,
        onExport: () => undefined,
        hasTimedCues: false,
        editorMode: "text",
        onToggleEditorMode: () => undefined,
        isEdited: false,
        onRevertEdits: () => undefined,
        players: [],
        selectedPlayerId: null,
        onSelectPlayer: () => undefined,
      }),
    );
    expect(htmlWithoutLang).not.toContain('aria-label="Language settings"');
    expect(htmlWithoutLang).not.toContain('role="tablist"');
    expect(htmlWithoutLang).toContain('aria-label="Translation"');
    expect(htmlWithoutLang).toContain('aria-pressed="false"');
  });

  it("renders LanguageFields as a compact single row [Auto (EN)] -> [Target]", () => {
    stubLocaleChrome("en");
    const html = renderToStaticMarkup(
      createElement(LanguageFields, {
        sourceLanguage: "",
        detectedSourceLanguage: "en",
        targetLanguage: "ko",
        onChangeSourceLanguage: () => undefined,
        onChangeTargetLanguage: () => undefined,
      }),
    );
    expect(html).toContain("language-pair-row");
    expect(html).toContain("Auto (EN)");
    expect(html).toContain('aria-label="Source"');
    expect(html).toContain('aria-label="Target"');
  });

  it("preserves original subtitle download bytes without alteration", () => {
    const raw =
      "WEBVTT\r\n\r\n00:00:01.000 --> 00:00:03.000\r\n>> Original byte-preserved line.\r\n";
    const bytes = new TextEncoder().encode(raw);
    const parsed = parseSubtitleTrack(raw, "vtt", {
      trackId: "orig-1",
      filename: "sample.vtt",
      originalBytes: bytes,
    });
    expect(parsed.kind).toBe("timed");
    if (parsed.kind !== "timed") return;
    const restored = readOriginalSubtitleBytes(parsed.track.original);
    expect(restored).not.toBeNull();
    if (!restored) return;
    expect(Buffer.from(restored)).toEqual(Buffer.from(bytes));
  });
});

describe("PR #161 review regressions (P1 & P2)", () => {
  it("P1: keeps language selection, view switching, and export free of undisclosed model preparation", () => {
    // Initial language selection before subtitles exist never triggers translation.
    const emptyBefore = createEmptyTabPanelState(
      1,
      0,
      "https://example.test",
      "ko",
      "doc-1",
    );
    const emptyAfter: TabPanelState = {
      ...emptyBefore,
      sourceLanguage: "en",
      targetLanguage: "ja",
    };
    expect(
      shouldAutoTranslateAfterLanguageChange(
        emptyBefore,
        emptyAfter,
        undefined,
      ),
    ).toBe(false);

    // Audit App.tsx so only explicitly disclosed/consented handlers call prepareTranslationPair.
    const popupSrc = readFileSync(
      resolve(process.cwd(), "entrypoints/popup/App.tsx"),
      "utf8",
    );
    const extractBlock = (marker: string) => {
      const start = popupSrc.indexOf(marker);
      expect(start).toBeGreaterThan(-1);
      return popupSrc.slice(start, start + 1_200);
    };
    expect(extractBlock("const changeSourceLanguage =")).not.toContain(
      "prepareTranslationPair",
    );
    expect(extractBlock("const changeTargetLanguage =")).not.toContain(
      "prepareTranslationPair",
    );
    expect(extractBlock("const handleChangeView =")).not.toContain(
      "prepareTranslationPair",
    );
    expect(extractBlock("const exportView =")).not.toContain(
      "prepareTranslationPair",
    );
    expect(extractBlock("const exportView =")).not.toContain(
      "REQUEST_TAB_EXPORT",
    );
    expect(extractBlock("const exportView =")).toContain(
      "exportTrack(format, view)",
    );
    expect(popupSrc.match(/showLanguageControl=\{false\}/g)).toHaveLength(2);
    expect(popupSrc).not.toContain("languages={jobLanguages}");
  });

  it("shows one tooltip per overlay control and never leaves it behind a moved panel", () => {
    const overlaySrc = readFileSync(
      resolve(process.cwd(), "lib/video/overlay.ts"),
      "utf8",
    );
    // A native title would appear as a second tooltip next to FrilSub's own.
    expect(overlaySrc).not.toMatch(/(?:Btn|Handle|Select)\.title\s*=/);
    expect(overlaySrc).toContain('control.matches(":focus-visible")');
    for (const type of ["pointerleave", "blur", "pointerdown", "keydown"]) {
      expect(overlaySrc).toContain(
        `control.addEventListener("${type}", hideTooltip)`,
      );
    }
  });

  it("P2: preserves contextual overlay resume for cancelled partial detected-subtitle translations and reuses finished cues", () => {
    stubLocaleChrome("en");
    const original = makeTimedTrack(
      "det-1",
      [
        { startMs: 0, endMs: 1_000, text: "One" },
        { startMs: 1_000, endMs: 2_000, text: "Two" },
        { startMs: 2_000, endMs: 3_000, text: "Three" },
      ],
      { origin: "detected", language: "en" },
    );
    const partialTranslated = makeTimedTrack(
      "det-1:translated:ko",
      [
        { startMs: 0, endMs: 1_000, text: "하나" },
        { startMs: 1_000, endMs: 2_000, text: "" },
        { startMs: 2_000, endMs: 3_000, text: "" },
      ],
      { origin: "translated", language: "ko", sourceTrackId: "det-1" },
    );
    const fullTranslated = makeTimedTrack(
      "det-1:translated:ko",
      [
        { startMs: 0, endMs: 1_000, text: "하나" },
        { startMs: 1_000, endMs: 2_000, text: "둘" },
        { startMs: 2_000, endMs: 3_000, text: "셋" },
      ],
      { origin: "translated", language: "ko", sourceTrackId: "det-1" },
    );

    const partialState: TabPanelState = {
      ...createEmptyTabPanelState(1, 0, "https://example.test", "ko", "doc-1"),
      selectedSourceKind: "detected",
      selectedSourceId: "det-1",
      recognizedOriginalTrack: original,
      originalTrack: original,
      translatedTrack: partialTranslated,
      view: "translated",
      viewChosen: true,
      translationStatus: {
        state: "ready",
        progress: { stage: "partially_completed", percent: null },
      },
    };

    // Distinguishes ready-to-display partial cues from fully translated.
    expect(isTranslationIncomplete(partialState)).toBe(true);
    const partialPayload = buildFloatingPanelPayload(
      partialState,
      DEFAULT_FLOATING_PANEL_POSITION,
    );
    expect(partialPayload.translationIncomplete).toBe(true);
    expect(shouldShowOverlayTranslateAction(partialPayload)).toBe(true);

    // Resuming reuses previously translated cues without duplicating work.
    expect(translatedTexts(partialTranslated, original, "ko")).toEqual({
      "cue-0": "하나",
    });

    // Once all cues are translated, contextual button hides again.
    const completeState: TabPanelState = {
      ...partialState,
      translatedTrack: fullTranslated,
      translationStatus: { state: "ready" },
    };
    expect(isTranslationIncomplete(completeState)).toBe(false);
    const completePayload = buildFloatingPanelPayload(
      completeState,
      DEFAULT_FLOATING_PANEL_POSITION,
    );
    expect(completePayload.translationIncomplete).toBe(false);
    expect(shouldShowOverlayTranslateAction(completePayload)).toBe(false);
  });
});
