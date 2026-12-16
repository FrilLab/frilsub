import { describe, expect, it, vi } from "vitest";
import {
  checkLanguageDetectorCapability,
  checkLanguagePairsCapability,
  checkPromptAudioCapabilityNote,
  checkTranslatorCapability,
  detectRuntimeContext,
  inspectAIEnvironment,
  normalizeDownloadProgress,
  normalizeLanguageTag,
} from "../lib/ai/capability";
import {
  type ChromeAIAvailability,
  type ChromeAIGlobalScope,
  CORE_TRANSLATION_PAIRS,
} from "../lib/ai/types";

describe("AI capability detection", () => {
  it("reports unsupported cleanly when Chrome built-in AI globals are absent (Chrome 102 compatibility)", async () => {
    const scope: ChromeAIGlobalScope = {
      document: {},
      isSecureContext: true,
      navigator: { onLine: true },
    };

    const env = inspectAIEnvironment(scope);
    expect(env).toEqual({
      context: "document",
      isSecureContext: true,
      online: true,
      hasTranslator: false,
      hasLanguageDetector: false,
      hasLanguageModel: false,
      userActivationActive: null,
    });

    const detector = await checkLanguageDetectorCapability(undefined, scope);
    expect(detector).toEqual({
      state: "unsupported",
      context: "document",
      errorCode: "api_unsupported",
    });

    const translator = await checkTranslatorCapability(
      { sourceLanguage: "en", targetLanguage: "ko" },
      scope,
    );
    expect(translator).toEqual({
      state: "unsupported",
      context: "document",
      errorCode: "api_unsupported",
    });

    const audioNote = await checkPromptAudioCapabilityNote(scope);
    expect(audioNote).toEqual({
      state: "unsupported",
      context: "document",
      errorCode: "api_unsupported",
    });
  });

  it("distinguishes document, worker, and unknown runtime contexts", () => {
    expect(detectRuntimeContext({ document: {} })).toBe("document");
    class ServiceWorkerGlobalScope {}
    const workerScope = Object.assign(new ServiceWorkerGlobalScope(), {
      ServiceWorkerGlobalScope,
    }) as unknown as ChromeAIGlobalScope;
    expect(detectRuntimeContext(workerScope)).toBe("worker");
    expect(detectRuntimeContext({})).toBe("unknown");
  });

  it("maps availability states accurately without invoking create()", async () => {
    const createDetector = vi.fn();
    const createTranslator = vi.fn();
    const states: ChromeAIAvailability[] = [
      "available",
      "downloadable",
      "downloading",
      "unavailable",
    ];

    for (const raw of states) {
      const scope: ChromeAIGlobalScope = {
        document: {},
        LanguageDetector: {
          availability: vi.fn().mockResolvedValue(raw),
          create: createDetector,
        },
        Translator: {
          availability: vi.fn().mockResolvedValue(raw),
          create: createTranslator,
        },
      };

      const det = await checkLanguageDetectorCapability(undefined, scope);
      const tr = await checkTranslatorCapability(
        { sourceLanguage: "en", targetLanguage: "ja" },
        scope,
      );

      const expected = raw === "available" ? "ready" : raw;
      expect(det.state).toBe(expected);
      expect(det.rawAvailability).toBe(raw);
      expect(tr.state).toBe(expected);
      expect(tr.rawAvailability).toBe(raw);
    }

    expect(createDetector).not.toHaveBeenCalled();
    expect(createTranslator).not.toHaveBeenCalled();
  });

  it("checks each EN/KO/JA pair independently and does not infer one from another", async () => {
    const availability = vi.fn(
      async ({
        sourceLanguage,
        targetLanguage,
      }: {
        sourceLanguage: string;
        targetLanguage: string;
      }): Promise<ChromeAIAvailability> => {
        if (sourceLanguage === "en" && targetLanguage === "ko")
          return "available";
        if (sourceLanguage === "ko" && targetLanguage === "en")
          return "downloadable";
        if (sourceLanguage === "en" && targetLanguage === "ja")
          return "downloading";
        return "unavailable";
      },
    );

    const scope: ChromeAIGlobalScope = {
      document: {},
      Translator: {
        availability,
        create: vi.fn(),
      },
    };

    const matrix = await checkLanguagePairsCapability(
      CORE_TRANSLATION_PAIRS,
      scope,
    );

    expect(availability).toHaveBeenCalledTimes(CORE_TRANSLATION_PAIRS.length);
    expect(matrix.map((entry) => entry.status.state)).toEqual([
      "ready",
      "downloadable",
      "downloading",
      "unavailable",
      "unavailable",
      "unavailable",
    ]);
  });

  it("validates language tags and rejects identical source/target pairs", async () => {
    const availability = vi.fn();
    const scope: ChromeAIGlobalScope = {
      document: {},
      Translator: { availability, create: vi.fn() },
      LanguageDetector: { availability: vi.fn(), create: vi.fn() },
    };

    expect(normalizeLanguageTag(" EN-us ")).toBe("en-US");
    expect(normalizeLanguageTag("invalid language!")).toBeNull();

    const invalid = await checkTranslatorCapability(
      { sourceLanguage: "bad tag", targetLanguage: "ko" },
      scope,
    );
    expect(invalid.state).toBe("failure");
    expect(invalid.errorCode).toBe("invalid_language");

    const same = await checkTranslatorCapability(
      { sourceLanguage: "en-US", targetLanguage: "en" },
      scope,
    );
    expect(same.state).toBe("unavailable");
    expect(same.errorCode).toBe("same_language");

    const badDetectorTag = await checkLanguageDetectorCapability(
      { expectedInputLanguages: ["en", "12345"] },
      scope,
    );
    expect(badDetectorTag.state).toBe("failure");
    expect(badDetectorTag.errorCode).toBe("invalid_language");

    expect(availability).not.toHaveBeenCalled();
  });

  it("handles unexpected availability strings and thrown errors as failure", async () => {
    const scope: ChromeAIGlobalScope = {
      document: {},
      LanguageDetector: {
        availability: vi.fn().mockResolvedValue("weird-value"),
        create: vi.fn(),
      },
      Translator: {
        availability: vi.fn().mockRejectedValue(new Error("probe failed")),
        create: vi.fn(),
      },
    };

    const det = await checkLanguageDetectorCapability(undefined, scope);
    expect(det.state).toBe("failure");
    expect(det.errorCode).toBe("operation_failed");

    const tr = await checkTranslatorCapability(
      { sourceLanguage: "en", targetLanguage: "ko" },
      scope,
    );
    expect(tr.state).toBe("failure");
    expect(tr.errorCode).toBe("operation_failed");
    expect(tr.errorMessage).toBe("probe failed");
  });

  it("probes Prompt API audio capability as read-only for #70 without creating sessions", async () => {
    const availability = vi.fn().mockResolvedValue("downloadable");
    const scope: ChromeAIGlobalScope = {
      document: {},
      LanguageModel: { availability },
    };

    const status = await checkPromptAudioCapabilityNote(scope);
    expect(status).toEqual({
      state: "downloadable",
      rawAvailability: "downloadable",
      context: "document",
    });
    expect(availability).toHaveBeenCalledWith({
      expectedInputs: [{ type: "audio" }],
      expectedOutputs: [{ type: "text" }],
    });
  });

  it("normalizes both fractional [0,1] and byte-based download progress events", () => {
    expect(normalizeDownloadProgress({ loaded: 0.42 })).toBe(0.42);
    expect(normalizeDownloadProgress({ loaded: 0.5, total: 1 })).toBe(0.5);
    expect(normalizeDownloadProgress({ loaded: 50, total: 200 })).toBe(0.25);
    expect(normalizeDownloadProgress({ loaded: 300, total: 200 })).toBe(1);
    expect(
      normalizeDownloadProgress({ loaded: -1, total: 100 }),
    ).toBeUndefined();
    expect(normalizeDownloadProgress({ loaded: Number.NaN })).toBeUndefined();
  });
});
