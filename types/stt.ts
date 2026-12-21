import type { CapabilityState } from "../lib/ai/types";
import type { ChunkingOptions } from "../lib/stt-poc/types";
import type { SubtitleTimingProvenance, SubtitleTrack } from "./subtitle";

export interface LocalSttCapability {
  readonly engineId: string;
  readonly state: CapabilityState;
  readonly timingProvenance: SubtitleTimingProvenance;
  readonly backend?: "webgpu" | "wasm";
  readonly modelSizeBytes?: number;
  readonly progress?: number;
  readonly loadedBytes?: number;
  /** `verifying` while the received files are being checked and stored. */
  readonly downloadStage?: "downloading" | "verifying";
  readonly reasonCode?:
    | "engine_decision_pending"
    | "unsupported_browser"
    | "unsupported_language"
    | "device_unavailable"
    | "model_download_failed"
    | "model_integrity_failed";
  readonly detail?: string;
}

export interface LocalSttChunkInput {
  readonly chunkIndex: number;
  readonly samples: Float32Array;
  readonly sampleRate: number;
  readonly sourceStartMs: number;
  readonly sourceEndMs: number;
  readonly durationMs: number;
  readonly language: string;
}

export interface LocalSttSegmentOutput {
  /** Offset in ms relative to the start of the chunk, or null if unavailable. */
  readonly startOffsetMs: number | null;
  /** Offset in ms relative to the start of the chunk, or null if unavailable. */
  readonly endOffsetMs: number | null;
  readonly text: string;
}

export interface LocalSttChunkOutput {
  readonly timingProvenance: Exclude<SubtitleTimingProvenance, "source">;
  readonly segments: readonly LocalSttSegmentOutput[];
  /** What the engine made of the sound itself, if it can tell. */
  readonly heard?: LocalSttHearing;
}

export interface LocalSttHearing {
  /** Probability that nobody speaks. */
  readonly noSpeech: number;
  /** Mean log probability of the recognized words; 0 is certain. */
  readonly confidence: number;
  /** The engine got stuck repeating itself. */
  readonly looped: boolean;
  readonly language: LocalSttLanguageDetectionResult;
}

export interface LocalSttLanguageCandidate {
  readonly language: string;
  readonly probability: number;
}

export type LocalSttLanguageDetectionStatus =
  "detected" | "uncertain" | "unknown" | "unsupported";

export interface LocalSttLanguageDetectInput {
  readonly samples: Float32Array;
  readonly sampleRate: number;
}

export interface LocalSttLanguageDetectionResult {
  readonly status: LocalSttLanguageDetectionStatus;
  readonly language: string | null;
  readonly probability: number | null;
  readonly candidates: readonly LocalSttLanguageCandidate[];
  readonly mixedOrUncertain: boolean;
  readonly reason?: string;
}

export interface LocalSttSession {
  readonly engineId: string;
  readonly timingProvenance: Exclude<SubtitleTimingProvenance, "source">;
  detectLanguage?(
    input: LocalSttLanguageDetectInput,
    options?: { signal?: AbortSignal },
  ): Promise<LocalSttLanguageDetectionResult>;
  transcribeChunk(
    input: LocalSttChunkInput,
    options?: {
      signal?: AbortSignal;
      /**
       * Asks to give up only this chunk and keep the model. The promise then
       * rejects with `stt_interrupted`, or still resolves if it was too late.
       */
      interrupt?: AbortSignal;
    },
  ): Promise<LocalSttChunkOutput>;
  destroy(): void | Promise<void>;
}

export interface LocalSttEngine {
  readonly id: string;
  checkAvailability(language: string): Promise<LocalSttCapability>;
  downloadModel?(options: {
    signal?: AbortSignal;
    onStateChange?: (capability: LocalSttCapability) => void;
  }): Promise<LocalSttCapability>;
  deleteModel?(): Promise<void>;
  prepare(options: {
    language: string;
    signal?: AbortSignal;
    onStateChange?: (capability: LocalSttCapability) => void;
  }): Promise<
    | { readonly ok: true; readonly session: LocalSttSession }
    | {
        readonly ok: false;
        readonly capability: LocalSttCapability;
        readonly cancelled?: boolean;
      }
  >;
}

export interface BatchTranscriptionProgress {
  readonly completedChunks: number;
  readonly totalChunks: number;
  readonly spokenChunks: number;
  readonly skippedSilenceChunks: number;
  readonly failedChunks: number;
}

export interface BatchTranscriptionOptions {
  /** `"auto"` (default) for local acoustic detection, or an explicit language code. */
  readonly language?: string;
  readonly engine?: LocalSttEngine;
  readonly chunking?: ChunkingOptions;
  readonly skipSilenceChunks?: boolean;
  readonly signal?: AbortSignal;
  readonly onStateChange?: (capability: LocalSttCapability) => void;
  readonly onProgress?: (progress: BatchTranscriptionProgress) => void;
  readonly onLanguageDetected?: (
    detection: LocalSttLanguageDetectionResult,
  ) => void;
  readonly now?: () => number;
}

export type BatchTranscriptionResult =
  | {
      readonly ok: true;
      readonly track: SubtitleTrack;
      readonly timingProvenance: Exclude<SubtitleTimingProvenance, "source">;
      readonly totalChunks: number;
      readonly spokenChunks: number;
      readonly skippedSilenceChunks: number;
      readonly failedChunkIndices: readonly number[];
      readonly cancelled: boolean;
      readonly elapsedMs: number;
      readonly languageMode: "auto" | "manual";
      readonly requestedLanguage: string;
      readonly outputLanguage: string;
      readonly languageDetection?: LocalSttLanguageDetectionResult;
    }
  | {
      readonly ok: false;
      readonly status:
        | "unavailable"
        | "cancelled"
        | "failed"
        | "empty"
        | "language_required";
      readonly capability?: LocalSttCapability;
      readonly languageDetection?: LocalSttLanguageDetectionResult;
      readonly errorCode: string;
      readonly message: string;
      readonly elapsedMs: number;
    };
