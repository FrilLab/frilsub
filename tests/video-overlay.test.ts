import { describe, expect, it } from "vitest";
import {
  createDerivedTimedTrack,
  createUntimedSubtitleTrack,
} from "../lib/subtitles/serializer";
import { buildOverlayCues } from "../lib/video/overlay";

const makeTrack = (text: string, endMs: number | null = 2500) => {
  const result = createDerivedTimedTrack({
    id: text,
    origin: "generated",
    cues: [{ id: "cue-1", startMs: 1000, endMs, text }],
  });
  if (!result.ok) throw new Error(result.error);
  return result.track;
};

describe("video overlay timing", () => {
  it("preserves and combines aligned cue times", () => {
    expect(buildOverlayCues(makeTrack("Hello"), makeTrack("안녕"))).toEqual([
      { startMs: 1000, endMs: 2500, text: "Hello\n안녕" },
    ]);
  });
  it("rejects missing and mismatched timing rather than inventing it", () => {
    expect(buildOverlayCues(makeTrack("Hello", null))).toBeNull();
    expect(
      buildOverlayCues(makeTrack("Hello"), makeTrack("안녕", 3000)),
    ).toBeNull();
    expect(
      buildOverlayCues(createUntimedSubtitleTrack({ text: "hello" })),
    ).toBeNull();
  });
});
