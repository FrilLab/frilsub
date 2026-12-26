import type {
  LocalSttCapability,
  LocalSttChunkInput,
  LocalSttChunkOutput,
  LocalSttEngine,
  LocalSttLanguageDetectInput,
  LocalSttLanguageDetectionResult,
  LocalSttSession,
} from "../../types/stt";
import { timed } from "../timing";
import {
  deleteWhisperModelCache,
  downloadWhisperModel,
  isAutoSpeechLanguage,
  isWhisperModelCached,
  normalizeWhisperLanguage,
  STT_ENGINE_LOST,
  STT_INTERRUPTED,
  WHISPER_BASE_Q8_ENGINE_ID,
  WHISPER_BASE_Q8_TOTAL_BYTES,
  type WhisperSupportedLanguage,
} from "./whisper-model";
import type {
  WhisperWorkerRequest,
  WhisperWorkerResponse,
} from "./whisper-worker";

export interface WhisperWorkerAdapter {
  postMessage(message: WhisperWorkerRequest, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<WhisperWorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

export interface CreateWhisperEngineOptions {
  readonly preferWebGpu?: boolean;
  readonly createWorker?: () => WhisperWorkerAdapter;
  readonly cacheStorage?: CacheStorage;
  readonly fetchImpl?: typeof fetch;
}

function isBrowserWhisperRuntimeSupported(): boolean {
  return (
    typeof WebAssembly === "object" &&
    typeof Worker === "function" &&
    typeof caches !== "undefined" &&
    typeof crypto?.subtle?.digest === "function"
  );
}

function defaultCreateWorker(): WhisperWorkerAdapter {
  return new Worker(new URL("./whisper-worker.ts", import.meta.url), {
    type: "module",
  }) as unknown as WhisperWorkerAdapter;
}

/**
 * Threads for recognition on the processor, or 1 where threads are not
 * available. Half the cores leaves the fast ones to the video and the page;
 * beyond four, this model gets slower.
 */
export function recognitionThreads(
  scope: {
    readonly crossOriginIsolated?: boolean;
    readonly navigator?: { readonly hardwareConcurrency?: number };
  } = globalThis,
): number {
  if (!scope.crossOriginIsolated) return 1;
  const cores = scope.navigator?.hardwareConcurrency ?? 1;
  return Math.max(1, Math.min(4, Math.ceil(cores / 2)));
}

/**
 * From this many threads on, the processor ran this 8-bit model faster than the
 * GPU. With fewer, a GPU is tried first.
 */
const MIN_THREADS_BEFORE_GPU = 3;

/**
 * A worker that runs out of memory can die without any event. No piece of sound
 * takes a slow computer this long. Counted in steps, so that the time a
 * computer sleeps is not counted.
 */
const ANSWER_CHECK_MS = 10_000;
const MAX_ANSWER_CHECKS = 24;
/** New workers in one job; one that keeps dying will not get better. */
const MAX_RESTARTS = 2;

type WorkerPayload =
  | {
      readonly type: "init";
      readonly preferWebGpu: boolean;
      readonly threads: number;
      readonly stopFlag?: Int32Array | undefined;
    }
  | {
      readonly type: "detectLanguage";
      readonly samples: Float32Array;
      readonly sampleRate: number;
    }
  | {
      readonly type: "transcribe";
      readonly samples: Float32Array;
      readonly durationMs: number;
      readonly language: WhisperSupportedLanguage;
    }
  | { readonly type: "dispose" };

/**
 * The worker computes without a break and receives no message meanwhile, so it
 * reads shared memory instead. That needs a cross-origin isolated page; without
 * one a chunk is simply finished.
 */
function createStopFlag(): Int32Array | undefined {
  return globalThis.crossOriginIsolated &&
    typeof SharedArrayBuffer === "function"
    ? new Int32Array(new SharedArrayBuffer(4))
    : undefined;
}

const isAbortError = (error: unknown): boolean =>
  error instanceof DOMException && error.name === "AbortError";

class WorkerRpcClient {
  readonly stopFlag = createStopFlag();
  private nextId = 1;
  private disposed = false;
  private failure: Error | null = null;
  private readonly pending = new Map<
    number,
    {
      resolve: (value: WhisperWorkerResponse) => void;
      reject: (error: Error) => void;
    }
  >();

  constructor(private readonly worker: WhisperWorkerAdapter) {
    this.worker.onmessage = (event) => {
      const response = event.data;
      const entry = this.pending.get(response.id);
      if (!entry) return;
      this.pending.delete(response.id);
      if (response.ok) entry.resolve(response);
      else entry.reject(new Error(response.error));
    };
    this.worker.onerror = (event) => {
      this.fail(new Error(event.message || "Whisper worker error"));
    };
  }

  /** The worker died by itself, and was not closed or cancelled. */
  get lost(): boolean {
    return this.failure !== null;
  }

  /** Gives the worker up; `lost` tells so from now on. */
  fail(error: Error): void {
    if (this.disposed) return;
    this.failure = error;
    this.failAll(error);
    this.terminate();
  }

  private failAll(error: Error): void {
    for (const entry of this.pending.values()) {
      entry.reject(error);
    }
    this.pending.clear();
  }

  request(
    payload: WorkerPayload,
    options?: {
      signal?: AbortSignal;
      interrupt?: AbortSignal;
      transfer?: Transferable[];
    },
  ): Promise<WhisperWorkerResponse> {
    if (this.disposed) {
      return Promise.reject(
        this.failure ?? new Error("Whisper worker already disposed"),
      );
    }
    if (options?.signal?.aborted) {
      return Promise.reject(new DOMException("Aborted", "AbortError"));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        settled();
        this.pending.delete(id);
        this.terminate();
        reject(new DOMException("Aborted", "AbortError"));
      };
      const onInterrupt = () => {
        if (this.stopFlag) Atomics.store(this.stopFlag, 0, id);
      };
      options?.signal?.addEventListener("abort", onAbort, { once: true });
      options?.interrupt?.addEventListener("abort", onInterrupt, {
        once: true,
      });
      let checks = 0;
      const watch = setInterval(() => {
        checks += 1;
        if (checks >= MAX_ANSWER_CHECKS) {
          this.fail(new Error("Whisper worker does not answer"));
        }
      }, ANSWER_CHECK_MS);
      const settled = () => {
        clearInterval(watch);
        options?.signal?.removeEventListener("abort", onAbort);
        options?.interrupt?.removeEventListener("abort", onInterrupt);
      };
      this.pending.set(id, {
        resolve: (value) => {
          settled();
          resolve(value);
        },
        reject: (error) => {
          settled();
          reject(error);
        },
      });
      if (options?.interrupt?.aborted) onInterrupt();
      const message = { ...payload, id } as WhisperWorkerRequest;
      this.worker.postMessage(message, options?.transfer);
    });
  }

  async destroy(): Promise<void> {
    if (this.disposed) return;
    try {
      await Promise.race([
        this.request({ type: "dispose" }),
        new Promise((resolve) => setTimeout(resolve, 1_500)),
      ]);
    } catch {
      // Ignore secondary errors during teardown.
    } finally {
      this.terminate();
    }
  }

  terminate(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.failAll(new DOMException("Aborted", "AbortError"));
    this.worker.onmessage = null;
    this.worker.onerror = null;
    try {
      this.worker.terminate();
    } catch {
      // Ignore already terminated worker.
    }
  }
}

export function createWhisperLocalSttEngine(
  options: CreateWhisperEngineOptions = {},
): LocalSttEngine {
  const preferWebGpu = options.preferWebGpu ?? true;
  const createWorker = options.createWorker ?? defaultCreateWorker;
  const cacheStorage = options.cacheStorage;
  const fetchImpl = options.fetchImpl;

  const checkAvailability = async (
    language: string,
  ): Promise<LocalSttCapability> => {
    if (
      !isAutoSpeechLanguage(language) &&
      !normalizeWhisperLanguage(language)
    ) {
      return {
        engineId: WHISPER_BASE_Q8_ENGINE_ID,
        state: "unavailable",
        timingProvenance: "unavailable",
        reasonCode: "unsupported_language",
        detail: `Whisper Base Q8 does not support language: ${language}.`,
      };
    }

    if (!options.createWorker && !isBrowserWhisperRuntimeSupported()) {
      return {
        engineId: WHISPER_BASE_Q8_ENGINE_ID,
        state: "unsupported",
        timingProvenance: "unavailable",
        reasonCode: "unsupported_browser",
        detail:
          "Local Whisper transcription requires WebAssembly, Web Workers, Cache API, and SubtleCrypto.",
      };
    }

    const cached = await isWhisperModelCached(cacheStorage);
    if (cached) {
      return {
        engineId: WHISPER_BASE_Q8_ENGINE_ID,
        state: "ready",
        timingProvenance: "accurate",
        modelSizeBytes: WHISPER_BASE_Q8_TOTAL_BYTES,
      };
    }

    return {
      engineId: WHISPER_BASE_Q8_ENGINE_ID,
      state: "downloadable",
      timingProvenance: "accurate",
      modelSizeBytes: WHISPER_BASE_Q8_TOTAL_BYTES,
    };
  };

  const downloadModel = async (dlOptions: {
    signal?: AbortSignal;
    onStateChange?: (capability: LocalSttCapability) => void;
  }): Promise<LocalSttCapability> => {
    if (!options.createWorker && !isBrowserWhisperRuntimeSupported()) {
      const unsupported: LocalSttCapability = {
        engineId: WHISPER_BASE_Q8_ENGINE_ID,
        state: "unsupported",
        timingProvenance: "unavailable",
        reasonCode: "unsupported_browser",
      };
      dlOptions.onStateChange?.(unsupported);
      return unsupported;
    }

    dlOptions.onStateChange?.({
      engineId: WHISPER_BASE_Q8_ENGINE_ID,
      state: "downloading",
      timingProvenance: "accurate",
      modelSizeBytes: WHISPER_BASE_Q8_TOTAL_BYTES,
      progress: 0,
    });

    try {
      await downloadWhisperModel({
        ...(dlOptions.signal ? { signal: dlOptions.signal } : {}),
        ...(cacheStorage ? { cacheStorage } : {}),
        ...(fetchImpl ? { fetchImpl } : {}),
        onProgress: ({ stage, loadedBytes, totalBytes }) => {
          dlOptions.onStateChange?.({
            engineId: WHISPER_BASE_Q8_ENGINE_ID,
            state: "downloading",
            timingProvenance: "accurate",
            modelSizeBytes: totalBytes,
            loadedBytes,
            downloadStage: stage,
            progress: loadedBytes / totalBytes,
          });
        },
      });
      const ready: LocalSttCapability = {
        engineId: WHISPER_BASE_Q8_ENGINE_ID,
        state: "ready",
        timingProvenance: "accurate",
        modelSizeBytes: WHISPER_BASE_Q8_TOTAL_BYTES,
        progress: 1,
      };
      dlOptions.onStateChange?.(ready);
      return ready;
    } catch (error) {
      const isAbort =
        dlOptions.signal?.aborted ||
        (error instanceof DOMException && error.name === "AbortError");
      if (isAbort) {
        const current = await checkAvailability("en");
        dlOptions.onStateChange?.(current);
        return current;
      }
      const isIntegrity =
        error instanceof Error && error.message === "model_integrity_failed";
      const failed: LocalSttCapability = {
        engineId: WHISPER_BASE_Q8_ENGINE_ID,
        state: "failure",
        timingProvenance: "unavailable",
        modelSizeBytes: WHISPER_BASE_Q8_TOTAL_BYTES,
        reasonCode: isIntegrity
          ? "model_integrity_failed"
          : "model_download_failed",
        detail: error instanceof Error ? error.message : String(error),
      };
      dlOptions.onStateChange?.(failed);
      return failed;
    }
  };

  return {
    id: WHISPER_BASE_Q8_ENGINE_ID,
    checkAvailability,
    downloadModel,
    async deleteModel(): Promise<void> {
      await deleteWhisperModelCache(cacheStorage);
    },
    async prepare(prepOptions) {
      const autoMode = isAutoSpeechLanguage(prepOptions.language);
      const lang = autoMode
        ? null
        : normalizeWhisperLanguage(prepOptions.language);
      if (!autoMode && !lang) {
        const capability = await checkAvailability(prepOptions.language);
        prepOptions.onStateChange?.(capability);
        return { ok: false, capability };
      }

      const checkTag = lang ?? "auto";
      const initial = await checkAvailability(checkTag);
      if (initial.state !== "ready") {
        // Require the explicit downloadModel() user action before downloading weights.
        prepOptions.onStateChange?.(initial);
        return { ok: false, capability: initial };
      }

      const start = async (threads: number, tryGpu: boolean) => {
        const client = new WorkerRpcClient(createWorker());
        try {
          const reply = await client.request(
            {
              type: "init",
              preferWebGpu: preferWebGpu && tryGpu,
              threads,
              stopFlag: client.stopFlag,
            },
            prepOptions.signal ? { signal: prepOptions.signal } : undefined,
          );
          if (!reply.ok || reply.type !== "init") {
            throw new Error("Unexpected Whisper worker init response");
          }
          return { client, backend: reply.backend };
        } catch (error) {
          client.terminate();
          throw error;
        }
      };
      try {
        // A failed start leaves the runtime unusable, so retry in a new worker.
        const threads = recognitionThreads();
        let active = await start(
          threads,
          threads < MIN_THREADS_BEFORE_GPU,
        ).catch((error: unknown) => {
          if (threads === 1 || prepOptions.signal?.aborted) throw error;
          return start(1, true);
        });
        const { backend } = active;
        prepOptions.onStateChange?.({
          engineId: WHISPER_BASE_Q8_ENGINE_ID,
          state: "ready",
          timingProvenance: "accurate",
          backend,
          modelSizeBytes: WHISPER_BASE_Q8_TOTAL_BYTES,
        });

        let restarts = 0;
        /** Asks the worker, and once it died, a new one on the processor. */
        const request = async (
          // The samples are transferred, so each attempt needs its own copy and
          // the caller's buffer stays safe to clear.
          payload: () => Extract<WorkerPayload, { samples: Float32Array }>,
          requestOptions?: { signal?: AbortSignal; interrupt?: AbortSignal },
        ): Promise<WhisperWorkerResponse> => {
          while (true) {
            if (active.client.lost) {
              if (restarts >= MAX_RESTARTS) throw new Error(STT_ENGINE_LOST);
              restarts += 1;
              active = await start(1, false).catch((error: unknown) => {
                if (isAbortError(error)) throw error;
                throw new Error(STT_ENGINE_LOST);
              });
            }
            const message = payload();
            try {
              return await active.client.request(message, {
                ...requestOptions,
                transfer: [message.samples.buffer as ArrayBuffer],
              });
            } catch (error) {
              // A lost GPU answers every later request with an error too.
              if (
                active.backend === "webgpu" &&
                !isAbortError(error) &&
                !(error instanceof Error && error.message === STT_INTERRUPTED)
              ) {
                active.client.fail(error as Error);
              }
              if (!active.client.lost) throw error;
            }
          }
        };

        const session: LocalSttSession = {
          engineId: `${WHISPER_BASE_Q8_ENGINE_ID}:${backend}`,
          timingProvenance: "accurate",
          async detectLanguage(
            input: LocalSttLanguageDetectInput,
            detectOptions?: { signal?: AbortSignal },
          ): Promise<LocalSttLanguageDetectionResult> {
            const reply = await timed("detect-language", () =>
              request(
                () => ({
                  type: "detectLanguage",
                  samples: new Float32Array(input.samples),
                  sampleRate: input.sampleRate,
                }),
                detectOptions,
              ),
            );
            if (!reply.ok || reply.type !== "detectLanguage") {
              throw new Error(
                "Unexpected Whisper worker detectLanguage response",
              );
            }
            return reply.detection;
          },
          async transcribeChunk(
            input: LocalSttChunkInput,
            chunkOptions?: { signal?: AbortSignal; interrupt?: AbortSignal },
          ): Promise<LocalSttChunkOutput> {
            const chunkLang = normalizeWhisperLanguage(input.language) ?? lang;
            if (!chunkLang) {
              throw new Error(
                `Unsupported Whisper speech language: ${input.language}`,
              );
            }
            const reply = await timed("recognize", () =>
              request(
                () => ({
                  type: "transcribe",
                  samples: new Float32Array(input.samples),
                  durationMs: input.durationMs,
                  language: chunkLang,
                }),
                chunkOptions,
              ),
            );
            if (!reply.ok || reply.type !== "transcribe") {
              throw new Error("Unexpected Whisper worker transcribe response");
            }
            return reply.output;
          },
          destroy: () => active.client.destroy(),
        };

        return { ok: true, session };
      } catch (error) {
        const isAbort =
          prepOptions.signal?.aborted ||
          (error instanceof DOMException && error.name === "AbortError");
        if (isAbort) {
          const capability = await checkAvailability(checkTag);
          prepOptions.onStateChange?.(capability);
          return { ok: false, capability, cancelled: true };
        }
        const failed: LocalSttCapability = {
          engineId: WHISPER_BASE_Q8_ENGINE_ID,
          state: "failure",
          timingProvenance: "unavailable",
          reasonCode: "device_unavailable",
          detail: error instanceof Error ? error.message : String(error),
        };
        prepOptions.onStateChange?.(failed);
        return { ok: false, capability: failed };
      }
    },
  };
}
