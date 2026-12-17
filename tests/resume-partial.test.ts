import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildWindowDescriptors,
  completedWindowRanges,
  windowsWithinRanges,
} from "../lib/audio/windowed-decoder";
import {
  findResumableGeneratedRecord,
  type GeneratedCacheIdentity,
  getTabGeneratedTranscripts,
  saveGeneratedTranscript,
  updateGeneratedTranscriptEdit,
} from "../lib/stt/history";
import { createDerivedTimedTrack } from "../lib/subtitles/serializer";

const track = (id: string) => {
  const built = createDerivedTimedTrack({
    id,
    origin: "generated",
    language: "en",
    cues: [{ id: "c0", startMs: 0, endMs: 1000, text: "hello" }],
  });
  if (!built.ok) throw new Error(built.error);
  return built.track;
};

const identity = (
  over: Partial<GeneratedCacheIdentity> = {},
): GeneratedCacheIdentity => ({
  sourceType: "detected-resource",
  pageOrigin: "https://example.test",
  sourceAudioId: "a",
  audioFingerprint: "high-quality",
  timelineOffsetMs: 0,
  durationMs: 600_000,
  engineId: "whisper-base-q8",
  modelRevision: "rev",
  requestedLanguage: "auto",
  outputLanguage: "en",
  ...over,
});

const query = {
  sourceType: "detected-resource" as const,
  pageOrigin: "https://example.test",
  durationMs: 600_040,
  timelineOffsetMs: 0,
  modelRevision: "rev",
  requestedLanguage: "auto",
};

describe("resuming an unfinished transcript", () => {
  beforeEach(() => {
    const data: Record<string, unknown> = {};
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          get: async (key: string | null) =>
            key === null ? { ...data } : { [key]: data[key] },
          set: async (values: Record<string, unknown>) =>
            void Object.assign(data, structuredClone(values)),
          remove: async (key: string) => void delete data[key],
        },
      },
    });
  });

  const partial = async (over?: Partial<GeneratedCacheIdentity>) => {
    await saveGeneratedTranscript(1, track("partial"), "a.vtt", {
      status: "partial",
      completedRanges: [[0, 25_000]],
      cacheIdentity: identity(over),
    });
    return getTabGeneratedTranscripts(1);
  };

  it("continues after the player switched quality", async () => {
    expect(
      findResumableGeneratedRecord(await partial(), "partial", query)?.id,
    ).toBe("partial");
  });

  it("does not continue another recording, origin, language or selection", async () => {
    const records = await partial();
    const find = (id: string | undefined, over: Partial<typeof query> = {}) =>
      findResumableGeneratedRecord(records, id, { ...query, ...over });
    expect(find(undefined)).toBeNull();
    expect(find("other")).toBeNull();
    expect(find("partial", { durationMs: 605_000 })).toBeNull();
    expect(find("partial", { pageOrigin: "https://b.test" })).toBeNull();
    expect(find("partial", { requestedLanguage: "ko" })).toBeNull();
  });

  it("replaces the unfinished record, but never one the user edited", async () => {
    await partial();
    await saveGeneratedTranscript(1, track("full"), "a.vtt", {
      status: "complete",
      continuesId: "partial",
    });
    expect((await getTabGeneratedTranscripts(1)).map((r) => r.id)).toEqual([
      "full",
    ]);

    await partial();
    await updateGeneratedTranscriptEdit(1, "partial", track("partial"));
    await saveGeneratedTranscript(1, track("full2"), "a.vtt", {
      status: "complete",
      continuesId: "partial",
    });
    expect((await getTabGeneratedTranscripts(1)).map((r) => r.id)).toContain(
      "partial",
    );
  });
});

describe("finished time spans across renditions", () => {
  const layout = (stepMs: number, count: number) =>
    Array.from({ length: count }, (_, index) => ({
      index,
      sourceStartMs: index * stepMs,
      sourceEndMs: (index + 1) * stepMs,
      coreDurationMs: stepMs,
      durationMs: stepMs,
    }));
  const reusable = (
    from: ReturnType<typeof layout>,
    done: number[],
    to: ReturnType<typeof layout>,
  ) =>
    windowsWithinRanges(to, completedWindowRanges(from, done)).map(
      (window) => window.index,
    );

  it("repeats a window whose tail was never recognized", () => {
    // Four-second segments make 28 s windows, six-second ones make 30 s.
    expect(reusable(layout(28_000, 5), [0], layout(30_000, 5))).toEqual([]);
    expect(
      reusable(layout(28_000, 5), [0, 1, 2, 3], layout(30_000, 5)),
    ).toEqual([0, 1, 2]);
    expect(reusable(layout(28_000, 5), [0, 2, 3], layout(30_000, 5))).toEqual([
      2,
    ]);
  });

  it("reuses every finished window when the layout is unchanged", () => {
    const windows = buildWindowDescriptors(120_000);
    expect(reusable(windows, [3, 0, 1], windows)).toEqual([0, 1, 3]);
  });
});
