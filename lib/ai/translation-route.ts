import {
  checkTranslatorCapability,
  defaultAIScope,
  isSameTranslatorLanguage,
  normalizeLanguageTag,
  primaryLanguageSubtag,
} from "./capability";
import { prepareTranslator, safeDestroy, translateText } from "./lifecycle";
import type {
  CapabilityErrorCode,
  CapabilityState,
  CapabilityStatus,
  ChromeAIGlobalScope,
  ChromeTranslatorInstance,
  LanguagePair,
} from "./types";

export type TranslationRouteKind =
  | "direct"
  | "pivot-en"
  | "same-language"
  | "unsupported"
  | "unavailable"
  | "failure";

export interface TranslationRouteLeg {
  readonly pair: LanguagePair;
  readonly status: CapabilityStatus;
}

export interface TranslationRoutePlan {
  readonly kind: TranslationRouteKind;
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly pivotLanguage?: "en";
  readonly legs: readonly TranslationRouteLeg[];
  readonly state: CapabilityState;
  /** Chrome wants a click, also while a download it began is running. */
  readonly requiresDownload: boolean;
  readonly errorCode?: CapabilityErrorCode;
  readonly errorMessage?: string;
}

function isUsableState(state: CapabilityState): boolean {
  return (
    state === "ready" || state === "downloadable" || state === "downloading"
  );
}

function combineStates(
  first: CapabilityState,
  second: CapabilityState,
): CapabilityState {
  if (first === "downloading" || second === "downloading") return "downloading";
  if (first === "downloadable" || second === "downloadable") {
    return "downloadable";
  }
  return "ready";
}

/**
 * Passively resolves the best local Chrome Translator route for a language pair
 * without creating sessions or triggering model downloads.
 *
 * Routing policy (#108):
 * 1. Skip same-language pairs cleanly.
 * 2. Prefer direct translation whenever available, downloadable, or downloading.
 * 3. Only evaluate a two-leg English pivot (`source -> en -> target`) when the
 *    direct pair is unavailable and neither endpoint is English.
 */
export async function resolveTranslationRoute(
  pair: LanguagePair,
  scope: ChromeAIGlobalScope = defaultAIScope(),
): Promise<TranslationRoutePlan> {
  const sourceLanguage = normalizeLanguageTag(pair.sourceLanguage);
  const targetLanguage = normalizeLanguageTag(pair.targetLanguage);
  if (!sourceLanguage || !targetLanguage) {
    return {
      kind: "failure",
      sourceLanguage: pair.sourceLanguage,
      targetLanguage: pair.targetLanguage,
      legs: [],
      state: "failure",
      requiresDownload: false,
      errorCode: "invalid_language",
      errorMessage: "Source and target language tags must be valid BCP 47.",
    };
  }

  if (isSameTranslatorLanguage(sourceLanguage, targetLanguage)) {
    return {
      kind: "same-language",
      sourceLanguage,
      targetLanguage,
      legs: [],
      state: "unavailable",
      requiresDownload: false,
      errorCode: "same_language",
      errorMessage: "Source and target languages are the same.",
    };
  }

  const directPair: LanguagePair = { sourceLanguage, targetLanguage };
  const directStatus = await checkTranslatorCapability(directPair, scope);
  const directLeg: TranslationRouteLeg = {
    pair: directPair,
    status: directStatus,
  };

  if (isUsableState(directStatus.state)) {
    return {
      kind: "direct",
      sourceLanguage,
      targetLanguage,
      legs: [directLeg],
      state: directStatus.state,
      requiresDownload: directStatus.state !== "ready",
    };
  }

  if (
    directStatus.state === "unsupported" ||
    directStatus.state === "failure"
  ) {
    return {
      kind: directStatus.state,
      sourceLanguage,
      targetLanguage,
      legs: [directLeg],
      state: directStatus.state,
      requiresDownload: false,
      ...(directStatus.errorCode ? { errorCode: directStatus.errorCode } : {}),
      ...(directStatus.errorMessage
        ? { errorMessage: directStatus.errorMessage }
        : {}),
    };
  }

  // Only consider English pivot if direct is unavailable and neither endpoint is English.
  const canPivotEnglish =
    primaryLanguageSubtag(sourceLanguage) !== "en" &&
    primaryLanguageSubtag(targetLanguage) !== "en";

  if (!canPivotEnglish) {
    return {
      kind: "unavailable",
      sourceLanguage,
      targetLanguage,
      legs: [directLeg],
      state: "unavailable",
      requiresDownload: false,
      errorCode: "model_unavailable",
      errorMessage: "Translation is unavailable for this language pair.",
    };
  }

  const leg1Pair: LanguagePair = { sourceLanguage, targetLanguage: "en" };
  const leg2Pair: LanguagePair = { sourceLanguage: "en", targetLanguage };
  const [leg1Status, leg2Status] = await Promise.all([
    checkTranslatorCapability(leg1Pair, scope),
    checkTranslatorCapability(leg2Pair, scope),
  ]);
  const leg1: TranslationRouteLeg = { pair: leg1Pair, status: leg1Status };
  const leg2: TranslationRouteLeg = { pair: leg2Pair, status: leg2Status };

  if (isUsableState(leg1Status.state) && isUsableState(leg2Status.state)) {
    const combined = combineStates(leg1Status.state, leg2Status.state);
    return {
      kind: "pivot-en",
      sourceLanguage,
      targetLanguage,
      pivotLanguage: "en",
      legs: [leg1, leg2],
      state: combined,
      requiresDownload: combined !== "ready",
    };
  }

  return {
    kind: "unavailable",
    sourceLanguage,
    targetLanguage,
    legs: [directLeg, leg1, leg2],
    state: "unavailable",
    requiresDownload: false,
    errorCode: "model_unavailable",
    errorMessage:
      "Neither direct nor English-pivot translation is available for this language pair.",
  };
}

export async function translateBoundedText(
  translator: ChromeTranslatorInstance,
  input: string,
  signal: AbortSignal,
): Promise<string> {
  const samples = Array.from(input);
  const result: string[] = [];
  let cursor = 0;
  while (cursor < samples.length) {
    signal.throwIfAborted();
    let length = Math.min(2000, samples.length - cursor);
    let chunk = samples.slice(cursor, cursor + length).join("");
    while (
      translator.measureInputUsage &&
      translator.inputQuota !== undefined &&
      (await translator.measureInputUsage(chunk, { signal })) >
        translator.inputQuota
    ) {
      length = Math.floor(length / 2);
      if (!length) throw new Error("input quota exceeded");
      chunk = samples.slice(cursor, cursor + length).join("");
    }
    if (cursor + length < samples.length) {
      const boundary = chunk.search(/[\s。！？.!?][^\s。！？.!?]*$/);
      if (boundary > chunk.length / 2) {
        chunk = chunk.slice(0, boundary + 1);
        length = Array.from(chunk).length;
      }
    }
    let output = await translateText(translator, chunk, { signal });
    if (chunk.trim() && !output.trim()) {
      // Chrome returns nothing for some unfinished phrases, which subtitle cues
      // often are. Ending the phrase is enough to get its translation.
      output = await translateText(translator, `${chunk.trim()}.`, { signal });
    }
    if (chunk.trim() && !output.trim()) throw new Error("empty translation");
    result.push(output);
    cursor += length;
  }
  return result.filter(Boolean).join(" ");
}

export interface ReusableRouteTranslator {
  readonly routeKind: "direct" | "pivot-en";
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  translateText(
    input: string,
    signal: AbortSignal,
  ): Promise<{ readonly text: string; readonly intermediateEnglish?: string }>;
  destroy(): void;
}

export type PrepareRouteTranslatorResult =
  | { readonly ok: true; readonly translator: ReusableRouteTranslator }
  | {
      readonly ok: false;
      readonly cancelled: boolean;
      readonly status: CapabilityStatus;
    };

/**
 * Prepares a single reusable Chrome Translator session per leg for a resolved
 * direct or English-pivot route. Cleans up leg 1 automatically if leg 2 fails
 * or is aborted.
 */
export async function prepareRouteTranslator(
  plan: TranslationRoutePlan,
  options: {
    readonly signal?: AbortSignal;
    readonly scope?: ChromeAIGlobalScope;
    readonly allowDownload?: boolean;
    readonly onStateChange?: (status: CapabilityStatus) => void;
  } = {},
): Promise<PrepareRouteTranslatorResult> {
  if (plan.kind !== "direct" && plan.kind !== "pivot-en") {
    const status: CapabilityStatus = {
      state: plan.state,
      context: "document",
      ...(plan.errorCode ? { errorCode: plan.errorCode } : {}),
      ...(plan.errorMessage ? { errorMessage: plan.errorMessage } : {}),
    };
    options.onStateChange?.(status);
    return { ok: false, cancelled: false, status };
  }

  if (options.allowDownload === false && plan.requiresDownload) {
    const status: CapabilityStatus = {
      state: "downloadable",
      context: plan.legs[0]?.status.context ?? "document",
      rawAvailability: "downloadable",
    };
    options.onStateChange?.(status);
    return { ok: false, cancelled: false, status };
  }

  // Both legs start at once: a click allows downloads for a few seconds only,
  // so the second must not wait until the first has arrived.
  const shares = plan.legs.map(() => 0);
  const results = await Promise.all(
    plan.legs.map((leg, i) =>
      prepareTranslator(leg.pair, {
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.scope ? { scope: options.scope } : {}),
        onStateChange: (status) => {
          if (status.state === "ready") shares[i] = 1;
          if (shares.length === 1 || status.state !== "downloading") {
            options.onStateChange?.(status);
            return;
          }
          if (status.progress === undefined) {
            options.onStateChange?.(status);
            return;
          }
          shares[i] = Math.max(shares[i] ?? 0, status.progress);
          options.onStateChange?.({
            ...status,
            progress: Math.min(
              1,
              shares.reduce((sum, share) => sum + share, 0) / shares.length,
            ),
          });
        },
      }),
    ),
  );
  const instances = results.flatMap((it) => (it.ok ? [it.instance] : []));
  const failures = results.flatMap((it) => (it.ok ? [] : [it]));
  const failed =
    failures.find(
      ({ status }) => status.errorCode !== "user_activation_required",
    ) ?? failures[0];
  if (failed) {
    for (const inst of instances) safeDestroy(inst);
    if (
      !failed.cancelled &&
      failed.status.errorCode === "user_activation_required"
    ) {
      // Not broken: another click gets what is still missing.
      const status: CapabilityStatus = {
        ...failed.status,
        state: "downloadable",
      };
      options.onStateChange?.(status);
      return { ok: false, cancelled: false, status };
    }
    return { ok: false, cancelled: failed.cancelled, status: failed.status };
  }

  const leg1 = instances[0];
  const leg2 = instances[1];
  if (!leg1 || (plan.kind === "pivot-en" && !leg2)) {
    for (const inst of instances) safeDestroy(inst);
    const status: CapabilityStatus = {
      state: "failure",
      context: "document",
      errorCode: "operation_failed",
      errorMessage: "Failed to create required translation session.",
    };
    options.onStateChange?.(status);
    return { ok: false, cancelled: false, status };
  }

  const routeKind = plan.kind;
  return {
    ok: true,
    translator: {
      routeKind,
      sourceLanguage: plan.sourceLanguage,
      targetLanguage: plan.targetLanguage,
      async translateText(input: string, signal: AbortSignal) {
        if (!input.trim()) return { text: "" };
        if (routeKind === "direct") {
          const text = await translateBoundedText(leg1, input, signal);
          return { text };
        }
        const english = await translateBoundedText(leg1, input, signal);
        signal.throwIfAborted();
        const text = await translateBoundedText(
          leg2 as ChromeTranslatorInstance,
          english,
          signal,
        );
        return { text, intermediateEnglish: english };
      },
      destroy() {
        for (const inst of instances) safeDestroy(inst);
      },
    },
  };
}
