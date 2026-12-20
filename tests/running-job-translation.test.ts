import { describe, expect, it, vi } from "vitest";
import type { ChromeAIGlobalScope } from "../lib/ai/types";
import type { WindowedAudioSource } from "../lib/audio/windowed-decoder";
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
  const windows = [0, 1, 2, 3].map((index) => ({
    index,
    sourceStartMs: index * 10_000,
    sourceEndMs: (index + 1) * 10_000,
    durationMs: 10_000,
  }));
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

describe("recognition next to a slow translator", () => {
  it("recognizes everything while the translator is still starting", async () => {
    const transcribed: number[] = [];
    let open: () => void = () => undefined;
    const scope = {
      document: {},
      Translator: {
        availability: async () => "available",
        create: () =>
          new Promise((resolve) => {
            open = () =>
              resolve({
                translate: async (text: string) => `ko:${text}`,
                destroy: () => undefined,
              });
          }),
      },
    } as unknown as ChromeAIGlobalScope;
    const result = await runProgressiveWindowedSubtitleJob(makeSource(), {
      mode: "generate-and-translate",
      sourceLanguage: "en",
      targetLanguage: "ko",
      engine: makeEngine(transcribed),
      scope,
      onSnapshot: (snapshot) => {
        // The translator appears only after the last cue was recognized.
        if (snapshot.recognitionDone) open();
      },
    });
    if (!result.ok) throw new Error("expected subtitles");
    expect(transcribed).toEqual([0, 1, 2, 3]);
    expect(result.translationStage).toBe("completed");
    expect(result.translatedTrack?.plainText).toBe(
      "ko:cue 0\nko:cue 1\nko:cue 2\nko:cue 3",
    );
  });

  it("translates the cues next to the playhead first", async () => {
    const order: string[] = [];
    let playheadMs = 0;
    let controls: ProgressiveJobControls | undefined;
    const scope = {
      document: {},
      Translator: {
        availability: async () => "available",
        create: async () => ({
          translate: async (text: string) => {
            order.push(text);
            return `ko:${text}`;
          },
          destroy: () => undefined,
        }),
      },
    } as unknown as ChromeAIGlobalScope;
    await runProgressiveWindowedSubtitleJob(makeSource(), {
      mode: "generate-and-translate",
      sourceLanguage: "en",
      targetLanguage: "ko",
      engine: makeEngine([]),
      scope,
      getPriorityStartMs: () => playheadMs,
      onControls: (value) => {
        controls = value;
      },
      onSnapshot: (snapshot) => {
        if (!snapshot.recognitionDone || playheadMs > 0) return;
        playheadMs = 20_000;
        order.length = 0;
        controls?.setTranslationTarget("ja", false);
      },
    });
    expect(order).toEqual(["cue 2", "cue 3", "cue 0", "cue 1"]);
  });
});

describe("reading ahead", () => {
  it("reads the next window while the current one is recognized", async () => {
    const events: string[] = [];
    const engine = makeEngine([]);
    const prepare = engine.prepare;
    await runProgressiveWindowedSubtitleJob(
      makeSource((index) => events.push(`read ${index}`)),
      {
        mode: "generate-only",
        sourceLanguage: "en",
        engine: {
          ...engine,
          prepare: async (options) => {
            const prepared = await prepare(options);
            if (!prepared.ok) return prepared;
            const { session } = prepared;
            return {
              ok: true,
              session: {
                ...session,
                transcribeChunk: async (chunk, chunkOptions) => {
                  const output = await session.transcribeChunk(
                    chunk,
                    chunkOptions,
                  );
                  events.push(`recognized ${chunk.chunkIndex}`);
                  return output;
                },
              },
            };
          },
        },
      },
    );
    expect(events).toEqual([
      "read 0",
      "read 1",
      "recognized 0",
      "read 2",
      "recognized 1",
      "read 3",
      "recognized 2",
      "recognized 3",
    ]);
  });

  it("gives up a window that keeps the viewer waiting, then returns to it", async () => {
    const transcribed: number[] = [];
    let playheadMs = 0;
    let controls: ProgressiveJobControls | undefined;
    const engine = makeEngine([]);
    const result = await runProgressiveWindowedSubtitleJob(makeSource(), {
      mode: "generate-only",
      sourceLanguage: "en",
      engine: {
        ...engine,
        prepare: async (options) => {
          const prepared = await engine.prepare(options);
          if (!prepared.ok) return prepared;
          const { session } = prepared;
          return {
            ok: true,
            session: {
              ...session,
              transcribeChunk: async (input, chunkOptions) => {
                transcribed.push(input.chunkIndex);
                if (transcribed.length === 2) {
                  playheadMs = 30_000;
                  controls?.playheadJumped();
                  expect(chunkOptions?.interrupt?.aborted).toBe(true);
                  throw new Error("stt_interrupted");
                }
                return session.transcribeChunk(input, chunkOptions);
              },
            },
          };
        },
      },
      getPriorityStartMs: () => playheadMs,
      onControls: (given) => {
        controls = given;
      },
    });
    if (!result.ok) throw new Error("expected subtitles");
    expect(transcribed).toEqual([0, 1, 3, 1, 2]);
    expect(result.isPartial).toBe(false);
    expect(result.track.plainText).toBe("cue 0\ncue 1\ncue 2\ncue 3");
  });

  it("drops what it read ahead when the user seeks", async () => {
    const released: number[] = [];
    const transcribed: number[] = [];
    let playheadMs = 0;
    let controls: ProgressiveJobControls | undefined;
    const source = makeSource();
    const result = await runProgressiveWindowedSubtitleJob(
      {
        ...source,
        releaseWindow: (window) => {
          released.push(window.index);
        },
      },
      {
        mode: "generate-only",
        sourceLanguage: "en",
        engine: makeEngine(transcribed),
        getPriorityStartMs: () => playheadMs,
        onSnapshot: (snapshot) => {
          if (snapshot.completedOriginalCues !== 1 || playheadMs > 0) return;
          playheadMs = 30_000;
          controls?.playheadJumped();
        },
        onControls: (given) => {
          controls = given;
        },
      },
    );
    expect(result.ok).toBe(true);
    expect(transcribed).toEqual([0, 3, 1, 2]);
    expect([...released].sort()).toEqual([0, 1, 1, 2, 3]);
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
