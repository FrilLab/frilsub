import type { SubtitleTrack } from "../../types/subtitle";
import { normalizeSubtitlePresentationText } from "../subtitles/parser";
import { normalizeLanguageTag } from "./capability";
import type { TranslatorSessionPool } from "./session-pool";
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
  /**
   * Enable context-aware multi-cue batching (up to 4 contiguous short cues per
   * call) with strict 1:1 cue-marker verification and automatic per-cue fallback.
   * Defaults to true for multi-cue timed tracks.
   */
  contextAwareBatching?: boolean;
  /** Optional reusable translator session pool to avoid redundant model initialization. */
  sessionPool?: TranslatorSessionPool;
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

const MAX_CONTEXT_BATCH_CUES = 4;
const MAX_CONTEXT_BATCH_CHARS = 520;

/**
 * Formats a small group of contiguous cues with unambiguous line-scoped markers
 * so local translation models preserve sentence context across adjacent cues
 * while maintaining exact 1:1 cue identity and timestamp alignment.
 */
export function buildContextBatchPrompt(texts: readonly string[]): string {
  return texts
    .map((text, idx) => `[[F${idx}]] ${text.replace(/\r?\n/g, " ")}`)
    .join("\n");
}

/**
 * Parses marked batch output back into exact per-cue strings. Returns `null`
 * if ANY marker is missing, duplicated, reordered, or yields empty output so
 * callers fall back safely to per-cue translation without risking misalignment.
 */
export function parseContextBatchOutput(
  raw: string,
  expectedCount: number,
): string[] | null {
  if (expectedCount <= 0 || !raw.trim()) return null;
  const results = new Array<string>(expectedCount).fill("");
  const seen = new Set<number>();
  const markerRe = /\[\[\s*F(\d+)\s*\]\]/g;
  const matches: Array<{ idx: number; start: number; end: number }> = [];
  let m: RegExpExecArray | null = markerRe.exec(raw);
  while (m !== null) {
    const idx = Number(m[1]);
    if (!Number.isSafeInteger(idx) || idx < 0 || idx >= expectedCount) {
      return null;
    }
    if (seen.has(idx)) return null;
    seen.add(idx);
    matches.push({ idx, start: m.index, end: m.index + m[0].length });
    m = markerRe.exec(raw);
  }
  if (matches.length !== expectedCount) return null;
  for (let i = 0; i < matches.length; i += 1) {
    const current = matches[i];
    if (!current || current.idx !== i) return null;
    const nextStart = matches[i + 1]?.start ?? raw.length;
    const segment = raw.slice(current.end, nextStart).trim();
    if (!segment) return null;
    results[i] = segment;
  }
  return results;
}

function collectContiguousContextBatch(
  inputs: readonly TranslationInputUnit[],
  processed: ReadonlySet<number>,
  startIndex: number,
): number[] {
  const first = inputs[startIndex];
  if (!first || first.text.includes("[[F") || first.text.includes("\n")) {
    return [startIndex];
  }
  const indices = [startIndex];
  let totalChars = first.text.length;
  for (
    let i = startIndex + 1;
    i < inputs.length && indices.length < MAX_CONTEXT_BATCH_CUES;
    i += 1
  ) {
    if (processed.has(i)) break;
    const next = inputs[i];
    if (!next || next.text.includes("[[F") || next.text.includes("\n")) break;
    if (totalChars + next.text.length > MAX_CONTEXT_BATCH_CHARS) break;
    indices.push(i);
    totalChars += next.text.length;
  }
  return indices;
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

  const prepareOpts = {
    signal: options.signal,
    ...(options.scope ? { scope: options.scope } : {}),
    ...(options.allowDownload !== undefined
      ? { allowDownload: options.allowDownload }
      : {}),
    ...(options.onStateChange ? { onStateChange: options.onStateChange } : {}),
  };
  const prepared = options.sessionPool
    ? await options.sessionPool.acquire(plan, prepareOpts)
    : await prepareRouteTranslator(plan, prepareOpts);

  if (!prepared.ok) {
    throw new Error(prepared.cancelled ? "aborted" : prepared.status.state);
  }

  const translator = prepared.translator;
  const inputs: TranslationInputUnit[] =
    source.timing === "timed"
      ? source.cues.map((cue) => ({
          id: cue.id,
          text: normalizeSubtitlePresentationText(cue.text) || cue.text,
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
            text:
              normalizeSubtitlePresentationText(source.plainText) ||
              source.plainText,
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

  const useContextBatching =
    options.contextAwareBatching === true &&
    source.timing === "timed" &&
    inputs.length >= 2;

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

      const groupIndices = useContextBatching
        ? collectContiguousContextBatch(inputs, processedIndices, nextIdx)
        : [nextIdx];
      const groupCues = groupIndices
        .map((idx) => inputs[idx])
        .filter((u): u is TranslationInputUnit => Boolean(u));

      let batchSucceeded = false;
      if (groupCues.length >= 2) {
        for (const idx of groupIndices) processedIndices.add(idx);
        try {
          const prompt = buildContextBatchPrompt(groupCues.map((c) => c.text));
          const output = await translator.translateText(prompt, options.signal);
          const parsedMain = parseContextBatchOutput(
            output.text,
            groupCues.length,
          );
          const parsedPivot =
            output.intermediateEnglish !== undefined
              ? parseContextBatchOutput(
                  output.intermediateEnglish,
                  groupCues.length,
                )
              : null;
          if (parsedMain) {
            batchSucceeded = true;
            for (let k = 0; k < groupCues.length; k += 1) {
              const cue = groupCues[k];
              const rawText = parsedMain[k];
              if (!cue || !rawText) continue;
              const text =
                normalizeSubtitlePresentationText(rawText) || rawText;
              translated.set(cue.id, text);
              if (parsedPivot?.[k]) {
                const pivotRaw = parsedPivot[k] as string;
                intermediateEnglish.set(
                  cue.id,
                  normalizeSubtitlePresentationText(pivotRaw) || pivotRaw,
                );
              }
              translatedDurationMs += cue.durationMs;
              pendingDeltas.push({ id: cue.id, text });
              completed += 1;
            }
            flushBatch(false);
          }
        } catch {
          if (options.signal.aborted) break;
          // Fall through cleanly to per-cue translation below.
        }
      }

      if (!batchSucceeded) {
        for (const idx of groupIndices) {
          if (options.signal.aborted) break;
          processedIndices.add(idx);
          const cue = inputs[idx];
          if (!cue) continue;
          try {
            const output = await translator.translateText(
              cue.text,
              options.signal,
            );
            const cleanText =
              normalizeSubtitlePresentationText(output.text) || output.text;
            translated.set(cue.id, cleanText);
            if (output.intermediateEnglish !== undefined) {
              intermediateEnglish.set(
                cue.id,
                normalizeSubtitlePresentationText(output.intermediateEnglish) ||
                  output.intermediateEnglish,
              );
            }
            translatedDurationMs += cue.durationMs;
            pendingDeltas.push({ id: cue.id, text: cleanText });
          } catch {
            if (options.signal.aborted) break;
            failedIds.push(cue.id);
          }
          completed += 1;
          flushBatch(false);
        }
      }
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
