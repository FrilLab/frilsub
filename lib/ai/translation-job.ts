import type { SubtitleTrack } from "../../types/subtitle";
import { normalizeLanguageTag } from "./capability";
import {
  prepareRouteTranslator,
  resolveTranslationRoute,
  type TranslationRoutePlan,
} from "./translation-route";
import type {
  CapabilityStatus,
  ChromeAIGlobalScope,
  LanguagePair,
} from "./types";

export interface TranslationJobResult {
  readonly track: SubtitleTrack;
  readonly failedIds: readonly string[];
  readonly cancelled: boolean;
  readonly routeKind: "direct" | "pivot-en";
  /** Derived intermediate English track when English-pivot routing was used. Never mislabeled as original. */
  readonly intermediateEnglishTrack?: SubtitleTrack;
}

export interface TranslationJobOptions {
  signal: AbortSignal;
  scope?: ChromeAIGlobalScope;
  /** Optional pre-resolved route plan to avoid redundant availability probes. */
  routePlan?: TranslationRoutePlan;
  /** Set to false to block implicit model downloads unless explicitly consented. Defaults to true. */
  allowDownload?: boolean;
  onStateChange?: (status: CapabilityStatus) => void;
  onProgress?: (completed: number, total: number) => void;
  onRouteResolved?: (plan: TranslationRoutePlan) => void;
}

export async function translateSubtitleTrack(
  source: SubtitleTrack,
  pair: LanguagePair,
  options: TranslationJobOptions,
): Promise<TranslationJobResult> {
  const normalizedSource = normalizeLanguageTag(pair.sourceLanguage);
  const normalizedTarget = normalizeLanguageTag(pair.targetLanguage);
  const matchingCachedPlan =
    options.routePlan &&
    normalizedSource &&
    normalizedTarget &&
    options.routePlan.sourceLanguage === normalizedSource &&
    options.routePlan.targetLanguage === normalizedTarget
      ? options.routePlan
      : undefined;
  const plan =
    matchingCachedPlan ?? (await resolveTranslationRoute(pair, options.scope));
  options.onRouteResolved?.(plan);

  if (plan.kind !== "direct" && plan.kind !== "pivot-en") {
    throw new Error(plan.errorCode ?? plan.state);
  }

  const prepared = await prepareRouteTranslator(plan, {
    signal: options.signal,
    ...(options.scope ? { scope: options.scope } : {}),
    ...(options.allowDownload !== undefined
      ? { allowDownload: options.allowDownload }
      : {}),
    ...(options.onStateChange ? { onStateChange: options.onStateChange } : {}),
  });

  if (!prepared.ok) {
    throw new Error(prepared.cancelled ? "aborted" : prepared.status.state);
  }

  const translator = prepared.translator;
  const inputs =
    source.timing === "timed"
      ? source.cues
      : [{ id: "text", text: source.plainText }];
  const translated = new Map<string, string>();
  const intermediateEnglish = new Map<string, string>();
  const failedIds: string[] = [];
  let completed = 0;

  try {
    for (const cue of inputs) {
      if (options.signal.aborted) break;
      try {
        const output = await translator.translateText(cue.text, options.signal);
        translated.set(cue.id, output.text);
        if (output.intermediateEnglish !== undefined) {
          intermediateEnglish.set(cue.id, output.intermediateEnglish);
        }
      } catch {
        if (options.signal.aborted) break;
        failedIds.push(cue.id);
      }
      completed += 1;
      options.onProgress?.(completed, inputs.length);
    }

    for (const cue of inputs) {
      if (!translated.has(cue.id) && !failedIds.includes(cue.id)) {
        failedIds.push(cue.id);
      }
    }

    const common = {
      ...source,
      id: `${source.id}:translated:${plan.targetLanguage}`,
      origin: "translated" as const,
      sourceTrackId: source.id,
      language: plan.targetLanguage,
      sourceLanguage: plan.sourceLanguage,
      translationRoute: translator.routeKind,
    };

    const track: SubtitleTrack =
      source.timing === "timed"
        ? {
            ...common,
            timing: "timed",
            cues: source.cues.map((cue) => ({
              ...cue,
              text: translated.get(cue.id) ?? "",
            })),
            plainText: source.cues
              .map((cue) => translated.get(cue.id) ?? "")
              .filter(Boolean)
              .join("\n"),
          }
        : {
            ...common,
            timing: "untimed",
            plainText: translated.get("text") ?? "",
          };

    let intermediateEnglishTrack: SubtitleTrack | undefined;
    if (translator.routeKind === "pivot-en") {
      const interCommon = {
        ...source,
        id: `${source.id}:pivot:en`,
        origin: "translated" as const,
        sourceTrackId: source.id,
        language: "en",
        sourceLanguage: plan.sourceLanguage,
        translationRoute: "direct" as const,
      };
      intermediateEnglishTrack =
        source.timing === "timed"
          ? {
              ...interCommon,
              timing: "timed",
              cues: source.cues.map((cue) => ({
                ...cue,
                text: intermediateEnglish.get(cue.id) ?? "",
              })),
              plainText: source.cues
                .map((cue) => intermediateEnglish.get(cue.id) ?? "")
                .filter(Boolean)
                .join("\n"),
            }
          : {
              ...interCommon,
              timing: "untimed",
              plainText: intermediateEnglish.get("text") ?? "",
            };
    }

    return {
      track,
      failedIds,
      cancelled: options.signal.aborted,
      routeKind: translator.routeKind,
      ...(intermediateEnglishTrack ? { intermediateEnglishTrack } : {}),
    };
  } finally {
    translator.destroy();
  }
}
