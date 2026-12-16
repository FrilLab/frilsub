import { describe, expect, it, vi } from "vitest";
import {
  formatWhisperLanguageLabel,
  isAutoSpeechLanguage,
  normalizeWhisperLanguage,
  WHISPER_AUTO_LANGUAGE,
  WHISPER_CATALOG_LANGUAGES,
  WHISPER_SUPPORTED_LANGUAGES,
} from "../lib/stt/languages";
import { runBatchTranscriptionJob } from "../lib/stt/pipeline";
import {
  createWhisperLocalSttEngine,
  type WhisperWorkerAdapter,
} from "../lib/stt/whisper-engine";
import {
  cacheKeyForArtifact,
  WHISPER_BASE_Q8_ARTIFACTS,
  WHISPER_BASE_Q8_CACHE_NAME,
} from "../lib/stt/whisper-model";
import {
  classifyWhisperLanguageLogits,
  type WhisperWorkerRequest,
  type WhisperWorkerResponse,
} from "../lib/stt/whisper-worker";
import { createSyntheticToneFixture } from "../lib/stt-poc/audio";
import type { ExtractedAudioSource } from "../types/audio";
import type {
  LocalSttEngine,
  LocalSttLanguageDetectionResult,
} from "../types/stt";

function makeAudioSource(options?: {
  durationSec?: number;
  segments?: Array<{ startSec: number; endSec: number }>;
}): ExtractedAudioSource {
  const durationSec = options?.durationSec ?? 6;
  const fixture = createSyntheticToneFixture({
    durationSec,
    segments: options?.segments ?? [
      { startSec: 0.5, endSec: 2.0 },
      { startSec: 3.5, endSec: 5.0 },
    ],
  });
  return {
    id: "audio-ml-1",
    sourceType: "local-file",
    name: "multilingual.wav",
    format: "wav",
    kind: "local-file",
    timelineOffsetMs: 0,
    durationMs: durationSec * 1000,
    sampleRate: fixture.sampleRate,
    originalChannels: 1,
    byteLength: fixture.wavBuffer.byteLength,
    samples: fixture.samples,
    intervals: [],
    speechIntervalCount: options?.segments?.length ?? 2,
    silenceIntervalCount: 1,
    silenceRatio: 0.3,
  };
}

function createMemoryCacheStorage(): CacheStorage {
  const stores = new Map<string, Map<string, Response>>();
  return {
    async open(name: string): Promise<Cache> {
      let store = stores.get(name);
      if (!store) {
        store = new Map();
        stores.set(name, store);
      }
      return {
        match: async (req: RequestInfo | URL) => {
          const key = typeof req === "string" ? req : req.toString();
          return store.get(key)?.clone();
        },
        put: async (req: RequestInfo | URL, res: Response) => {
          const key = typeof req === "string" ? req : req.toString();
          store.set(key, res.clone());
        },
      } as unknown as Cache;
    },
    async delete(name: string): Promise<boolean> {
      return stores.delete(name);
    },
  } as unknown as CacheStorage;
}

describe("Multilingual Whisper catalog and automatic speech language detection (#107)", () => {
  it("normalizes BCP-47 tags, aliases, Whisper tokens, and rejects unsupported codes", () => {
    expect(WHISPER_SUPPORTED_LANGUAGES.length).toBe(99);
    for (const required of ["en", "ko", "ja", "es", "fr", "de", "pt", "zh"]) {
      expect(WHISPER_CATALOG_LANGUAGES).toContain(required);
    }

    expect(isAutoSpeechLanguage("auto")).toBe(true);
    expect(isAutoSpeechLanguage("AUTO")).toBe(true);
    expect(isAutoSpeechLanguage("")).toBe(true);
    expect(isAutoSpeechLanguage(undefined)).toBe(true);
    expect(isAutoSpeechLanguage("es")).toBe(false);

    expect(normalizeWhisperLanguage("es-MX")).toBe("es");
    expect(normalizeWhisperLanguage("zh-Hant")).toBe("zh");
    expect(normalizeWhisperLanguage("pt-BR")).toBe("pt");
    expect(normalizeWhisperLanguage("<|fr|>")).toBe("fr");
    expect(normalizeWhisperLanguage("German")).toBe("de");
    expect(normalizeWhisperLanguage("fil-PH")).toBe("tl");
    expect(normalizeWhisperLanguage("iw")).toBe("he");
    expect(normalizeWhisperLanguage("nb-NO")).toBe("no");
    expect(normalizeWhisperLanguage("auto")).toBeNull();
    expect(normalizeWhisperLanguage("xx")).toBeNull();
    expect(normalizeWhisperLanguage("klingon")).toBeNull();

    // Localized display names are distinct from speech language code.
    expect(formatWhisperLanguageLabel("es", "en").toLowerCase()).toContain(
      "span",
    );
    expect(formatWhisperLanguageLabel("es", "ko")).toContain("스페인어");
    expect(formatWhisperLanguageLabel("es", "ja")).toContain("スペイン語");
  });

  it("classifies Whisper decoder language logits honestly with uncertainty thresholds", () => {
    const langToId = {
      "<|en|>": 0,
      "<|es|>": 1,
      "<|fr|>": 2,
      "<|ko|>": 3,
    };

    // Confident Spanish detection
    const confident = classifyWhisperLanguageLogits(
      [1.0, 5.5, 0.5, 0.2],
      langToId,
    );
    expect(confident.status).toBe("detected");
    expect(confident.language).toBe("es");
    expect(confident.probability).toBeGreaterThan(0.95);
    expect(confident.mixedOrUncertain).toBe(false);

    // Close ambiguity between Spanish and French
    const ambiguous = classifyWhisperLanguageLogits(
      [0.1, 3.0, 2.8, 0.1],
      langToId,
    );
    expect(ambiguous.status).toBe("uncertain");
    expect(ambiguous.language).toBe("es");
    expect(ambiguous.mixedOrUncertain).toBe(true);

    // Uniform flat distribution (cannot determine language)
    const flat = classifyWhisperLanguageLogits([1.0, 1.0, 1.0, 1.0], langToId);
    expect(flat.status).toBe("uncertain");
    expect(flat.mixedOrUncertain).toBe(true);

    // Empty logits
    const empty = classifyWhisperLanguageLogits([], langToId);
    expect(empty.status).toBe("unknown");
    expect(empty.language).toBeNull();
    expect(empty.probability).toBeNull();
  });

  it("runs local acoustic detection in Auto mode, reuses inferred language across chunks, and records provenance", async () => {
    const detectedEvents: LocalSttLanguageDetectionResult[] = [];
    const seenChunkLanguages: string[] = [];
    const detectLanguage = vi.fn(
      async (): Promise<LocalSttLanguageDetectionResult> => ({
        status: "detected",
        language: "es",
        probability: 0.94,
        candidates: [
          { language: "es", probability: 0.94 },
          { language: "pt", probability: 0.04 },
        ],
        mixedOrUncertain: false,
      }),
    );

    const engine: LocalSttEngine = {
      id: "test-auto-whisper",
      checkAvailability: async () => ({
        engineId: "test-auto-whisper",
        state: "ready",
        timingProvenance: "accurate",
      }),
      prepare: async () => ({
        ok: true,
        session: {
          engineId: "test-auto-whisper",
          timingProvenance: "accurate",
          detectLanguage,
          transcribeChunk: async (input) => {
            seenChunkLanguages.push(input.language);
            return {
              timingProvenance: "accurate",
              segments: [
                {
                  startOffsetMs: 50,
                  endOffsetMs: Math.min(input.durationMs, 1_000),
                  text: `Hola segmento ${input.chunkIndex}`,
                },
              ],
            };
          },
          destroy: () => undefined,
        },
      }),
    };

    const result = await runBatchTranscriptionJob(makeAudioSource(), {
      language: WHISPER_AUTO_LANGUAGE,
      engine,
      onLanguageDetected: (d) => detectedEvents.push(d),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(detectLanguage).toHaveBeenCalledTimes(1);
    expect(seenChunkLanguages).toEqual(["es", "es"]);
    expect(result.languageMode).toBe("auto");
    expect(result.requestedLanguage).toBe("auto");
    expect(result.outputLanguage).toBe("es");
    expect(result.track.language).toBe("es");
    expect(result.track.generated).toMatchObject({
      languageMode: "auto",
      requestedLanguage: "auto",
      detectedLanguage: "es",
      detectedLanguageProbability: 0.94,
      outputLanguage: "es",
    });
    expect(result.track.generated?.languageUncertain).toBeUndefined();
    expect(detectedEvents).toHaveLength(1);
  });

  it("skips language detection on silence-only audio and returns empty without fabricating a language", async () => {
    const detectLanguage = vi.fn();
    const prepare = vi.fn();
    const engine: LocalSttEngine = {
      id: "test-silence",
      checkAvailability: async () => ({
        engineId: "test-silence",
        state: "ready",
        timingProvenance: "accurate",
      }),
      prepare,
    };

    const silentAudio = makeAudioSource({ durationSec: 3, segments: [] });
    const result = await runBatchTranscriptionJob(silentAudio, {
      language: "auto",
      engine,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe("empty");
    expect(result.errorCode).toBe("stt_no_speech");
    expect(prepare).not.toHaveBeenCalled();
    expect(detectLanguage).not.toHaveBeenCalled();
  });

  it("returns language_required rather than silently forcing English when auto detection is unavailable or unknown", async () => {
    const noDetectEngine: LocalSttEngine = {
      id: "test-no-detect",
      checkAvailability: async () => ({
        engineId: "test-no-detect",
        state: "ready",
        timingProvenance: "accurate",
      }),
      prepare: async () => ({
        ok: true,
        session: {
          engineId: "test-no-detect",
          timingProvenance: "accurate",
          transcribeChunk: async () => ({
            timingProvenance: "accurate",
            segments: [],
          }),
          destroy: () => undefined,
        },
      }),
    };

    const res1 = await runBatchTranscriptionJob(makeAudioSource(), {
      language: "auto",
      engine: noDetectEngine,
    });
    expect(res1.ok).toBe(false);
    if (!res1.ok) {
      expect(res1.status).toBe("language_required");
      expect(res1.errorCode).toBe("stt_language_required");
    }

    // Manual override succeeds immediately without calling detectLanguage.
    const manualEngine: LocalSttEngine = {
      id: "test-manual-override",
      checkAvailability: async () => ({
        engineId: "test-manual-override",
        state: "ready",
        timingProvenance: "accurate",
      }),
      prepare: async () => ({
        ok: true,
        session: {
          engineId: "test-manual-override",
          timingProvenance: "accurate",
          detectLanguage: vi.fn(),
          transcribeChunk: async (input) => ({
            timingProvenance: "accurate",
            segments: [
              {
                startOffsetMs: 0,
                endOffsetMs: 1000,
                text: `Bonjour (${input.language})`,
              },
            ],
          }),
          destroy: () => undefined,
        },
      }),
    };

    const res2 = await runBatchTranscriptionJob(makeAudioSource(), {
      language: "fr",
      engine: manualEngine,
    });
    expect(res2.ok).toBe(true);
    if (res2.ok) {
      expect(res2.languageMode).toBe("manual");
      expect(res2.requestedLanguage).toBe("fr");
      expect(res2.outputLanguage).toBe("fr");
      expect(res2.track.language).toBe("fr");
      expect(res2.track.generated?.detectedLanguage).toBeUndefined();
    }
  });

  it("flags mixed-language recordings as uncertain and supports cancellation during worker detectLanguage", async () => {
    let detectCall = 0;
    const mixedEngine: LocalSttEngine = {
      id: "test-mixed",
      checkAvailability: async () => ({
        engineId: "test-mixed",
        state: "ready",
        timingProvenance: "accurate",
      }),
      prepare: async () => ({
        ok: true,
        session: {
          engineId: "test-mixed",
          timingProvenance: "accurate",
          detectLanguage: async () => {
            detectCall += 1;
            return detectCall === 1
              ? {
                  status: "detected",
                  language: "es",
                  probability: 0.72,
                  candidates: [{ language: "es", probability: 0.72 }],
                  mixedOrUncertain: false,
                }
              : {
                  status: "detected",
                  language: "en",
                  probability: 0.88,
                  candidates: [{ language: "en", probability: 0.88 }],
                  mixedOrUncertain: false,
                };
          },
          transcribeChunk: async () => ({
            timingProvenance: "accurate",
            segments: [{ startOffsetMs: 0, endOffsetMs: 800, text: "Hola" }],
          }),
          destroy: () => undefined,
        },
      }),
    };

    const mixedResult = await runBatchTranscriptionJob(makeAudioSource(), {
      language: "auto",
      engine: mixedEngine,
    });
    expect(mixedResult.ok).toBe(true);
    if (mixedResult.ok) {
      expect(mixedResult.track.generated?.languageUncertain).toBe(true);
      expect(mixedResult.languageDetection?.reason).toBe(
        "mixed_language_detected",
      );
    }

    // Verify Whisper worker RPC supports detectLanguage + cancellation
    const cacheStorage = createMemoryCacheStorage();
    const cache = await cacheStorage.open(WHISPER_BASE_Q8_CACHE_NAME);
    for (const artifact of WHISPER_BASE_Q8_ARTIFACTS) {
      await cache.put(
        cacheKeyForArtifact(artifact.path),
        new Response("ok", { status: 200 }),
      );
    }
    const controller = new AbortController();
    const terminate = vi.fn();
    const workerEngine = createWhisperLocalSttEngine({
      cacheStorage,
      createWorker: () => {
        const worker: WhisperWorkerAdapter = {
          onmessage: null,
          onerror: null,
          terminate,
          postMessage(msg: WhisperWorkerRequest) {
            queueMicrotask(() => {
              if (msg.type === "init") {
                worker.onmessage?.({
                  data: { id: msg.id, ok: true, type: "init", backend: "wasm" },
                } as MessageEvent<WhisperWorkerResponse>);
              } else if (msg.type === "detectLanguage") {
                controller.abort();
              }
            });
          },
        };
        return worker;
      },
    });

    const cancelled = await runBatchTranscriptionJob(makeAudioSource(), {
      language: "auto",
      engine: workerEngine,
      signal: controller.signal,
    });
    expect(cancelled.ok).toBe(false);
    if (!cancelled.ok) {
      expect(cancelled.status).toBe("cancelled");
    }
    expect(terminate).toHaveBeenCalledTimes(1);
  });
});
