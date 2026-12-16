import type { ExtractedAudioSource } from "../../types/audio";
import type {
  BatchTranscriptionOptions,
  BatchTranscriptionResult,
  LocalSttSession,
} from "../../types/stt";
import type {
  GeneratedSubtitleMetadata,
  SubtitleTimingProvenance,
} from "../../types/subtitle";
import { segmentAudioBuffer } from "../stt-poc/audio";
import type { AudioChunkWindow } from "../stt-poc/types";
import { normalizeLanguageTag } from "../subtitles/parser";
import {
  createDerivedTimedTrack,
  createUntimedSubtitleTrack,
  type DerivedTimedCueInput,
} from "../subtitles/serializer";
import { getDefaultLocalSttEngine } from "./engine";

interface CollectedSegment {
  readonly chunkIndex: number;
  readonly chunkStartMs: number;
  readonly chunkEndMs: number;
  readonly startMs: number | null;
  readonly endMs: number | null;
  readonly text: string;
  readonly timingProvenance: Exclude<SubtitleTimingProvenance, "source">;
}

function normalizeToken(token: string): string {
  return token
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "")
    .trim();
}

/**
 * Removes duplicated words at the boundary of two audio chunks ONLY when those
 * two chunks actually overlapped in source audio time. Legitimate repetitions
 * inside non-overlapping speech are preserved verbatim.
 */
export function trimOverlappingBoundaryDuplicate(
  previousText: string,
  nextText: string,
  chunksOverlapped: boolean,
): string {
  const cleanedNext = nextText.trim();
  if (!chunksOverlapped || !previousText.trim() || !cleanedNext) {
    return cleanedNext;
  }

  const prevWords = previousText.trim().split(/\s+/);
  const nextWords = cleanedNext.split(/\s+/);
  const maxOverlap = Math.min(8, prevWords.length, nextWords.length);

  for (let overlap = maxOverlap; overlap >= 1; overlap -= 1) {
    let matches = true;
    for (let i = 0; i < overlap; i += 1) {
      const left = normalizeToken(
        prevWords[prevWords.length - overlap + i] ?? "",
      );
      const right = normalizeToken(nextWords[i] ?? "");
      if (!left || left !== right) {
        matches = false;
        break;
      }
    }
    if (matches) {
      return nextWords.slice(overlap).join(" ").trim();
    }
  }
  return cleanedNext;
}

function zeroChunkBuffers(chunks: readonly AudioChunkWindow[]): void {
  for (const chunk of chunks) {
    try {
      chunk.samples.fill(0);
    } catch {
      // Ignore already detached buffers.
    }
  }
}

async function safeDestroySession(
  session: LocalSttSession | null,
): Promise<void> {
  if (!session) return;
  try {
    await session.destroy();
  } catch {
    // Ignore secondary cleanup errors.
  }
}

/**
 * Production local batch transcription pipeline (#72).
 *
 * Segments extracted PCM audio offline, prepares the configured local STT
 * engine (never fabricating output when unavailable), transcribes spoken
 * chunks with progress/cancellation/error isolation, merges overlapping chunk
 * boundaries, releases temporary buffers, and builds a normalized
 * SubtitleTrack with honest timestamp provenance.
 */
export async function runBatchTranscriptionJob(
  audio: ExtractedAudioSource,
  options: BatchTranscriptionOptions,
): Promise<BatchTranscriptionResult> {
  const now = options.now ?? (() => performance.now());
  const startTime = now();

  if (options.signal?.aborted) {
    return {
      ok: false,
      status: "cancelled",
      errorCode: "stt_cancelled",
      message: "Transcription was cancelled before starting.",
      elapsedMs: Math.max(0, now() - startTime),
    };
  }

  if (audio.samples.length === 0 || audio.sampleRate <= 0) {
    return {
      ok: false,
      status: "empty",
      errorCode: "audio_empty",
      message: "Extracted audio contains no samples to transcribe.",
      elapsedMs: Math.max(0, now() - startTime),
    };
  }

  const language = normalizeLanguageTag(options.language) ?? "en";
  const engine = options.engine ?? getDefaultLocalSttEngine();
  const skipSilence = options.skipSilenceChunks ?? true;

  const prepared = await engine.prepare({
    language,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.onStateChange ? { onStateChange: options.onStateChange } : {}),
  });

  if (!prepared.ok) {
    if (prepared.cancelled || options.signal?.aborted) {
      return {
        ok: false,
        status: "cancelled",
        capability: prepared.capability,
        errorCode: "stt_cancelled",
        message: "Local STT preparation was cancelled.",
        elapsedMs: Math.max(0, now() - startTime),
      };
    }
    return {
      ok: false,
      status: "unavailable",
      capability: prepared.capability,
      errorCode: prepared.capability.reasonCode ?? "stt_unavailable",
      message:
        prepared.capability.detail ??
        "No viable local batch STT engine is available.",
      elapsedMs: Math.max(0, now() - startTime),
    };
  }

  const session = prepared.session;
  const chunks = segmentAudioBuffer(
    audio.samples,
    audio.sampleRate,
    options.chunking,
  );
  const failedChunkIndices: number[] = [];
  const collected: CollectedSegment[] = [];
  let completedChunks = 0;
  let spokenChunks = 0;
  let skippedSilenceChunks = 0;
  let cancelled = false;

  const reportProgress = () => {
    options.onProgress?.({
      completedChunks,
      totalChunks: chunks.length,
      spokenChunks,
      skippedSilenceChunks,
      failedChunks: failedChunkIndices.length,
    });
  };

  try {
    reportProgress();
    for (const chunk of chunks) {
      if (options.signal?.aborted) {
        cancelled = true;
        break;
      }

      if (chunk.isSilence && skipSilence) {
        skippedSilenceChunks += 1;
        completedChunks += 1;
        reportProgress();
        continue;
      }

      spokenChunks += 1;
      const chunkAbsStartMs = audio.timelineOffsetMs + chunk.sourceStartMs;
      const chunkAbsEndMs = audio.timelineOffsetMs + chunk.sourceEndMs;

      try {
        const output = await session.transcribeChunk(
          {
            chunkIndex: chunk.index,
            samples: chunk.samples,
            sampleRate: chunk.sampleRate,
            sourceStartMs: chunkAbsStartMs,
            sourceEndMs: chunkAbsEndMs,
            durationMs: chunk.durationMs,
            language,
          },
          options.signal ? { signal: options.signal } : undefined,
        );

        for (const segment of output.segments) {
          const text = segment.text.replace(/\r\n?/g, "\n").trim();
          if (!text) continue;

          const hasOffsets =
            output.timingProvenance !== "unavailable" &&
            segment.startOffsetMs !== null &&
            segment.endOffsetMs !== null &&
            Number.isFinite(segment.startOffsetMs) &&
            Number.isFinite(segment.endOffsetMs) &&
            segment.startOffsetMs >= 0 &&
            segment.endOffsetMs >= segment.startOffsetMs;

          const startMs = hasOffsets
            ? Math.round(chunkAbsStartMs + (segment.startOffsetMs ?? 0))
            : null;
          const endMs = hasOffsets
            ? Math.round(
                chunkAbsStartMs +
                  Math.min(chunk.durationMs, segment.endOffsetMs ?? 0),
              )
            : null;

          const validAbsoluteRange =
            startMs !== null &&
            endMs !== null &&
            Number.isSafeInteger(startMs) &&
            Number.isSafeInteger(endMs) &&
            endMs >= startMs;

          collected.push({
            chunkIndex: chunk.index,
            chunkStartMs: chunkAbsStartMs,
            chunkEndMs: chunkAbsEndMs,
            startMs: validAbsoluteRange ? startMs : null,
            endMs: validAbsoluteRange ? endMs : null,
            text,
            timingProvenance: validAbsoluteRange
              ? output.timingProvenance
              : "unavailable",
          });
        }
      } catch (error) {
        const isAbort =
          options.signal?.aborted ||
          (error instanceof DOMException && error.name === "AbortError");
        if (isAbort) {
          cancelled = true;
          break;
        }
        failedChunkIndices.push(chunk.index);
      }

      completedChunks += 1;
      reportProgress();
    }
  } finally {
    zeroChunkBuffers(chunks);
    await safeDestroySession(session);
  }

  const elapsedMs = Math.max(0, now() - startTime);

  if (cancelled && collected.length === 0) {
    return {
      ok: false,
      status: "cancelled",
      errorCode: "stt_cancelled",
      message: "Transcription was cancelled.",
      elapsedMs,
    };
  }

  // Merge overlap boundary duplicates only across distinct overlapping chunks.
  const merged: CollectedSegment[] = [];
  for (const segment of collected) {
    const previous = merged[merged.length - 1];
    const overlapped =
      previous !== undefined &&
      segment.chunkIndex !== previous.chunkIndex &&
      segment.chunkStartMs < previous.chunkEndMs;
    const dedupedText = previous
      ? trimOverlappingBoundaryDuplicate(
          previous.text,
          segment.text,
          overlapped,
        )
      : segment.text;
    if (!dedupedText) continue;
    merged.push({ ...segment, text: dedupedText });
  }

  if (merged.length === 0) {
    if (failedChunkIndices.length > 0) {
      return {
        ok: false,
        status: "failed",
        errorCode: "stt_failed",
        message: "All spoken audio chunks failed to transcribe.",
        elapsedMs,
      };
    }
    return {
      ok: false,
      status: "empty",
      errorCode: "stt_no_speech",
      message: "No spoken transcript was recognized in the audio.",
      elapsedMs,
    };
  }

  const overallProvenance: Exclude<SubtitleTimingProvenance, "source"> =
    merged.some(
      (s) =>
        s.timingProvenance === "unavailable" ||
        s.startMs === null ||
        s.endMs === null,
    )
      ? "unavailable"
      : merged.every((s) => s.timingProvenance === "accurate")
        ? "accurate"
        : "approximate";

  const generatedMeta: GeneratedSubtitleMetadata = {
    engineId: session.engineId,
    sourceAudioId: audio.id,
    sourceAudioName: audio.name,
    sourceType: audio.sourceType,
    timingProvenance: overallProvenance,
    timingBasis:
      audio.sourceType === "local-file" ? "local-file-time" : "media-time",
    timelineOffsetMs: audio.timelineOffsetMs,
    partialFailureCount: failedChunkIndices.length,
    generatedAt: Date.now(),
  };

  const trackId = `generated:${audio.id}:${Date.now()}`;

  if (overallProvenance === "unavailable") {
    const untimed = createUntimedSubtitleTrack({
      id: trackId,
      origin: "generated",
      format: "unknown",
      language,
      text: merged.map((s) => s.text).join("\n"),
      generated: generatedMeta,
    });
    return {
      ok: true,
      track: untimed,
      timingProvenance: "unavailable",
      totalChunks: chunks.length,
      spokenChunks,
      skippedSilenceChunks,
      failedChunkIndices,
      cancelled,
      elapsedMs,
    };
  }

  const cues: DerivedTimedCueInput[] = merged.map((segment, index) => ({
    id: `gen-cue-${index}`,
    sourceIndex: index,
    startMs: segment.startMs ?? 0,
    endMs: segment.endMs ?? 0,
    text: segment.text,
  }));

  const built = createDerivedTimedTrack({
    id: trackId,
    origin: "generated",
    format: "vtt",
    language,
    generated: generatedMeta,
    cues,
  });

  if (!built.ok) {
    // Fallback honestly to untimed rather than fabricating timestamps.
    const fallbackMeta: GeneratedSubtitleMetadata = {
      ...generatedMeta,
      timingProvenance: "unavailable",
    };
    const untimed = createUntimedSubtitleTrack({
      id: trackId,
      origin: "generated",
      format: "unknown",
      language,
      text: merged.map((s) => s.text).join("\n"),
      generated: fallbackMeta,
    });
    return {
      ok: true,
      track: untimed,
      timingProvenance: "unavailable",
      totalChunks: chunks.length,
      spokenChunks,
      skippedSilenceChunks,
      failedChunkIndices,
      cancelled,
      elapsedMs,
    };
  }

  return {
    ok: true,
    track: built.track,
    timingProvenance: overallProvenance,
    totalChunks: chunks.length,
    spokenChunks,
    skippedSilenceChunks,
    failedChunkIndices,
    cancelled,
    elapsedMs,
  };
}
