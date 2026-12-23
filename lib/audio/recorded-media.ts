import { computeAudioFingerprint } from "../stt/history";
import { MAX_AUDIO_INPUT_BYTES } from "../stt-poc/audio";
import { createDemuxedWindowedSource } from "./demuxed-source";
import { extractAudioFromBuffer } from "./extractor";
import {
  type AuthorizedByteReader,
  type ByteReaderOptions,
  openAuthorizedByteReader,
} from "./range-reader";
import {
  type AudioSourceValidationSummary,
  isAudioDurationCompatible,
} from "./validation";
import {
  createPcmWindowedAudioSource,
  type WindowedAudioSource,
  type WindowedAudioSourceMeta,
} from "./windowed-decoder";

type RecordedMediaMeta = Pick<
  WindowedAudioSourceMeta,
  | "id"
  | "sourceType"
  | "name"
  | "format"
  | "kind"
  | "pageOrigin"
  | "timelineOffsetMs"
>;

export interface RecordedMediaOptions {
  readonly signal?: AbortSignal;
  readonly sourceLanguage?: string;
  readonly expectedPlayerDurationMs?: number | null;
}

/**
 * Opens one authorized recorded media file for windowed transcription. Only a
 * small file the demuxer cannot read falls back to a full-file decode.
 */
export async function openRecordedMediaSource(
  url: string,
  meta: RecordedMediaMeta,
  options: ByteReaderOptions & RecordedMediaOptions,
): Promise<{
  source: WindowedAudioSource;
  fingerprint: string | null;
  validation?: AudioSourceValidationSummary;
}> {
  return readRecordedMedia(
    await openAuthorizedByteReader(url, options),
    meta,
    options,
  );
}

/** The same for media that some other reader gives access to. */
export async function readRecordedMedia(
  reader: AuthorizedByteReader,
  meta: RecordedMediaMeta,
  options: RecordedMediaOptions,
): Promise<{
  source: WindowedAudioSource;
  fingerprint: string | null;
  validation?: AudioSourceValidationSummary;
}> {
  try {
    return await createDemuxedWindowedSource(reader, meta, options);
  } catch (error) {
    if (
      !(error instanceof Error) ||
      error.message !== "audioUnsupportedCodec" ||
      reader.size > MAX_AUDIO_INPUT_BYTES
    ) {
      reader.release();
      throw error;
    }
  }
  try {
    const bytes = await reader.read(0, reader.size);
    const extracted = await extractAudioFromBuffer(
      bytes.buffer as ArrayBuffer,
      meta,
      options.signal ? { signal: options.signal } : {},
    );
    if (
      options.expectedPlayerDurationMs !== undefined &&
      options.expectedPlayerDurationMs !== null &&
      Number.isFinite(options.expectedPlayerDurationMs) &&
      options.expectedPlayerDurationMs > 0
    ) {
      const durationCheck = isAudioDurationCompatible({
        mediaDurationMs: extracted.durationMs,
        playerDurationMs: options.expectedPlayerDurationMs,
        timelineOffsetMs: meta.timelineOffsetMs,
        format: meta.format,
      });
      if (!durationCheck.compatible) {
        extracted.samples.fill(0);
        throw new Error("audioDurationMismatch");
      }
    }
    return {
      source: createPcmWindowedAudioSource(extracted),
      fingerprint: computeAudioFingerprint(extracted),
      validation: {
        valid: true,
        highestStage: "decoded",
        reason: "ok",
        durationMs: extracted.durationMs,
        timelineOffsetMs: meta.timelineOffsetMs,
        audioTrackCount: 1,
      },
    };
  } finally {
    reader.release();
  }
}
