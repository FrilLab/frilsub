import { describe, expect, it } from "vitest";
import {
  buildWindowDescriptors,
  type DecodedAudioWindow,
  keepProbedWindows,
  layoutStartMs,
} from "../lib/audio/windowed-decoder";

const spans = (durationMs: number, playheadMs?: number) =>
  buildWindowDescriptors(
    durationMs,
    25_000,
    0,
    layoutStartMs(playheadMs, durationMs),
  ).map(({ sourceStartMs, sourceEndMs }) => [sourceStartMs, sourceEndMs]);

describe("window layout", () => {
  it("begins with a short window at the playhead and leaves no gap", () => {
    expect(spans(120_000, 40_000)).toEqual([
      [0, 25_000],
      [25_000, 40_000],
      [40_000, 48_000],
      [48_000, 73_000],
      [73_000, 98_000],
      [98_000, 120_000],
    ]);
    expect(spans(60_000, 0)).toEqual([
      [0, 8_000],
      [8_000, 33_000],
      [33_000, 58_000],
      [58_000, 60_000],
    ]);
  });

  it("starts at zero when the playhead is near either end", () => {
    expect(spans(60_000, 2_000)).toEqual(spans(60_000, 0));
    expect(spans(60_000, 58_000)).toEqual(spans(60_000, 0));
  });

  it("does not split what fits into one normal window", () => {
    expect(spans(19_000, 0)).toEqual([[0, 19_000]]);
    expect(spans(60_000, 40_000)).toEqual([
      [0, 25_000],
      [25_000, 40_000],
      [40_000, 60_000],
    ]);
  });

  it("keeps equal windows without a playhead", () => {
    expect(spans(60_000)).toEqual([
      [0, 25_000],
      [25_000, 50_000],
      [50_000, 60_000],
    ]);
  });
});

describe("windows decoded for language detection", () => {
  const makeWindow = (index: number) =>
    ({
      index,
      samples: new Float32Array(4).fill(0.5),
    }) as unknown as DecodedAudioWindow;

  it("are used once for recognition instead of being read again", async () => {
    const reads: number[] = [];
    const probed = keepProbedWindows(async (index) => {
      reads.push(index);
      return makeWindow(index);
    });
    const window = makeWindow(0);
    probed.keep(window);
    expect(await probed.decode(0)).toBe(window);
    expect(reads).toEqual([]);
    expect(await probed.decode(0)).not.toBe(window);
    expect(reads).toEqual([0]);
  });

  it("are limited in number and cleared when the job ends", () => {
    const probed = keepProbedWindows(async (index) => makeWindow(index));
    const all = [0, 1, 2].map(makeWindow);
    for (const window of all) probed.keep(window);
    expect(all.map(({ samples }) => samples[0])).toEqual([0.5, 0.5, 0]);
    probed.clear();
    expect(all.map(({ samples }) => samples[0])).toEqual([0, 0, 0]);
  });
});
