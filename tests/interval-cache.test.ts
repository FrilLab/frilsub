import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChromeAIGlobalScope } from "../lib/ai/types";
import type { WindowedAudioSource } from "../lib/audio/windowed-decoder";
import {
  type CachedTranslationEntry,
  computeTrackContentRevision,
  getTabGeneratedTranscripts,
  saveGeneratedTranscript,
  updateGeneratedTranscriptEdit,
} from "../lib/stt/history";
import {
  type ProgressiveJobControls,
  type ProgressiveJobSnapshot,
  runProgressiveWindowedSubtitleJob,
} from "../lib/stt/progressive-pipeline";
import {
  exportCoverage,
  withoutEmptyCues,
} from "../lib/subtitles/export-coverage";
import { createDerivedTimedTrack } from "../lib/subtitles/serializer";
import {
  carryEdits,
  createEmptyTabPanelState,
  createGenerationStartingState,
  resolveRunnerUpdateTracks,
} from "../lib/video/panel-state";
import type { LocalSttEngine } from "../types/stt";
import type { TimedSubtitleTrack } from "../types/subtitle";

const track = (
  id: string,
  texts: readonly string[],
  origin: "generated" | "translated" = "generated",
): TimedSubtitleTrack => {
  const built = createDerivedTimedTrack({
    id,
    origin,
    language: origin === "translated" ? "ko" : "en",
    cues: texts.map((text, index) => ({
      id: `cue-${index}`,
      startMs: index * 10_000,
      endMs: index * 10_000 + 2_000,
      text,
    })),
  });
  if (!built.ok) throw new Error(built.error);
  return built.track;
};

const withText = (
  base: TimedSubtitleTrack,
  id: string,
  text: string,
): TimedSubtitleTrack => ({
  ...base,
  cues: base.cues.map((cue) => (cue.id === id ? { ...cue, text } : cue)),
});

const translation = (
  original: TimedSubtitleTrack,
  texts: readonly string[],
): CachedTranslationEntry => ({
  sourceTrackRevision: computeTrackContentRevision(original),
  sourceLanguage: "en",
  targetLanguage: "ko",
  routeKind: "direct",
  status: "partial",
  failedIds: [],
  translatedTrack: track(`${original.id}:ko`, texts, "translated"),
  updatedAt: 1,
});

describe("storing finished parts while a job runs", () => {
  let data: Record<string, unknown>;
  let limit: number;

  beforeEach(() => {
    data = {};
    limit = Number.POSITIVE_INFINITY;
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          get: async (key: string | null) =>
            key === null ? { ...data } : { [key]: data[key] },
          set: async (values: Record<string, unknown>) => {
            const next = { ...data, ...structuredClone(values) };
            if (JSON.stringify(next).length > limit) throw new Error("QUOTA");
            data = next;
          },
          remove: async (keys: string | string[]) => {
            for (const key of [keys].flat()) delete data[key];
          },
        },
      },
    });
  });

  it("grows one record, with a translation that fits its cues", async () => {
    const early = track("job", ["one"]);
    await saveGeneratedTranscript(1, early, "a.vtt", {
      status: "partial",
      completedRanges: [[0, 10_000]],
      translation: translation(early, ["하나"]),
    });
    const later = track("job", ["one", "two"]);
    await saveGeneratedTranscript(1, later, "a.vtt", {
      status: "partial",
      completedRanges: [[0, 20_000]],
    });
    const [record, ...others] = await getTabGeneratedTranscripts(1);
    expect(others).toEqual([]);
    expect(record?.completedRanges).toEqual([[0, 20_000]]);
    // The stored translation belonged to the shorter transcript.
    expect(record?.translations).toBeUndefined();
  });

  it("keeps edits and identity of a transcript that is only shown again", async () => {
    const original = track("job", ["one"]);
    await saveGeneratedTranscript(1, original, "a.vtt", {
      status: "complete",
      completedRanges: [[0, 10_000]],
      editedTrack: withText(original, "cue-0", "ONE"),
    });
    await saveGeneratedTranscript(1, original, "a.vtt", { status: "complete" });
    const [record] = await getTabGeneratedTranscripts(1);
    expect(record?.editedTrack).toMatchObject({ cues: [{ text: "ONE" }] });
    expect(record?.completedRanges).toEqual([[0, 10_000]]);
  });

  it("keeps the record each tab shows when room runs out", async () => {
    const big = "x".repeat(180_000);
    data["panelState:1"] = { selectedSourceId: "shown" };
    await saveGeneratedTranscript(1, track("shown", [big]), "a.vtt");
    for (let tab = 2; tab < 8; tab += 1) {
      await saveGeneratedTranscript(tab, track(`t${tab}`, [big]), "b.vtt");
    }
    expect((await getTabGeneratedTranscripts(1))[0]?.id).toBe("shown");
    expect(await getTabGeneratedTranscripts(2)).toEqual([]);
    expect((await getTabGeneratedTranscripts(7))[0]?.id).toBe("t7");
  });

  it("says so when Chrome has no room, and leaves the rest as it was", async () => {
    data["panelState:1"] = { selectedSourceId: "shown" };
    await saveGeneratedTranscript(1, track("shown", ["kept"]), "a.vtt");
    limit = JSON.stringify(data).length + 100;
    expect(
      await saveGeneratedTranscript(
        2,
        track("new", ["y".repeat(5_000)]),
        "b.vtt",
      ),
    ).toBeNull();
    expect((await getTabGeneratedTranscripts(1))[0]?.id).toBe("shown");
  });

  it("replaces an edited record only together with its edits", async () => {
    const partial = track("partial", ["one"]);
    await saveGeneratedTranscript(1, partial, "a.vtt", { status: "partial" });
    const edited = withText(partial, "cue-0", "ONE");
    await updateGeneratedTranscriptEdit(1, "partial", edited);
    const full = track("full", ["one", "two"]);
    const carried = carryEdits(partial, edited, full);
    await saveGeneratedTranscript(1, full, "a.vtt", {
      status: "complete",
      continuesId: "partial",
      ...(carried ? { editedTrack: carried } : {}),
    });
    const records = await getTabGeneratedTranscripts(1);
    expect(records.map(({ id }) => id)).toEqual(["full"]);
    expect(records[0]?.recognizedTrack.plainText).toBe("one\ntwo");
    expect(records[0]?.editedTrack?.plainText).toBe("ONE\ntwo");
  });
});

describe("going on with unfinished subtitles", () => {
  const partial = track("partial", ["one", "two"]);
  const shown = {
    ...createEmptyTabPanelState(1, 1, "https://example.test", "ko"),
    selectedSourceKind: "generated" as const,
    selectedSourceId: "partial",
    recognizedOriginalTrack: partial,
    editedOriginalTrack: withText(partial, "cue-1", "TWO"),
    translatedTrack: track("partial:ko", ["하나", "둘"], "translated"),
  };
  const start = (resumes: boolean, targetLanguage = "ko") =>
    createGenerationStartingState(shown, {
      revision: 1,
      sourceLanguage: "",
      targetLanguage,
      job: {
        jobId: "job",
        kind: "generate-and-translate",
        tabRevision: 1,
        documentId: "",
        playerId: null,
        sourceId: "media",
        sourceLanguage: "",
        targetLanguage,
        status: "starting",
        updatedAt: 0,
      },
      withTranslation: true,
      resumes,
    });

  it("keeps them on screen, but never those of another job", () => {
    expect(start(true).recognizedOriginalTrack).toBe(partial);
    expect(start(true).translatedTrack).toBe(shown.translatedTrack);
    expect(start(true, "ja").recognizedOriginalTrack).toBe(partial);
    expect(start(true, "ja").translatedTrack).toBeNull();
    expect(start(false).recognizedOriginalTrack).toBeNull();
  });

  it("carries edits and translation over to the grown transcript", () => {
    const grown = track("job-track", ["one", "two", "three"]);
    const update = { recognizedTrack: grown, filename: "a.vtt" };
    const next = resolveRunnerUpdateTracks(start(true), {
      ...update,
      continuesId: "partial",
    });
    expect(next.recognizedTrack).toBe(grown);
    expect(next.editedTrack?.plainText).toBe("one\nTWO\nthree");
    expect(next.translatedTrack).toBe(shown.translatedTrack);
    expect(
      resolveRunnerUpdateTracks(start(true), update).translatedTrack,
    ).toBeNull();
  });

  it("does not put an edit on a cue that now says something else", () => {
    const other = track("other", ["one", "deux"]);
    expect(carryEdits(partial, shown.editedOriginalTrack, other)).toBeNull();
  });
});

describe("what an export would leave out", () => {
  const original = track("t", ["one", "two"]);

  it("counts each part of the video once and never calls a gap finished", () => {
    const of = (ranges: readonly (readonly [number, number])[]) =>
      exportCoverage({ original, ranges, durationMs: 60_000 });
    expect(of([[40_000, 60_000]])).toEqual({
      complete: false,
      readyMs: 20_000,
      totalMs: 60_000,
    });
    expect(
      of([
        [0, 30_000],
        [20_000, 60_000],
      ]).complete,
    ).toBe(true);
    expect(exportCoverage({ original, ranges: [] }).complete).toBe(false);
    expect(exportCoverage({ original }).complete).toBe(true);
  });

  it("misses translations, and leaves empty cues out of the file", () => {
    const translated = withText(
      track("t:ko", ["하나", "둘"], "translated"),
      "cue-1",
      "",
    );
    expect(exportCoverage({ original, translated }).complete).toBe(false);
    expect(exportCoverage({ original, translated: null }).complete).toBe(false);
    const kept = withoutEmptyCues(translated) as TimedSubtitleTrack;
    expect(kept.cues.map(({ id }) => id)).toEqual(["cue-0"]);
  });
});

describe("a running job", () => {
  const RATE = 16_000;
  const windows = [0, 1, 2].map((index) => ({
    index,
    sourceStartMs: index * 10_000,
    sourceEndMs: (index + 1) * 10_000,
    durationMs: 10_000,
  }));
  const source: WindowedAudioSource = {
    meta: {
      id: "media",
      sourceType: "detected-resource",
      name: "lesson.mp4",
      format: "mp4",
      kind: "muxed",
      timelineOffsetMs: 0,
      durationMs: 30_000,
      sampleRate: RATE,
      byteLength: 1,
      decodingStrategy: "demuxed-windowed",
    },
    windows,
    async decodeWindow(index) {
      const window = windows[index];
      if (!window) throw new RangeError("window");
      return {
        ...window,
        samples: new Float32Array(RATE).fill(0.2),
        sampleRate: RATE,
        isSilence: false,
        rms: 0.2,
        ownsSamples: true,
      };
    },
    readProbeSamples: async () => new Float32Array(RATE).fill(0.2),
    releaseWindow: () => undefined,
    releaseAll: () => undefined,
  };
  const engine: LocalSttEngine = {
    id: "mock",
    checkAvailability: async () => ({
      state: "ready",
      engineId: "mock",
      timingProvenance: "accurate",
    }),
    prepare: async () => ({
      ok: true,
      session: {
        engineId: "mock",
        timingProvenance: "accurate",
        transcribeChunk: async ({ chunkIndex }) => {
          await new Promise((resolve) => setTimeout(resolve, 10));
          return {
            timingProvenance: "accurate",
            segments: [
              {
                startOffsetMs: 0,
                endOffsetMs: 2_000,
                text: `cue ${chunkIndex}`,
              },
            ],
          };
        },
        destroy: async () => undefined,
      },
    }),
  };
  const asked: string[] = [];
  const scope = {
    document: {},
    Translator: {
      availability: async () => "available",
      create: async ({ targetLanguage }: { targetLanguage: string }) => ({
        translate: async (text: string) => {
          asked.push(`${targetLanguage}:${text}`);
          return `${targetLanguage}:${text}`;
        },
        destroy: () => undefined,
      }),
    },
  } as unknown as ChromeAIGlobalScope;

  it("reports which media time is finished, in any order", async () => {
    const snapshots: ProgressiveJobSnapshot[] = [];
    await runProgressiveWindowedSubtitleJob(source, {
      mode: "generate-only",
      sourceLanguage: "en",
      engine,
      priorityStartMs: 20_000,
      onSnapshot: (snapshot) => snapshots.push(snapshot),
    });
    expect(
      snapshots.find(({ completedOriginalCues }) => completedOriginalCues === 1)
        ?.completedRanges,
    ).toEqual([[20_000, 30_000]]);
    expect(snapshots.at(-1)?.completedRanges).toEqual([[0, 30_000]]);
  });

  it("does not translate again after a return to the first language", async () => {
    asked.length = 0;
    let controls: ProgressiveJobControls | undefined;
    let step = 0;
    const result = await runProgressiveWindowedSubtitleJob(source, {
      mode: "generate-and-translate",
      sourceLanguage: "en",
      targetLanguage: "ko",
      engine,
      scope,
      onControls: (value) => {
        controls = value;
      },
      onSnapshot: ({ completedTranslatedCues }) => {
        if (step === 0 && completedTranslatedCues >= 1) {
          step = 1;
          controls?.setTranslationTarget("ja", true);
          controls?.setTranslationTarget("ko", true);
        }
      },
    });
    expect(result.ok && result.translatedTrack?.plainText).toBe(
      "ko:cue 0\nko:cue 1\nko:cue 2",
    );
    expect(asked.filter((text) => text === "ko:cue 0")).toHaveLength(1);
  });

  it("translates the user's wording of a finished cue", async () => {
    const result = await runProgressiveWindowedSubtitleJob(source, {
      mode: "generate-and-translate",
      sourceLanguage: "en",
      targetLanguage: "ko",
      engine,
      scope,
      initialCues: [
        { id: "kept", sourceIndex: 0, startMs: 0, endMs: 2_000, text: "one" },
      ],
      completedRanges: [[0, 10_000]],
      editedTexts: new Map([["kept", "ONE"]]),
    });
    expect(result.ok && result.track.plainText).toBe("one\ncue 1\ncue 2");
    expect(result.ok && result.translatedTrack?.plainText).toBe(
      "ko:ONE\nko:cue 1\nko:cue 2",
    );
  });
});
