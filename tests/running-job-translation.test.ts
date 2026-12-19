import { describe, expect, it, vi } from "vitest";
import type { ChromeAIGlobalScope } from "../lib/ai/types";
import {
  buildWindowDescriptors,
  type WindowedAudioSource,
} from "../lib/audio/windowed-decoder";
import {
  foldZeroLengthSegments,
  type ProgressiveJobControls,
  runProgressiveWindowedSubtitleJob,
} from "../lib/stt/progressive-pipeline";
import {
  createEmptyTabPanelState,
  isStaleJobUpdate,
  sameLanguageState,
} from "../lib/video/panel-state";
import type { LocalSttEngine } from "../types/stt";

const RATE = 16_000;

function makeSource(
  decode: (index: number) => void = () => undefined,
): WindowedAudioSource {
  const windows = buildWindowDescriptors(40_000, 10_000, 0);
  return {
    meta: {
      id: "media",
      sourceType: "detected-resource",
      name: "lesson.mp4",
      format: "mp4",
      kind: "muxed",
      timelineOffsetMs: 0,
      durationMs: 40_000,
      sampleRate: RATE,
      byteLength: 1,
      decodingStrategy: "demuxed-windowed",
    },
    windows,
    async decodeWindow(index) {
      decode(index);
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
}

function makeEngine(transcribed: number[]): LocalSttEngine {
  return {
    id: "mock",
    checkAvailability: async () => ({
      state: "ready",
      engineId: "mock",
      timingProvenance: "accurate",
    }),
    prepare: async () => ({
      ok: true,
      session: {
        engineId: "mock:webgpu",
        timingProvenance: "accurate",
        transcribeChunk: async (chunk) => {
          transcribed.push(chunk.chunkIndex);
          await new Promise((resolve) => setTimeout(resolve, 5));
          return {
            timingProvenance: "accurate",
            segments: [
              {
                startOffsetMs: 0,
                endOffsetMs: 2_000,
                text: `cue ${chunk.chunkIndex}`,
              },
            ],
          };
        },
        destroy: async () => undefined,
      },
    }),
  };
}

function makeScope(needsDownload: boolean) {
  const create = vi.fn(
    async ({ targetLanguage }: { targetLanguage: string }) => ({
      translate: async (text: string) => `${targetLanguage}:${text}`,
      destroy: () => undefined,
    }),
  );
  const scope = {
    document: {},
    Translator: {
      availability: async () => (needsDownload ? "downloadable" : "available"),
      create,
    },
  } as unknown as ChromeAIGlobalScope;
  return { scope, create };
}

describe("translation of a running generation job", () => {
  it("waits for model consent, then translates earlier cues without repeating recognition", async () => {
    const transcribed: number[] = [];
    const { scope, create } = makeScope(true);
    let controls: ProgressiveJobControls | undefined;
    let consented = false;
    const result = await runProgressiveWindowedSubtitleJob(makeSource(), {
      mode: "generate-and-translate",
      sourceLanguage: "en",
      targetLanguage: "ko",
      allowTranslationDownload: false,
      engine: makeEngine(transcribed),
      scope,
      onControls: (value) => {
        controls = value;
      },
      onSnapshot: (snapshot) => {
        if (consented || snapshot.completedOriginalCues < 2) return;
        expect(snapshot.translationStage).toBe("download_required");
        expect(create).not.toHaveBeenCalled();
        consented = true;
        controls?.setTranslationTarget("ko", true);
      },
    });
    if (!result.ok || result.translatedTrack?.timing !== "timed") {
      throw new Error("expected a timed translation");
    }
    expect(result.translationStage).toBe("completed");
    expect(result.translatedTrack.cues.map((cue) => cue.text)).toEqual([
      "ko:cue 0",
      "ko:cue 1",
      "ko:cue 2",
      "ko:cue 3",
    ]);
    expect(transcribed).toEqual([0, 1, 2, 3]);
  });

  it("replaces every translation when the target changes mid-job", async () => {
    const transcribed: number[] = [];
    let controls: ProgressiveJobControls | undefined;
    let changed = false;
    const result = await runProgressiveWindowedSubtitleJob(makeSource(), {
      mode: "generate-and-translate",
      sourceLanguage: "en",
      targetLanguage: "ko",
      engine: makeEngine(transcribed),
      scope: makeScope(false).scope,
      onControls: (value) => {
        controls = value;
      },
      onSnapshot: (snapshot) => {
        if (changed || snapshot.completedTranslatedCues < 1) return;
        changed = true;
        controls?.setTranslationTarget("ja", false);
      },
    });
    if (!result.ok || result.translatedTrack?.timing !== "timed") {
      throw new Error("expected a timed translation");
    }
    expect(result.translatedTrack.language).toBe("ja");
    expect(
      result.translatedTrack.cues.every((cue) => cue.text.startsWith("ja:")),
    ).toBe(true);
    expect(transcribed).toEqual([0, 1, 2, 3]);
  });

  it("finishes recognition without a translation once translation is turned off", async () => {
    const transcribed: number[] = [];
    let controls: ProgressiveJobControls | undefined;
    let stopped = false;
    const result = await runProgressiveWindowedSubtitleJob(makeSource(), {
      mode: "generate-and-translate",
      sourceLanguage: "en",
      targetLanguage: "ko",
      engine: makeEngine(transcribed),
      scope: makeScope(false).scope,
      onControls: (value) => {
        controls = value;
      },
      onSnapshot: (snapshot) => {
        if (stopped || snapshot.completedTranslatedCues < 1) return;
        stopped = true;
        controls?.setTranslationTarget(null, false);
      },
    });
    if (!result.ok) throw new Error("expected subtitles");
    expect(stopped).toBe(true);
    expect(result.track.plainText).toBe("cue 0\ncue 1\ncue 2\ncue 3");
    expect(result.translatedTrack).toBeNull();
    expect(result.translationStage).toBe("skipped_same_language");
    expect(transcribed).toEqual([0, 1, 2, 3]);
  });
});

describe("finishing a job whose translation lags behind", () => {
  const hangingScope = (answers: number) => {
    let calls = 0;
    return {
      document: {},
      Translator: {
        availability: async () => "available",
        create: async () => ({
          translate: (text: string) => {
            calls += 1;
            return calls <= answers
              ? Promise.resolve(`ko:${text}`)
              : new Promise<string>(() => undefined);
          },
          destroy: () => undefined,
        }),
      },
    } as unknown as ChromeAIGlobalScope;
  };

  it("reports the missing cues when the translator stops answering", async () => {
    const result = await runProgressiveWindowedSubtitleJob(makeSource(), {
      mode: "generate-and-translate",
      sourceLanguage: "en",
      targetLanguage: "ko",
      engine: makeEngine([]),
      scope: hangingScope(1),
      translationTimeoutMs: 20,
    });
    if (!result.ok) throw new Error("expected subtitles");
    expect(result.track.plainText).toBe("cue 0\ncue 1\ncue 2\ncue 3");
    expect(result.translationStage).toBe("partially_completed");
    expect(result.failedTranslationCueIds).toHaveLength(3);
    expect(result.isPartial).toBe(true);
  });

  it("stops promptly when cancelled while the translator hangs", async () => {
    const controller = new AbortController();
    const result = await runProgressiveWindowedSubtitleJob(makeSource(), {
      mode: "generate-and-translate",
      sourceLanguage: "en",
      targetLanguage: "ko",
      engine: makeEngine([]),
      scope: hangingScope(0),
      signal: controller.signal,
      onSnapshot: (snapshot) => {
        if (snapshot.completedOriginalCues === 2) controller.abort();
      },
    });
    if (!result.ok) throw new Error("expected the recognized subtitles");
    expect(result.cancelled).toBe(true);
    expect(result.track.plainText).toBe("cue 0\ncue 1");
  });

  it("applies a target chosen after recognition has finished", async () => {
    const transcribed: number[] = [];
    let controls: ProgressiveJobControls | undefined;
    let changed = false;
    const result = await runProgressiveWindowedSubtitleJob(makeSource(), {
      mode: "generate-and-translate",
      sourceLanguage: "en",
      targetLanguage: "ko",
      engine: makeEngine(transcribed),
      scope: makeScope(false).scope,
      onControls: (value) => {
        controls = value;
      },
      onSnapshot: (snapshot) => {
        if (changed || !snapshot.recognitionDone) return;
        changed = true;
        controls?.setTranslationTarget("ja", false);
      },
    });
    if (!result.ok || result.translatedTrack?.timing !== "timed") {
      throw new Error("expected a timed translation");
    }
    expect(result.translatedTrack.cues.map((cue) => cue.text)).toEqual([
      "ja:cue 0",
      "ja:cue 1",
      "ja:cue 2",
      "ja:cue 3",
    ]);
    expect(transcribed).toEqual([0, 1, 2, 3]);
  });
});

describe("choosing the spoken language as the target", () => {
  const stateWith = (kind: "generate-and-translate" | "translate") => ({
    ...createEmptyTabPanelState(1, 0, "https://example.test"),
    activeJob: {
      jobId: "job",
      kind,
      tabRevision: 0,
      documentId: "",
      playerId: null,
      sourceId: "",
      sourceLanguage: "",
      targetLanguage: "ko",
      status: "generating" as const,
      updatedAt: 0,
    },
  });

  it("keeps a running generation so its remaining cues are still accepted", () => {
    const next = sameLanguageState(stateWith("generate-and-translate"));
    expect(isStaleJobUpdate(next, { tabRevision: 0, jobId: "job" })).toBe(
      false,
    );
    expect(next.translationStatus.errorKey).toBe(
      "translationRouteSameLanguage",
    );
  });

  it("ends a translation-only job", () => {
    expect(sameLanguageState(stateWith("translate")).activeJob).toBeNull();
  });
});

describe("unreadable media windows", () => {
  const run = (decode: (index: number) => void) =>
    runProgressiveWindowedSubtitleJob(makeSource(decode), {
      mode: "generate-only",
      sourceLanguage: "en",
      engine: makeEngine([]),
    });

  it("keeps the other cues and reports the result as partial", async () => {
    const result = await run((index) => {
      if (index === 1) throw new Error("audioUnavailable");
    });
    if (!result.ok) throw new Error("expected partial subtitles");
    expect(result.isPartial).toBe(true);
    expect(result.failedSttChunkIndices).toEqual([1]);
    expect(result.track.plainText).toBe("cue 0\ncue 2\ncue 3");
  });

  it("stops immediately when site access is revoked", async () => {
    const reads: number[] = [];
    const result = await run((index) => {
      reads.push(index);
      throw new Error("permissionDenied");
    });
    expect(result).toMatchObject({ ok: false, errorCode: "permissionDenied" });
    expect(reads).toEqual([0]);
  });
});

describe("cues recognized without a duration", () => {
  it("joins them to a neighbour instead of keeping an unusable range", () => {
    const at = (startMs: number, endMs: number, text: string) => ({
      startMs,
      endMs,
      text,
    });
    expect(
      foldZeroLengthSegments(
        [at(0, 900, "One"), at(900, 900, "and"), at(900, 2000, "two")],
        "en",
      ),
    ).toEqual([at(0, 900, "One"), at(900, 2000, "and two")]);
    expect(
      foldZeroLengthSegments([at(0, 900, "一"), at(900, 900, "二")], "ja"),
    ).toEqual([at(0, 900, "一二")]);
  });

  it("retries a phrase for which Chrome returns an empty translation", async () => {
    const translator = {
      translate: async (text: string) =>
        text.endsWith(".") ? `ko:${text}` : "",
      destroy: () => undefined,
    };
    const scope = {
      document: {},
      Translator: {
        availability: async () => "available",
        create: async () => translator,
      },
    } as unknown as ChromeAIGlobalScope;
    const result = await runProgressiveWindowedSubtitleJob(makeSource(), {
      mode: "generate-and-translate",
      sourceLanguage: "en",
      targetLanguage: "ko",
      engine: makeEngine([]),
      scope,
    });
    if (!result.ok) throw new Error("expected subtitles");
    expect(result.translationStage).toBe("completed");
    expect(result.failedTranslationCueIds).toEqual([]);
  });
});
