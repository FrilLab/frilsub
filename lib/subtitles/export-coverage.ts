import type { SubtitleTrack } from "../../types/subtitle";
import { NO_END } from "../audio/windowed-decoder";
import { missingRanges } from "../stt/playback-schedule";

type Ranges = readonly (readonly [number, number])[];

export interface ExportCoverage {
  /** Nothing of the video is missing in the exported file. */
  readonly complete: boolean;
  /** Finished media time, if the length of the media is known. */
  readonly readyMs: number | null;
  readonly totalMs: number | null;
}

/** Whether a generated subtitle covers its whole video, gaps included. */
export function exportCoverage(params: {
  readonly original: SubtitleTrack | null;
  /** Set when the translation is exported. */
  readonly translated?: SubtitleTrack | null;
  /** Recognized or silent media time; absent for subtitles from a file. */
  readonly ranges?: Ranges | undefined;
  readonly durationMs?: number | undefined;
}): ExportCoverage {
  const { original, translated, durationMs } = params;
  // What was heard of a broadcast is all there is.
  const ranges = durationMs === NO_END ? undefined : params.ranges;
  const gaps =
    ranges && durationMs ? missingRanges(durationMs, ranges) : undefined;
  const missingMs =
    gaps?.reduce((sum, [start, end]) => sum + end - start, 0) ?? 0;
  return {
    complete:
      (ranges === undefined || (gaps !== undefined && missingMs === 0)) &&
      (translated === undefined || !hasUntranslated(original, translated)),
    readyMs: gaps && durationMs ? durationMs - missingMs : null,
    totalMs: durationMs || null,
  };
}

function hasUntranslated(
  original: SubtitleTrack | null,
  translated: SubtitleTrack | null,
): boolean {
  if (!translated) return true;
  if (original?.timing !== "timed" || translated.timing !== "timed") {
    return false;
  }
  const done = new Set(
    translated.cues.filter(({ text }) => text.trim()).map(({ id }) => id),
  );
  return original.cues.some(({ id, text }) => text.trim() && !done.has(id));
}

/** Leaves out cues without text, so that none is exported as if it were empty. */
export function withoutEmptyCues(track: SubtitleTrack): SubtitleTrack {
  return track.timing === "timed"
    ? { ...track, cues: track.cues.filter(({ text }) => text.trim()) }
    : track;
}
