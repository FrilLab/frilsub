import { afterEach, describe, expect, it, vi } from "vitest";
import { TranslatorSessionPool } from "../lib/ai/session-pool";
import type { TranslationRoutePlan } from "../lib/ai/translation-route";
import {
  askPopupForPreparation,
  awaitPreparedRoute,
} from "../lib/ai/translation-wait";
import type { ChromeAIGlobalScope } from "../lib/ai/types";
import { isPanelClockMessage, isPanelRuntimeMessage } from "../lib/messaging";
import { createDerivedTimedTrack } from "../lib/subtitles/serializer";
import {
  applyTranslatedCueDeltas,
  computeTabPanelStateSignature,
  createEmptyTabPanelState,
  createGenerationStartingState,
  findCachedTabTranslation,
  rememberPartialTranslation,
  sameLanguageState,
  type TabActiveJob,
  type TabPanelState,
  translatedTexts,
  viewDuringTranslation,
} from "../lib/video/panel-state";

const sourceTrack = (() => {
  const result = createDerivedTimedTrack({
    id: "captions",
    origin: "generated",
    language: "en",
    cues: ["One", "Two", "Three"].map((text, index) => ({
      id: `cue-${index}`,
      startMs: index * 2_000,
      endMs: index * 2_000 + 1_500,
      text,
    })),
  });
  if (!result.ok) throw new Error(result.error);
  return result.track;
})();

const partlyTranslated = (targetLanguage = "ko") =>
  applyTranslatedCueDeltas({
    existingTranslated: null,
    sourceTrack,
    deltas: [{ id: "cue-1", text: "둘" }],
    targetLanguage,
    sourceLanguage: "en",
    routeKind: "direct",
  });

const watching = (patch: Partial<TabPanelState> = {}): TabPanelState => ({
  ...createEmptyTabPanelState(1, 0, "https://video.example", "ko", "doc"),
  selectedSourceKind: "detected",
  selectedSourceId: "captions",
  recognizedOriginalTrack: sourceTrack,
  originalTrack: sourceTrack,
  detectedSourceLanguage: "en",
  panelOpen: true,
  ...patch,
});

describe("view during a job", () => {
  const translating = {
    translatedTrack: null,
    translationStatus: { state: "translating" },
  } as const;

  it("shows the translation as soon as it is on its way", () => {
    expect(viewDuringTranslation(watching(), translating)).toBe("translated");
  });

  it("falls back to the original while there is no translation to be had", () => {
    for (const state of [
      "downloading",
      "needs_consent",
      "error",
      "idle",
    ] as const) {
      expect(
        viewDuringTranslation(watching({ view: "translated" }), {
          translatedTrack: null,
          translationStatus: { state },
        }),
      ).toBe("original");
    }
  });

  it("never changes a view the user picked", () => {
    const original = watching({ view: "original", viewChosen: true });
    expect(viewDuringTranslation(original, translating)).toBe("original");
    expect(
      viewDuringTranslation(original, {
        translatedTrack: partlyTranslated(),
        translationStatus: { state: "ready" },
      }),
    ).toBe("original");
  });

  it("keeps finished cues in view when some of them failed", () => {
    expect(
      viewDuringTranslation(watching({ view: "translated" }), {
        translatedTrack: partlyTranslated(),
        translationStatus: { state: "error" },
      }),
    ).toBe("translated");
  });

  it("starts a new job with its translation, and a same-language one without", () => {
    const params = {
      revision: 0,
      sourceLanguage: "",
      targetLanguage: "ko",
      job: {} as TabActiveJob,
    };
    const chosen = watching({ viewChosen: true });
    const started = createGenerationStartingState(chosen, {
      ...params,
      withTranslation: true,
    });
    expect(started).toMatchObject({ view: "translated", viewChosen: false });
    expect(sameLanguageState(watching({ view: "translated" })).view).toBe(
      "original",
    );
  });

  it("stores the choice and the frame that shows the panel", () => {
    const plain = computeTabPanelStateSignature(watching());
    for (const patch of [{ viewChosen: true }, { panelInPlayerFrame: true }]) {
      expect(computeTabPanelStateSignature(watching(patch))).not.toBe(plain);
    }
  });
});

describe("changing the target language", () => {
  it("keeps an unfinished translation for the way back", () => {
    const state = watching({
      translatedTrack: partlyTranslated(),
      translationRouteKind: "direct",
    });
    const back = findCachedTabTranslation(
      { ...state, cachedTranslations: rememberPartialTranslation(state) },
      "captions",
      sourceTrack,
      "ko",
      "en",
    );
    expect(back?.status).toBe("partial");
    expect(translatedTexts(back?.translatedTrack, sourceTrack, "ko")).toEqual({
      "cue-1": "둘",
    });
    expect(back?.translatedTrack).toMatchObject({
      cues:
        sourceTrack.timing === "timed"
          ? sourceTrack.cues.map(({ id, startMs, endMs }) => ({
              id,
              startMs,
              endMs,
            }))
          : [],
    });
  });

  it("does not reuse texts of another language or of other subtitles", () => {
    const korean = partlyTranslated();
    expect(translatedTexts(korean, sourceTrack, "ja")).toEqual({});
    expect(
      translatedTexts(korean, { ...sourceTrack, id: "other" }, "ko"),
    ).toEqual({});
  });
});

describe("waiting for a translation model", () => {
  const scopeWith = (answers: string[]) =>
    ({
      Translator: {
        availability: vi.fn(async () =>
          answers.length > 1 ? answers.shift() : answers[0],
        ),
        create: vi.fn(),
      },
    }) as unknown as ChromeAIGlobalScope;
  const missing: TranslationRoutePlan = {
    kind: "direct",
    sourceLanguage: "en",
    targetLanguage: "ko",
    legs: [],
    state: "downloadable",
    requiresDownload: true,
  };

  afterEach(() => vi.unstubAllGlobals());

  it("goes on by itself once the popup has the model", async () => {
    const scope = scopeWith(["downloadable", "downloadable", "available"]);
    const onWaiting = vi.fn();
    const plan = await awaitPreparedRoute(missing, {
      preparation: async () => ({ progress: 0.5 }),
      onWaiting,
      scope,
      pollMs: 0,
      quietMs: 0,
    });
    expect(plan).toMatchObject({ state: "ready", requiresDownload: false });
    expect(onWaiting).toHaveBeenCalledTimes(3);
    // Only the popup may start a download.
    expect(scope.Translator?.create).not.toHaveBeenCalled();
  });

  it("does not call a quick start a download", async () => {
    const onWaiting = vi.fn();
    await awaitPreparedRoute(missing, {
      preparation: async () => ({}),
      onWaiting,
      scope: scopeWith(["downloadable", "available"]),
      pollMs: 0,
    });
    expect(onWaiting).not.toHaveBeenCalled();
  });

  it("asks for a click when nobody is getting it, or the popup closed", async () => {
    let answers = 0;
    const plan = await awaitPreparedRoute(missing, {
      preparation: async () => (answers++ === 0 ? {} : null),
      scope: scopeWith(["downloadable"]),
      pollMs: 0,
    });
    expect(plan.requiresDownload).toBe(true);
    expect(answers).toBe(2);
  });

  it("notices a model that arrived just before the popup closed", async () => {
    const plan = await awaitPreparedRoute(missing, {
      preparation: async () => null,
      scope: scopeWith(["available"]),
    });
    expect(plan.requiresDownload).toBe(false);
  });

  it("takes no answer from the popup as nobody", async () => {
    const sendMessage = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    expect(await askPopupForPreparation()).toBeNull();
    sendMessage.mockResolvedValue({ preparing: true, progress: 0.25 });
    expect(await askPopupForPreparation()).toEqual({ progress: 0.25 });
    sendMessage.mockRejectedValue(new Error("no receiver"));
    expect(await askPopupForPreparation()).toBeNull();
  });
});

describe("translator sessions shared by jobs", () => {
  // Like Chrome: the signal given to create() also ends a finished session.
  const chromeLikeScope = () => {
    const create = vi.fn(async ({ signal }: { signal?: AbortSignal }) => ({
      translate: async (text: string) => {
        signal?.throwIfAborted();
        return `ko:${text}`;
      },
      destroy: vi.fn(),
    }));
    return {
      create,
      scope: {
        Translator: { availability: async () => "available", create },
      } as unknown as ChromeAIGlobalScope,
    };
  };
  const plan: TranslationRoutePlan = {
    kind: "direct",
    sourceLanguage: "en",
    targetLanguage: "ko",
    legs: [
      {
        pair: { sourceLanguage: "en", targetLanguage: "ko" },
        status: { state: "ready", context: "document" },
      },
    ],
    state: "ready",
    requiresDownload: false,
  };

  it("survive the job that was cancelled before", async () => {
    const { create, scope } = chromeLikeScope();
    const pool = new TranslatorSessionPool();
    const cancelled = new AbortController();
    const first = await pool.acquire(plan, {
      signal: cancelled.signal,
      scope,
    });
    cancelled.abort();
    if (first.ok) first.translator.destroy();

    const next = new AbortController();
    const second = await pool.acquire(plan, { signal: next.signal, scope });
    if (!second.ok) throw new Error("not prepared");
    expect(await second.translator.translateText("One", next.signal)).toEqual({
      text: "ko:One",
    });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("are not prepared for a job that is already cancelled", async () => {
    const { scope } = chromeLikeScope();
    const pool = new TranslatorSessionPool();
    const result = await pool.acquire(plan, {
      signal: AbortSignal.abort(),
      scope,
    });
    expect(result).toMatchObject({ ok: false, cancelled: true });
    expect(pool.stats.size).toBe(0);
  });
});

describe("messages of the panel", () => {
  it("accepts a frame's place only as a plain number", () => {
    const message = {
      type: "PANEL_PLAYER_FULLSCREEN",
      active: true,
      handover: 1,
    };
    expect(isPanelRuntimeMessage(message)).toBe(true);
    expect(isPanelRuntimeMessage({ ...message, fullscreenIndex: 7 })).toBe(
      true,
    );
    for (const fullscreenIndex of [-1, 1.5, "7", null]) {
      expect(isPanelRuntimeMessage({ ...message, fullscreenIndex })).toBe(
        false,
      );
    }
  });

  it("checks when a clock was read", () => {
    const message = (at: unknown) => ({
      type: "PANEL_CLOCK",
      playerId: "p",
      event: "timeupdate",
      clock: {
        at,
        timeMs: 1,
        durationMs: null,
        live: false,
        paused: false,
        ended: false,
        advancing: true,
        rate: 1,
        source: 1,
        connected: true,
      },
    });
    expect(isPanelClockMessage(message(1_700_000_000_000))).toBe(true);
    expect(isPanelClockMessage(message(undefined))).toBe(true);
    expect(isPanelClockMessage(message("now"))).toBe(false);
  });
});
