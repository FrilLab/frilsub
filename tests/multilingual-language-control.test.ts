import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pairStatusKey } from "../components/translation-models";
import {
  getTranslationPreferences,
  MAX_RELEVANT_TRANSLATION_PAIRS,
  relevantTranslationPairs,
  rememberTranslationPair,
  saveSourceTargetPreference,
  saveUserPreferences,
  shortLanguageCode,
  TRANSLATION_CATALOG_LANGUAGES,
  translationLanguageOptions,
} from "../lib/ai/languages";
import {
  prepareRouteTranslator,
  resolveTranslationRoute,
} from "../lib/ai/translation-route";
import type {
  ChromeAIAvailability,
  ChromeAIGlobalScope,
} from "../lib/ai/types";
import { DEFAULT_MEMO_SHORTCUT } from "../lib/memo-editor";
import { buildFloatingPanelPayload } from "../lib/video/panel-payload";
import {
  createEmptyTabPanelState,
  DEFAULT_FLOATING_PANEL_POSITION,
  displayedSubtitleView,
  type TabPanelState,
  viewAfterLanguageChange,
} from "../lib/video/panel-state";
import { offersPlayerChoice, type VideoPlayer } from "../lib/video/players";
import type { SubtitleTrack } from "../types/subtitle";

const local = new Map<string, unknown>();
let uiLanguage = "en";

beforeEach(() => {
  local.clear();
  uiLanguage = "en";
  vi.stubGlobal("chrome", {
    i18n: { getUILanguage: () => uiLanguage, getMessage: (key: string) => key },
    storage: {
      local: {
        get: async (keys: string | string[]) =>
          Object.fromEntries(
            [keys]
              .flat()
              .flatMap((k) => (local.has(k) ? [[k, local.get(k)]] : [])),
          ),
        set: async (patch: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(patch)) local.set(k, v);
        },
      },
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

/** Chrome with these models; every other pair is unavailable. */
function chromeWith(pairs: Record<string, ChromeAIAvailability>) {
  const create = vi.fn(async () => ({
    translate: async (text: string) => text,
    destroy: () => undefined,
  }));
  const availability = vi.fn(
    async (pair: { sourceLanguage: string; targetLanguage: string }) =>
      pairs[`${pair.sourceLanguage}>${pair.targetLanguage}`] ??
      ("unavailable" as const),
  );
  const scope = {
    document: {},
    Translator: { availability, create },
  } as unknown as ChromeAIGlobalScope;
  const status = async (source: string, target: string) =>
    resolveTranslationRoute(
      { sourceLanguage: source, targetLanguage: target },
      scope,
    );
  return { scope, create, availability, status };
}

describe("language options", () => {
  it("lists the whole catalog, named and sorted in the display language", () => {
    for (const [locale, spanish] of [
      ["en", "Spanish"],
      ["ko", "스페인어"],
      ["ja", "スペイン語"],
    ] as const) {
      uiLanguage = locale;
      const options = translationLanguageOptions(["fa"]);
      expect(new Set(options.map(({ code }) => code))).toEqual(
        new Set([...TRANSLATION_CATALOG_LANGUAGES, "fa"]),
      );
      expect(options.find(({ code }) => code === "es")?.label).toBe(spanish);
      const labels = options.map(({ label }) => label);
      expect(labels).toEqual(
        [...labels].sort((a, b) => a.localeCompare(b, locale)),
      );
    }
  });

  it("keeps scripts apart in the short codes that both selectors show", () => {
    expect(shortLanguageCode("ko")).toBe("KO");
    expect(shortLanguageCode("en-US")).toBe("EN");
    expect(shortLanguageCode("zh-TW")).toBe("ZH-Hant");
    expect(shortLanguageCode("zh-CN")).toBe("ZH-Hans");
  });
});

describe("translation model status", () => {
  it("reports what Chrome says for direct, pivot, same and unsupported pairs", async () => {
    const { status, create } = chromeWith({
      "en>ko": "available",
      "es>ko": "downloadable",
      "de>en": "downloading",
      "fr>en": "available",
      "en>ja": "downloadable",
      "ar>en": "available",
    });
    const key = async (source: string, target: string) =>
      pairStatusKey(await status(source, target));
    expect(await key("en", "ko")).toBe("settingsPairReady");
    expect(await key("ar", "en")).toBe("settingsPairReady");
    expect(await key("es", "ko")).toBe("settingsPairDownloadable");
    expect(await key("de", "en")).toBe("settingsPairDownloading");
    expect(await key("ur", "en")).toBe("settingsPairUnavailable");
    expect(await key("ko", "ko")).toBe("settingsPairSame");
    const pivot = await status("fr", "ja");
    expect(pivot.kind).toBe("pivot-en");
    expect(pairStatusKey(pivot)).toBe("settingsPairDownloadable");
    expect(create).not.toHaveBeenCalled();
  });

  it("does not trust a remembered pair whose model is gone", async () => {
    await rememberTranslationPair("es", "ko");
    const [pair] = relevantTranslationPairs(await getTranslationPreferences());
    expect(pair).toEqual({ source: "es", target: "ko" });
    const { status } = chromeWith({});
    expect(pairStatusKey(await status("es", "ko"))).toBe(
      "settingsPairUnavailable",
    );
  });

  it("can stop waiting for a download", async () => {
    const { scope, status, create } = chromeWith({ "es>ko": "downloadable" });
    const controller = new AbortController();
    create.mockImplementation(async () => {
      controller.abort();
      throw new DOMException("stopped", "AbortError");
    });
    const result = await prepareRouteTranslator(await status("es", "ko"), {
      allowDownload: true,
      signal: controller.signal,
      scope,
    });
    expect(result).toMatchObject({ ok: false, cancelled: true });
  });
});

describe("remembered pairs", () => {
  it("are few, unique, newest first, and follow the pair in use", async () => {
    for (const source of ["es", "de", "fr", "ar", "it", "ru", "pt", "es"]) {
      await rememberTranslationPair(source, "ko");
    }
    const preferences = await getTranslationPreferences();
    const pairs = relevantTranslationPairs(preferences, {
      source: "ja",
      target: "en",
    });
    expect(pairs).toHaveLength(MAX_RELEVANT_TRANSLATION_PAIRS);
    expect(pairs.slice(0, 2)).toEqual([
      { source: "ja", target: "en" },
      { source: "es", target: "ko" },
    ]);
  });

  it("leave the languages in use alone and survive another target", async () => {
    await saveSourceTargetPreference("en", "ko");
    await rememberTranslationPair("fr", "ja");
    expect((await getTranslationPreferences()).globalTarget).toBe("ko");
    await saveSourceTargetPreference("en", "de");
    const { recentPairs, bySource } = await getTranslationPreferences();
    expect(bySource).toEqual({ en: "de" });
    expect(recentPairs).toEqual([
      { source: "en", target: "de" },
      { source: "fr", target: "ja" },
      { source: "en", target: "ko" },
    ]);
  });

  it("ignores damaged storage", async () => {
    local.set("recentTranslationPairs", [
      null,
      3,
      { source: "en" },
      { source: "ko", target: "ko" },
    ]);
    local.set("memoTranslateShortcut", "ctrl-z");
    const preferences = await getTranslationPreferences();
    expect(preferences.recentPairs).toEqual([]);
    expect(preferences.memoShortcut).toBe(DEFAULT_MEMO_SHORTCUT);
    expect(
      (await saveUserPreferences({ memoShortcut: "enter" })).memoShortcut,
    ).toBe("enter");
    expect(
      (await saveUserPreferences({ autoDetectSource: true })).memoShortcut,
    ).toBe("enter");
  });
});

describe("view without a translation", () => {
  const track = {
    id: "t",
    origin: "detected",
    timing: "timed",
    format: "vtt",
    cues: [{ id: "1", startMs: 0, endMs: 1_000, text: "Hallo" }],
    plainText: "Hallo",
  } as unknown as SubtitleTrack;
  const base: TabPanelState = {
    ...createEmptyTabPanelState(1, 0, "https://example.test", "ko", "doc"),
    originalTrack: track,
    view: "translated",
    viewChosen: true,
  };
  const failed: TabPanelState = {
    ...base,
    translationStatus: {
      state: "error",
      errorKey: "translationRouteUnavailable",
    },
  };

  it("shows the original when translating failed or needs a download", () => {
    expect(displayedSubtitleView(failed)).toBe("original");
    expect(
      displayedSubtitleView({
        ...base,
        translationStatus: { state: "needs_consent" },
      }),
    ).toBe("original");
    expect(
      displayedSubtitleView({
        ...base,
        translationStatus: { state: "translating" },
      }),
    ).toBe("translated");
    // A part that is translated already stays on screen.
    expect(displayedSubtitleView({ ...failed, translatedTrack: track })).toBe(
      "translated",
    );
  });

  it("does the same in the floating panel and still gives the reason", () => {
    const payload = buildFloatingPanelPayload(
      failed,
      DEFAULT_FLOATING_PANEL_POSITION,
    );
    expect(payload.view).toBe("original");
    expect(payload.viewChosen).toBe(false);
    expect(payload.errorMessage).toBeTruthy();
  });
});

describe("video picker", () => {
  const video = (id: string, extra: Partial<VideoPlayer> = {}): VideoPlayer =>
    ({
      id,
      srcHash: id,
      srcKind: "direct",
      width: 1280,
      height: 720,
      duration: 1_596,
      paused: true,
      visible: true,
      ...extra,
    }) as VideoPlayer;

  it("appears only when playback does not tell, or the choice was wrong", () => {
    const playing = video("a", { paused: false });
    const other = video("b");
    expect(offersPlayerChoice([playing], "a")).toBe(false);
    expect(offersPlayerChoice([playing, other], "a")).toBe(false);
    expect(offersPlayerChoice([video("a"), other], "a")).toBe(true);
    expect(offersPlayerChoice([playing, other], "b")).toBe(true);
    expect(offersPlayerChoice([playing, other], "b", true)).toBe(true);
    expect(
      offersPlayerChoice([playing, video("b", { visible: false })], "a", true),
    ).toBe(false);
  });

  it("shows a finished translation again after a language that had none", () => {
    // The original came into view by itself, so it is not the user's choice.
    const fellBack = { view: "original", viewChosen: false } as const;
    expect(viewAfterLanguageChange(fellBack, true)).toBe("translated");
    expect(viewAfterLanguageChange(fellBack, false)).toBe("original");
    expect(
      viewAfterLanguageChange({ view: "original", viewChosen: true }, true),
    ).toBe("original");
  });
});
