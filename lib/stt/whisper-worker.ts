import {
  type AutomaticSpeechRecognitionPipeline,
  env,
  LogitsProcessor,
  LogitsProcessorList,
  pipeline,
  Tensor,
} from "@huggingface/transformers";
import type {
  LocalSttChunkOutput,
  LocalSttHearing,
  LocalSttLanguageCandidate,
  LocalSttLanguageDetectionResult,
  LocalSttSegmentOutput,
} from "../../types/stt";
import { DecodingWatch, withoutLoop } from "./decoding-watch";
import {
  createLocalOnlyModelFetch,
  normalizeWhisperLanguage,
  STT_INTERRUPTED,
  WHISPER_BASE_Q8_MODEL_ID,
  WHISPER_LANGUAGE_NAMES,
  type WhisperSupportedLanguage,
} from "./whisper-model";

export type WhisperWorkerRequest =
  | {
      readonly id: number;
      readonly type: "init";
      readonly preferWebGpu: boolean;
      /** More than one needs a cross-origin isolated page. */
      readonly threads: number;
      /** Holds the id of a transcription to give up, see `createStopFlag`. */
      readonly stopFlag?: Int32Array | undefined;
    }
  | {
      readonly id: number;
      readonly type: "detectLanguage";
      readonly samples: Float32Array;
      readonly sampleRate: number;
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
      readonly type: "detectLanguage";
      readonly detection: LocalSttLanguageDetectionResult;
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

const THREADED_INIT_TIMEOUT_MS = 10_000;

let activePipeline: AutomaticSpeechRecognitionPipeline | null = null;
let activeBackend: "webgpu" | "wasm" | null = null;
let stopFlag: Int32Array | undefined;

/**
 * Ends a transcription between two words once nobody needs it any more. The
 * library does not pass stopping criteria on to Whisper, but it does pass this.
 * On a GPU the break would leave buffers behind, so there the window finishes.
 */
class StopOnRequest extends LogitsProcessor {
  constructor(private readonly id: number) {
    super();
  }

  override _call(_inputIds: bigint[][], logits: Tensor): Tensor {
    if (
      activeBackend === "wasm" &&
      stopFlag &&
      Atomics.load(stopFlag, 0) === this.id
    ) {
      throw new Error(STT_INTERRUPTED);
    }
    return logits;
  }
}

function configureLocalRuntime(threads: number): void {
  const origin = self.location.origin;
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = "/models/";
  env.useBrowserCache = false;
  env.useCustomCache = false;
  env.fetch = createLocalOnlyModelFetch(origin);

  const wasmEnv = env.backends?.onnx?.wasm;
  if (wasmEnv) {
    // Leave wasmPaths unset so ONNX Runtime Web uses the Vite-bundled local WASM asset.
    wasmEnv.numThreads = threads;
    // Threads that never start must not leave the job waiting forever.
    if (threads > 1) wasmEnv.initTimeout = THREADED_INIT_TIMEOUT_MS;
    wasmEnv.proxy = false;
  }
}

async function hasWebGpuAdapter(): Promise<boolean> {
  const nav = globalThis.navigator as Navigator & {
    gpu?: {
      requestAdapter(): Promise<unknown>;
    };
  };
  if (!nav?.gpu || typeof nav.gpu.requestAdapter !== "function") {
    return false;
  }
  try {
    const adapter = (await nav.gpu.requestAdapter()) as {
      readonly isFallbackAdapter?: boolean;
      readonly info?: { readonly isFallbackAdapter?: boolean };
    } | null;
    // A software adapter draws on the processor, slower than using it directly.
    return Boolean(
      adapter &&
        !(adapter.info?.isFallbackAdapter ?? adapter.isFallbackAdapter),
    );
  } catch {
    return false;
  }
}

async function initializePipeline(
  preferWebGpu: boolean,
  threads: number,
): Promise<"webgpu" | "wasm"> {
  if (activePipeline && activeBackend) {
    return activeBackend;
  }
  configureLocalRuntime(threads);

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

const CONFIDENT_LANGUAGE_PROBABILITY = 0.5;
const CLEAR_MARGIN_THRESHOLD = 0.7;
const MIN_CLEAR_MARGIN = 0.15;
const MINIMUM_USABLE_LANGUAGE_PROBABILITY = 0.25;
const MAX_LANGUAGE_DETECT_SAMPLES = 16_000 * 30;

/**
 * Classifies Whisper's first-step decoder logits over `lang_to_id` tokens
 * using exact softmax probabilities without fabricating confidence scores.
 */
export function classifyWhisperLanguageLogits(
  logits: ArrayLike<number>,
  langToId: Readonly<Record<string, number>>,
): LocalSttLanguageDetectionResult {
  const entries: Array<{ language: WhisperSupportedLanguage; logit: number }> =
    [];
  let maxLogit = Number.NEGATIVE_INFINITY;

  for (const [token, tokenId] of Object.entries(langToId)) {
    if (
      typeof tokenId !== "number" ||
      !Number.isInteger(tokenId) ||
      tokenId < 0 ||
      tokenId >= logits.length
    ) {
      continue;
    }
    const language = normalizeWhisperLanguage(token);
    if (!language) continue;
    const logit = Number(logits[tokenId]);
    if (!Number.isFinite(logit)) continue;
    entries.push({ language, logit });
    if (logit > maxLogit) maxLogit = logit;
  }

  if (entries.length === 0 || !Number.isFinite(maxLogit)) {
    return {
      status: "unknown",
      language: null,
      probability: null,
      candidates: [],
      mixedOrUncertain: true,
      reason: "no_valid_language_logits",
    };
  }

  let expSum = 0;
  const exps = entries.map((entry) => {
    const value = Math.exp(entry.logit - maxLogit);
    expSum += value;
    return value;
  });

  if (!Number.isFinite(expSum) || expSum <= 0) {
    return {
      status: "unknown",
      language: null,
      probability: null,
      candidates: [],
      mixedOrUncertain: true,
      reason: "invalid_softmax",
    };
  }

  const ranked: LocalSttLanguageCandidate[] = entries
    .map((entry, index) => ({
      language: entry.language,
      probability: (exps[index] ?? 0) / expSum,
    }))
    .sort((a, b) => b.probability - a.probability);

  const top = ranked[0];
  const runnerUp = ranked[1];
  const topCandidates = ranked.slice(0, 3);

  if (!top || top.probability < MINIMUM_USABLE_LANGUAGE_PROBABILITY) {
    return {
      status: "unknown",
      language: null,
      probability: top ? top.probability : null,
      candidates: topCandidates,
      mixedOrUncertain: true,
      reason: "low_confidence",
    };
  }

  const margin = runnerUp ? top.probability - runnerUp.probability : 1;
  const uncertain =
    top.probability < CONFIDENT_LANGUAGE_PROBABILITY ||
    (top.probability < CLEAR_MARGIN_THRESHOLD && margin < MIN_CLEAR_MARGIN);

  return {
    status: uncertain ? "uncertain" : "detected",
    language: top.language,
    probability: top.probability,
    candidates: topCandidates,
    mixedOrUncertain: uncertain,
    ...(uncertain ? { reason: "ambiguous_language_distribution" } : {}),
  };
}

interface DisposableTensorLike {
  readonly data: ArrayLike<number>;
  readonly dims?: readonly number[];
  dispose?: () => void;
}

interface WhisperRuntimeModelLike {
  readonly generation_config?: {
    readonly decoder_start_token_id?: number;
    readonly lang_to_id?: Record<string, number>;
    readonly eos_token_id?: number | readonly number[];
    readonly no_timestamps_token_id?: number;
  } | null;
  forward?: (inputs: Record<string, unknown>) => Promise<{
    readonly logits?: DisposableTensorLike;
  }>;
}

/**
 * Listens in on the first step of a transcription. Its first position is the
 * same question as language detection, so the answer costs nothing extra.
 */
function overhearFirstStep(
  model: WhisperRuntimeModelLike | undefined,
  hear: (logits: Float32Array) => void,
): () => void {
  if (typeof model?.forward !== "function") return () => undefined;
  const forward = model.forward;
  const restore = () => {
    model.forward = forward;
  };
  model.forward = async (inputs) => {
    restore();
    const out = await forward.call(model, inputs);
    const vocabulary = out.logits?.dims?.at(-1);
    if (vocabulary && out.logits?.data instanceof Float32Array) {
      hear(out.logits.data.slice(0, vocabulary));
    }
    return out;
  };
  return restore;
}

/** `<|nospeech|>` comes right before `<|notimestamps|>` in the vocabulary. */
function noSpeechProbability(
  logits: Float32Array,
  noTimestampsToken: number,
): number {
  let max = Number.NEGATIVE_INFINITY;
  for (const value of logits) if (value > max) max = value;
  let sum = 0;
  for (const value of logits) sum += Math.exp(value - max);
  return Math.exp((logits[noTimestampsToken - 1] ?? max) - max) / sum;
}

async function transcribe(
  id: number,
  samples: Float32Array,
  durationMs: number,
  language: WhisperSupportedLanguage,
): Promise<LocalSttChunkOutput> {
  if (!activePipeline) throw new Error("Whisper pipeline is not initialized.");
  const model = activePipeline.model as unknown as WhisperRuntimeModelLike;
  const config = model.generation_config;
  const noTimestamps = config?.no_timestamps_token_id;
  const end = [config?.eos_token_id].flat()[0];
  const processors = new LogitsProcessorList();
  processors.push(new StopOnRequest(id));
  const watch =
    end !== undefined && noTimestamps !== undefined
      ? new DecodingWatch(end, noTimestamps + 1)
      : null;
  if (watch) processors.push(watch);
  let first: Omit<LocalSttHearing, "confidence" | "looped"> | undefined;
  const restore = overhearFirstStep(model, (logits) => {
    if (noTimestamps === undefined || !config?.lang_to_id) return;
    first = {
      noSpeech: noSpeechProbability(logits, noTimestamps),
      language: classifyWhisperLanguageLogits(logits, config.lang_to_id),
    };
  });
  try {
    const raw = (await activePipeline(samples, {
      language: WHISPER_LANGUAGE_NAMES[language],
      task: "transcribe",
      return_timestamps: true,
      chunk_length_s: 30,
      stride_length_s: 5,
      logits_processor: processors,
    } as Parameters<AutomaticSpeechRecognitionPipeline>[1])) as RawWhisperResult;
    const output = normalizeWhisperOutput(raw, durationMs);
    return first && watch
      ? {
          ...output,
          segments: watch.looped
            ? withoutLoop(output.segments)
            : output.segments,
          heard: {
            ...first,
            confidence: watch.confidence,
            looped: watch.looped,
          },
        }
      : output;
  } finally {
    restore();
  }
}

async function detectLanguageFromAudio(
  samples: Float32Array,
): Promise<LocalSttLanguageDetectionResult> {
  if (!activePipeline) {
    throw new Error("Whisper pipeline is not initialized.");
  }
  if (samples.length === 0) {
    return {
      status: "unknown",
      language: null,
      probability: null,
      candidates: [],
      mixedOrUncertain: true,
      reason: "empty_audio",
    };
  }

  const pipelineAny = activePipeline as unknown as {
    processor?: (audio: Float32Array) => Promise<{
      input_features?: DisposableTensorLike;
    }>;
    model?: WhisperRuntimeModelLike;
  };
  const genConfig = pipelineAny.model?.generation_config;
  const decoderStartId = genConfig?.decoder_start_token_id;
  const langToId = genConfig?.lang_to_id;

  if (
    typeof pipelineAny.processor !== "function" ||
    typeof pipelineAny.model?.forward !== "function" ||
    typeof decoderStartId !== "number" ||
    !langToId ||
    Object.keys(langToId).length === 0
  ) {
    return {
      status: "unsupported",
      language: null,
      probability: null,
      candidates: [],
      mixedOrUncertain: true,
      reason: "backend_language_detection_unsupported",
    };
  }

  const windowSamples =
    samples.length > MAX_LANGUAGE_DETECT_SAMPLES
      ? samples.subarray(0, MAX_LANGUAGE_DETECT_SAMPLES)
      : samples;

  let inputFeatures: DisposableTensorLike | undefined;
  let decoderInputIds: Tensor | undefined;
  let logitsTensor: DisposableTensorLike | undefined;
  try {
    const processed = await pipelineAny.processor(windowSamples);
    inputFeatures = processed.input_features;
    if (!inputFeatures) {
      return {
        status: "unsupported",
        language: null,
        probability: null,
        candidates: [],
        mixedOrUncertain: true,
        reason: "missing_input_features",
      };
    }

    decoderInputIds = new Tensor(
      "int64",
      BigInt64Array.from([BigInt(decoderStartId)]),
      [1, 1],
    );
    const out = await pipelineAny.model.forward({
      input_features: inputFeatures,
      decoder_input_ids: decoderInputIds,
    });
    logitsTensor = out.logits;
    if (!logitsTensor?.data || logitsTensor.data.length === 0) {
      return {
        status: "unknown",
        language: null,
        probability: null,
        candidates: [],
        mixedOrUncertain: true,
        reason: "missing_logits",
      };
    }

    const dims = logitsTensor.dims;
    const vocabSize =
      dims && dims.length > 0
        ? (dims[dims.length - 1] ?? logitsTensor.data.length)
        : logitsTensor.data.length;
    const lastStepStart = Math.max(0, logitsTensor.data.length - vocabSize);
    const stepLogits =
      lastStepStart > 0 && logitsTensor.data instanceof Float32Array
        ? logitsTensor.data.subarray(lastStepStart)
        : logitsTensor.data;

    return classifyWhisperLanguageLogits(stepLogits, langToId);
  } finally {
    try {
      logitsTensor?.dispose?.();
    } catch {
      // Ignore disposal errors.
    }
    try {
      inputFeatures?.dispose?.();
    } catch {
      // Ignore disposal errors.
    }
    try {
      (decoderInputIds as unknown as DisposableTensorLike)?.dispose?.();
    } catch {
      // Ignore disposal errors.
    }
  }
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

// ONNX Runtime starts its threads from this same file and talks to them itself.
const isRuntimeThread =
  typeof self !== "undefined" && self.name?.startsWith("em-pthread");

if (
  typeof self !== "undefined" &&
  typeof self.postMessage === "function" &&
  !isRuntimeThread
) {
  self.onmessage = (event: MessageEvent<WhisperWorkerRequest>) => {
    const req = event.data;
    void (async () => {
      try {
        if (req.type === "init") {
          stopFlag = req.stopFlag;
          const backend = await initializePipeline(
            req.preferWebGpu,
            req.threads,
          );
          const reply: WhisperWorkerResponse = {
            id: req.id,
            ok: true,
            type: "init",
            backend,
          };
          self.postMessage(reply);
          return;
        }
        if (req.type === "detectLanguage") {
          try {
            const detection = await detectLanguageFromAudio(req.samples);
            const reply: WhisperWorkerResponse = {
              id: req.id,
              ok: true,
              type: "detectLanguage",
              detection,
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
        if (req.type === "transcribe") {
          try {
            const output = await transcribe(
              req.id,
              req.samples,
              req.durationMs,
              req.language,
            );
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
