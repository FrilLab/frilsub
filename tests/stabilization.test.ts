import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getTranslationPreferences,
  resolveDefaultTargetLanguage,
  resolveSourceLanguage,
  saveSourceTargetPreference,
} from "../lib/ai/languages";
import { translateSubtitleTrack } from "../lib/ai/translation-job";
import type { ChromeAIGlobalScope } from "../lib/ai/types";
import {
  buildWindowDescriptors,
  createPcmWindowedAudioSource,
  WindowedPlaybackScheduler,
  type WindowSchedulingOptions,
} from "../lib/audio/windowed-decoder";
import { computeTrackContentRevision } from "../lib/stt/history";
import { runProgressiveWindowedSubtitleJob } from "../lib/stt/progressive-pipeline";
import {
  createSyntheticToneFixture,
  decodePcm16WavToMono,
} from "../lib/stt-poc/audio";
import { createDerivedTimedTrack } from "../lib/subtitles/serializer";
import {
  applyTranslatedCueDeltas,
  clampPanelDimensions,
  clampPanelFontSize,
  clampPanelPosition,
  computeProgressPercent,
  createEmptyTabPanelState,
  findCachedTabTranslation,
  getFloatingPanelPosition,
  hydrateTabPanelState,
  resetTabPanelStateWriteCache,
  saveFloatingPanelPosition,
  saveTabPanelState,
  upsertCachedTabTranslation,
} from "../lib/video/panel-state";
import type { ExtractedAudioSource } from "../types/audio";
import type { LocalSttEngine } from "../types/stt";

afterEach(() => {
  vi.unstubAllGlobals();
  resetTabPanelStateWriteCache();
});

function createWavSource(
  wav: ArrayBuffer,
  meta: Pick<
    ExtractedAudioSource,
    "id" | "sourceType" | "name" | "format" | "kind" | "timelineOffsetMs"
  >,
  options?: WindowSchedulingOptions,
) {
  const { samples, sampleRate, channels } = decodePcm16WavToMono(wav);
  return createPcmWindowedAudioSource(
    {
      ...meta,
      samples,
      sampleRate,
      originalChannels: channels,
      durationMs: (samples.length / sampleRate) * 1000,
      byteLength: wav.byteLength,
      intervals: [],
      speechIntervalCount: 0,
      silenceIntervalCount: 0,
      silenceRatio: 0,
    },
    options,
  );
}

function stubChromeStorage() {
  const local = new Map<string, unknown>();
  const session = new Map<string, unknown>();
  const setLocal = vi.fn(async (obj: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(obj)) local.set(k, v);
  });
  const setSession = vi.fn(async (obj: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(obj)) session.set(k, v);
  });
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: vi.fn(async (keys: string | string[]) => {
          const list = Array.isArray(keys) ? keys : [keys];
          const out: Record<string, unknown> = {};
          for (const k of list) {
            if (local.has(k)) out[k] = local.get(k);
          }
          return out;
        }),
        set: setLocal,
      },
      session: {
        get: vi.fn(async (keys: string | string[]) => {
          const list = Array.isArray(keys) ? keys : [keys];
          const out: Record<string, unknown> = {};
          for (const k of list) {
            if (session.has(k)) out[k] = session.get(k);
          }
          return out;
        }),
        set: setSession,
        remove: vi.fn(async (k: string) => {
          session.delete(k);
        }),
      },
    },
  });
  return { local, session, setLocal, setSession };
}

describe("per-source language preferences and resolution", () => {
  it("resolves source language strictly as explicit > track metadata > detected > unknown", () => {
    expect(
      resolveSourceLanguage({
        explicitSourceLanguage: "ja-JP",
        trackLanguage: "en-US",
        detectedSourceLanguage: "ko",
      }),
    ).toBe("ja");
    expect(
      resolveSourceLanguage({
        explicitSourceLanguage: "",
        trackLanguage: "en-US",
        detectedSourceLanguage: "fr",
      }),
    ).toBe("en");
    expect(
      resolveSourceLanguage({
        explicitSourceLanguage: "",
        trackLanguage: "",
        detectedSourceLanguage: "zh-TW",
      }),
    ).toBe("zh-Hant");
    expect(
      resolveSourceLanguage({
        explicitSourceLanguage: "",
        trackLanguage: "",
        detectedSourceLanguage: "",
      }),
    ).toBe("");
  });

  it("applies English <-> Korean defaults and remembers per-source target preferences independently", async () => {
    stubChromeStorage();

    // Default behavior with no saved preferences: non-Korean -> ko, Korean -> en.
    expect(resolveDefaultTargetLanguage({ resolvedSourceLanguage: "en" })).toBe(
      "ko",
    );
    expect(resolveDefaultTargetLanguage({ resolvedSourceLanguage: "ko" })).toBe(
      "en",
    );
    expect(resolveDefaultTargetLanguage({ resolvedSourceLanguage: "ja" })).toBe(
      "ko",
    );
    expect(resolveDefaultTargetLanguage({ resolvedSourceLanguage: "es" })).toBe(
      "ko",
    );
    expect(resolveDefaultTargetLanguage({ resolvedSourceLanguage: "fr" })).toBe(
      "ko",
    );

    // User changes Japanese -> English while keeping English -> Korean.
    await saveSourceTargetPreference("en", "ko");
    await saveSourceTargetPreference("ja", "en");
    const prefs = await getTranslationPreferences();

    expect(
      resolveDefaultTargetLanguage({
        resolvedSourceLanguage: "en",
        preferencesBySource: prefs.bySource,
        globalPreferredTarget: prefs.globalTarget,
      }),
    ).toBe("ko");
    expect(
      resolveDefaultTargetLanguage({
        resolvedSourceLanguage: "ja",
        preferencesBySource: prefs.bySource,
        globalPreferredTarget: prefs.globalTarget,
      }),
    ).toBe("en");
    expect(
      resolveDefaultTargetLanguage({
        resolvedSourceLanguage: "ko",
        preferencesBySource: prefs.bySource,
        globalPreferredTarget: prefs.globalTarget,
      }),
    ).toBe("en");
    // Explicit user override for current track always wins.
    expect(
      resolveDefaultTargetLanguage({
        explicitTargetLanguage: "fr",
        resolvedSourceLanguage: "en",
        preferencesBySource: prefs.bySource,
        globalPreferredTarget: prefs.globalTarget,
      }),
    ).toBe("fr");
  });
});

describe("incremental playback-prioritized translation and caching", () => {
  it("delivers batched cue deltas prioritized from playback position and reuses pre-translated cues", async () => {
    const built = createDerivedTimedTrack({
      id: "track-1",
      origin: "generated",
      language: "en",
      cues: [
        { id: "c0", startMs: 0, endMs: 2000, text: "Line zero" },
        { id: "c1", startMs: 2000, endMs: 4000, text: "Line one" },
        { id: "c2", startMs: 10000, endMs: 12000, text: "Line two" },
        { id: "c3", startMs: 12000, endMs: 14000, text: "Line three" },
      ],
    });
    if (!built.ok) throw new Error(built.error);

    const translatedOrder: string[] = [];
    const scope: ChromeAIGlobalScope = {
      Translator: {
        availability: async () => "available",
        create: async () => ({
          translate: async (text: string) => {
            translatedOrder.push(text);
            return `[ko] ${text}`;
          },
          destroy: () => undefined,
        }),
      },
    };

    const batches: Array<{ ids: string[]; completed: number; total: number }> =
      [];
    const res = await translateSubtitleTrack(
      built.track,
      { sourceLanguage: "en", targetLanguage: "ko" },
      {
        signal: new AbortController().signal,
        scope,
        priorityStartMs: 10_000,
        initialTranslations: new Map([["c1", "[ko] cached one"]]),
        batchSize: 2,
        throttleMs: 5_000,
        onIncrementalBatch: (batch) => {
          batches.push({
            ids: batch.deltas.map((d) => d.id),
            completed: batch.completed,
            total: batch.total,
          });
        },
      },
    );

    // Upcoming cues at >= 10s translated first, then wrapped around to c0; c1 reused without re-translating!
    expect(translatedOrder).toEqual(["Line two", "Line three", "Line zero"]);
    // First cue flushes immediately for fast time-to-first-subtitle, then remaining cues batch by batchSize.
    expect(batches).toHaveLength(2);
    expect(batches[0]?.ids).toEqual(["c2"]);
    expect(batches[1]?.ids).toEqual(["c3", "c0"]);
    expect(res.track.plainText).toContain("[ko] cached one");
    expect(res.track.plainText).toContain("[ko] Line zero");

    // Merging incremental deltas onto translated track builds partial then full track cleanly.
    const step1 = applyTranslatedCueDeltas({
      existingTranslated: null,
      sourceTrack: built.track,
      deltas: [{ id: "c2", text: "[ko] Line two" }],
      targetLanguage: "ko",
      sourceLanguage: "en",
      routeKind: "direct",
    });
    expect(step1?.timing === "timed" ? step1.cues[2]?.text : "").toBe(
      "[ko] Line two",
    );
    const step2 = applyTranslatedCueDeltas({
      existingTranslated: step1,
      sourceTrack: built.track,
      deltas: [{ id: "c0", text: "[ko] Line zero" }],
      targetLanguage: "ko",
      sourceLanguage: "en",
      routeKind: "direct",
    });
    expect(step2?.timing === "timed" ? step2.cues[0]?.text : "").toBe(
      "[ko] Line zero",
    );
    expect(step2?.timing === "timed" ? step2.cues[2]?.text : "").toBe(
      "[ko] Line two",
    );
  });

  it("isolates translation cache by media session identity and skips redundant storage writes", async () => {
    const { setSession } = stubChromeStorage();
    const orig = createDerivedTimedTrack({
      id: "sub-1",
      origin: "generated",
      language: "en",
      cues: [{ id: "c1", startMs: 0, endMs: 2000, text: "Hello" }],
    });
    const tr = createDerivedTimedTrack({
      id: "sub-1:translated:ko",
      origin: "translated",
      language: "ko",
      sourceLanguage: "en",
      cues: [{ id: "c1", startMs: 0, endMs: 2000, text: "안녕" }],
    });
    if (!orig.ok || !tr.ok) throw new Error("track build failed");

    const sessionA = "https://video.example:doc-1:p1";
    const cached = upsertCachedTabTranslation(
      {},
      "sub-1",
      orig.track,
      {
        sourceTrackRevision: computeTrackContentRevision(orig.track),
        sourceLanguage: "en",
        targetLanguage: "ko",
        routeKind: "direct",
        status: "complete",
        coveredThroughMs: 2000,
        failedIds: [],
        translatedTrack: tr.track,
        updatedAt: 100,
      },
      sessionA,
    );

    // Same video session hits cache; different video player misses cache.
    expect(
      findCachedTabTranslation(
        {
          cachedTranslations: cached,
          pageOrigin: "https://video.example",
          documentId: "doc-1",
          selectedPlayerId: "p1",
        },
        "sub-1",
        orig.track,
        "ko",
        "en",
      )?.translatedTrack.plainText,
    ).toBe("안녕");

    expect(
      findCachedTabTranslation(
        {
          cachedTranslations: cached,
          pageOrigin: "https://video.example",
          documentId: "doc-1",
          selectedPlayerId: "p2",
        },
        "sub-1",
        orig.track,
        "ko",
        "en",
      ),
    ).toBeNull();

    // Identical consecutive state saves skip redundant chrome.storage.session.set writes.
    const state = {
      ...createEmptyTabPanelState(1, 1, "https://video.example", "ko", "doc-1"),
      recognizedOriginalTrack: orig.track,
      originalTrack: orig.track,
    };
    const first = await saveTabPanelState(1, state);
    const second = await saveTabPanelState(1, state);
    expect(first.ok).toBe(true);
    expect(first.skippedUnchanged).toBeUndefined();
    expect(second.ok).toBe(true);
    expect(second.skippedUnchanged).toBe(true);
    expect(setSession).toHaveBeenCalledTimes(1);

    // Hydration restores originalTrack transparently even though storage deduplicates it.
    const hydrated = hydrateTabPanelState({ ...state, originalTrack: null });
    expect(hydrated?.originalTrack?.plainText).toBe("Hello");
  });
});

describe("generated subtitle translation consent, windowed decoding, and progress", () => {
  it("finds spoken probe samples after a long silent introduction", async () => {
    const fixture = createSyntheticToneFixture({
      durationSec: 60,
      segments: [
        { startSec: 42, endSec: 50, frequencyHz: 440, amplitude: 0.25 },
      ],
    });
    const source = createWavSource(fixture.wavBuffer, {
      id: "audio-late-speech",
      sourceType: "detected-resource",
      name: "late-speech.wav",
      format: "wav",
      kind: "standalone",
      timelineOffsetMs: 0,
    });

    const probe = await source.readProbeSamples(4);
    expect(probe.length).toBeGreaterThan(0);
    expect(probe.some((sample) => Math.abs(sample) > 0.1)).toBe(true);
    probe.fill(0);
    source.releaseAll();
  });

  it("exposes download_required truthfully when generated subtitle translation model needs download", async () => {
    const fixture = createSyntheticToneFixture({
      durationSec: 30,
      segments: [
        { startSec: 1, endSec: 28, frequencyHz: 440, amplitude: 0.25 },
      ],
    });
    const wavSource = createWavSource(
      fixture.wavBuffer,
      {
        id: "audio-wav-1",
        sourceType: "detected-resource",
        name: "lesson.wav",
        format: "wav",
        kind: "standalone",
        timelineOffsetMs: 0,
      },
      { windowDurationMs: 15_000, overlapMs: 500 },
    );

    const engine: LocalSttEngine = {
      id: "mock-stt",
      checkAvailability: async () => ({
        state: "ready",
        engineId: "mock-stt",
        timingProvenance: "accurate",
      }),
      prepare: async () => ({
        ok: true,
        session: {
          engineId: "mock-stt",
          timingProvenance: "accurate",
          transcribeChunk: async (chunk) => ({
            segments: [
              {
                text: `Chunk ${chunk.chunkIndex}`,
                startOffsetMs: 0,
                endOffsetMs: Math.min(2000, chunk.durationMs),
              },
            ],
            timingProvenance: "accurate",
          }),
          destroy: async () => undefined,
        },
      }),
    };

    const scope: ChromeAIGlobalScope = {
      Translator: {
        availability: async () => "downloadable",
        create: async () => {
          throw new Error("Should not download without consent");
        },
      },
    };

    const res = await runProgressiveWindowedSubtitleJob(wavSource, {
      mode: "generate-and-translate",
      sourceLanguage: "es",
      targetLanguage: "ko",
      allowTranslationDownload: false,
      engine,
      scope,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // Original transcript preserved while translation explicitly signals download_required (not silently completed).
    expect(res.track.plainText).toContain("Chunk 0");
    expect(res.translatedTrack).toBeNull();
    expect(res.translationStage).toBe("download_required");
    expect(res.pendingTranslationPlan?.requiresDownload).toBe(true);
  });

  it("prioritizes seek regions without duplicating completed windows and computes truthful progress", () => {
    const windows = buildWindowDescriptors(180_000, 25_000, 500);
    expect(windows.length).toBe(8);

    const scheduler = new WindowedPlaybackScheduler({
      windows,
      initialPlayheadMs: 0,
      lookaheadMs: 60_000,
      maxPendingWindows: 2,
    });

    // Starts at window 0.
    const first = scheduler.nextWindowIndex();
    expect(first).toBe(0);
    scheduler.markInFlight(0);
    scheduler.markCompleted(0);

    // User seeks to 120s -> jumps immediately to window covering 120s (index 4).
    scheduler.notifySeek(120_000);
    const afterSeek = scheduler.nextWindowIndex();
    expect(afterSeek).toBe(4);
    scheduler.markInFlight(4);
    scheduler.markCompleted(4);

    // Completed duration is strictly 50s (2 windows), NOT 125s!
    expect(scheduler.completedDurationMs).toBe(50_000);
    expect(scheduler.hasGaps).toBe(true);

    // Truthful progress calculation caps below 100% whenever gaps or failures exist.
    expect(
      computeProgressPercent({
        completedDurationMs: 50_000,
        totalDurationMs: 180_000,
        hasGaps: true,
      }),
    ).toBe(28);
    expect(
      computeProgressPercent({
        completedUnits: 10,
        totalUnits: 10,
        failedUnits: 1,
      }),
    ).toBe(99);
    expect(computeProgressPercent({})).toBeNull();

    // Seeking back to 0s skips already-completed window 0 and moves to window 1.
    scheduler.notifySeek(0);
    expect(scheduler.nextWindowIndex()).toBe(1);
  });

  it("clamps and persists floating panel geometry while restoring automatic typography", async () => {
    stubChromeStorage();
    expect(
      clampPanelDimensions({
        width: 9999,
        height: 9999,
        viewportWidth: 600,
        viewportHeight: 500,
      }),
    ).toEqual({ width: 584, height: 300 });
    expect(clampPanelFontSize(4)).toBe(12);
    expect(clampPanelFontSize(120)).toBe(96);

    await saveFloatingPanelPosition({
      xRatio: 0.25,
      yRatio: 0.75,
      width: 500,
      height: 180,
      fontSize: 20,
    });
    const loaded = await getFloatingPanelPosition();
    expect(loaded).toEqual({
      xRatio: 0.25,
      yRatio: 0.75,
      width: 500,
      height: 180,
    });
    expect(loaded).not.toHaveProperty("fontSize");
    expect(clampPanelPosition({ xRatio: -1, yRatio: 5 })).toMatchObject({
      xRatio: 0,
      yRatio: 1,
      width: 420,
    });
  });
});
