import {
  type AutomaticSpeechRecognitionPipeline,
  env,
  pipeline,
} from "@huggingface/transformers";
import type {
  LocalSttChunkOutput,
  LocalSttSegmentOutput,
} from "../../types/stt";
import {
  createLocalOnlyModelFetch,
  WHISPER_BASE_Q8_MODEL_ID,
  WHISPER_LANGUAGE_NAMES,
  type WhisperSupportedLanguage,
} from "./whisper-model";

export type WhisperWorkerRequest =
  | {
      readonly id: number;
      readonly type: "init";
      readonly preferWebGpu: boolean;
    }
  | {
      readonly id: number;
      readonly type: "transcribe";
      readonly samples: Float32Array;
      readonly durationMs: number;
      readonly language: WhisperSupportedLanguage;
    }
  | {
      readonly id: number;
      readonly type: "dispose";
    };

export type WhisperWorkerResponse =
  | {
      readonly id: number;
      readonly ok: true;
      readonly type: "init";
      readonly backend: "webgpu" | "wasm";
    }
  | {
      readonly id: number;
      readonly ok: true;
      readonly type: "transcribe";
      readonly output: LocalSttChunkOutput;
    }
  | {
      readonly id: number;
      readonly ok: true;
      readonly type: "dispose";
    }
  | {
      readonly id: number;
      readonly ok: false;
      readonly error: string;
    };

let activePipeline: AutomaticSpeechRecognitionPipeline | null = null;
let activeBackend: "webgpu" | "wasm" | null = null;

function configureLocalRuntime(): void {
  const origin = self.location.origin;
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = "/models/";
  env.useBrowserCache = false;
  env.useCustomCache = false;
  env.fetch = createLocalOnlyModelFetch(origin);

  const wasmEnv = env.backends?.onnx?.wasm;
  if (wasmEnv) {
    // Keep single-threaded SIMD WASM inside MV3 without SharedArrayBuffer/COOP.
    // Leave wasmPaths unset so ONNX Runtime Web uses the Vite-bundled local WASM asset.
    wasmEnv.numThreads = 1;
    wasmEnv.proxy = false;
  }
}

async function hasWebGpuAdapter(): Promise<boolean> {
  const nav = globalThis.navigator as Navigator & {
    gpu?: { requestAdapter(): Promise<unknown | null> };
  };
  if (!nav?.gpu || typeof nav.gpu.requestAdapter !== "function") {
    return false;
  }
  try {
    const adapter = await nav.gpu.requestAdapter();
    return adapter !== null;
  } catch {
    return false;
  }
}

async function initializePipeline(
  preferWebGpu: boolean,
): Promise<"webgpu" | "wasm"> {
  if (activePipeline && activeBackend) {
    return activeBackend;
  }
  configureLocalRuntime();

  const tryWebGpu = preferWebGpu && (await hasWebGpuAdapter());
  const devices: Array<"webgpu" | "wasm"> = tryWebGpu
    ? ["webgpu", "wasm"]
    : ["wasm"];

  let lastError: unknown;
  for (const device of devices) {
    try {
      const created = await pipeline(
        "automatic-speech-recognition",
        WHISPER_BASE_Q8_MODEL_ID,
        {
          device,
          dtype: "q8",
          local_files_only: true,
        },
      );
      activePipeline = created;
      activeBackend = device;
      return device;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error("Failed to initialize local Whisper Base Q8 pipeline.");
}

interface RawWhisperChunk {
  readonly text?: string;
  readonly timestamp?: readonly [number | null, number | null];
}

interface RawWhisperResult {
  readonly text?: string;
  readonly chunks?: readonly RawWhisperChunk[];
}

export function normalizeWhisperOutput(
  raw: RawWhisperResult,
  chunkDurationMs: number,
): LocalSttChunkOutput {
  const rawChunks = Array.isArray(raw.chunks) ? raw.chunks : [];
  const segments: LocalSttSegmentOutput[] = [];
  let hasMissingEnd = false;
  let hasUnavailableTimestamp = false;

  for (const item of rawChunks) {
    const text = (item.text ?? "").trim();
    if (!text) continue;
    const startSec = item.timestamp?.[0];
    const endSec = item.timestamp?.[1];

    if (
      typeof startSec !== "number" ||
      !Number.isFinite(startSec) ||
      startSec < 0
    ) {
      hasUnavailableTimestamp = true;
      segments.push({ startOffsetMs: null, endOffsetMs: null, text });
      continue;
    }

    const startOffsetMs = Math.max(
      0,
      Math.min(chunkDurationMs, Math.round(startSec * 1000)),
    );
    if (
      typeof endSec === "number" &&
      Number.isFinite(endSec) &&
      endSec >= startSec
    ) {
      const endOffsetMs = Math.max(
        startOffsetMs,
        Math.min(chunkDurationMs, Math.round(endSec * 1000)),
      );
      segments.push({ startOffsetMs, endOffsetMs, text });
    } else {
      hasMissingEnd = true;
      segments.push({
        startOffsetMs,
        endOffsetMs: Math.max(startOffsetMs, chunkDurationMs),
        text,
      });
    }
  }

  if (segments.length === 0) {
    const fallbackText = (raw.text ?? "").trim();
    if (!fallbackText) {
      return { timingProvenance: "accurate", segments: [] };
    }
    return {
      timingProvenance: "unavailable",
      segments: [
        { startOffsetMs: null, endOffsetMs: null, text: fallbackText },
      ],
    };
  }

  return {
    timingProvenance: hasUnavailableTimestamp
      ? "unavailable"
      : hasMissingEnd
        ? "approximate"
        : "accurate",
    segments,
  };
}

async function disposeActivePipeline(): Promise<void> {
  const current = activePipeline;
  activePipeline = null;
  activeBackend = null;
  if (current) {
    try {
      await current.dispose();
    } catch {
      // Ignore secondary disposal errors.
    }
  }
}

if (typeof self !== "undefined" && typeof self.postMessage === "function") {
  self.onmessage = (event: MessageEvent<WhisperWorkerRequest>) => {
    const req = event.data;
    void (async () => {
      try {
        if (req.type === "init") {
          const backend = await initializePipeline(req.preferWebGpu);
          const reply: WhisperWorkerResponse = {
            id: req.id,
            ok: true,
            type: "init",
            backend,
          };
          self.postMessage(reply);
          return;
        }
        if (req.type === "transcribe") {
          if (!activePipeline) {
            throw new Error("Whisper pipeline is not initialized.");
          }
          try {
            const raw = (await activePipeline(req.samples, {
              language: WHISPER_LANGUAGE_NAMES[req.language],
              task: "transcribe",
              return_timestamps: true,
              chunk_length_s: 30,
              stride_length_s: 5,
            })) as RawWhisperResult;
            const output = normalizeWhisperOutput(raw, req.durationMs);
            const reply: WhisperWorkerResponse = {
              id: req.id,
              ok: true,
              type: "transcribe",
              output,
            };
            self.postMessage(reply);
          } finally {
            try {
              req.samples.fill(0);
            } catch {
              // Ignore detached buffer.
            }
          }
          return;
        }
        if (req.type === "dispose") {
          await disposeActivePipeline();
          const reply: WhisperWorkerResponse = {
            id: req.id,
            ok: true,
            type: "dispose",
          };
          self.postMessage(reply);
        }
      } catch (error) {
        const reply: WhisperWorkerResponse = {
          id: req.id,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
        self.postMessage(reply);
      }
    })();
  };
}
