/**
 * Non-shipping #70 local batch STT feasibility spike types.
 *
 * Strictly scoped to file/buffer-based prerecorded audio experiments.
 * No live capture, microphone, remote inference, or production manifest impact.
 */

export type CapabilityState =
  | "unsupported"
  | "unavailable"
  | "downloadable"
  | "downloading"
  | "ready"
  | "failure";

export type RawChromeAvailability =
  | "unavailable"
  | "downloadable"
  | "downloading"
  | "available";

export type RuntimeContextKind = "document" | "worker" | "unknown";

/**
 * Explicit timestamp provenance taxonomy required by #70.
 * Never conflate approximate chunk bounds or unverified LLM text guesses with
 * exact engine/acoustic timestamps.
 */
export type TimestampPrecision =
  | "exact-engine"
  | "approximate-chunk-interval"
  | "unverified-model-estimate";

export type PromptInputModality = "text" | "audio" | "image";

export interface PromptExpectedModality {
  type: PromptInputModality;
  languages?: string[];
}

export interface PromptDownloadProgressEvent {
  loaded: number;
  total?: number;
}

export interface PromptDownloadMonitor {
  addEventListener(
    type: "downloadprogress",
    listener: (event: PromptDownloadProgressEvent) => void,
  ): void;
}

export interface LanguageModelCreateOptions {
  expectedInputs?: PromptExpectedModality[];
  expectedOutputs?: PromptExpectedModality[];
  signal?: AbortSignal;
  monitor?: (monitor: PromptDownloadMonitor) => void;
}

export interface PromptContentPart {
  type: "text" | "audio";
  value: string | AudioBuffer | Blob | ArrayBuffer | ArrayBufferView;
}

export interface PromptMessage {
  role: "system" | "user";
  content: string | PromptContentPart[];
}

export interface LanguageModelSession {
  prompt(
    input: string | PromptMessage[],
    options?: { signal?: AbortSignal },
  ): Promise<string>;
  destroy(): void;
}

export interface LanguageModelGlobal {
  availability(
    options?: Pick<
      LanguageModelCreateOptions,
      "expectedInputs" | "expectedOutputs"
    >,
  ): Promise<RawChromeAvailability>;
  create(options?: LanguageModelCreateOptions): Promise<LanguageModelSession>;
  params?(): Promise<unknown>;
}

export interface SpeechRecognitionGlobalLike {
  available?(options: {
    langs: string[];
    processLocally?: boolean;
  }): Promise<string>;
  install?(options: {
    langs: string[];
    processLocally?: boolean;
  }): Promise<boolean>;
  prototype: Record<string, unknown>;
}

export interface AudioDecoderStaticLike {
  isConfigSupported(config: {
    codec: string;
    sampleRate: number;
    numberOfChannels: number;
  }): Promise<{ supported?: boolean }>;
}

export interface GpuAdapterLike {
  info?: {
    vendor?: string;
    architecture?: string;
    device?: string;
  };
  limits?: {
    maxBufferSize?: number;
  };
}

export interface SttProbeGlobalScope {
  isSecureContext?: boolean;
  navigator?: {
    userAgent?: string;
    onLine?: boolean;
    deviceMemory?: number;
    hardwareConcurrency?: number;
    gpu?: {
      requestAdapter(): Promise<GpuAdapterLike | null>;
    };
  };
  LanguageModel?: LanguageModelGlobal;
  SpeechRecognition?: SpeechRecognitionGlobalLike;
  webkitSpeechRecognition?: SpeechRecognitionGlobalLike;
  AudioContext?: unknown;
  OfflineAudioContext?: {
    prototype: Record<string, unknown>;
  };
  AudioDecoder?: AudioDecoderStaticLike;
  Window?: unknown;
  WorkerGlobalScope?: unknown;
  document?: unknown;
}

export interface ModalityProbeResult {
  id: string;
  label: string;
  state: CapabilityState;
  rawAvailability: RawChromeAvailability | null;
  errorMessage?: string;
}

export interface WebCodecsAudioSupport {
  available: boolean;
  mp3: boolean | null;
  aac: boolean | null;
  opus: boolean | null;
  pcm: boolean | null;
}

export interface SpeechRecognitionBatchCheck {
  present: boolean;
  hasLocalAvailabilityApi: boolean;
  localAvailabilityByLang: Record<string, string>;
  supportsOfflineAudioBufferBatch: false;
  offlineAudioContextHasMediaStreamDest: boolean;
  batchIneligibilityReason: string;
}

export interface SttEnvironmentProbe {
  probedAtIso: string;
  context: RuntimeContextKind;
  isSecureContext: boolean;
  onLine: boolean;
  userAgent: string;
  deviceMemoryGb: number | null;
  hardwareConcurrency: number | null;
  hasLanguageModel: boolean;
  hasOfflineAudioContext: boolean;
  webGpu: {
    available: boolean;
    vendor: string | null;
    architecture: string | null;
    maxBufferSize: number | null;
  };
  webCodecsAudio: WebCodecsAudioSupport;
  promptApiMatrix: ModalityProbeResult[];
  speechRecognition: SpeechRecognitionBatchCheck;
}

export interface ChunkingOptions {
  targetChunkMs?: number;
  maxChunkMs?: number;
  minChunkMs?: number;
  overlapMs?: number;
  silenceThresholdRms?: number;
  minSilenceMs?: number;
  frameMs?: number;
}

export interface AudioChunkWindow {
  index: number;
  sourceStartMs: number;
  sourceEndMs: number;
  durationMs: number;
  sampleRate: number;
  frameCount: number;
  rms: number;
  isSilence: boolean;
  samples: Float32Array;
}

export interface DecodedAudioSummary {
  /** Web Audio decodeAudioData may already resample to its context rate. */
  decodedSampleRate: number;
  originalChannels: number;
  targetSampleRate: number;
  durationMs: number;
  frameCount: number;
  decodeElapsedMs: number;
  resampleElapsedMs: number;
  chunkingElapsedMs: number;
  overallRms: number;
  silenceRatio: number;
  byteLength: number;
}

export interface DecodedAudioBatchResult {
  summary: DecodedAudioSummary;
  chunks: AudioChunkWindow[];
  /** Full decoded mono signal (no overlapping chunk reconstruction). */
  monoSamples: Float32Array;
}

export interface ParsedModelTimestampMarker {
  rawMarker: string;
  offsetMs: number;
  absoluteMs: number;
  text: string;
}

export type CueStatus = "ok" | "skipped-silence" | "failed" | "aborted";

export interface TranscribedCue {
  index: number;
  chunkIndex: number;
  startMs: number;
  endMs: number;
  text: string;
  timestampPrecision: TimestampPrecision;
  modelEstimatedMarkers?: ParsedModelTimestampMarker[];
  status: CueStatus;
  elapsedMs: number;
  isSilenceChunk: boolean;
  errorCode?: string;
  errorMessage?: string;
}

export interface ReferenceSegment {
  id: string;
  startMs: number;
  endMs: number;
  text: string;
  language: string;
  note?: string;
}

export interface ReferenceFixtureEntry {
  id: string;
  title: string;
  language: string;
  scenario: string;
  sampleRate: number;
  channels: number;
  durationMs: number;
  files: Array<{ format: string; path: string; bytes: number }>;
  segments: ReferenceSegment[];
}

export interface TimestampErrorMetrics {
  comparedSegments: number;
  meanStartErrorMs: number | null;
  maxStartErrorMs: number | null;
  meanEndErrorMs: number | null;
  maxEndErrorMs: number | null;
  precisionKind: TimestampPrecision | "none";
}

export interface QualityEvaluation {
  referenceWordCount: number;
  actualWordCount: number;
  wordErrorRate: number | null;
  charErrorRate: number | null;
  silenceHallucinationCount: number;
  repeatedPhraseExpectedCount: number;
  repeatedPhraseActualCount: number;
  /** Error of decoded chunk window boundaries (`approximate-chunk-interval`). */
  timestampError: TimestampErrorMetrics;
  /** Separate error of LLM-emitted `[MM:SS]` text markers (`unverified-model-estimate`), when present. */
  modelTimestampError?: TimestampErrorMetrics;
}

export interface BatchBenchmarkReport {
  fixtureId: string;
  audioDurationMs: number;
  decodeElapsedMs: number;
  chunkingElapsedMs: number;
  transcriptionElapsedMs: number;
  totalElapsedMs: number;
  decodeRealTimeFactor: number;
  totalRealTimeFactor: number;
  chunkCount: number;
  spokenChunkCount: number;
  silenceChunkCount: number;
  failedChunkCount: number;
  abortedChunkCount: number;
  peakJsHeapBytes: number | null;
  heapDeltaBytes: number | null;
  offlineDuringRun: boolean;
  timestampPrecision: TimestampPrecision | "none";
  cues: TranscribedCue[];
  quality?: QualityEvaluation;
}
