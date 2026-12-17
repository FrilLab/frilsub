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

export interface TranslationCueDelta {
  readonly id: string;
  readonly text: string;
}

export interface TranslationIncrementalBatch {
  readonly deltas: readonly TranslationCueDelta[];
  readonly completed: number;
  readonly total: number;
  readonly failedCount: number;
  readonly routeKind: "direct" | "pivot-en";
  readonly translatedDurationMs: number;
  readonly totalDurationMs: number;
  readonly hasGaps: boolean;
}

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
  /** Optional playback timestamp (ms) to translate upcoming cues around the playhead first. */
  priorityStartMs?: number;
  /** Optional live getter for playback timestamp (ms) so seeks dynamically reprioritize remaining cues. */
  getPriorityStartMs?: () => number | undefined;
  /** Optional pre-translated cue texts (e.g. partial cache reuse) to skip without re-translating. */
  initialTranslations?: ReadonlyMap<string, string>;
  /** Optional pre-translated intermediate English texts for pivot resume. */
  initialIntermediateEnglish?: ReadonlyMap<string, string>;
  /** Number of cues per incremental IPC batch. Defaults to 6. */
  batchSize?: number;
  /** Minimum interval (ms) between incremental progress/delta emissions. Defaults to 220ms. */
  throttleMs?: number;
  onStateChange?: (status: CapabilityStatus) => void;
  onProgress?: (completed: number, total: number) => void;
  onIncrementalBatch?: (batch: TranslationIncrementalBatch) => void;
  onRouteResolved?: (plan: TranslationRoutePlan) => void;
}

interface TranslationInputUnit {
  readonly id: string;
  readonly text: string;
  readonly startMs: number | null;
  readonly endMs: number | null;
  readonly durationMs: number;
}

function selectNextCueIndex(
  inputs: readonly TranslationInputUnit[],
  processed: ReadonlySet<number>,
  priorityMs: number | undefined,
): number {
  if (
    typeof priorityMs === "number" &&
    Number.isFinite(priorityMs) &&
    priorityMs >= 0
  ) {
    // First look for the earliest unprocessed cue at or overlapping priorityMs.
    for (let i = 0; i < inputs.length; i += 1) {
      if (processed.has(i)) continue;
      const cue = inputs[i];
      if (!cue) continue;
      const end = cue.endMs ?? cue.startMs ?? 0;
      if (end >= priorityMs) return i;
    }
  }
  // Fall back to the earliest remaining unprocessed cue from the start of the timeline.
  for (let i = 0; i < inputs.length; i += 1) {
    if (!processed.has(i)) return i;
  }
  return -1;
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
  const inputs: TranslationInputUnit[] =
    source.timing === "timed"
      ? source.cues.map((cue) => ({
          id: cue.id,
          text: cue.text,
          startMs: cue.startMs,
          endMs: cue.endMs,
          durationMs:
            cue.endMs !== null && cue.endMs > cue.startMs
              ? cue.endMs - cue.startMs
              : 0,
        }))
      : [
          {
            id: "text",
            text: source.plainText,
            startMs: null,
            endMs: null,
            durationMs: 0,
          },
        ];

  const totalDurationMs = inputs.reduce((sum, u) => sum + u.durationMs, 0);
  const translated = new Map<string, string>(options.initialTranslations ?? []);
  const intermediateEnglish = new Map<string, string>(
    options.initialIntermediateEnglish ?? [],
  );
  const processedIndices = new Set<number>();
  const failedIds: string[] = [];
  let completed = 0;
  let translatedDurationMs = 0;

  // Account for any pre-seeded cached cues immediately so work is never duplicated.
  for (let i = 0; i < inputs.length; i += 1) {
    const unit = inputs[i];
    if (unit && translated.has(unit.id)) {
      processedIndices.add(i);
      completed += 1;
      translatedDurationMs += unit.durationMs;
    }
  }

  const batchSize = Math.max(1, options.batchSize ?? 6);
  const throttleMs = Math.max(0, options.throttleMs ?? 220);
  let pendingDeltas: TranslationCueDelta[] = [];
  let lastEmitAt = 0;

  const flushBatch = (force: boolean) => {
    const now = Date.now();
    if (
      !force &&
      pendingDeltas.length < batchSize &&
      now - lastEmitAt < throttleMs
    ) {
      return;
    }
    if (pendingDeltas.length === 0) {
      if (force) options.onProgress?.(completed, inputs.length);
      return;
    }
    const deltasToSend = pendingDeltas;
    pendingDeltas = [];
    lastEmitAt = now;
    options.onProgress?.(completed, inputs.length);
    options.onIncrementalBatch?.({
      deltas: deltasToSend,
      completed,
      total: inputs.length,
      failedCount: failedIds.length,
      routeKind: translator.routeKind,
      translatedDurationMs,
      totalDurationMs,
      hasGaps: completed < inputs.length || failedIds.length > 0,
    });
  };

  try {
    while (processedIndices.size < inputs.length) {
      if (options.signal.aborted) break;
      const livePriority =
        options.getPriorityStartMs?.() ?? options.priorityStartMs;
      const nextIdx = selectNextCueIndex(
        inputs,
        processedIndices,
        livePriority,
      );
      if (nextIdx < 0) break;
      processedIndices.add(nextIdx);
      const cue = inputs[nextIdx];
      if (!cue) continue;

      try {
        const output = await translator.translateText(cue.text, options.signal);
        translated.set(cue.id, output.text);
        if (output.intermediateEnglish !== undefined) {
          intermediateEnglish.set(cue.id, output.intermediateEnglish);
        }
        translatedDurationMs += cue.durationMs;
        pendingDeltas.push({ id: cue.id, text: output.text });
      } catch {
        if (options.signal.aborted) break;
        failedIds.push(cue.id);
      }
      completed += 1;
      flushBatch(false);
    }

    flushBatch(true);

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
