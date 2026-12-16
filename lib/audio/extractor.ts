import type {
  AudioContainerFormat,
  AudioExtractionStage,
  AudioResourceKind,
  AudioSpeechInterval,
  ExtractedAudioSource,
} from "../../types/audio";
import {
  type BrowserDecodeAdapter,
  createOfflineAudioDecodeAdapter,
  DEFAULT_TARGET_SAMPLE_RATE,
  decodeAndSegmentAudio,
  MAX_AUDIO_DURATION_MS,
  MAX_AUDIO_INPUT_BYTES,
} from "../stt-poc/audio";
import type { ChunkingOptions } from "../stt-poc/types";
import { inferAudioFormatFromFilename } from "./detector";

export {
  DEFAULT_TARGET_SAMPLE_RATE,
  MAX_AUDIO_DURATION_MS,
  MAX_AUDIO_INPUT_BYTES,
};

export interface ExtractAudioMeta {
  readonly id: string;
  readonly sourceType: "detected-resource" | "local-file";
  readonly name: string;
  readonly format: AudioContainerFormat;
  readonly kind: AudioResourceKind | "local-file";
  readonly pageOrigin?: string;
  readonly timelineOffsetMs?: number;
}

export interface ExtractAudioOptions {
  readonly targetSampleRate?: number;
  readonly chunking?: ChunkingOptions;
  readonly adapter?: BrowserDecodeAdapter;
  readonly signal?: AbortSignal;
  readonly onStage?: (stage: AudioExtractionStage) => void;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error("audioCancelled");
  }
}

function normalizeAudioDecodeError(
  error: unknown,
  signal?: AbortSignal,
): Error {
  if (signal?.aborted) return new Error("audioCancelled");
  if (error instanceof Error) {
    if (
      [
        "audioEmpty",
        "audioTooLarge",
        "audioTooLong",
        "audioUnsupportedCodec",
        "audioUnsupportedStream",
        "audioCancelled",
        "audioDecoderUnavailable",
      ].includes(error.message)
    ) {
      return error;
    }
    const lower = error.message.toLowerCase();
    if (lower.includes("offlineaudiocontext")) {
      return new Error("audioDecoderUnavailable");
    }
    if (lower.includes("empty")) return new Error("audioEmpty");
    if (
      lower.includes("mib") ||
      (lower.includes("exceeds") &&
        lower.includes("limit") &&
        !lower.includes("duration"))
    ) {
      return new Error("audioTooLarge");
    }
    if (lower.includes("duration")) return new Error("audioTooLong");
    if (
      error.name === "EncodingError" ||
      lower.includes("decode") ||
      lower.includes("unable to decode") ||
      lower.includes("unsupported")
    ) {
      return new Error("audioUnsupportedCodec");
    }
  }
  return new Error("audioUnsupportedCodec");
}

/**
 * Decodes an authorized audio/muxed buffer strictly offline (no playback or
 * recording), resamples to 16 kHz mono PCM, identifies speech/silence
 * intervals, and preserves media timeline offsets and resource identity.
 */
export async function extractAudioFromBuffer(
  buffer: ArrayBuffer,
  meta: ExtractAudioMeta,
  options: ExtractAudioOptions = {},
): Promise<ExtractedAudioSource> {
  throwIfAborted(options.signal);
  if (meta.kind === "unsupported-stream") {
    throw new Error("audioUnsupportedStream");
  }
  if (buffer.byteLength === 0) {
    throw new Error("audioEmpty");
  }
  if (buffer.byteLength > MAX_AUDIO_INPUT_BYTES) {
    throw new Error("audioTooLarge");
  }

  const timelineOffsetMs =
    meta.timelineOffsetMs &&
    Number.isSafeInteger(meta.timelineOffsetMs) &&
    meta.timelineOffsetMs >= 0
      ? meta.timelineOffsetMs
      : 0;

  try {
    let ownedMonoSamples: Float32Array | null = null;
    const baseAdapter = options.adapter ?? createOfflineAudioDecodeAdapter();
    const trackedAdapter: BrowserDecodeAdapter = {
      decodeAudioData: (buf) => baseAdapter.decodeAudioData(buf),
      resampleToMono: async (dec, sr) => {
        const samples = await baseAdapter.resampleToMono(dec, sr);
        ownedMonoSamples = samples;
        if (options.signal?.aborted) {
          samples.fill(0);
          ownedMonoSamples = null;
          throw new Error("audioCancelled");
        }
        return samples;
      },
    };

    try {
      const decoded = await decodeAndSegmentAudio(buffer, {
        targetSampleRate:
          options.targetSampleRate ?? DEFAULT_TARGET_SAMPLE_RATE,
        ...(options.chunking ? { chunking: options.chunking } : {}),
        adapter: trackedAdapter,
        onStage: (stage) => {
          throwIfAborted(options.signal);
          options.onStage?.(stage);
        },
      });
      ownedMonoSamples = decoded.monoSamples;

      // Immediately release discarded chunk sample copies after extracting intervals.
      const intervals: AudioSpeechInterval[] = decoded.chunks.map((chunk) => {
        const interval: AudioSpeechInterval = {
          index: chunk.index,
          startMs: timelineOffsetMs + chunk.sourceStartMs,
          endMs: timelineOffsetMs + chunk.sourceEndMs,
          durationMs: chunk.durationMs,
          isSilence: chunk.isSilence,
          rms: chunk.rms,
        };
        try {
          chunk.samples.fill(0);
        } catch {
          // Ignore already detached buffers.
        }
        return interval;
      });

      if (options.signal?.aborted) {
        decoded.monoSamples.fill(0);
        ownedMonoSamples = null;
        throw new Error("audioCancelled");
      }

      const speechIntervalCount = intervals.filter((i) => !i.isSilence).length;
      const silenceIntervalCount = intervals.filter((i) => i.isSilence).length;

      return {
        id: meta.id,
        sourceType: meta.sourceType,
        name: meta.name,
        format: meta.format,
        kind: meta.kind,
        ...(meta.pageOrigin ? { pageOrigin: meta.pageOrigin } : {}),
        timelineOffsetMs,
        durationMs: decoded.summary.durationMs,
        sampleRate: decoded.summary.targetSampleRate,
        originalChannels: decoded.summary.originalChannels,
        byteLength: decoded.summary.byteLength,
        samples: decoded.monoSamples,
        intervals,
        speechIntervalCount,
        silenceIntervalCount,
        silenceRatio: decoded.summary.silenceRatio,
      };
    } catch (innerError) {
      if (ownedMonoSamples) {
        try {
          ownedMonoSamples.fill(0);
        } catch {
          // Ignore already detached buffers.
        }
      }
      throw innerError;
    }
  } catch (error) {
    throw normalizeAudioDecodeError(error, options.signal);
  }
}

export async function extractAudioFromFile(
  file: Pick<File, "name" | "type" | "size" | "arrayBuffer">,
  options: ExtractAudioOptions = {},
): Promise<ExtractedAudioSource> {
  throwIfAborted(options.signal);
  if (file.size <= 0) throw new Error("audioEmpty");
  if (file.size > MAX_AUDIO_INPUT_BYTES) throw new Error("audioTooLarge");

  const format = inferAudioFormatFromFilename(file.name, file.type);
  if (format === "m3u8" || format === "mpd") {
    throw new Error("audioUnsupportedStream");
  }

  const buffer = await file.arrayBuffer();
  throwIfAborted(options.signal);

  return extractAudioFromBuffer(
    buffer,
    {
      id: `local-audio:${crypto.randomUUID()}`,
      sourceType: "local-file",
      name: file.name.slice(0, 120) || "local-audio",
      format,
      kind: "local-file",
      timelineOffsetMs: 0,
    },
    options,
  );
}

/**
 * Explicitly zeros temporary PCM sample buffers when an audio resource is
 * cleared or discarded so raw audio is never retained in memory.
 */
export function releaseExtractedAudio(
  source: ExtractedAudioSource | null | undefined,
): void {
  if (!source) return;
  try {
    source.samples.fill(0);
  } catch {
    // Ignore if already detached.
  }
}
