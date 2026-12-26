import type { SubtitleTrack } from "../../types/subtitle";

/** Longest a cue without an end stays, so that it does not cover a pause. */
const MAX_OPEN_CUE_MS = 7_000;

/**
 * Some files, such as YouTube's, may leave out how long a cue lasts: it stays
 * until the next one. The track itself keeps saying that the end is unknown.
 */
export function withKnownEnds(track: SubtitleTrack): SubtitleTrack {
  if (
    track.timing !== "timed" ||
    track.cues.every(({ endMs }) => endMs !== null)
  ) {
    return track;
  }
  const starts = [...new Set(track.cues.map(({ startMs }) => startMs))].sort(
    (a, b) => a - b,
  );
  const nextStart = new Map(
    starts.map((start, index) => [start, starts[index + 1]]),
  );
  return {
    ...track,
    cues: track.cues.map((cue) =>
      cue.endMs === null
        ? {
            ...cue,
            endMs: Math.min(
              nextStart.get(cue.startMs) ?? Number.POSITIVE_INFINITY,
              cue.startMs + MAX_OPEN_CUE_MS,
            ),
          }
        : cue,
    ),
  };
}
