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
}

export interface LocalSttSession {
  readonly engineId: string;
  readonly timingProvenance: Exclude<SubtitleTimingProvenance, "source">;
  transcribeChunk(
    input: LocalSttChunkInput,
    options?: { signal?: AbortSignal },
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
  readonly language: string;
  readonly engine?: LocalSttEngine;
  readonly chunking?: ChunkingOptions;
  readonly skipSilenceChunks?: boolean;
  readonly signal?: AbortSignal;
  readonly onStateChange?: (capability: LocalSttCapability) => void;
  readonly onProgress?: (progress: BatchTranscriptionProgress) => void;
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
    }
  | {
      readonly ok: false;
      readonly status: "unavailable" | "cancelled" | "failed" | "empty";
      readonly capability?: LocalSttCapability;
      readonly errorCode: string;
      readonly message: string;
      readonly elapsedMs: number;
    };
