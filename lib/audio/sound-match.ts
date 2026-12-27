import { computeRms } from "../stt-poc/audio";

/** Loudness is compared first, in steps this long; then the sound itself. */
const STEP_MS = 10;
/** Every this many samples are enough to compare two copies of one sound. */
const DECIMATE = 4;
/** Places whose loudness fits best, of which the sound is compared. */
const MAX_PLACES = 24;
/**
 * The same sound in two encodings scores above 0.9, other sound below 0.2. In
 * between is sound with a gap, which would give a wrong place.
 */
const SAME_SOUND = 0.8;
/** About -50 dB: too quiet to tell anything from. */
export const TOO_QUIET_RMS = 0.003;

export interface SoundMatch {
  /** Where the sound begins, in samples. */
  readonly at: number;
  /** 1 for an exact copy, whatever its volume. */
  readonly score: number;
}

/** Averages neighbours, so that both copies lose the same high tones. */
function decimate(samples: Float32Array): Float32Array {
  const out = new Float32Array(Math.floor(samples.length / DECIMATE));
  for (let i = 0; i < out.length; i += 1) {
    let sum = 0;
    for (let j = 0; j < DECIMATE; j += 1) sum += samples[i * DECIMATE + j] ?? 0;
    out[i] = sum / DECIMATE;
  }
  return out;
}

function loudness(samples: Float32Array, step: number): Float32Array {
  const out = new Float32Array(Math.floor(samples.length / step));
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Math.log(
      1e-4 +
        computeRms(samples, i * step, Math.min(samples.length, (i + 1) * step)),
    );
  }
  return out;
}

/** How alike `part` and the stretch of `whole` from `at` on are, from -1 to 1. */
function likeness(
  part: Float32Array,
  whole: Float32Array,
  at: number,
  centred: boolean,
): number {
  const n = part.length;
  if (at < 0 || at + n > whole.length || n === 0) return -1;
  let sumA = 0;
  let sumB = 0;
  let aa = 0;
  let bb = 0;
  let ab = 0;
  for (let i = 0; i < n; i += 1) {
    const a = part[i] ?? 0;
    const b = whole[at + i] ?? 0;
    sumA += a;
    sumB += b;
    aa += a * a;
    bb += b * b;
    ab += a * b;
  }
  if (centred) {
    aa -= (sumA * sumA) / n;
    bb -= (sumB * sumB) / n;
    ab -= (sumA * sumB) / n;
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0;
}

/**
 * Finds a stretch of sound inside a longer one. Tells both that it is there,
 * which no address or length can prove, and where, to a fraction of a
 * millisecond. `near` limits the search to the surroundings of one place.
 */
export function findSound(
  part: Float32Array,
  whole: Float32Array,
  sampleRate: number,
  near?: { readonly at: number; readonly within: number },
): SoundMatch | null {
  if (computeRms(part) < TOO_QUIET_RMS || part.length > whole.length)
    return null;
  const step = Math.round((STEP_MS / 1000) * sampleRate);
  const from = near ? Math.max(0, near.at - near.within) : 0;
  const to = near
    ? Math.min(whole.length, near.at + near.within + part.length)
    : whole.length;
  const searched = whole.subarray(from, to);
  const partSteps = loudness(part, step);
  const wholeSteps = loudness(searched, step);
  const places: { step: number; score: number }[] = [];
  for (let at = 0; at + partSteps.length <= wholeSteps.length; at += 1) {
    places.push({ step: at, score: likeness(partSteps, wholeSteps, at, true) });
  }
  places.sort((a, b) => b.score - a.score);

  const small = decimate(part);
  const smallWhole = decimate(searched);
  const reach = Math.ceil((1.5 * step) / DECIMATE);
  let best: SoundMatch | null = null;
  const tried: number[] = [];
  for (const place of places) {
    if (tried.length >= MAX_PLACES) break;
    // Its neighbour was compared already, together with this place.
    if (tried.some((other) => Math.abs(other - place.step) <= 1)) continue;
    tried.push(place.step);
    const middle = Math.round((place.step * step) / DECIMATE);
    for (let at = middle - reach; at <= middle + reach; at += 1) {
      const score = likeness(small, smallWhole, at, false);
      if (score > (best?.score ?? SAME_SOUND)) {
        best = { at: from + at * DECIMATE, score };
      }
    }
    if (best && best.score > 0.9) break;
  }
  return best;
}
