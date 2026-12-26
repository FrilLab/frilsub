import { describe, expect, it } from "vitest";
import { alignSegments, mapSpeech, splitText } from "../lib/stt/cue-timing";
import type { LocalSttSegmentOutput } from "../types/stt";

const RATE = 16_000;

/** Seconds of quiet and of sound, in turns, beginning with quiet. */
function sound(seconds: readonly number[], quiet = 0.001) {
  const samples = seconds.flatMap((length, part) =>
    Array.from(
      { length: Math.round(length * RATE) },
      (_, i) => (part % 2 === 0 ? quiet : 0.1) * Math.sin(i / 5),
    ),
  );
  return mapSpeech(Float32Array.from(samples), RATE);
}
const segment = (
  startOffsetMs: number | null,
  endOffsetMs: number | null,
  text: string,
): LocalSttSegmentOutput => ({ startOffsetMs, endOffsetMs, text });
const times = (segments: readonly LocalSttSegmentOutput[]) =>
  segments.map((s) => [s.startOffsetMs, s.endOffsetMs]);

const FIRST = "The museum opened a new room near the river.";
const SECOND = "Nobody noticed the long letter on the table.";

describe("times of recognized sentences", () => {
  it("starts a sentence just before its sound, not in the silence before", () => {
    expect(
      times(alignSegments([segment(0, 11_000, FIRST)], sound([8, 3]))),
    ).toEqual([[7_900, 11_000]]);
    // Also when the pause is short.
    expect(
      times(alignSegments([segment(0, 3_600, FIRST)], sound([0.6, 3]))),
    ).toEqual([[500, 3_600]]);
  });

  it("moves a boundary that is seconds off into the pause", () => {
    const aligned = alignSegments(
      [segment(0, 1_600, FIRST), segment(1_600, 7_000, SECOND)],
      sound([0.2, 3, 0.8, 3]),
    );
    expect(times(aligned)).toEqual([
      [100, 3_600],
      [3_900, 7_000],
    ]);
  });

  it("gives two sentences of one long segment a time each", () => {
    const aligned = alignSegments(
      [segment(0, 9_000, `${FIRST} ${SECOND}`)],
      sound([0.2, 3, 2.5, 3, 0.3]),
    );
    expect(aligned.map(({ text }) => text)).toEqual([FIRST, SECOND]);
    expect(times(aligned)).toEqual([
      [100, 3_600],
      [5_600, 9_000],
    ]);
  });

  it("splits at a comma only where the speaker stops for long", () => {
    const text = `${FIRST.slice(0, -1)}, ${SECOND}`;
    const cues = (pause: number) =>
      alignSegments([segment(0, 9_000, text)], sound([0.2, 3, pause, 3, 0.3]));
    expect(cues(2)).toHaveLength(2);
    expect(cues(0.3)).toHaveLength(1);
  });

  it("does not split off a remark too short to read", () => {
    const text = `Good morning. ${FIRST}`;
    const cues = (remark: number) =>
      alignSegments(
        [segment(0, 5_000, text)],
        sound([0.2, remark, 0.4, 3, 0.3]),
      );
    expect(cues(0.6).map((cue) => cue.text)).toEqual([text]);
    expect(cues(1.2)).toHaveLength(2);
  });

  it("hides a subtitle soon after its last word", () => {
    const [cue] = alignSegments([segment(0, 9_000, FIRST)], sound([0, 3, 6]));
    expect(cue?.endOffsetMs).toBe(3_400);
  });

  it("finds pauses above steady noise", () => {
    const aligned = alignSegments(
      [segment(0, 9_000, `${FIRST} ${SECOND}`)],
      sound([0.2, 3, 2.5, 3, 0.3], 0.02),
    );
    expect(aligned).toHaveLength(2);
  });

  it("keeps the model's times when it cannot do better", () => {
    // Equally loud all the time.
    const even = mapSpeech(new Float32Array(RATE * 4).fill(0.1), RATE);
    expect(even).toBeNull();
    const segments = [segment(0, 4_000, FIRST)];
    expect(alignSegments(segments, even)).toBe(segments);
    const untimed = [segment(null, null, FIRST)];
    expect(alignSegments(untimed, sound([0.5, 3]))).toBe(untimed);
    // No pause anywhere near: both stay on screen together.
    const joined = alignSegments(
      [segment(0, 6_000, `${FIRST} ${SECOND}`)],
      sound([0, 6]),
    );
    expect(joined.map(({ text }) => text)).toEqual([`${FIRST} ${SECOND}`]);
  });

  it("never loses text, overlaps or runs backwards", () => {
    const aligned = alignSegments(
      [
        segment(0, 2_000, FIRST),
        segment(2_000, 9_500, `${SECOND} ${FIRST}`),
        segment(9_500, 13_000, SECOND),
      ],
      sound([0.3, 3, 0.2, 3, 0.5, 3, 0.1, 3]),
    );
    expect(aligned.map(({ text }) => text).join(" ")).toBe(
      [FIRST, SECOND, FIRST, SECOND].join(" "),
    );
    let before = 0;
    for (const { startOffsetMs, endOffsetMs } of aligned) {
      expect(startOffsetMs).toBeGreaterThanOrEqual(before);
      expect(endOffsetMs).toBeGreaterThan(startOffsetMs ?? 0);
      before = endOffsetMs ?? 0;
    }
  });
});

describe("sentences of a text", () => {
  it("splits at sentence ends and keeps every character", () => {
    for (const text of [
      `${FIRST} ${SECOND}`,
      "박물관은 새로운 방을 열었습니다. 모두가 깜짝 놀랐습니다.",
      "今日は天気がいいです。公園まで歩きましょう。",
    ]) {
      const parts = splitText(text);
      expect(parts).toHaveLength(2);
      expect(parts.map((part) => part.text).join("")).toBe(text);
    }
  });

  it("does not split numbers, web addresses or very short remarks", () => {
    for (const text of [
      "It costs 3.5 dollars at example.com today.",
      "Yes. The museum opened a new room.",
    ]) {
      expect(splitText(text)).toEqual([{ text, goesOn: false }]);
    }
  });
});
