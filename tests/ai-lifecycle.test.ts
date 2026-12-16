import { describe, expect, it, vi } from "vitest";
import {
  detectTextLanguage,
  prepareLanguageDetector,
  prepareTranslator,
  safeDestroy,
  translateText,
} from "../lib/ai/lifecycle";
import type {
  CapabilityStatus,
  ChromeAIAvailability,
  ChromeAIGlobalScope,
  ChromeCreateMonitor,
  ChromeDownloadProgressEvent,
  ChromeLanguageDetectorInstance,
  ChromeTranslatorInstance,
} from "../lib/ai/types";

function createMockMonitor() {
  const listeners: Array<(event: ChromeDownloadProgressEvent) => void> = [];
  const monitor: ChromeCreateMonitor = {
    addEventListener: (_type, listener) => {
      listeners.push(listener);
    },
  };
  const emitProgress = (event: ChromeDownloadProgressEvent) => {
    for (const listener of listeners) {
      listener(event);
    }
  };
  return { monitor, emitProgress };
}

describe("AI model download lifecycle", () => {
  it("tracks downloadable -> downloading progress -> ready and executes translation", async () => {
    const transitions: CapabilityStatus[] = [];
    const instance: ChromeTranslatorInstance = {
      translate: vi.fn().mockResolvedValue("안녕하세요."),
      destroy: vi.fn(),
    };
    const scope: ChromeAIGlobalScope = {
      document: {},
      Translator: {
        availability: vi.fn().mockResolvedValue("downloadable"),
        create: vi.fn(async (options) => {
          const { monitor, emitProgress } = createMockMonitor();
          options.monitor?.(monitor);
          emitProgress({ loaded: 0.25, total: 1 });
          emitProgress({ loaded: 0.8, total: 1 });
          return instance;
        }),
      },
    };

    const result = await prepareTranslator(
      { sourceLanguage: "en", targetLanguage: "ko" },
      {
        scope,
        onStateChange: (status) => transitions.push(status),
      },
    );

    expect(result.ok).toBe(true);
    expect(transitions.map((s) => [s.state, s.progress])).toEqual([
      ["downloading", 0],
      ["downloading", 0.25],
      ["downloading", 0.8],
      ["ready", 1],
    ]);

    if (result.ok) {
      const translated = await translateText(result.instance, " Hello. ");
      expect(translated).toBe("안녕하세요.");
      expect(instance.translate).toHaveBeenCalledWith("Hello.");
      safeDestroy(result.instance);
      expect(instance.destroy).toHaveBeenCalledTimes(1);
    }
  });

  it("supports already-available models offline without emitting download states", async () => {
    const transitions: CapabilityStatus[] = [];
    const instance: ChromeTranslatorInstance = {
      translate: vi.fn().mockResolvedValue("ローカル字幕"),
    };
    const scope: ChromeAIGlobalScope = {
      document: {},
      navigator: { onLine: false },
      Translator: {
        availability: vi.fn().mockResolvedValue("available"),
        create: vi.fn().mockResolvedValue(instance),
      },
    };

    const result = await prepareTranslator(
      { sourceLanguage: "en", targetLanguage: "ja" },
      {
        scope,
        onStateChange: (status) => transitions.push(status),
      },
    );

    expect(result.ok).toBe(true);
    expect(transitions).toEqual([
      {
        state: "ready",
        rawAvailability: "available",
        progress: 1,
        context: "document",
      },
    ]);
  });

  it("cancels an in-flight download via AbortSignal and restores refreshed availability", async () => {
    const controller = new AbortController();
    const transitions: CapabilityStatus[] = [];
    const availability = vi
      .fn<() => Promise<ChromeAIAvailability>>()
      .mockResolvedValueOnce("downloadable")
      .mockResolvedValueOnce("downloadable");

    const scope: ChromeAIGlobalScope = {
      document: {},
      Translator: {
        availability,
        create: vi.fn((options) => {
          const { monitor, emitProgress } = createMockMonitor();
          options.monitor?.(monitor);
          emitProgress({ loaded: 0.3, total: 1 });
          return new Promise<ChromeTranslatorInstance>((_resolve, reject) => {
            options.signal?.addEventListener("abort", () => {
              const err = new Error("Aborted");
              err.name = "AbortError";
              reject(err);
            });
          });
        }),
      },
    };

    const promise = prepareTranslator(
      { sourceLanguage: "en", targetLanguage: "ko" },
      {
        scope,
        signal: controller.signal,
        onStateChange: (status) => transitions.push(status),
      },
    );

    await Promise.resolve();
    controller.abort();
    const result = await promise;

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.cancelled).toBe(true);
      expect(result.status.state).toBe("downloadable");
    }
    expect(transitions.at(-1)?.state).toBe("downloadable");
  });

  it("destroys the created instance if AbortSignal fires right as create resolves", async () => {
    const controller = new AbortController();
    const destroy = vi.fn();
    const instance: ChromeLanguageDetectorInstance = {
      detect: vi.fn(),
      destroy,
    };
    const scope: ChromeAIGlobalScope = {
      document: {},
      LanguageDetector: {
        availability: vi.fn().mockResolvedValue("available"),
        create: vi.fn(async () => {
          controller.abort();
          return instance;
        }),
      },
    };

    const result = await prepareLanguageDetector(undefined, {
      scope,
      signal: controller.signal,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.cancelled).toBe(true);
    }
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it("reports failure (including user activation requirement) and succeeds on subsequent retry", async () => {
    let attempt = 0;
    const detectorInstance: ChromeLanguageDetectorInstance = {
      detect: vi.fn().mockResolvedValue([
        { detectedLanguage: "en", confidence: 0.1 },
        { detectedLanguage: "ko", confidence: 0.94 },
        { detectedLanguage: "", confidence: 0.5 },
      ]),
      destroy: vi.fn(),
    };

    const scope: ChromeAIGlobalScope = {
      document: {},
      LanguageDetector: {
        availability: vi.fn().mockResolvedValue("downloadable"),
        create: vi.fn(async () => {
          attempt += 1;
          if (attempt === 1) {
            const err = new Error("Requires user gesture");
            err.name = "NotAllowedError";
            throw err;
          }
          if (attempt === 2) {
            throw new Error("Network disconnected during download");
          }
          return detectorInstance;
        }),
      },
    };

    const first = await prepareLanguageDetector(undefined, { scope });
    expect(first.ok).toBe(false);
    if (!first.ok) {
      expect(first.cancelled).toBe(false);
      expect(first.status.state).toBe("failure");
      expect(first.status.errorCode).toBe("user_activation_required");
    }

    const second = await prepareLanguageDetector(undefined, { scope });
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.cancelled).toBe(false);
      expect(second.status.state).toBe("failure");
      expect(second.status.errorCode).toBe("download_failed");
    }

    const third = await prepareLanguageDetector(undefined, { scope });
    expect(third.ok).toBe(true);
    if (third.ok) {
      const detected = await detectTextLanguage(
        third.instance,
        "안녕하세요 테스트입니다",
      );
      expect(detected).toEqual([
        { language: "ko", confidence: 0.94 },
        { language: "en", confidence: 0.1 },
      ]);
      expect(await detectTextLanguage(third.instance, "   ")).toEqual([]);
    }
  });

  it("does not invoke create() when availability is unavailable", async () => {
    const create = vi.fn();
    const scope: ChromeAIGlobalScope = {
      document: {},
      Translator: {
        availability: vi.fn().mockResolvedValue("unavailable"),
        create,
      },
    };

    const result = await prepareTranslator(
      { sourceLanguage: "ko", targetLanguage: "ja" },
      { scope },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.cancelled).toBe(false);
      expect(result.status.state).toBe("unavailable");
      expect(result.status.errorCode).toBe("model_unavailable");
    }
    expect(create).not.toHaveBeenCalled();
  });
});
