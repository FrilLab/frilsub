import { describe, expect, it } from "vitest";
import { describeGeneration } from "../lib/stt/job-progress";
import type { ProgressiveJobSnapshot } from "../lib/stt/progressive-pipeline";

const snap = (changes: Partial<ProgressiveJobSnapshot>) =>
  ({
    phase: "processing",
    mode: "generate-and-translate",
    translationStage: "processing",
    totalDurationMs: 19_000,
    completedAudioDurationMs: 19_000,
    completedOriginalCues: 8,
    completedTranslatedCues: 7,
    failedTranslationCueIds: [],
    recognitionDone: true,
    ...changes,
  }) as ProgressiveJobSnapshot;

describe("progress of a running generation job", () => {
  it("is not complete when all audio was read but a translation is missing", () => {
    expect(describeGeneration(snap({}), "ended")).toEqual({
      activity: "translating",
      percent: 99,
    });
    expect(
      describeGeneration(snap({ completedTranslatedCues: 0 }), "ended").percent,
    ).toBe(90);
  });

  it("stops at 99 until the job itself has ended", () => {
    expect(
      describeGeneration(snap({ completedTranslatedCues: 8 }), "ended"),
    ).toEqual({ activity: "finalizing", percent: 99 });
  });

  it("counts failed translations as handled", () => {
    expect(
      describeGeneration(snap({ failedTranslationCueIds: ["cue"] }), null)
        .activity,
    ).toBe("finalizing");
  });

  it.each([
    ["waiting", "waiting_audio"],
    ["muted", "waiting_audio"],
    ["listening", "recognizing"],
    ["ended", "finalizing"],
  ] as const)("follows a tab that is %s", (heard, activity) => {
    expect(
      describeGeneration(snap({ recognitionDone: false }), heard).activity,
    ).toBe(activity);
  });

  it("has no percentage before anything is known", () => {
    expect(describeGeneration(null, null)).toEqual({
      activity: "initializing",
      percent: null,
    });
  });
});
