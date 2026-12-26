import type {
  AIEnvironmentSummary,
  CapabilityErrorCode,
  CapabilityState,
  CapabilityStatus,
  ChromeAIAvailability,
  ChromeAIGlobalScope,
  ChromeDownloadProgressEvent,
  ChromeLanguageDetectorAPI,
  ChromeLanguageDetectorOptions,
  ChromeLanguageModelAPI,
  ChromeTranslatorAPI,
  LanguagePair,
  LanguagePairCapability,
  RuntimeContextKind,
} from "./types";

const BCP47_TAG_PATTERN = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;

export function defaultAIScope(): ChromeAIGlobalScope {
  return globalThis as unknown as ChromeAIGlobalScope;
}

export function detectRuntimeContext(
  scope: ChromeAIGlobalScope = defaultAIScope(),
): RuntimeContextKind {
  if (scope.document !== undefined && scope.document !== null) {
    return "document";
  }
  if (typeof scope.ServiceWorkerGlobalScope === "function") {
    try {
      if (
        scope instanceof (scope.ServiceWorkerGlobalScope as new () => unknown)
      )
        return "worker";
    } catch {
      // Ignore cross-realm instanceof failures and fall back to constructor name.
    }
  }
  const ctorName = (scope as { constructor?: { name?: string } }).constructor
    ?.name;
  if (
    ctorName === "ServiceWorkerGlobalScope" ||
    ctorName === "DedicatedWorkerGlobalScope" ||
    ctorName === "SharedWorkerGlobalScope"
  ) {
    return "worker";
  }
  return "unknown";
}

export function getTranslatorAPI(
  scope: ChromeAIGlobalScope = defaultAIScope(),
): ChromeTranslatorAPI | null {
  const api = scope.Translator;
  if (
    !api ||
    typeof api.availability !== "function" ||
    typeof api.create !== "function"
  ) {
    return null;
  }
  return api;
}

export function getLanguageDetectorAPI(
  scope: ChromeAIGlobalScope = defaultAIScope(),
): ChromeLanguageDetectorAPI | null {
  const api = scope.LanguageDetector;
  if (
    !api ||
    typeof api.availability !== "function" ||
    typeof api.create !== "function"
  ) {
    return null;
  }
  return api;
}

export function getLanguageModelAPI(
  scope: ChromeAIGlobalScope = defaultAIScope(),
): ChromeLanguageModelAPI | null {
  const api = scope.LanguageModel;
  if (!api || typeof api.availability !== "function") {
    return null;
  }
  return api;
}

export function inspectAIEnvironment(
  scope: ChromeAIGlobalScope = defaultAIScope(),
): AIEnvironmentSummary {
  const context = detectRuntimeContext(scope);
  return {
    context,
    isSecureContext: scope.isSecureContext === true,
    online:
      typeof scope.navigator?.onLine === "boolean"
        ? scope.navigator.onLine
        : null,
    hasTranslator: getTranslatorAPI(scope) !== null,
    hasLanguageDetector: getLanguageDetectorAPI(scope) !== null,
    hasLanguageModel: getLanguageModelAPI(scope) !== null,
    userActivationActive:
      typeof scope.navigator?.userActivation?.isActive === "boolean"
        ? scope.navigator.userActivation.isActive
        : null,
  };
}

/** Codes for content without one known language, common in media files. */
const NO_LANGUAGE = /^(?:und|mul|mis|zxx|unk|qaa)(?:-|$)/i;

export function normalizeLanguageTag(raw: string): string | null {
  // Media files and pages also write `en_US`.
  const trimmed = raw.trim().replaceAll("_", "-");
  if (!BCP47_TAG_PATTERN.test(trimmed) || NO_LANGUAGE.test(trimmed)) {
    return null;
  }
  try {
    const canonical = Intl.getCanonicalLocales(trimmed)[0];
    if (canonical) return canonical;
  } catch {
    // Fall back to lowercased tag when Intl rejects a synthetic/test tag.
  }
  return trimmed.toLowerCase();
}

export function primaryLanguageSubtag(tag: string): string {
  return tag.split("-")[0]?.toLowerCase() ?? tag.toLowerCase();
}

const SCRIPT_SUBTAG_RE = /^[a-zA-Z]{4}$/;

export function isSameTranslatorLanguage(a: string, b: string): boolean {
  const primaryA = primaryLanguageSubtag(a);
  const primaryB = primaryLanguageSubtag(b);
  if (primaryA !== primaryB) return false;
  const scriptOf = (tag: string): string | null => {
    const parts = tag.split("-");
    for (let i = 1; i < parts.length; i += 1) {
      const p = parts[i] ?? "";
      if (SCRIPT_SUBTAG_RE.test(p)) {
        return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
      }
    }
    if (primaryLanguageSubtag(tag) === "zh" && parts[1]) {
      const region = parts[1].toLowerCase();
      if (region === "tw" || region === "hk" || region === "mo") return "Hant";
      if (region === "cn" || region === "sg") return "Hans";
    }
    return null;
  };
  const scriptA = scriptOf(a);
  const scriptB = scriptOf(b);
  if (scriptA && scriptB) return scriptA === scriptB;
  if (primaryA === "zh" && (scriptA === "Hant" || scriptB === "Hant")) {
    return false;
  }
  return true;
}

export function normalizeDownloadProgress(
  event: ChromeDownloadProgressEvent,
): number | undefined {
  const { loaded, total } = event;
  if (typeof loaded !== "number" || !Number.isFinite(loaded) || loaded < 0) {
    return undefined;
  }
  let ratio: number;
  if (typeof total === "number" && Number.isFinite(total) && total > 0) {
    ratio = loaded / total;
  } else {
    ratio = loaded;
  }
  if (!Number.isFinite(ratio)) return undefined;
  return Math.max(0, Math.min(1, ratio));
}

export function mapAvailabilityToState(raw: unknown): {
  state: CapabilityState;
  rawAvailability?: ChromeAIAvailability;
} {
  if (raw === "available") {
    return { state: "ready", rawAvailability: "available" };
  }
  if (raw === "downloadable") {
    return { state: "downloadable", rawAvailability: "downloadable" };
  }
  if (raw === "downloading") {
    return { state: "downloading", rawAvailability: "downloading" };
  }
  if (raw === "unavailable") {
    return { state: "unavailable", rawAvailability: "unavailable" };
  }
  return { state: "failure" };
}

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = (error as { name?: unknown }).name;
  return name === "AbortError";
}

export function classifyAIError(
  error: unknown,
  phase: "probe" | "prepare" | "operate",
): { errorCode: CapabilityErrorCode; errorMessage: string } {
  if (isAbortError(error)) {
    return { errorCode: "aborted", errorMessage: "Operation was cancelled." };
  }
  const name =
    error && typeof error === "object" && "name" in error
      ? String((error as { name?: unknown }).name ?? "")
      : "";
  const message =
    error instanceof Error
      ? error.message
      : error && typeof error === "object" && "message" in error
        ? String((error as { message?: unknown }).message ?? "")
        : "";
  if (name === "NotAllowedError") {
    return {
      errorCode: "user_activation_required",
      errorMessage:
        message || "An explicit user action is required to start setup.",
    };
  }
  if (name === "NotSupportedError") {
    return {
      errorCode: "model_unavailable",
      errorMessage:
        message || "The requested model or language is not supported.",
    };
  }
  if (phase === "prepare") {
    return {
      errorCode: "download_failed",
      errorMessage: message || "Model preparation or download failed.",
    };
  }
  return {
    errorCode: "operation_failed",
    errorMessage:
      message || "Built-in AI capability check or operation failed.",
  };
}

function statusFromAvailability(
  raw: unknown,
  context: RuntimeContextKind,
): CapabilityStatus {
  const mapped = mapAvailabilityToState(raw);
  if (mapped.state === "failure") {
    return {
      state: "failure",
      context,
      errorCode: "operation_failed",
      errorMessage: "Unexpected availability value returned by browser.",
    };
  }
  const status: CapabilityStatus = {
    state: mapped.state,
    context,
  };
  if (mapped.rawAvailability) {
    status.rawAvailability = mapped.rawAvailability;
  }
  if (mapped.state === "unavailable") {
    status.errorCode = "model_unavailable";
  }
  return status;
}

export async function checkLanguageDetectorCapability(
  options?: ChromeLanguageDetectorOptions,
  scope: ChromeAIGlobalScope = defaultAIScope(),
): Promise<CapabilityStatus> {
  const context = detectRuntimeContext(scope);
  const api = getLanguageDetectorAPI(scope);
  if (!api) {
    return {
      state: "unsupported",
      context,
      errorCode: "api_unsupported",
    };
  }
  let normalizedOptions: ChromeLanguageDetectorOptions | undefined;
  if (options?.expectedInputLanguages) {
    const languages: string[] = [];
    for (const rawTag of options.expectedInputLanguages) {
      const tag = normalizeLanguageTag(rawTag);
      if (!tag) {
        return {
          state: "failure",
          context,
          errorCode: "invalid_language",
          errorMessage: "Invalid expected input language tag.",
        };
      }
      languages.push(tag);
    }
    normalizedOptions = { expectedInputLanguages: languages };
  }
  try {
    const raw = normalizedOptions
      ? await api.availability(normalizedOptions)
      : await api.availability();
    return statusFromAvailability(raw, context);
  } catch (error) {
    const classified = classifyAIError(error, "probe");
    return {
      state: "failure",
      context,
      errorCode: classified.errorCode,
      errorMessage: classified.errorMessage,
    };
  }
}

export async function checkTranslatorCapability(
  pair: LanguagePair,
  scope: ChromeAIGlobalScope = defaultAIScope(),
): Promise<CapabilityStatus> {
  const context = detectRuntimeContext(scope);
  const sourceLanguage = normalizeLanguageTag(pair.sourceLanguage);
  const targetLanguage = normalizeLanguageTag(pair.targetLanguage);
  if (!sourceLanguage || !targetLanguage) {
    return {
      state: "failure",
      context,
      errorCode: "invalid_language",
      errorMessage: "Source and target language tags must be valid BCP 47.",
    };
  }
  if (isSameTranslatorLanguage(sourceLanguage, targetLanguage)) {
    return {
      state: "unavailable",
      context,
      errorCode: "same_language",
      errorMessage: "Source and target languages must differ.",
    };
  }
  const api = getTranslatorAPI(scope);
  if (!api) {
    return {
      state: "unsupported",
      context,
      errorCode: "api_unsupported",
    };
  }
  try {
    const raw = await api.availability({ sourceLanguage, targetLanguage });
    return statusFromAvailability(raw, context);
  } catch (error) {
    const classified = classifyAIError(error, "probe");
    return {
      state: "failure",
      context,
      errorCode: classified.errorCode,
      errorMessage: classified.errorMessage,
    };
  }
}

export async function checkLanguagePairsCapability(
  pairs: readonly LanguagePair[],
  scope: ChromeAIGlobalScope = defaultAIScope(),
): Promise<LanguagePairCapability[]> {
  // Probe each requested pair independently; never infer one pair from another.
  return Promise.all(
    pairs.map(async (pair) => ({
      pair,
      status: await checkTranslatorCapability(pair, scope),
    })),
  );
}

// Read-only availability check for the #70 exploratory audio-input note.
// Never downloads models, opens sessions, or accesses audio/microphone.
export async function checkPromptAudioCapabilityNote(
  scope: ChromeAIGlobalScope = defaultAIScope(),
): Promise<CapabilityStatus> {
  const context = detectRuntimeContext(scope);
  const api = getLanguageModelAPI(scope);
  if (!api) {
    return {
      state: "unsupported",
      context,
      errorCode: "api_unsupported",
    };
  }
  try {
    const raw = await api.availability({
      expectedInputs: [{ type: "audio" }],
      expectedOutputs: [{ type: "text" }],
    });
    return statusFromAvailability(raw, context);
  } catch (error) {
    const classified = classifyAIError(error, "probe");
    return {
      state: "failure",
      context,
      errorCode: classified.errorCode,
      errorMessage: classified.errorMessage,
    };
  }
}
