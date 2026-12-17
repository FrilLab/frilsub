import { describe, expect, it, vi } from "vitest";
import type { ChromeAIGlobalScope } from "../lib/ai/types";
import {
  createStableCueId,
  type ProgressiveJobSnapshot,
  runProgressiveSubtitleJob,
  selectProgressiveStrategy,
} from "../lib/stt/progressive-pipeline";
import { createSyntheticToneFixture } from "../lib/stt-poc/audio";
import type { ExtractedAudioSource } from "../types/audio";
import type { LocalSttEngine } from "../types/stt";

function makeLongAudio(durationSec = 10): ExtractedAudioSource {
  const fixture = createSyntheticToneFixture({
    durationSec,
    segments: [
      { startSec: 0.2, endSec: 3.2 },
      { startSec: 3.4, endSec: 6.4 },
      { startSec: 6.6, endSec: 9.6 },
    ],
  });
  return {
    id: "audio-prog-1",
    sourceType: "detected-resource",
    name: "lecture-10s.wav",
    format: "wav",
    kind: "standalone",
    timelineOffsetMs: 5_000,
    durationMs: durationSec * 1000,
    sampleRate: fixture.sampleRate,
    originalChannels: 1,
    byteLength: fixture.wavBuffer.byteLength,
    samples: fixture.samples,
    intervals: [],
    speechIntervalCount: 3,
    silenceIntervalCount: 1,
    silenceRatio: 0.1,
  };
}

describe("Progressive subtitle generation and translation pipeline (#109)", () => {
  it("generates deterministic source-time cue IDs and picks safe sequential fallback on WASM or low-memory devices", () => {
    expect(createStableCueId(1000, 2500, 0)).toBe("cue-1000-2500");
    expect(createStableCueId(1000, 2500, 1)).toBe("cue-1000-2500-1");
    expect(createStableCueId(null, null, 2)).toBe("cue-untimed-2");

    expect(
      selectProgressiveStrategy({
        requested: "auto",
        engineId: "whisper-base-q8:wasm",
        deviceMemoryGb: 8,
      }),
    ).toBe("sequential");
    expect(
      selectProgressiveStrategy({
        requested: "auto",
        engineId: "whisper-base-q8:webgpu",
        deviceMemoryGb: 4,
      }),
    ).toBe("sequential");
    expect(
      selectProgressiveStrategy({
        requested: "auto",
        engineId: "whisper-base-q8:webgpu",
        deviceMemoryGb: 8,
      }),
    ).toBe("pipelined");
  });

  it("emits finalized original and translated cues before full job completion using a single reused translator session", async () => {
    const snapshots: ProgressiveJobSnapshot[] = [];
    const createTranslator = vi.fn(async () => ({
      translate: async (text: string) => `[KO] ${text}`,
      destroy: destroyTranslator,
    }));
    const destroyTranslator = vi.fn();
    const destroyStt = vi.fn();
    const scope: ChromeAIGlobalScope = {
      document: {},
      Translator: {
        availability: async () => "available",
        create: createTranslator,
      },
    };

    const sttOrder: string[] = [];
    const engine: LocalSttEngine = {
      id: "whisper-base-q8",
      checkAvailability: async () => ({
        engineId: "whisper-base-q8",
        state: "ready",
        timingProvenance: "accurate",
      }),
      prepare: async () => ({
        ok: true,
        session: {
          engineId: "whisper-base-q8:webgpu",
          timingProvenance: "accurate",
          detectLanguage: async () => ({
            status: "detected",
            language: "es",
            probability: 0.96,
            candidates: [{ language: "es", probability: 0.96 }],
            mixedOrUncertain: false,
          }),
          transcribeChunk: async (input) => {
            sttOrder.push(`stt-${input.chunkIndex}`);
            await new Promise((r) => setTimeout(r, 15));
            return {
              timingProvenance: "accurate",
              segments: [
                {
                  startOffsetMs: 100,
                  endOffsetMs: 1_200,
                  text: `Hola chunk ${input.chunkIndex}`,
                },
              ],
            };
          },
          destroy: destroyStt,
        },
      }),
    };

    const result = await runProgressiveSubtitleJob(makeLongAudio(10), {
      mode: "generate-and-translate",
      sourceLanguage: "auto",
      targetLanguage: "ko",
      engine,
      scope,
      deviceMemoryGb: 8,
      chunking: { targetChunkMs: 3_500, maxChunkMs: 4_000, overlapMs: 500 },
      onSnapshot: (snap) => snapshots.push(snap),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.isPartial).toBe(false);
    expect(result.outputLanguage).toBe("es");
    expect(result.routeKind).toBe("direct");
    expect(createTranslator).toHaveBeenCalledTimes(1);
    expect(destroyTranslator).toHaveBeenCalledTimes(1);
    expect(destroyStt).toHaveBeenCalledTimes(1);

    // At least one snapshot emitted finalized original cues BEFORE all chunks finished.
    const earlyOriginal = snapshots.find(
      (s) => s.completedOriginalCues > 0 && s.completedChunks < s.totalChunks,
    );
    expect(earlyOriginal).toBeDefined();
    expect(result.snapshot.timeToFirstOriginalMs).not.toBeNull();
    expect(result.snapshot.timeToFirstTranslatedMs).not.toBeNull();

    if (
      result.track.timing === "timed" &&
      result.translatedTrack?.timing === "timed"
    ) {
      expect(result.track.cues.length).toBeGreaterThanOrEqual(2);
      expect(result.translatedTrack.cues.map((c) => c.id)).toEqual(
        result.track.cues.map((c) => c.id),
      );
      expect(result.translatedTrack.cues[0]?.text).toContain("[KO]");
    }
  });

  it("resolves the automatic target after speech-language detection before preparing translation", async () => {
    const detectedTargets: string[] = [];
    const translatorPairs: Array<{
      sourceLanguage: string;
      targetLanguage: string;
    }> = [];
    const engine: LocalSttEngine = {
      id: "test-target-resolution",
      checkAvailability: async () => ({
        engineId: "test-target-resolution",
        state: "ready",
        timingProvenance: "accurate",
      }),
      prepare: async () => ({
        ok: true,
        session: {
          engineId: "test-target-resolution:webgpu",
          timingProvenance: "accurate",
          detectLanguage: async () => ({
            status: "detected",
            language: "es",
            probability: 0.97,
            candidates: [{ language: "es", probability: 0.97 }],
            mixedOrUncertain: false,
          }),
          transcribeChunk: async (input) => ({
            timingProvenance: "accurate",
            segments: [
              {
                text: "Hola",
                startOffsetMs: 100,
                endOffsetMs: Math.min(1500, input.durationMs),
              },
            ],
          }),
          destroy: async () => undefined,
        },
      }),
    };
    const scope: ChromeAIGlobalScope = {
      Translator: {
        availability: async () => "available",
        create: async (pair) => {
          translatorPairs.push(pair);
          return {
            translate: async (text) => `[JA] ${text}`,
            destroy: async () => undefined,
          };
        },
      },
    };

    const result = await runProgressiveSubtitleJob(makeLongAudio(4), {
      mode: "generate-and-translate",
      sourceLanguage: "auto",
      targetLanguage: "ko",
      resolveTargetLanguage: async (sourceLanguage) => {
        detectedTargets.push(sourceLanguage);
        return "ja";
      },
      engine,
      scope,
      executionStrategy: "sequential",
      chunking: { targetChunkMs: 3_000, maxChunkMs: 4_000, overlapMs: 0 },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(detectedTargets).toEqual(["es"]);
    expect(translatorPairs).toHaveLength(1);
    expect(translatorPairs[0]).toMatchObject({
      sourceLanguage: "es",
      targetLanguage: "ja",
    });
    expect(result.translatedTrack?.language).toBe("ja");
  });

  it("holds overlap-zone boundary cues until reconciled so duplicates are never published as final", async () => {
    const snapshots: ProgressiveJobSnapshot[] = [];
    const engine: LocalSttEngine = {
      id: "test-overlap",
      checkAvailability: async () => ({
        engineId: "test-overlap",
        state: "ready",
        timingProvenance: "accurate",
      }),
      prepare: async () => ({
        ok: true,
        session: {
          engineId: "test-overlap:webgpu",
          timingProvenance: "accurate",
          transcribeChunk: async (input) => {
            if (input.chunkIndex === 0) {
              return {
                timingProvenance: "accurate",
                segments: [
                  { startOffsetMs: 100, endOffsetMs: 1500, text: "First safe" },
                  {
                    startOffsetMs: 2800,
                    endOffsetMs: 3900,
                    text: "welcome to the show",
                  },
                ],
              };
            }
            return {
              timingProvenance: "accurate",
              segments: [
                {
                  startOffsetMs: 100,
                  endOffsetMs: 1400,
                  text: "to the show right now",
                },
              ],
            };
          },
          destroy: () => undefined,
        },
      }),
    };

    const continuousFixture = createSyntheticToneFixture({
      durationSec: 7,
      segments: [{ startSec: 0.2, endSec: 6.8 }],
    });
    const continuousAudio: ExtractedAudioSource = {
      ...makeLongAudio(7),
      samples: continuousFixture.samples,
      byteLength: continuousFixture.wavBuffer.byteLength,
    };

    const result = await runProgressiveSubtitleJob(continuousAudio, {
      mode: "generate-only",
      sourceLanguage: "en",
      engine,
      chunking: { targetChunkMs: 3_500, maxChunkMs: 4_000, overlapMs: 1_000 },
      onSnapshot: (s) => snapshots.push(s),
    });

    expect(result.ok).toBe(true);
    if (!result.ok || result.track.timing !== "timed") return;
    // "to the show" duplicate at chunk 0/1 overlap is cleanly trimmed.
    expect(result.track.cues.map((c) => c.text)).toEqual([
      "First safe",
      "welcome to the show",
      "right now",
    ]);
    // After chunk 0 alone (before chunk 1 ran), only "First safe" was published!
    const afterChunk0 = snapshots.find(
      (s) => s.completedChunks === 0 && s.completedOriginalCues > 0,
    );
    expect(afterChunk0?.originalTrack?.plainText).toBe("First safe");
  });

  it("enforces bounded translation queue backpressure and skips already completed chunks on resume", async () => {
    let activeTranslates = 0;
    let maxConcurrentTranslates = 0;
    const scope: ChromeAIGlobalScope = {
      document: {},
      Translator: {
        availability: async () => "available",
        create: async () => ({
          translate: async (text: string) => {
            activeTranslates += 1;
            maxConcurrentTranslates = Math.max(
              maxConcurrentTranslates,
              activeTranslates,
            );
            await new Promise((r) => setTimeout(r, 20));
            activeTranslates -= 1;
            return `T:${text}`;
          },
          destroy: vi.fn(),
        }),
      },
    };

    const seenChunkIndices: number[] = [];
    const engine: LocalSttEngine = {
      id: "test-bp",
      checkAvailability: async () => ({
        engineId: "test-bp",
        state: "ready",
        timingProvenance: "accurate",
      }),
      prepare: async () => ({
        ok: true,
        session: {
          engineId: "test-bp:webgpu",
          timingProvenance: "accurate",
          transcribeChunk: async (input) => {
            seenChunkIndices.push(input.chunkIndex);
            return {
              timingProvenance: "accurate",
              segments: [
                {
                  startOffsetMs: 100,
                  endOffsetMs: 900,
                  text: `Seg ${input.chunkIndex}`,
                },
              ],
            };
          },
          destroy: () => undefined,
        },
      }),
    };

    const result = await runProgressiveSubtitleJob(makeLongAudio(10), {
      mode: "generate-and-translate",
      sourceLanguage: "en",
      targetLanguage: "ko",
      engine,
      scope,
      executionStrategy: "pipelined",
      maxQueuedBatches: 1,
      skipChunkIndices: new Set([0]),
      initialCues: [
        {
          id: "cue-5100-5900",
          sourceIndex: 0,
          startMs: 5100,
          endMs: 5900,
          text: "Cached chunk 0",
        },
      ],
      initialTranslations: new Map([["cue-5100-5900", "T:Cached chunk 0"]]),
      chunking: { targetChunkMs: 3_500, maxChunkMs: 4_000, overlapMs: 500 },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Chunk 0 was skipped (not reprocessed!).
    expect(seenChunkIndices).not.toContain(0);
    expect(maxConcurrentTranslates).toBe(1);
    if (result.track.timing === "timed") {
      expect(result.track.cues[0]?.text).toBe("Cached chunk 0");
    }
  });

  it("preserves already finalized partial output cleanly when cancelled mid-job", async () => {
    const controller = new AbortController();
    const destroyStt = vi.fn();
    const destroyTr = vi.fn();

    const scope: ChromeAIGlobalScope = {
      document: {},
      Translator: {
        availability: async () => "available",
        create: async () => ({
          translate: async (t: string) => `KO:${t}`,
          destroy: destroyTr,
        }),
      },
    };

    const engine: LocalSttEngine = {
      id: "test-cancel-partial",
      checkAvailability: async () => ({
        engineId: "test-cancel-partial",
        state: "ready",
        timingProvenance: "accurate",
      }),
      prepare: async () => ({
        ok: true,
        session: {
          engineId: "test-cancel-partial:wasm",
          timingProvenance: "accurate",
          transcribeChunk: async (input) => {
            if (input.chunkIndex === 1) {
              controller.abort();
              throw new DOMException("Aborted", "AbortError");
            }
            return {
              timingProvenance: "accurate",
              segments: [
                { startOffsetMs: 100, endOffsetMs: 1000, text: "First line" },
              ],
            };
          },
          destroy: destroyStt,
        },
      }),
    };

    const result = await runProgressiveSubtitleJob(makeLongAudio(10), {
      mode: "generate-and-translate",
      sourceLanguage: "en",
      targetLanguage: "ko",
      engine,
      scope,
      signal: controller.signal,
      chunking: { targetChunkMs: 3_500, maxChunkMs: 4_000, overlapMs: 500 },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.cancelled).toBe(true);
    expect(result.isPartial).toBe(true);
    expect(result.snapshot.strategyUsed).toBe("sequential");
    expect(result.track.plainText).toBe("First line");
    expect(result.translatedTrack?.plainText).toBe("KO:First line");
    expect(destroyStt).toHaveBeenCalledTimes(1);
    expect(destroyTr).toHaveBeenCalledTimes(1);
  });

  it("preserves held boundary cues on cancellation even when no earlier non-boundary cue was finalized yet", async () => {
    const controller = new AbortController();
    const continuousFixture = createSyntheticToneFixture({
      durationSec: 7,
      segments: [{ startSec: 0.2, endSec: 6.8 }],
    });
    const continuousAudio: ExtractedAudioSource = {
      ...makeLongAudio(7),
      samples: continuousFixture.samples,
      byteLength: continuousFixture.wavBuffer.byteLength,
    };

    const engine: LocalSttEngine = {
      id: "test-cancel-boundary-only",
      checkAvailability: async () => ({
        engineId: "test-cancel-boundary-only",
        state: "ready",
        timingProvenance: "accurate",
      }),
      prepare: async () => ({
        ok: true,
        session: {
          engineId: "test-cancel-boundary-only:wasm",
          timingProvenance: "accurate",
          transcribeChunk: async (input) => {
            if (input.chunkIndex === 0) {
              // Speech exists only inside chunk 0's trailing overlap window
              return {
                timingProvenance: "accurate",
                segments: [
                  {
                    startOffsetMs: Math.max(0, input.durationMs - 600),
                    endOffsetMs: input.durationMs,
                    text: "Trailing overlap speech",
                  },
                ],
              };
            }
            controller.abort();
            throw new DOMException("Aborted", "AbortError");
          },
          destroy: () => undefined,
        },
      }),
    };

    const result = await runProgressiveSubtitleJob(continuousAudio, {
      mode: "generate-only",
      sourceLanguage: "en",
      engine,
      signal: controller.signal,
      chunking: { targetChunkMs: 3_500, maxChunkMs: 4_000, overlapMs: 1_000 },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.cancelled).toBe(true);
    expect(result.isPartial).toBe(true);
    expect(result.track.plainText).toBe("Trailing overlap speech");
    expect(result.snapshot.generatedThroughMs).toBeGreaterThan(5_000);
  });

  it("prioritizes upcoming playback intervals first while preserving chronological cue ordering", async () => {
    const processedChunkOrder: number[] = [];
    const scope: ChromeAIGlobalScope = {
      document: {},
      Translator: {
        availability: async () => "available",
        create: async () => ({
          translate: async (text: string) => `KO:${text}`,
          destroy: () => undefined,
        }),
      },
    };
    const engine: LocalSttEngine = {
      id: "test-priority:webgpu",
      checkAvailability: async () => ({
        engineId: "test-priority:webgpu",
        state: "ready",
        timingProvenance: "accurate",
      }),
      prepare: async () => ({
        ok: true,
        session: {
          engineId: "test-priority:webgpu",
          timingProvenance: "accurate",
          transcribeChunk: async (input) => {
            processedChunkOrder.push(input.chunkIndex);
            return {
              timingProvenance: "accurate",
              segments: [
                {
                  startOffsetMs: 100,
                  endOffsetMs: 900,
                  text: `Chunk ${input.chunkIndex}`,
                },
              ],
            };
          },
          destroy: () => undefined,
        },
      }),
    };

    const result = await runProgressiveSubtitleJob(makeLongAudio(10), {
      mode: "generate-and-translate",
      sourceLanguage: "en",
      targetLanguage: "ko",
      // makeLongAudio has timelineOffsetMs = 5_000, so 12_500 targets chunk 2+
      priorityStartMs: 12_500,
      engine,
      scope,
      chunking: { targetChunkMs: 3_500, maxChunkMs: 4_000, overlapMs: 500 },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Chunk covering 12.5s must be processed BEFORE chunk 0.
    expect(processedChunkOrder[0]).toBeGreaterThan(0);
    expect(processedChunkOrder).toContain(0);
    // Finalized tracks remain strictly sorted chronologically.
    expect(result.track.timing).toBe("timed");
    if (result.track.timing === "timed") {
      for (let i = 1; i < result.track.cues.length; i += 1) {
        const prev = result.track.cues[i - 1];
        const curr = result.track.cues[i];
        if (prev && curr) {
          expect(curr.startMs).toBeGreaterThanOrEqual(prev.startMs);
        }
      }
    }
    expect(result.translatedTrack?.timing).toBe("timed");
  });
});
