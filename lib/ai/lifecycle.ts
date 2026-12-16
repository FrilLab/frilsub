import {
  checkLanguageDetectorCapability,
  checkTranslatorCapability,
  classifyAIError,
  defaultAIScope,
  detectRuntimeContext,
  getLanguageDetectorAPI,
  getTranslatorAPI,
  isAbortError,
  normalizeDownloadProgress,
  normalizeLanguageTag,
  primaryLanguageSubtag,
} from "./capability";
import type {
  CapabilityStatus,
  ChromeAIGlobalScope,
  ChromeCreateMonitor,
  ChromeLanguageDetectorInstance,
  ChromeLanguageDetectorOptions,
  ChromeTranslatorInstance,
  DetectedLanguageCandidate,
  LanguagePair,
} from "./types";

export interface PrepareLifecycleOptions {
  signal?: AbortSignal;
  onStateChange?: (status: CapabilityStatus) => void;
  scope?: ChromeAIGlobalScope;
}

export type PrepareResult<T> =
  | { ok: true; instance: T; status: CapabilityStatus }
  | { ok: false; cancelled: boolean; status: CapabilityStatus };

export function safeDestroy(
  instance: { destroy?: () => void } | null | undefined,
): void {
  if (!instance || typeof instance.destroy !== "function") return;
  try {
    instance.destroy();
  } catch {
    // Ignore cleanup errors when tearing down an instance.
  }
}

function attachDownloadMonitor(
  context: CapabilityStatus["context"],
  onStateChange?: (status: CapabilityStatus) => void,
  signal?: AbortSignal,
): (monitor: ChromeCreateMonitor) => void {
  return (monitor) => {
    monitor.addEventListener("downloadprogress", (event) => {
      if (signal?.aborted) return;
      const progress = normalizeDownloadProgress(event);
      const next: CapabilityStatus = {
        state: "downloading",
        rawAvailability: "downloading",
        context,
      };
      if (progress !== undefined) {
        next.progress = progress;
      }
      onStateChange?.(next);
    });
  };
}

function emit(
  status: CapabilityStatus,
  onStateChange?: (status: CapabilityStatus) => void,
): CapabilityStatus {
  onStateChange?.(status);
  return status;
}

export async function prepareLanguageDetector(
  options?: ChromeLanguageDetectorOptions,
  lifecycle: PrepareLifecycleOptions = {},
): Promise<PrepareResult<ChromeLanguageDetectorInstance>> {
  const scope = lifecycle.scope ?? defaultAIScope();
  const context = detectRuntimeContext(scope);
  const { signal, onStateChange } = lifecycle;

  const api = getLanguageDetectorAPI(scope);
  if (!api) {
    return {
      ok: false,
      cancelled: false,
      status: emit(
        { state: "unsupported", context, errorCode: "api_unsupported" },
        onStateChange,
      ),
    };
  }

  let normalizedLanguages: string[] | undefined;
  if (options?.expectedInputLanguages) {
    normalizedLanguages = [];
    for (const rawTag of options.expectedInputLanguages) {
      const tag = normalizeLanguageTag(rawTag);
      if (!tag) {
        return {
          ok: false,
          cancelled: false,
          status: emit(
            {
              state: "failure",
              context,
              errorCode: "invalid_language",
              errorMessage: "Invalid expected input language tag.",
            },
            onStateChange,
          ),
        };
      }
      normalizedLanguages.push(tag);
    }
  }

  const probeOptions = normalizedLanguages
    ? { expectedInputLanguages: normalizedLanguages }
    : undefined;

  if (signal?.aborted) {
    const refreshed = await checkLanguageDetectorCapability(
      probeOptions,
      scope,
    );
    return {
      ok: false,
      cancelled: true,
      status: emit(refreshed, onStateChange),
    };
  }

  const availability = await checkLanguageDetectorCapability(
    probeOptions,
    scope,
  );
  if (signal?.aborted) {
    return {
      ok: false,
      cancelled: true,
      status: emit(availability, onStateChange),
    };
  }
  if (
    availability.state === "unsupported" ||
    availability.state === "unavailable" ||
    availability.state === "failure"
  ) {
    return {
      ok: false,
      cancelled: false,
      status: emit(availability, onStateChange),
    };
  }

  if (
    availability.state === "downloadable" ||
    availability.state === "downloading"
  ) {
    emit(
      {
        state: "downloading",
        rawAvailability: availability.rawAvailability ?? "downloading",
        progress: 0,
        context,
      },
      onStateChange,
    );
  }

  try {
    const createOptions = {
      ...(normalizedLanguages
        ? { expectedInputLanguages: normalizedLanguages }
        : {}),
      ...(signal ? { signal } : {}),
      monitor: attachDownloadMonitor(context, onStateChange, signal),
    };
    const instance = await api.create(createOptions);
    if (signal?.aborted) {
      safeDestroy(instance);
      const refreshed = await checkLanguageDetectorCapability(
        probeOptions,
        scope,
      );
      return {
        ok: false,
        cancelled: true,
        status: emit(refreshed, onStateChange),
      };
    }
    const readyStatus = emit(
      {
        state: "ready",
        rawAvailability: "available",
        progress: 1,
        context,
      },
      onStateChange,
    );
    return { ok: true, instance, status: readyStatus };
  } catch (error) {
    if (signal?.aborted || isAbortError(error)) {
      const refreshed = await checkLanguageDetectorCapability(
        probeOptions,
        scope,
      );
      return {
        ok: false,
        cancelled: true,
        status: emit(refreshed, onStateChange),
      };
    }
    const classified = classifyAIError(error, "prepare");
    const failureStatus = emit(
      {
        state: "failure",
        context,
        errorCode: classified.errorCode,
        errorMessage: classified.errorMessage,
      },
      onStateChange,
    );
    return { ok: false, cancelled: false, status: failureStatus };
  }
}

export async function prepareTranslator(
  pair: LanguagePair,
  lifecycle: PrepareLifecycleOptions = {},
): Promise<PrepareResult<ChromeTranslatorInstance>> {
  const scope = lifecycle.scope ?? defaultAIScope();
  const context = detectRuntimeContext(scope);
  const { signal, onStateChange } = lifecycle;

  const sourceLanguage = normalizeLanguageTag(pair.sourceLanguage);
  const targetLanguage = normalizeLanguageTag(pair.targetLanguage);
  if (!sourceLanguage || !targetLanguage) {
    return {
      ok: false,
      cancelled: false,
      status: emit(
        {
          state: "failure",
          context,
          errorCode: "invalid_language",
          errorMessage: "Source and target language tags must be valid BCP 47.",
        },
        onStateChange,
      ),
    };
  }
  if (
    primaryLanguageSubtag(sourceLanguage) ===
    primaryLanguageSubtag(targetLanguage)
  ) {
    return {
      ok: false,
      cancelled: false,
      status: emit(
        {
          state: "unavailable",
          context,
          errorCode: "same_language",
          errorMessage: "Source and target languages must differ.",
        },
        onStateChange,
      ),
    };
  }

  const api = getTranslatorAPI(scope);
  if (!api) {
    return {
      ok: false,
      cancelled: false,
      status: emit(
        { state: "unsupported", context, errorCode: "api_unsupported" },
        onStateChange,
      ),
    };
  }

  const normalizedPair = { sourceLanguage, targetLanguage };

  if (signal?.aborted) {
    const refreshed = await checkTranslatorCapability(normalizedPair, scope);
    return {
      ok: false,
      cancelled: true,
      status: emit(refreshed, onStateChange),
    };
  }

  const availability = await checkTranslatorCapability(normalizedPair, scope);
  if (signal?.aborted) {
    return {
      ok: false,
      cancelled: true,
      status: emit(availability, onStateChange),
    };
  }
  if (
    availability.state === "unsupported" ||
    availability.state === "unavailable" ||
    availability.state === "failure"
  ) {
    return {
      ok: false,
      cancelled: false,
      status: emit(availability, onStateChange),
    };
  }

  if (
    availability.state === "downloadable" ||
    availability.state === "downloading"
  ) {
    emit(
      {
        state: "downloading",
        rawAvailability: availability.rawAvailability ?? "downloading",
        progress: 0,
        context,
      },
      onStateChange,
    );
  }

  try {
    const createOptions = {
      sourceLanguage,
      targetLanguage,
      ...(signal ? { signal } : {}),
      monitor: attachDownloadMonitor(context, onStateChange, signal),
    };
    const instance = await api.create(createOptions);
    if (signal?.aborted) {
      safeDestroy(instance);
      const refreshed = await checkTranslatorCapability(normalizedPair, scope);
      return {
        ok: false,
        cancelled: true,
        status: emit(refreshed, onStateChange),
      };
    }
    const readyStatus = emit(
      {
        state: "ready",
        rawAvailability: "available",
        progress: 1,
        context,
      },
      onStateChange,
    );
    return { ok: true, instance, status: readyStatus };
  } catch (error) {
    if (signal?.aborted || isAbortError(error)) {
      const refreshed = await checkTranslatorCapability(normalizedPair, scope);
      return {
        ok: false,
        cancelled: true,
        status: emit(refreshed, onStateChange),
      };
    }
    const classified = classifyAIError(error, "prepare");
    const failureStatus = emit(
      {
        state: "failure",
        context,
        errorCode: classified.errorCode,
        errorMessage: classified.errorMessage,
      },
      onStateChange,
    );
    return { ok: false, cancelled: false, status: failureStatus };
  }
}

export async function detectTextLanguage(
  detector: ChromeLanguageDetectorInstance,
  text: string,
  options?: { signal?: AbortSignal },
): Promise<DetectedLanguageCandidate[]> {
  const input = text.trim();
  if (!input) return [];
  const results = options?.signal
    ? await detector.detect(input, { signal: options.signal })
    : await detector.detect(input);
  return results
    .filter(
      (item): item is { detectedLanguage: string; confidence: number } =>
        typeof item.detectedLanguage === "string" &&
        item.detectedLanguage.length > 0 &&
        typeof item.confidence === "number" &&
        Number.isFinite(item.confidence),
    )
    .map((item) => ({
      language: item.detectedLanguage,
      confidence: Math.max(0, Math.min(1, item.confidence)),
    }))
    .sort((a, b) => b.confidence - a.confidence);
}

export async function translateText(
  translator: ChromeTranslatorInstance,
  text: string,
  options?: { signal?: AbortSignal },
): Promise<string> {
  const input = text.trim();
  if (!input) return "";
  return options?.signal
    ? translator.translate(input, { signal: options.signal })
    : translator.translate(input);
}
