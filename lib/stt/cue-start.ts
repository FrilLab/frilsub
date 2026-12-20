import { computeRms, DEFAULT_CHUNKING_OPTIONS } from "../stt-poc/audio";

const FRAME_MS = 100;
/** Sound that lasts; a click or a breath does not begin a sentence. */
const MIN_SOUND_FRAMES = 3;
const MIN_SILENCE_MS = 1_000;
const LEAD_IN_MS = 200;

/** Marks the 100 ms frames of a window in which something can be heard. */
export function findAudibleFrames(
  samples: Float32Array,
  sampleRate: number,
): readonly boolean[] {
  const size = Math.max(1, Math.round((sampleRate * FRAME_MS) / 1000));
  return Array.from(
    { length: Math.floor(samples.length / size) },
    (_, frame) =>
      computeRms(samples, frame * size, (frame + 1) * size) >=
      DEFAULT_CHUNKING_OPTIONS.silenceThresholdRms,
  );
}

/**
 * The model often dates a sentence from the start of the silence before it.
 * Returns where the sound within the sentence's own time begins.
 */
export function audibleStartMs(
  audible: readonly boolean[],
  startMs: number,
  endMs: number,
): number {
  const from = Math.floor(startMs / FRAME_MS);
  const first = audible.findIndex(
    (_, frame) =>
      frame >= from &&
      audible
        .slice(frame, frame + MIN_SOUND_FRAMES)
        .every((isAudible) => isAudible),
  );
  const soundMs = first * FRAME_MS;
  return first >= 0 && soundMs < endMs && soundMs - startMs >= MIN_SILENCE_MS
    ? soundMs - LEAD_IN_MS
    : startMs;
}
