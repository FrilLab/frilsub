import { describe, expect, it } from "vitest";
import { audibleStartMs, findAudibleFrames } from "../lib/stt/cue-start";

const RATE = 16_000;
/** Seconds of near silence and of sound, in turns. */
function sound(...seconds: number[]): readonly boolean[] {
  const samples = seconds.flatMap((length, part) =>
    Array.from({ length: length * RATE }, (_, i) =>
      part % 2 === 0 ? 0.001 : 0.1 * Math.sin(i / 5),
    ),
  );
  return findAudibleFrames(Float32Array.from(samples), RATE);
}

describe("cue start", () => {
  it("leaves out the silence a sentence is dated from", () => {
    expect(audibleStartMs(sound(8, 3), 0, 11_000)).toBe(7_800);
    expect(audibleStartMs(sound(0, 2, 3, 2), 2_000, 7_000)).toBe(4_800);
    // Never past a sound, which may be the first word.
    expect(audibleStartMs(sound(5, 0.1, 3, 2), 0, 10_000)).toBe(4_800);
  });

  it("does not take a quiet beginning for silence", () => {
    const samples = Float32Array.from({ length: 6 * RATE }, (_, i) =>
      i < 3 * RATE ? (i % 2 ? 0.005 : -0.005) : 0.1 * Math.sin(i / 5),
    );
    expect(audibleStartMs(findAudibleFrames(samples, RATE), 0, 6_000)).toBe(0);
  });

  it("keeps the model's time for short pauses and unheard text", () => {
    expect(audibleStartMs(sound(0.5, 3), 0, 3_500)).toBe(0);
    expect(audibleStartMs(sound(4), 0, 4_000)).toBe(0);
    // Sound that begins after the sentence ended is not its sound.
    expect(audibleStartMs(sound(5, 2), 0, 3_000)).toBe(0);
  });
});
