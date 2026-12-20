import { computeRms } from "../stt-poc/audio";

const FRAME_MS = 100;
const MIN_SILENCE_MS = 1_000;
const LEAD_IN_MS = 200;
/**
 * Background noise, about -50 dB. Much lower than the level below which a whole
 * window is skipped, because a sentence may begin quietly.
 */
const NOISE_RMS = 0.003;

/** Marks the 100 ms frames of a window in which something can be heard. */
export function findAudibleFrames(
  samples: Float32Array,
  sampleRate: number,
): readonly boolean[] {
  const size = Math.max(1, Math.round((sampleRate * FRAME_MS) / 1000));
  return Array.from(
    { length: Math.floor(samples.length / size) },
    (_, frame) =>
      computeRms(samples, frame * size, (frame + 1) * size) >= NOISE_RMS,
  );
}

/**
 * The model often dates a sentence from the start of the silence before it.
 * Returns where the sound within the sentence's own time begins. A breath
 * counts as sound: a cue may come early, but never after its first word.
 */
export function audibleStartMs(
  audible: readonly boolean[],
  startMs: number,
  endMs: number,
): number {
  const first = audible.indexOf(true, Math.floor(startMs / FRAME_MS));
  const soundMs = first * FRAME_MS;
  return first >= 0 && soundMs < endMs && soundMs - startMs >= MIN_SILENCE_MS
    ? soundMs - LEAD_IN_MS
    : startMs;
}
