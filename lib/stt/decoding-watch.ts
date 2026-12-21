import { LogitsProcessor, type Tensor } from "@huggingface/transformers";

/** Longest run of words, in tokens, that is looked at as one repeated unit. */
const MAX_UNIT_TOKENS = 24;
/** A chorus or a laugh repeats a few times; the model stuck in a loop never stops. */
const MIN_REPEATS = 5;
const MIN_LOOP_TOKENS = 24;

/** Tokens at the end that only repeat the unit before them, or 0. */
export function loopLength(tokens: readonly number[]): number {
  for (let unit = 1; unit <= MAX_UNIT_TOKENS; unit += 1) {
    const needed = Math.max(MIN_REPEATS * unit, MIN_LOOP_TOKENS);
    if (tokens.length < needed) break;
    let same = 0;
    for (let at = tokens.length - 1; at >= unit; at -= 1) {
      if (tokens[at] !== tokens[at - unit]) break;
      same += 1;
    }
    if (same + unit >= needed) return same;
  }
  return 0;
}

/** Keeps only what was said before the loop; the repeated words are invented. */
export function withoutLoop<T extends { readonly text: string }>(
  segments: readonly T[],
): T[] {
  const kept: T[] = [];
  for (const segment of segments) {
    const loop = /^(.*?)(.{1,120}?)\2{3,}/su.exec(segment.text);
    const text = (loop ? (loop[1] ?? "") : segment.text).trim();
    // The loop can also run over several cues.
    if (text === kept.at(-1)?.text) return kept.slice(0, -1);
    if (text) kept.push({ ...segment, text });
    if (loop) break;
  }
  return kept;
}

function logSumExp(values: Float32Array): number {
  let max = Number.NEGATIVE_INFINITY;
  for (const value of values) if (value > max) max = value;
  let sum = 0;
  for (const value of values) sum += Math.exp(value - max);
  return max + Math.log(sum);
}

/**
 * Follows one transcription word by word: how sure the model is, and whether
 * it is stuck repeating itself, as it does on sound that is not speech. Then it
 * is made to end instead of filling its limit, which takes seconds.
 */
export class DecodingWatch extends LogitsProcessor {
  looped = false;
  private words = 0;
  private logProbability = 0;
  private promptLength = 0;
  private last: { logits: Float32Array; total: number } | null = null;

  constructor(
    private readonly endToken: number,
    private readonly timestampBegin: number,
  ) {
    super();
  }

  /** Mean natural logarithm of the probability of each token, 0 for none. */
  get confidence(): number {
    return this.words > 0 ? this.logProbability / this.words : 0;
  }

  override _call(inputIds: bigint[][], logits: Tensor): Tensor {
    const ids = inputIds[0] ?? [];
    const values = logits.data as Float32Array;
    this.promptLength ||= ids.length;
    if (this.last && ids.length > this.promptLength) {
      const chosen = this.last.logits[Number(ids.at(-1))] ?? 0;
      this.logProbability += chosen - this.last.total;
      this.words += 1;
    }
    this.last = { logits: values, total: logSumExp(values) };
    const written = ids
      .slice(this.promptLength)
      .map(Number)
      .filter((id) => id < this.timestampBegin);
    if (loopLength(written) > 0) {
      this.looped = true;
      values.fill(Number.NEGATIVE_INFINITY);
      values[this.endToken] = 0;
    }
    return logits;
  }
}
