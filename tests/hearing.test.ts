import { Tensor } from "@huggingface/transformers";
import { describe, expect, it } from "vitest";
import {
  DecodingWatch,
  loopLength,
  withoutLoop,
} from "../lib/stt/decoding-watch";
import {
  deservesSecondTry,
  isBelievable,
  otherLanguageHeard,
} from "../lib/stt/hearing";
import type { LocalSttHearing } from "../types/stt";

const heard = (
  noSpeech: number,
  confidence: number,
  languages: Record<string, number>,
  looped = false,
): LocalSttHearing => ({
  noSpeech,
  confidence,
  looped,
  language: {
    status: "detected",
    language: Object.keys(languages)[0] ?? null,
    probability: Object.values(languages)[0] ?? null,
    candidates: Object.entries(languages).map(([language, probability]) => ({
      language,
      probability,
    })),
    mixedOrUncertain: false,
  },
});

// Values measured with the shipped model on synthetic music, noise and speech.
describe("telling speech from other sound", () => {
  it.each([
    ["clear speech", heard(0, -0.24, { ko: 0.99 })],
    ["speech under louder music", heard(0.17, -1.09, { ko: 0.96, ja: 0.03 })],
    ["speech among other voices", heard(0.47, -1.42, { ko: 0.62, ja: 0.11 })],
    ["a loop within speech", heard(0.02, -0.6, { ko: 0.9 }, true)],
    ["an engine that cannot tell", undefined],
  ])("keeps %s", (_, value) => {
    expect(isBelievable(value, "ko")).toBe(true);
  });

  it.each([
    ["music", heard(0.28, -1.91, { sn: 0.61, km: 0.09, ja: 0.09 })],
    ["quiet chords", heard(0.17, -0.68, { km: 0.29, ja: 0.12 }, true)],
    ["applause", heard(0.73, -1.72, { nn: 0.47, ja: 0.11 })],
    ["bangs", heard(0.76, -1.4, { nn: 0.35, en: 0.18, ko: 0.12 })],
    ["invented words over speech", heard(0.23, -2.87, { ko: 0.85 })],
  ])("drops what the model writes on %s", (_, value) => {
    expect(isBelievable(value, "ko")).toBe(false);
  });

  it("does not trust a language that was guessed from music", () => {
    const music = heard(0.29, -1.5, { sn: 0.62, ja: 0.11 });
    expect(isBelievable(music, "sn", false)).toBe(false);
    const looping = heard(0.29, -0.78, { sn: 0.62, ja: 0.11 }, true);
    expect(isBelievable(looping, "sn", false)).toBe(false);
    // Languages that resemble each other share the probability.
    const norwegian = heard(0.02, -0.5, { no: 0.55, nn: 0.4 });
    expect(isBelievable(norwegian, "no", false)).toBe(true);
  });

  it("tries again only where somebody speaks", () => {
    const lost = heard(0.05, -3.5, { ko: 0.99 });
    expect(deservesSecondTry(lost, "ko")).toBe(true);
    const between = heard(0.01, -2.66, { en: 0.53, ko: 0.46 });
    expect(deservesSecondTry(between, "ko")).toBe(true);
    const fine = heard(0.05, -0.4, { ko: 0.99 });
    expect(deservesSecondTry(fine, "ko")).toBe(false);
    const music = heard(0.17, -0.68, { km: 0.29 }, true);
    expect(deservesSecondTry(music, "ko")).toBe(false);
    expect(deservesSecondTry(undefined, "ko")).toBe(false);
  });

  it("notices another language only when it is clear", () => {
    const korean = heard(0.01, -2.4, { ko: 0.99, ja: 0.01 });
    expect(otherLanguageHeard(korean, "sn")).toBe("ko");
    expect(otherLanguageHeard(korean, "ko")).toBeNull();
    const music = heard(0.28, -1.9, { sn: 0.64, ja: 0.11 });
    expect(otherLanguageHeard(music, "ko")).toBeNull();
    expect(otherLanguageHeard(undefined, "ko")).toBeNull();
  });
});

describe("a model stuck repeating itself", () => {
  const repeat = (unit: number[], times: number) =>
    Array.from({ length: times }, () => unit).flat();

  it("tells a loop from a chorus", () => {
    expect(loopLength([9, 8, ...repeat([1, 2, 3], 9)])).toBeGreaterThan(0);
    expect(loopLength([9, 8, ...repeat([5], 30)])).toBeGreaterThan(0);
    expect(loopLength(repeat([1, 2, 3, 4], 4))).toBe(0);
    expect(loopLength(repeat([7], 12))).toBe(0);
    expect(loopLength(Array.from({ length: 200 }, (_, i) => i))).toBe(0);
  });

  it("ends the transcription instead of filling its limit", () => {
    const END = 10;
    const watch = new DecodingWatch(END, 12);
    const step = (ids: number[]) => {
      const values = new Float32Array(20);
      values[3] = 5;
      const logits = new Tensor("float32", values, [1, 20]);
      watch._call([ids.map(BigInt)], logits);
      return (logits.data as Float32Array).indexOf(
        Math.max(...(logits.data as Float32Array)),
      );
    };
    const ids = [0, 1];
    let next = step(ids);
    // Timestamps between the words do not hide the loop.
    for (let i = 0; next !== END && i < 200; i += 1) {
      ids.push(i % 4 === 3 ? 15 : next);
      next = step(ids);
    }
    expect(watch.looped).toBe(true);
    expect(ids.length).toBeLessThan(50);
    expect(watch.confidence).toBeLessThan(0);
  });

  it("keeps the words before the loop", () => {
    const texts = (...all: string[]) =>
      withoutLoop(all.map((text) => ({ text }))).map(({ text }) => text);
    expect(texts("안녕하세요.", `그리고 ${"그의 ".repeat(9)}`)).toEqual([
      "안녕하세요.",
      "그리고",
    ]);
    expect(texts("One.", "13.6%", "13.6%", "13.6%")).toEqual(["One."]);
    expect(texts("구독, 좋아요, ".repeat(6))).toEqual([]);
  });
});
