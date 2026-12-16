import { describe, expect, it, vi } from "vitest";
import {
  areSameTranslationLanguage,
  formatTranslationLanguageLabel,
  normalizeTranslationLanguageTag,
  TRANSLATION_CATALOG_LANGUAGES,
} from "../lib/ai/languages";
import { detectSubtitleLanguage } from "../lib/ai/subtitle-language";
import { translateSubtitleTrack } from "../lib/ai/translation-job";
import {
  prepareRouteTranslator,
  resolveTranslationRoute,
} from "../lib/ai/translation-route";
import type {
  ChromeAIAvailability,
  ChromeAIGlobalScope,
} from "../lib/ai/types";
import { createDerivedTimedTrack } from "../lib/subtitles/serializer";

describe("Multilingual translation routing, script variants, and English pivot (#108)", () => {
  it("preserves meaningful BCP-47 script subtags and distinguishes zh-Hans vs zh-Hant", async () => {
    expect(TRANSLATION_CATALOG_LANGUAGES).toContain("es");
    expect(TRANSLATION_CATALOG_LANGUAGES).toContain("zh-Hans");
    expect(TRANSLATION_CATALOG_LANGUAGES).toContain("zh-Hant");

    expect(normalizeTranslationLanguageTag("zh-TW")).toBe("zh-Hant");
    expect(normalizeTranslationLanguageTag("zh-Hant")).toBe("zh-Hant");
    expect(normalizeTranslationLanguageTag("zh-CN")).toBe("zh-Hans");
    expect(normalizeTranslationLanguageTag("es-MX")).toBe("es");

    expect(areSameTranslationLanguage("en-US", "en")).toBe(true);
    expect(areSameTranslationLanguage("zh-TW", "zh-Hant")).toBe(true);
    expect(areSameTranslationLanguage("zh-Hans", "zh-Hant")).toBe(false);
    expect(areSameTranslationLanguage("zh", "zh-Hant")).toBe(false);

    expect(formatTranslationLanguageLabel("es", "ko")).toContain("스페인어");

    // Language detector preserves zh-Hant script variant instead of stripping to "zh".
    const scope: ChromeAIGlobalScope = {
      document: {},
      LanguageDetector: {
        availability: async () => "available",
        create: async () => ({
          detect: async () => [
            { detectedLanguage: "zh-Hant", confidence: 0.96 },
          ],
          destroy: vi.fn(),
        }),
      },
    };
    expect(
      await detectSubtitleLanguage("繁體中文字幕", {
        signal: new AbortController().signal,
        scope,
      }),
    ).toBe("zh-Hant");
  });

  it("prefers direct routing whenever available or downloadable and never probes pivot unnecessarily", async () => {
    const availability = vi.fn(
      async ({
        sourceLanguage,
        targetLanguage,
      }: {
        sourceLanguage: string;
        targetLanguage: string;
      }): Promise<ChromeAIAvailability> => {
        if (sourceLanguage === "es" && targetLanguage === "ko") {
          return "downloadable";
        }
        return "available";
      },
    );
    const create = vi.fn();
    const scope: ChromeAIGlobalScope = {
      document: {},
      Translator: { availability, create },
    };

    const plan = await resolveTranslationRoute(
      { sourceLanguage: "es", targetLanguage: "ko" },
      scope,
    );
    expect(plan.kind).toBe("direct");
    expect(plan.state).toBe("downloadable");
    expect(plan.requiresDownload).toBe(true);
    expect(plan.legs).toHaveLength(1);
    // Must not have probed English pivot when direct is downloadable.
    expect(availability).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();

    // Explicit consent check: allowDownload=false refuses without calling create().
    const blocked = await prepareRouteTranslator(plan, {
      scope,
      allowDownload: false,
    });
    expect(blocked.ok).toBe(false);
    expect(create).not.toHaveBeenCalled();
  });

  it("skips same-language work and avoids pivot loops when an endpoint is English", async () => {
    const availability = vi.fn(async () => "unavailable" as const);
    const scope: ChromeAIGlobalScope = {
      document: {},
      Translator: { availability, create: vi.fn() },
    };

    const same = await resolveTranslationRoute(
      { sourceLanguage: "es-MX", targetLanguage: "es" },
      scope,
    );
    expect(same.kind).toBe("same-language");
    expect(availability).not.toHaveBeenCalled();

    // Direct en -> uk unavailable must NOT probe en -> en -> uk.
    const noLoop = await resolveTranslationRoute(
      { sourceLanguage: "en", targetLanguage: "uk" },
      scope,
    );
    expect(noLoop.kind).toBe("unavailable");
    expect(availability).toHaveBeenCalledTimes(1);
  });

  it("selects English pivot only when direct is unavailable and both legs are supported", async () => {
    const availability = vi.fn(
      async ({
        sourceLanguage,
        targetLanguage,
      }: {
        sourceLanguage: string;
        targetLanguage: string;
      }): Promise<ChromeAIAvailability> => {
        if (sourceLanguage === "es" && targetLanguage === "ko") {
          return "unavailable";
        }
        if (sourceLanguage === "es" && targetLanguage === "en") {
          return "available";
        }
        if (sourceLanguage === "en" && targetLanguage === "ko") {
          return "downloadable";
        }
        return "unavailable";
      },
    );
    const scope: ChromeAIGlobalScope = {
      document: {},
      Translator: { availability, create: vi.fn() },
    };

    const pivot = await resolveTranslationRoute(
      { sourceLanguage: "es", targetLanguage: "ko" },
      scope,
    );
    expect(pivot.kind).toBe("pivot-en");
    expect(pivot.pivotLanguage).toBe("en");
    expect(pivot.state).toBe("downloadable");
    expect(pivot.requiresDownload).toBe(true);
    expect(pivot.legs).toHaveLength(2);

    // If second leg is unavailable -> no route.
    const brokenScope: ChromeAIGlobalScope = {
      document: {},
      Translator: {
        availability: async ({ sourceLanguage, targetLanguage }) =>
          sourceLanguage === "es" && targetLanguage === "en"
            ? "available"
            : "unavailable",
        create: vi.fn(),
      },
    };
    const noRoute = await resolveTranslationRoute(
      { sourceLanguage: "es", targetLanguage: "ko" },
      brokenScope,
    );
    expect(noRoute.kind).toBe("unavailable");
  });

  it("executes two-leg English pivot while preserving original Spanish cues, cue IDs, timing, partial failures, quota, and session cleanup", async () => {
    const sourceBuilt = createDerivedTimedTrack({
      id: "es-track-1",
      origin: "generated",
      language: "es",
      cues: [
        { id: "cue-1", startMs: 100, endMs: 1500, text: "Hola mundo" },
        { id: "cue-2", startMs: 1600, endMs: 3000, text: "Buenos días" },
      ],
    });
    if (!sourceBuilt.ok) throw new Error("fixture");

    const destroyLeg1 = vi.fn();
    const destroyLeg2 = vi.fn();
    const scope: ChromeAIGlobalScope = {
      document: {},
      Translator: {
        availability: async ({ sourceLanguage, targetLanguage }) => {
          if (sourceLanguage === "es" && targetLanguage === "ko") {
            return "unavailable";
          }
          return "available";
        },
        create: async ({ sourceLanguage, targetLanguage }) => {
          if (sourceLanguage === "es" && targetLanguage === "en") {
            return {
              inputQuota: 50,
              measureInputUsage: async (s) => s.length,
              translate: async (s) =>
                s === "Hola mundo" ? "Hello world" : "Good morning",
              destroy: destroyLeg1,
            };
          }
          return {
            translate: async (s) => {
              if (s === "Good morning") throw new Error("leg2 failure");
              return "안녕 세상";
            },
            destroy: destroyLeg2,
          };
        },
      },
    };

    const result = await translateSubtitleTrack(
      sourceBuilt.track,
      { sourceLanguage: "es", targetLanguage: "ko" },
      { scope, signal: new AbortController().signal },
    );

    expect(result.routeKind).toBe("pivot-en");
    expect(result.failedIds).toEqual(["cue-2"]);
    expect(result.track.language).toBe("ko");
    expect(result.track.sourceLanguage).toBe("es");
    expect(result.track.translationRoute).toBe("pivot-en");
    // Original Spanish track remains completely immutable.
    expect(sourceBuilt.track.cues[0]?.text).toBe("Hola mundo");
    expect(sourceBuilt.track.cues[1]?.text).toBe("Buenos días");

    if (result.track.timing === "timed") {
      expect(result.track.cues).toMatchObject([
        { id: "cue-1", startMs: 100, endMs: 1500, text: "안녕 세상" },
        { id: "cue-2", startMs: 1600, endMs: 3000, text: "" },
      ]);
    }
    // Intermediate English is clearly derived, not mislabeled as original.
    expect(result.intermediateEnglishTrack?.origin).toBe("translated");
    expect(result.intermediateEnglishTrack?.language).toBe("en");
    if (result.intermediateEnglishTrack?.timing === "timed") {
      expect(result.intermediateEnglishTrack.cues[0]?.text).toBe("Hello world");
    }

    expect(destroyLeg1).toHaveBeenCalledTimes(1);
    expect(destroyLeg2).toHaveBeenCalledTimes(1);
  });

  it("cleans up leg 1 cleanly when leg 2 preparation is cancelled", async () => {
    const controller = new AbortController();
    const destroyLeg1 = vi.fn();
    const scope: ChromeAIGlobalScope = {
      document: {},
      Translator: {
        availability: async ({ sourceLanguage, targetLanguage }) =>
          sourceLanguage === "es" && targetLanguage === "ko"
            ? "unavailable"
            : "available",
        create: async ({ sourceLanguage, targetLanguage }) => {
          if (sourceLanguage === "es" && targetLanguage === "en") {
            return { translate: async (s) => s, destroy: destroyLeg1 };
          }
          controller.abort();
          throw new DOMException("Aborted", "AbortError");
        },
      },
    };

    const plan = await resolveTranslationRoute(
      { sourceLanguage: "es", targetLanguage: "ko" },
      scope,
    );
    const prepared = await prepareRouteTranslator(plan, {
      scope,
      signal: controller.signal,
    });
    expect(prepared.ok).toBe(false);
    if (!prepared.ok) expect(prepared.cancelled).toBe(true);
    expect(destroyLeg1).toHaveBeenCalledTimes(1);
  });

  it("sets requiresDownload when one pivot leg is downloading and the other is downloadable, and ignores mismatched cached route plans", async () => {
    const create = vi.fn(async ({ targetLanguage }) => ({
      translate: async (text: string) => `[${targetLanguage}] ${text}`,
      destroy: vi.fn(),
    }));
    const scope: ChromeAIGlobalScope = {
      document: {},
      Translator: {
        availability: async ({ sourceLanguage, targetLanguage }) => {
          if (sourceLanguage === "es" && targetLanguage === "ko") {
            return "unavailable";
          }
          if (sourceLanguage === "es" && targetLanguage === "en") {
            return "downloading";
          }
          if (sourceLanguage === "en" && targetLanguage === "ko") {
            return "downloadable";
          }
          if (sourceLanguage === "es" && targetLanguage === "ja") {
            return "available";
          }
          return "unavailable";
        },
        create,
      },
    };

    const pivotPlan = await resolveTranslationRoute(
      { sourceLanguage: "es", targetLanguage: "ko" },
      scope,
    );
    expect(pivotPlan.kind).toBe("pivot-en");
    expect(pivotPlan.state).toBe("downloading");
    expect(pivotPlan.requiresDownload).toBe(true);

    // Must refuse when allowDownload is false because leg 2 still requires download consent.
    const blocked = await prepareRouteTranslator(pivotPlan, {
      scope,
      allowDownload: false,
    });
    expect(blocked.ok).toBe(false);
    expect(create).not.toHaveBeenCalled();

    // Passing stale es->ko plan while requesting es->ja must ignore the stale plan and translate to ja.
    const sourceBuilt = createDerivedTimedTrack({
      id: "es-stale-plan",
      origin: "generated",
      language: "es",
      cues: [{ id: "c1", startMs: 0, endMs: 1000, text: "Hola" }],
    });
    if (!sourceBuilt.ok) throw new Error("fixture");
    const result = await translateSubtitleTrack(
      sourceBuilt.track,
      { sourceLanguage: "es", targetLanguage: "ja" },
      {
        scope,
        signal: new AbortController().signal,
        routePlan: pivotPlan,
      },
    );
    expect(result.routeKind).toBe("direct");
    expect(result.track.language).toBe("ja");
    expect(result.track.plainText).toBe("[ja] Hola");
  });
});
