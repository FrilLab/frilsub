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

/**
 * Opens one authorized recorded media file for windowed transcription. Only a
 * small file the demuxer cannot read falls back to a full-file decode.
 */
export async function openRecordedMediaSource(
  url: string,
  meta: RecordedMediaMeta,
  options: ByteReaderOptions & { readonly playheadMs?: number },
): Promise<{ source: WindowedAudioSource; fingerprint: string | null }> {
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
  options: { readonly signal?: AbortSignal; readonly playheadMs?: number },
): Promise<{ source: WindowedAudioSource; fingerprint: string | null }> {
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
    return {
      source: createPcmWindowedAudioSource(extracted),
      fingerprint: computeAudioFingerprint(extracted),
    };
  } finally {
    reader.release();
  }
}
