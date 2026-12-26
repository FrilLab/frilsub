import { describe, expect, it, vi } from "vitest";
import { runBatchTranscriptionJob } from "../lib/stt/pipeline";
import {
  createWhisperLocalSttEngine,
  type WhisperWorkerAdapter,
} from "../lib/stt/whisper-engine";
import {
  cacheKeyForArtifact,
  createLocalOnlyModelFetch,
  deleteWhisperModelCache,
  isWhisperModelCached,
  normalizeWhisperLanguage,
  resolvePinnedArtifactPath,
  STT_ENGINE_LOST,
  sha256Hex,
  storedWhisperModelBytes,
  verifyArtifactIntegrity,
  WHISPER_BASE_Q8_ARTIFACTS,
  WHISPER_BASE_Q8_CACHE_NAME,
  WHISPER_BASE_Q8_ENGINE_ID,
  WHISPER_BASE_Q8_REMOTE_BASE,
  WHISPER_BASE_Q8_TOTAL_BYTES,
} from "../lib/stt/whisper-model";
import {
  normalizeWhisperOutput,
  type WhisperWorkerRequest,
  type WhisperWorkerResponse,
} from "../lib/stt/whisper-worker";
import { createSyntheticToneFixture } from "../lib/stt-poc/audio";
import type { ExtractedAudioSource } from "../types/audio";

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
    async has(name: string): Promise<boolean> {
      return stores.has(name);
    },
    async delete(name: string): Promise<boolean> {
      return stores.delete(name);
    },
  } as unknown as CacheStorage;
}

async function seedMockWhisperCache(cacheStorage: CacheStorage): Promise<void> {
  const cache = await cacheStorage.open(WHISPER_BASE_Q8_CACHE_NAME);
  for (const artifact of WHISPER_BASE_Q8_ARTIFACTS) {
    await cache.put(
      cacheKeyForArtifact(artifact.path),
      new Response("cached", { status: 200 }),
    );
  }
}

describe("Whisper Base Q8 local STT model manifest and integrity (#91)", () => {
  it("pins multilingual Whisper languages and exact artifact metadata", () => {
    expect(normalizeWhisperLanguage("en-US")).toBe("en");
    expect(normalizeWhisperLanguage("ko-KR")).toBe("ko");
    expect(normalizeWhisperLanguage("ja")).toBe("ja");
    expect(normalizeWhisperLanguage("es-MX")).toBe("es");
    expect(normalizeWhisperLanguage("fr-FR")).toBe("fr");
    expect(normalizeWhisperLanguage("de")).toBe("de");
    expect(normalizeWhisperLanguage("zh-Hant")).toBe("zh");
    expect(normalizeWhisperLanguage("xx")).toBeNull();

    expect(WHISPER_BASE_Q8_ARTIFACTS).toHaveLength(7);
    expect(WHISPER_BASE_Q8_TOTAL_BYTES).toBe(79_664_191);
    expect(
      resolvePinnedArtifactPath(
        "chrome-extension://abc/models/onnx-community/whisper-base/onnx/encoder_model_quantized.onnx",
      ),
    ).toBe("onnx/encoder_model_quantized.onnx");
    expect(
      resolvePinnedArtifactPath(
        "chrome-extension://abc/models/onnx-community/whisper-base/unlisted.onnx",
      ),
    ).toBeNull();
  });

  it("verifies SHA-256 artifact integrity and rejects tampered payloads", async () => {
    const sample = new TextEncoder().encode("whisper-integrity-check");
    const hash = await sha256Hex(sample);
    const artifact = {
      path: "config.json",
      bytes: sample.byteLength,
      sha256: hash,
      contentType: "application/json",
    };
    expect(await verifyArtifactIntegrity(artifact, sample)).toBe(true);
    const tampered = new Uint8Array(sample);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    expect(await verifyArtifactIntegrity(artifact, tampered)).toBe(false);
  });

  it("serves only local /ort/ assets and verified cached model artifacts with zero remote requests", async () => {
    const cacheStorage = createMemoryCacheStorage();
    await seedMockWhisperCache(cacheStorage);
    const nativeFetch = vi.fn(
      async () => new Response("wasm-bytes", { status: 200 }),
    );
    const localFetch = createLocalOnlyModelFetch(
      "chrome-extension://test-ext",
      cacheStorage,
      nativeFetch,
    );

    // Local bundled ONNX runtime asset allowed.
    const ortRes = await localFetch(
      "/ort/ort-wasm-simd-threaded.asyncify.wasm",
    );
    expect(ortRes.status).toBe(200);
    expect(nativeFetch).toHaveBeenCalledTimes(1);

    // Cached model artifact served from Cache API with ZERO native fetch calls.
    const modelRes = await localFetch(
      "/models/onnx-community/whisper-base/config.json",
    );
    expect(modelRes.status).toBe(200);
    expect(await modelRes.text()).toBe("cached");
    expect(nativeFetch).toHaveBeenCalledTimes(1);

    // Arbitrary remote URL or unpinned file is blocked (404, zero network calls).
    const blocked = await localFetch("https://huggingface.co/evil/model.onnx");
    expect(blocked.status).toBe(404);
    expect(nativeFetch).toHaveBeenCalledTimes(1);

    // Deleting model cache clears local readiness cleanly.
    expect(await isWhisperModelCached(cacheStorage)).toBe(true);
    expect(await storedWhisperModelBytes(cacheStorage)).toBe(
      WHISPER_BASE_Q8_TOTAL_BYTES,
    );
    await deleteWhisperModelCache(cacheStorage);
    expect(await isWhisperModelCached(cacheStorage)).toBe(false);
    expect(await storedWhisperModelBytes(cacheStorage)).toBe(0);
  });

  it("downloads only data files that cannot run as code", () => {
    for (const artifact of WHISPER_BASE_Q8_ARTIFACTS) {
      expect(artifact.path).toMatch(/\.(json|onnx)$/);
      expect(["application/json", "application/octet-stream"]).toContain(
        artifact.contentType,
      );
    }
    expect(WHISPER_BASE_Q8_REMOTE_BASE).toMatch(
      /^https:\/\/huggingface\.co\/onnx-community\/whisper-base\/resolve\/[0-9a-f]{40}\/$/,
    );
  });

  it("normalizes genuine Whisper segment timestamps accurately and handles approximate/unavailable cases", () => {
    const accurate = normalizeWhisperOutput(
      {
        text: "Hello world",
        chunks: [
          { text: " Hello", timestamp: [0.25, 1.5] },
          { text: " world ", timestamp: [1.5, 2.75] },
        ],
      },
      3_000,
    );
    expect(accurate).toEqual({
      timingProvenance: "accurate",
      segments: [
        { startOffsetMs: 250, endOffsetMs: 1_500, text: "Hello" },
        { startOffsetMs: 1_500, endOffsetMs: 2_750, text: "world" },
      ],
    });

    const missingEnd = normalizeWhisperOutput(
      {
        text: "Partial",
        chunks: [{ text: "Partial", timestamp: [0.5, null] }],
      },
      2_000,
    );
    expect(missingEnd.timingProvenance).toBe("approximate");
    expect(missingEnd.segments[0]).toEqual({
      startOffsetMs: 500,
      endOffsetMs: 2_000,
      text: "Partial",
    });

    const untimed = normalizeWhisperOutput({ text: "No timestamps" }, 2_000);
    expect(untimed.timingProvenance).toBe("unavailable");
    expect(untimed.segments[0]).toEqual({
      startOffsetMs: null,
      endOffsetMs: null,
      text: "No timestamps",
    });
  });

  it("performs passive checks without network and runs batch worker transcription with cleanup and cancellation", async () => {
    const cacheStorage = createMemoryCacheStorage();
    const fetchMock = vi.fn();
    const terminate = vi.fn();

    const createMockWorker = (): WhisperWorkerAdapter => {
      const worker: WhisperWorkerAdapter = {
        onmessage: null,
        onerror: null,
        terminate,
        postMessage(message: WhisperWorkerRequest) {
          queueMicrotask(() => {
            let response: WhisperWorkerResponse;
            if (message.type === "init") {
              response = {
                id: message.id,
                ok: true,
                type: "init",
                backend: "webgpu",
              };
            } else if (message.type === "transcribe") {
              response = {
                id: message.id,
                ok: true,
                type: "transcribe",
                output: {
                  timingProvenance: "accurate",
                  segments: [
                    {
                      startOffsetMs: 100,
                      endOffsetMs: 1_200,
                      text: "테스트 자막",
                    },
                  ],
                },
              };
            } else {
              response = { id: message.id, ok: true, type: "dispose" };
            }
            worker.onmessage?.({
              data: response,
            } as MessageEvent<WhisperWorkerResponse>);
          });
        },
      };
      return worker;
    };

    const engine = createWhisperLocalSttEngine({
      cacheStorage,
      fetchImpl: fetchMock as unknown as typeof fetch,
      createWorker: createMockWorker,
    });

    // Passive availability check before download must report downloadable with ZERO network calls.
    const before = await engine.checkAvailability("ko");
    expect(before).toMatchObject({
      engineId: WHISPER_BASE_Q8_ENGINE_ID,
      state: "downloadable",
      modelSizeBytes: WHISPER_BASE_Q8_TOTAL_BYTES,
    });
    expect(fetchMock).not.toHaveBeenCalled();

    // prepare() must NOT implicitly download weights without the explicit downloadModel() action.
    const uncachedPrep = await engine.prepare({ language: "ko" });
    expect(uncachedPrep.ok).toBe(false);
    if (!uncachedPrep.ok) {
      expect(uncachedPrep.capability.state).toBe("downloadable");
    }
    expect(fetchMock).not.toHaveBeenCalled();

    // Unsupported language returns unavailable cleanly; auto and multilingual codes are supported.
    const unsupportedLang = await engine.checkAvailability("xx");
    expect(unsupportedLang.state).toBe("unavailable");
    expect(unsupportedLang.reasonCode).toBe("unsupported_language");
    const autoBefore = await engine.checkAvailability("auto");
    expect(autoBefore.state).toBe("downloadable");
    const spanishBefore = await engine.checkAvailability("es");
    expect(spanishBefore.state).toBe("downloadable");

    // Seed verified cache -> ready -> run full batch pipeline!
    await seedMockWhisperCache(cacheStorage);
    const afterCache = await engine.checkAvailability("ko");
    expect(afterCache.state).toBe("ready");

    const fixture = createSyntheticToneFixture({
      durationSec: 3,
      segments: [{ startSec: 0.5, endSec: 2.0 }],
    });
    const audio: ExtractedAudioSource = {
      id: "audio-whisper-1",
      sourceType: "local-file",
      name: "ko-sample.wav",
      format: "wav",
      kind: "local-file",
      timelineOffsetMs: 0,
      durationMs: 3_000,
      sampleRate: fixture.sampleRate,
      originalChannels: 1,
      byteLength: fixture.wavBuffer.byteLength,
      samples: fixture.samples,
      intervals: [],
      speechIntervalCount: 1,
      silenceIntervalCount: 2,
      silenceRatio: 0.5,
    };

    const job = await runBatchTranscriptionJob(audio, {
      language: "ko",
      engine,
    });
    expect(job.ok).toBe(true);
    if (!job.ok) return;
    expect(job.timingProvenance).toBe("accurate");
    expect(job.track.origin).toBe("generated");
    expect(job.track.plainText).toBe("테스트 자막");
    expect(job.track.generated?.engineId).toBe("whisper-base-q8:webgpu");
    expect(terminate).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("goes on in a new worker when one dies, and gives up after a few", async () => {
    const cacheStorage = createMemoryCacheStorage();
    await seedMockWhisperCache(cacheStorage);
    const run = async (deaths: number) => {
      let started = 0;
      const gpuAllowed: (boolean | undefined)[] = [];
      const engine = createWhisperLocalSttEngine({
        cacheStorage,
        createWorker: () => {
          started += 1;
          const dies = started <= deaths;
          const worker: WhisperWorkerAdapter = {
            onmessage: null,
            onerror: null,
            terminate: () => undefined,
            postMessage(message: WhisperWorkerRequest) {
              queueMicrotask(() => {
                if (message.type === "transcribe" && dies) {
                  worker.onerror?.({ message: "out of memory" } as ErrorEvent);
                  return;
                }
                if (message.type === "init") {
                  gpuAllowed.push(message.preferWebGpu);
                }
                worker.onmessage?.({
                  data:
                    message.type === "init"
                      ? {
                          id: message.id,
                          ok: true,
                          type: "init",
                          backend: "wasm",
                        }
                      : {
                          id: message.id,
                          ok: true,
                          type: "transcribe",
                          output: {
                            timingProvenance: "accurate",
                            segments: [
                              {
                                startOffsetMs: 0,
                                endOffsetMs: 900,
                                text: "ok",
                              },
                            ],
                          },
                        },
                } as MessageEvent<WhisperWorkerResponse>);
              });
            },
          };
          return worker;
        },
      });
      const prepared = await engine.prepare({ language: "ko" });
      if (!prepared.ok) throw new Error("unavailable");
      const samples = new Float32Array(16_000).fill(0.1);
      const output = await prepared.session
        .transcribeChunk({
          samples,
          sampleRate: 16_000,
          language: "ko",
          chunkIndex: 0,
          sourceStartMs: 0,
          sourceEndMs: 1_000,
        } as never)
        .catch((error: Error) => error.message);
      return { output, started, gpuAllowed, samples };
    };

    const recovered = await run(1);
    expect(recovered.output).toMatchObject({ segments: [{ text: "ok" }] });
    expect(recovered.started).toBe(2);
    expect(recovered.gpuAllowed[1]).toBe(false);
    expect(recovered.samples[0]).toBeCloseTo(0.1);

    const lost = await run(99);
    expect(lost.output).toBe(STT_ENGINE_LOST);
    expect(lost.started).toBe(3);
  });
});
