import { computeAudioFingerprint } from "../stt/history";
import { MAX_AUDIO_INPUT_BYTES } from "../stt-poc/audio";
import { createDemuxedWindowedSource } from "./demuxed-source";
import { extractAudioFromBuffer } from "./extractor";
import {
  type ByteReaderOptions,
  openAuthorizedByteReader,
} from "./range-reader";
import {
  createPcmWindowedAudioSource,
  type WindowedAudioSource,
  type WindowedAudioSourceMeta,
} from "./windowed-decoder";

/**
 * Opens one authorized recorded media file for windowed transcription. Only a
 * small file the demuxer cannot read falls back to a full-file decode.
 */
export async function openRecordedMediaSource(
  url: string,
  meta: Pick<
    WindowedAudioSourceMeta,
    | "id"
    | "sourceType"
    | "name"
    | "format"
    | "kind"
    | "pageOrigin"
    | "timelineOffsetMs"
  >,
  options: ByteReaderOptions & { readonly playheadMs?: number },
): Promise<{ source: WindowedAudioSource; fingerprint: string | null }> {
  const reader = await openAuthorizedByteReader(url, options);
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
