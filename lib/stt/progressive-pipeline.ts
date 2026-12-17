import type { ExtractedAudioSource } from "../../types/audio";
import type {
  LocalSttCapability,
  LocalSttEngine,
  LocalSttLanguageDetectionResult,
  LocalSttSession,
} from "../../types/stt";
import type {
  GeneratedSubtitleMetadata,
  SubtitleTimingProvenance,
  SubtitleTrack,
  TimedSubtitleCue,
} from "../../types/subtitle";
import {
  areSameTranslationLanguage,
  normalizeTranslationLanguageTag,
} from "../ai/languages";
import {
  prepareRouteTranslator,
  type ReusableRouteTranslator,
  resolveTranslationRoute,
  type TranslationRoutePlan,
} from "../ai/translation-route";
import type { CapabilityStatus, ChromeAIGlobalScope } from "../ai/types";
import {
  createPcmWindowedAudioSource,
  DEFAULT_LOOKAHEAD_MS,
  DEFAULT_MAX_PENDING_WINDOWS,
  type DecodedAudioWindow,
  type WindowedAudioSource,
  WindowedPlaybackScheduler,
} from "../audio/windowed-decoder";
import { segmentAudioBuffer } from "../stt-poc/audio";
import type { AudioChunkWindow, ChunkingOptions } from "../stt-poc/types";
import { normalizeLanguageTag } from "../subtitles/parser";
import {
  createDerivedTimedTrack,
  createUntimedSubtitleTrack,
  type DerivedTimedCueInput,
} from "../subtitles/serializer";
import { getDefaultLocalSttEngine } from "./engine";
import {
  isAutoSpeechLanguage,
  normalizeWhisperLanguage,
  WHISPER_AUTO_LANGUAGE,
} from "./languages";
import { trimOverlappingBoundaryDuplicate } from "./pipeline";

export type ProgressiveExecutionStrategy = "auto" | "pipelined" | "sequential";
export type ProgressiveJobMode = "generate-only" | "generate-and-translate";
export type ProgressiveJobPhase =
  | "preparing"
  | "detecting_language"
  | "processing"
  | "finalizing"
  | "completed"
  | "cancelled"
  | "failed";

export type ProgressiveTranslationStage =
  | "idle"
  | "preparing"
  | "download_required"
  | "downloading"
  | "processing"
  | "partially_completed"
  | "completed"
  | "cancelled"
  | "unsupported"
  | "failed"
  | "skipped_same_language";

export interface ProgressiveCueDelta {
  readonly id: string;
  readonly startMs: number | null;
  readonly endMs: number | null;
  readonly text: string;
}

export interface ProgressiveJobSnapshot {
  readonly jobId: string;
  readonly phase: ProgressiveJobPhase;
  readonly mode: ProgressiveJobMode;
  readonly strategyUsed: "pipelined" | "sequential";
  readonly totalDurationMs: number;
  readonly timelineOffsetMs: number;
  readonly generatedThroughMs: number;
  readonly translatedThroughMs: number;
  /** Genuine sum of completed audio range durations (ms), unaffected by seeking near the end. */
  readonly completedAudioDurationMs: number;
  /** Genuine sum of completed translated cue durations (ms). */
  readonly completedTranslatedDurationMs: number;
  readonly completedChunks: number;
  readonly totalChunks: number;
  readonly spokenChunks: number;
  readonly skippedSilenceChunks: number;
  readonly failedSttChunkIndices: readonly number[];
  readonly completedOriginalCues: number;
  readonly completedTranslatedCues: number;
  readonly failedTranslationCueIds: readonly string[];
  readonly timingProvenance: Exclude<SubtitleTimingProvenance, "source">;
  readonly outputLanguage?: string;
  readonly languageDetection?: LocalSttLanguageDetectionResult;
  readonly routeKind?: "direct" | "pivot-en";
  readonly translationStage: ProgressiveTranslationStage;
  readonly pendingTranslationPlan?: TranslationRoutePlan;
  readonly translationErrorCode?: string;
  /** Newly finalized original cues since the previous snapshot (for bounded incremental IPC). */
  readonly newlyFinalizedOriginalCues?: readonly ProgressiveCueDelta[];
  /** Newly translated cues since the previous snapshot (for bounded incremental IPC). */
  readonly newlyTranslatedCues?: readonly ProgressiveCueDelta[];
  readonly originalTrack: SubtitleTrack | null;
  readonly translatedTrack: SubtitleTrack | null;
  readonly intermediateEnglishTrack?: SubtitleTrack | null;
  readonly timeToFirstOriginalMs: number | null;
  readonly timeToFirstTranslatedMs: number | null;
  readonly isPartial: boolean;
}

export interface ProgressiveSubtitleJobOptions {
  readonly jobId?: string;
  readonly mode: ProgressiveJobMode;
  /** `"auto"` (default) or explicit Whisper language code. */
  readonly sourceLanguage?: string;
  /** Required when `mode === "generate-and-translate"`. */
  readonly targetLanguage?: string;
  /** Resolves the effective target after STT identifies an automatic source language. */
  readonly resolveTargetLanguage?: (
    sourceLanguage: string,
  ) => string | Promise<string>;
  readonly engine?: LocalSttEngine;
  readonly chunking?: ChunkingOptions;
  readonly skipSilenceChunks?: boolean;
  readonly executionStrategy?: ProgressiveExecutionStrategy;
  /** Bounded queue limit for backpressure between STT and translation. Defaults to 2. */
  readonly maxQueuedBatches?: number;
  /** Optional explicit download consent guard for translation legs. Defaults to true. */
  readonly allowTranslationDownload?: boolean;
  /** Optional playback timestamp (ms) to prioritize upcoming chunks before earlier audio. */
  readonly priorityStartMs?: number;
  /** Optional live playhead getter (ms) so seeks dynamically reprioritize unprocessed windows. */
  readonly getPriorityStartMs?: () => number | undefined;
  /** Lookahead window (ms) ahead of current playhead. Defaults to 90s. */
  readonly lookaheadMs?: number;
  /** Optional format-aware windowed source (e.g. RIFF/WAVE windowed decoder) to avoid full-PCM allocation. */
  readonly windowedSource?: WindowedAudioSource;
  /** Optional pre-completed chunks/cues (e.g. from session cache or partial retry). */
  readonly initialCues?: readonly TimedSubtitleCue[];
  readonly skipChunkIndices?: ReadonlySet<number>;
  readonly initialTranslations?: ReadonlyMap<string, string>;
  readonly initialIntermediateEnglish?: ReadonlyMap<string, string>;
  readonly scope?: ChromeAIGlobalScope;
  readonly signal?: AbortSignal;
  readonly onSttStateChange?: (capability: LocalSttCapability) => void;
  readonly onTranslationStateChange?: (status: CapabilityStatus) => void;
  readonly onRouteResolved?: (plan: TranslationRoutePlan) => void;
  readonly onLanguageDetected?: (
    detection: LocalSttLanguageDetectionResult,
  ) => void;
  readonly onSnapshot?: (snapshot: ProgressiveJobSnapshot) => void;
  readonly now?: () => number;
  readonly deviceMemoryGb?: number;
}

export type ProgressiveSubtitleJobResult =
  | {
      readonly ok: true;
      readonly snapshot: ProgressiveJobSnapshot;
      readonly track: SubtitleTrack;
      readonly translatedTrack: SubtitleTrack | null;
      readonly intermediateEnglishTrack?: SubtitleTrack | null;
      readonly routeKind?: "direct" | "pivot-en";
      readonly translationStage: ProgressiveTranslationStage;
      readonly pendingTranslationPlan?: TranslationRoutePlan;
      readonly translationErrorCode?: string;
      readonly timingProvenance: Exclude<SubtitleTimingProvenance, "source">;
      readonly languageMode: "auto" | "manual";
      readonly requestedLanguage: string;
      readonly outputLanguage: string;
      readonly languageDetection?: LocalSttLanguageDetectionResult;
      readonly completedChunkIndices: readonly number[];
      readonly failedSttChunkIndices: readonly number[];
      readonly failedTranslationCueIds: readonly string[];
      readonly cancelled: boolean;
      readonly isPartial: boolean;
      readonly elapsedMs: number;
    }
  | {
      readonly ok: false;
      readonly status:
        | "unavailable"
        | "cancelled"
        | "failed"
        | "empty"
        | "language_required";
      readonly capability?: LocalSttCapability;
      readonly languageDetection?: LocalSttLanguageDetectionResult;
      readonly errorCode: string;
      readonly message: string;
      readonly elapsedMs: number;
    };

interface NormalizedSegment {
  readonly chunkIndex: number;
  readonly chunkStartMs: number;
  readonly chunkEndMs: number;
  readonly startMs: number | null;
  readonly endMs: number | null;
  readonly text: string;
  readonly timingProvenance: Exclude<SubtitleTimingProvenance, "source">;
}

interface FinalizedUnit {
  readonly id: string;
  readonly startMs: number | null;
  readonly endMs: number | null;
  readonly text: string;
  readonly timingProvenance: Exclude<SubtitleTimingProvenance, "source">;
  readonly chunkIndex: number;
}

/**
 * Generates a deterministic source-time-based cue identifier so finalized cues
 * maintain stable identity across incremental updates, partial retries, edits,
 * progressive overlays, and session cache reuse.
 */
export function createStableCueId(
  startMs: number | null,
  endMs: number | null,
  duplicateOrdinal = 0,
): string {
  const base =
    startMs !== null
      ? `cue-${startMs}-${endMs ?? "na"}`
      : `cue-untimed-${duplicateOrdinal}`;
  return startMs !== null && duplicateOrdinal > 0
    ? `${base}-${duplicateOrdinal}`
    : base;
}

export function selectProgressiveStrategy(params: {
  readonly requested: ProgressiveExecutionStrategy;
  readonly engineId: string;
  readonly deviceMemoryGb?: number | undefined;
}): "pipelined" | "sequential" {
  if (params.requested === "sequential") return "sequential";
  if (params.requested === "pipelined") return "pipelined";
  const isWasmCpu = params.engineId.endsWith(":wasm");
  if (isWasmCpu) return "sequential";
  const navMem =
    params.deviceMemoryGb ??
    (typeof navigator !== "undefined"
      ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory
      : undefined);
  if (typeof navMem === "number" && Number.isFinite(navMem) && navMem <= 4) {
    return "sequential";
  }
  return "pipelined";
}

function isUnderHeapPressure(): boolean {
  const perf = globalThis.performance as Performance & {
    memory?: { usedJSHeapSize?: number; jsHeapSizeLimit?: number };
  };
  const used = perf?.memory?.usedJSHeapSize;
  const limit = perf?.memory?.jsHeapSizeLimit;
  if (
    typeof used === "number" &&
    typeof limit === "number" &&
    limit > 0 &&
    used / limit >= 0.8
  ) {
    return true;
  }
  return false;
}

function zeroChunkBuffers(chunks: readonly AudioChunkWindow[]): void {
  for (const chunk of chunks) {
    try {
      chunk.samples.fill(0);
    } catch {
      // Ignore already detached buffers.
    }
  }
}

async function safeDestroyStt(session: LocalSttSession | null): Promise<void> {
  if (!session) return;
  try {
    await session.destroy();
  } catch {
    // Ignore secondary cleanup errors.
  }
}

function buildProbeSamples(
  spokenChunks: readonly AudioChunkWindow[],
  sampleRate: number,
  maxSeconds = 30,
): Float32Array {
  const maxSamples = Math.max(1, Math.round(sampleRate * maxSeconds));
  let total = 0;
  for (const chunk of spokenChunks) {
    total += chunk.samples.length;
    if (total >= maxSamples) break;
  }
  const length = Math.min(total, maxSamples);
  const probe = new Float32Array(length);
  let offset = 0;
  for (const chunk of spokenChunks) {
    if (offset >= length) break;
    const take = Math.min(chunk.samples.length, length - offset);
    probe.set(chunk.samples.subarray(0, take), offset);
    offset += take;
  }
  return probe;
}

/**
 * Unified progressive subtitle generation and translation pipeline (#109).
 *
 * Processes authorized extracted audio chunks offline, reconciles overlapping
 * chunk boundaries before publishing finalized cues with deterministic
 * source-time IDs, and translates finalized batches incrementally using a
 * bounded queue with backpressure or safe sequential fallback.
 */
export async function runProgressiveSubtitleJob(
  audio: ExtractedAudioSource,
  options: ProgressiveSubtitleJobOptions,
): Promise<ProgressiveSubtitleJobResult> {
  const now = options.now ?? (() => performance.now());
  const startTime = now();
  const jobId = options.jobId ?? `prog:${audio.id}:${Date.now()}`;
  const maxQueuedBatches = Math.max(1, options.maxQueuedBatches ?? 2);

  if (options.signal?.aborted) {
    return {
      ok: false,
      status: "cancelled",
      errorCode: "stt_cancelled",
      message: "Progressive subtitle job was cancelled before starting.",
      elapsedMs: Math.max(0, now() - startTime),
    };
  }

  const windowedSource = options.windowedSource;

  if (
    !windowedSource &&
    (audio.samples.length === 0 || audio.sampleRate <= 0)
  ) {
    return {
      ok: false,
      status: "empty",
      errorCode: "audio_empty",
      message: "Extracted audio contains no samples to transcribe.",
      elapsedMs: Math.max(0, now() - startTime),
    };
  }
  if (windowedSource && windowedSource.windows.length === 0) {
    return {
      ok: false,
      status: "empty",
      errorCode: "audio_empty",
      message: "Extracted audio contains no samples to transcribe.",
      elapsedMs: Math.max(0, now() - startTime),
    };
  }

  const autoMode = isAutoSpeechLanguage(options.sourceLanguage);
  const manualLanguage = autoMode
    ? null
    : (normalizeWhisperLanguage(options.sourceLanguage ?? "") ??
      normalizeLanguageTag(options.sourceLanguage ?? ""));
  if (!autoMode && !manualLanguage) {
    return {
      ok: false,
      status: "unavailable",
      errorCode: "unsupported_language",
      message: `Unsupported speech language: ${options.sourceLanguage ?? ""}`,
      elapsedMs: Math.max(0, now() - startTime),
    };
  }

  const requestedLanguage = autoMode
    ? WHISPER_AUTO_LANGUAGE
    : (manualLanguage as string);
  const languageMode: "auto" | "manual" = autoMode ? "auto" : "manual";
  const engine = options.engine ?? getDefaultLocalSttEngine();
  const skipSilence = options.skipSilenceChunks ?? true;
  const skipChunkIndices = options.skipChunkIndices ?? new Set<number>();

  const chunks: AudioChunkWindow[] = windowedSource
    ? []
    : segmentAudioBuffer(audio.samples, audio.sampleRate, options.chunking);
  const nonSilentChunks = windowedSource
    ? []
    : skipSilence
      ? chunks.filter((chunk) => !chunk.isSilence)
      : chunks;
  const totalUnitCount = windowedSource
    ? windowedSource.windows.length
    : chunks.length;

  if (
    !windowedSource &&
    nonSilentChunks.length === 0 &&
    (!options.initialCues || options.initialCues.length === 0)
  ) {
    zeroChunkBuffers(chunks);
    return {
      ok: false,
      status: "empty",
      errorCode: "stt_no_speech",
      message: "No spoken audio was found to transcribe.",
      elapsedMs: Math.max(0, now() - startTime),
    };
  }

  const prepared = await engine.prepare({
    language: requestedLanguage,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.onSttStateChange
      ? { onStateChange: options.onSttStateChange }
      : {}),
  });

  if (!prepared.ok) {
    zeroChunkBuffers(chunks);
    if (prepared.cancelled || options.signal?.aborted) {
      return {
        ok: false,
        status: "cancelled",
        capability: prepared.capability,
        errorCode: "stt_cancelled",
        message: "Local STT preparation was cancelled.",
        elapsedMs: Math.max(0, now() - startTime),
      };
    }
    return {
      ok: false,
      status: "unavailable",
      capability: prepared.capability,
      errorCode: prepared.capability.reasonCode ?? "stt_unavailable",
      message:
        prepared.capability.detail ??
        "No viable local batch STT engine is available.",
      elapsedMs: Math.max(0, now() - startTime),
    };
  }

  const session = prepared.session;
  let strategyUsed = selectProgressiveStrategy({
    requested: options.executionStrategy ?? "auto",
    engineId: session.engineId,
    deviceMemoryGb: options.deviceMemoryGb,
  });

  let outputLanguage = manualLanguage ?? "";
  let languageDetection: LocalSttLanguageDetectionResult | undefined;
  let routeTranslator: ReusableRouteTranslator | null = null;
  let routeKind: "direct" | "pivot-en" | undefined;
  let translationEnabled = options.mode === "generate-and-translate";
  let translationStage: ProgressiveTranslationStage = translationEnabled
    ? "preparing"
    : "idle";
  let pendingTranslationPlan: TranslationRoutePlan | undefined;
  let translationErrorCode: string | undefined;
  let normalizedTarget = options.targetLanguage
    ? (normalizeTranslationLanguageTag(options.targetLanguage) ??
      options.targetLanguage)
    : undefined;

  // Incremental delta buffers drained on each emitted snapshot.
  let pendingOriginalDeltas: ProgressiveCueDelta[] = [];
  let pendingTranslatedDeltas: ProgressiveCueDelta[] = [];

  // Genuine completed audio & translated duration tracking (independent of seek jumps).
  const completedChunkIndexSet = new Set<number>();
  let completedAudioDurationMs = 0;
  let completedTranslatedDurationMs = 0;

  // State accumulated across finalized units
  const finalizedUnits: FinalizedUnit[] = [];
  const usedIdCounts = new Map<string, number>();
  const translatedById = new Map<string, string>(
    options.initialTranslations ?? [],
  );
  const intermediateEnglishById = new Map<string, string>(
    options.initialIntermediateEnglish ?? [],
  );
  const failedTranslationCueIds: string[] = [];
  const failedSttChunkIndices: number[] = [];
  const completedChunkIndices: number[] = [];

  // Seed pre-completed cues if resuming a partial job or reusing cached ranges.
  if (options.initialCues) {
    for (const cue of options.initialCues) {
      finalizedUnits.push({
        id: cue.id,
        startMs: cue.startMs,
        endMs: cue.endMs,
        text: cue.text,
        timingProvenance: "accurate",
        chunkIndex: -1,
      });
      usedIdCounts.set(cue.id, 1);
    }
  }

  let completedChunks = 0;
  let spokenChunks = 0;
  let skippedSilenceChunks = 0;
  let generatedThroughMs = finalizedUnits.reduce(
    (max, u) => Math.max(max, u.endMs ?? u.startMs ?? 0),
    0,
  );
  let translatedThroughMs = finalizedUnits.reduce(
    (max, u) =>
      translatedById.has(u.id) ? Math.max(max, u.endMs ?? u.startMs ?? 0) : max,
    0,
  );
  let timeToFirstOriginalMs: number | null =
    finalizedUnits.length > 0 ? 0 : null;
  let timeToFirstTranslatedMs: number | null =
    translatedById.size > 0 ? 0 : null;
  let cancelled = false;

  const trackId = `generated:${audio.id}:${Date.now()}`;

  const computeTimingProvenance = (): Exclude<
    SubtitleTimingProvenance,
    "source"
  > => {
    if (finalizedUnits.length === 0) return session.timingProvenance;
    if (
      finalizedUnits.some(
        (u) =>
          u.timingProvenance === "unavailable" ||
          u.startMs === null ||
          u.endMs === null,
      )
    ) {
      return "unavailable";
    }
    return finalizedUnits.every((u) => u.timingProvenance === "accurate")
      ? "accurate"
      : "approximate";
  };

  const buildTracks = (): {
    originalTrack: SubtitleTrack | null;
    translatedTrack: SubtitleTrack | null;
    intermediateEnglishTrack: SubtitleTrack | null;
    provenance: Exclude<SubtitleTimingProvenance, "source">;
  } => {
    const provenance = computeTimingProvenance();
    if (finalizedUnits.length === 0) {
      return {
        originalTrack: null,
        translatedTrack: null,
        intermediateEnglishTrack: null,
        provenance,
      };
    }

    const meta: GeneratedSubtitleMetadata = {
      engineId: session.engineId,
      sourceAudioId: audio.id,
      sourceAudioName: audio.name,
      sourceType: audio.sourceType,
      timingProvenance: provenance,
      timingBasis:
        audio.sourceType === "local-file" ? "local-file-time" : "media-time",
      timelineOffsetMs: audio.timelineOffsetMs,
      partialFailureCount: failedSttChunkIndices.length,
      generatedAt: Date.now(),
      languageMode,
      requestedLanguage,
      outputLanguage,
      ...(languageDetection?.language
        ? { detectedLanguage: languageDetection.language }
        : {}),
      ...(languageDetection?.probability !== null &&
      languageDetection?.probability !== undefined
        ? { detectedLanguageProbability: languageDetection.probability }
        : {}),
      ...(languageDetection?.mixedOrUncertain
        ? { languageUncertain: true }
        : {}),
    };

    const orderedUnits =
      provenance === "unavailable"
        ? finalizedUnits
        : [...finalizedUnits].sort(
            (a, b) =>
              (a.startMs ?? 0) - (b.startMs ?? 0) ||
              (a.endMs ?? 0) - (b.endMs ?? 0),
          );

    let originalTrack: SubtitleTrack;
    if (provenance === "unavailable") {
      originalTrack = createUntimedSubtitleTrack({
        id: trackId,
        origin: "generated",
        format: "unknown",
        language: outputLanguage,
        text: orderedUnits.map((u) => u.text).join("\n"),
        generated: meta,
      });
    } else {
      const cues: DerivedTimedCueInput[] = orderedUnits.map((u, idx) => ({
        id: u.id,
        sourceIndex: idx,
        startMs: u.startMs ?? 0,
        endMs: u.endMs ?? 0,
        text: u.text,
      }));
      const built = createDerivedTimedTrack({
        id: trackId,
        origin: "generated",
        format: "vtt",
        language: outputLanguage,
        generated: meta,
        cues,
      });
      if (built.ok) {
        originalTrack = built.track;
      } else {
        originalTrack = createUntimedSubtitleTrack({
          id: trackId,
          origin: "generated",
          format: "unknown",
          language: outputLanguage,
          text: orderedUnits.map((u) => u.text).join("\n"),
          generated: { ...meta, timingProvenance: "unavailable" },
        });
      }
    }

    if (!translationEnabled || !normalizedTarget || !routeKind) {
      return {
        originalTrack,
        translatedTrack: null,
        intermediateEnglishTrack: null,
        provenance:
          originalTrack.timing === "untimed" ? "unavailable" : provenance,
      };
    }

    const translatedCommon = {
      ...originalTrack,
      id: `${originalTrack.id}:translated:${normalizedTarget}`,
      origin: "translated" as const,
      sourceTrackId: originalTrack.id,
      language: normalizedTarget,
      sourceLanguage: outputLanguage,
      translationRoute: routeKind,
    };

    const translatedTrack: SubtitleTrack =
      originalTrack.timing === "timed"
        ? {
            ...translatedCommon,
            timing: "timed",
            cues: originalTrack.cues.map((cue) => ({
              ...cue,
              text: translatedById.get(cue.id) ?? "",
            })),
            plainText: originalTrack.cues
              .map((cue) => translatedById.get(cue.id) ?? "")
              .filter(Boolean)
              .join("\n"),
          }
        : {
            ...translatedCommon,
            timing: "untimed",
            plainText: finalizedUnits
              .map((u) => translatedById.get(u.id) ?? "")
              .filter(Boolean)
              .join("\n"),
          };

    let intermediateEnglishTrack: SubtitleTrack | null = null;
    if (routeKind === "pivot-en") {
      const interCommon = {
        ...originalTrack,
        id: `${originalTrack.id}:pivot:en`,
        origin: "translated" as const,
        sourceTrackId: originalTrack.id,
        language: "en",
        sourceLanguage: outputLanguage,
        translationRoute: "direct" as const,
      };
      intermediateEnglishTrack =
        originalTrack.timing === "timed"
          ? {
              ...interCommon,
              timing: "timed",
              cues: originalTrack.cues.map((cue) => ({
                ...cue,
                text: intermediateEnglishById.get(cue.id) ?? "",
              })),
              plainText: originalTrack.cues
                .map((cue) => intermediateEnglishById.get(cue.id) ?? "")
                .filter(Boolean)
                .join("\n"),
            }
          : {
              ...interCommon,
              timing: "untimed",
              plainText: finalizedUnits
                .map((u) => intermediateEnglishById.get(u.id) ?? "")
                .filter(Boolean)
                .join("\n"),
            };
    }

    return {
      originalTrack,
      translatedTrack,
      intermediateEnglishTrack,
      provenance:
        originalTrack.timing === "untimed" ? "unavailable" : provenance,
    };
  };

  const makeSnapshot = (phase: ProgressiveJobPhase): ProgressiveJobSnapshot => {
    const built = buildTracks();
    const isPartial =
      cancelled ||
      failedSttChunkIndices.length > 0 ||
      failedTranslationCueIds.length > 0 ||
      completedChunks < totalUnitCount ||
      (translationEnabled &&
        Boolean(routeKind) &&
        translatedById.size < finalizedUnits.length);

    const origDeltas = pendingOriginalDeltas;
    const trDeltas = pendingTranslatedDeltas;
    pendingOriginalDeltas = [];
    pendingTranslatedDeltas = [];

    return {
      jobId,
      phase,
      mode: options.mode,
      strategyUsed,
      totalDurationMs: windowedSource
        ? windowedSource.meta.durationMs
        : audio.durationMs,
      timelineOffsetMs: windowedSource
        ? windowedSource.meta.timelineOffsetMs
        : audio.timelineOffsetMs,
      generatedThroughMs,
      translatedThroughMs,
      completedAudioDurationMs: Math.min(
        windowedSource ? windowedSource.meta.durationMs : audio.durationMs,
        completedAudioDurationMs,
      ),
      completedTranslatedDurationMs: Math.min(
        windowedSource ? windowedSource.meta.durationMs : audio.durationMs,
        completedTranslatedDurationMs,
      ),
      completedChunks,
      totalChunks: totalUnitCount,
      spokenChunks,
      skippedSilenceChunks,
      failedSttChunkIndices: [...failedSttChunkIndices],
      completedOriginalCues: finalizedUnits.length,
      completedTranslatedCues: translatedById.size,
      failedTranslationCueIds: [...failedTranslationCueIds],
      timingProvenance: built.provenance,
      ...(outputLanguage ? { outputLanguage } : {}),
      ...(languageDetection ? { languageDetection } : {}),
      ...(routeKind ? { routeKind } : {}),
      translationStage,
      ...(pendingTranslationPlan ? { pendingTranslationPlan } : {}),
      ...(translationErrorCode ? { translationErrorCode } : {}),
      ...(origDeltas.length > 0
        ? { newlyFinalizedOriginalCues: origDeltas }
        : {}),
      ...(trDeltas.length > 0 ? { newlyTranslatedCues: trDeltas } : {}),
      originalTrack: built.originalTrack,
      translatedTrack: built.translatedTrack,
      ...(built.intermediateEnglishTrack
        ? { intermediateEnglishTrack: built.intermediateEnglishTrack }
        : {}),
      timeToFirstOriginalMs,
      timeToFirstTranslatedMs,
      isPartial,
    };
  };

  const emitSnapshot = (phase: ProgressiveJobPhase) => {
    options.onSnapshot?.(makeSnapshot(phase));
  };

  // Bounded producer-consumer translation queue
  const translationQueue: FinalizedUnit[][] = [];
  let sttDone = false;
  let wakeConsumer: (() => void) | null = null;
  let wakeProducer: (() => void) | null = null;

  const notifyConsumer = () => {
    const fn = wakeConsumer;
    wakeConsumer = null;
    fn?.();
  };
  const notifyProducer = () => {
    const fn = wakeProducer;
    wakeProducer = null;
    fn?.();
  };

  const translateUnitBatch = async (batch: readonly FinalizedUnit[]) => {
    if (!routeTranslator || batch.length === 0) return;
    const signal = options.signal ?? new AbortController().signal;
    for (const unit of batch) {
      if (signal.aborted) {
        cancelled = true;
        return;
      }
      if (translatedById.has(unit.id)) continue;
      try {
        const res = await routeTranslator.translateText(unit.text, signal);
        translatedById.set(unit.id, res.text);
        pendingTranslatedDeltas.push({
          id: unit.id,
          startMs: unit.startMs,
          endMs: unit.endMs,
          text: res.text,
        });
        if (
          unit.startMs !== null &&
          unit.endMs !== null &&
          unit.endMs > unit.startMs
        ) {
          completedTranslatedDurationMs += unit.endMs - unit.startMs;
        }
        if (res.intermediateEnglish !== undefined) {
          intermediateEnglishById.set(unit.id, res.intermediateEnglish);
        }
        if (timeToFirstTranslatedMs === null && res.text.trim()) {
          timeToFirstTranslatedMs = Math.max(0, now() - startTime);
        }
        translatedThroughMs = Math.max(
          translatedThroughMs,
          unit.endMs ?? unit.startMs ?? translatedThroughMs,
        );
      } catch (error) {
        const isAbort =
          signal.aborted ||
          (error instanceof DOMException && error.name === "AbortError");
        if (isAbort) {
          cancelled = true;
          return;
        }
        if (!failedTranslationCueIds.includes(unit.id)) {
          failedTranslationCueIds.push(unit.id);
        }
        // Safe sequential fallback on repeated/pressure errors.
        if (strategyUsed === "pipelined" && isUnderHeapPressure()) {
          strategyUsed = "sequential";
        }
      }
    }
    emitSnapshot("processing");
  };

  let consumerPromise: Promise<void> | null = null;
  const startTranslationConsumer = () => {
    if (!routeTranslator || consumerPromise) return;
    consumerPromise = (async () => {
      while (true) {
        if (options.signal?.aborted) {
          cancelled = true;
          break;
        }
        const nextBatch = translationQueue.shift();
        if (nextBatch) {
          notifyProducer();
          await translateUnitBatch(nextBatch);
          continue;
        }
        if (sttDone) break;
        await new Promise<void>((resolve) => {
          wakeConsumer = resolve;
        });
      }
    })();
  };

  const enqueueForTranslation = async (batch: readonly FinalizedUnit[]) => {
    if (!translationEnabled || !routeTranslator || batch.length === 0) return;
    if (isUnderHeapPressure() && strategyUsed === "pipelined") {
      strategyUsed = "sequential";
    }
    if (strategyUsed === "sequential") {
      // Drain any previously queued batches first, then translate inline.
      while (translationQueue.length > 0 && !options.signal?.aborted) {
        const pending = translationQueue.shift();
        if (pending) await translateUnitBatch(pending);
      }
      await translateUnitBatch(batch);
      return;
    }

    startTranslationConsumer();
    while (
      translationQueue.length >= maxQueuedBatches &&
      !options.signal?.aborted
    ) {
      await new Promise<void>((resolve) => {
        wakeProducer = resolve;
      });
    }
    if (options.signal?.aborted) {
      cancelled = true;
      return;
    }
    translationQueue.push([...batch]);
    notifyConsumer();
  };

  // Overlap boundary state: holds segments near the end of chunk i until chunk i+1
  // resolves overlap deduplication.
  let heldBoundary: NormalizedSegment[] = [];
  let lastFinalizedSegment: NormalizedSegment | null = null;

  const commitSegments = async (segments: readonly NormalizedSegment[]) => {
    const newlyFinalized: FinalizedUnit[] = [];
    for (const seg of segments) {
      const overlapped =
        lastFinalizedSegment !== null &&
        seg.chunkIndex !== lastFinalizedSegment.chunkIndex &&
        seg.chunkStartMs < lastFinalizedSegment.chunkEndMs;
      const dedupedText = lastFinalizedSegment
        ? trimOverlappingBoundaryDuplicate(
            lastFinalizedSegment.text,
            seg.text,
            overlapped,
          )
        : seg.text;
      if (!dedupedText) continue;

      const baseId = createStableCueId(seg.startMs, seg.endMs, 0);
      const count = usedIdCounts.get(baseId) ?? 0;
      usedIdCounts.set(baseId, count + 1);
      const id = createStableCueId(seg.startMs, seg.endMs, count);

      const unit: FinalizedUnit = {
        id,
        startMs: seg.startMs,
        endMs: seg.endMs,
        text: dedupedText,
        timingProvenance: seg.timingProvenance,
        chunkIndex: seg.chunkIndex,
      };
      finalizedUnits.push(unit);
      newlyFinalized.push(unit);
      pendingOriginalDeltas.push({
        id: unit.id,
        startMs: unit.startMs,
        endMs: unit.endMs,
        text: unit.text,
      });
      lastFinalizedSegment = { ...seg, text: dedupedText };

      if (timeToFirstOriginalMs === null) {
        timeToFirstOriginalMs = Math.max(0, now() - startTime);
      }
      if (unit.endMs !== null) {
        generatedThroughMs = Math.max(generatedThroughMs, unit.endMs);
      } else if (unit.startMs !== null) {
        generatedThroughMs = Math.max(generatedThroughMs, unit.startMs);
      }
    }

    if (newlyFinalized.length > 0) {
      emitSnapshot("processing");
      await enqueueForTranslation(newlyFinalized);
    }
  };

  const onAbort = () => {
    cancelled = true;
    notifyConsumer();
    notifyProducer();
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    emitSnapshot("preparing");

    if (autoMode) {
      emitSnapshot("detecting_language");
      if (typeof session.detectLanguage !== "function") {
        const unsupported: LocalSttLanguageDetectionResult = {
          status: "unsupported",
          language: null,
          probability: null,
          candidates: [],
          mixedOrUncertain: true,
          reason: "session_detect_language_unavailable",
        };
        options.onLanguageDetected?.(unsupported);
        return {
          ok: false,
          status: "language_required",
          languageDetection: unsupported,
          errorCode: "stt_language_required",
          message:
            "Automatic speech language detection is unavailable; please select a source language manually.",
          elapsedMs: Math.max(0, now() - startTime),
        };
      }

      const probe = windowedSource
        ? await windowedSource.readProbeSamples(30)
        : buildProbeSamples(nonSilentChunks, audio.sampleRate);
      const probeSampleRate = windowedSource
        ? windowedSource.meta.sampleRate
        : audio.sampleRate;
      try {
        if (probe.length === 0) {
          return {
            ok: false,
            status: "empty",
            errorCode: "stt_no_speech",
            message: "No spoken audio was found to transcribe.",
            elapsedMs: Math.max(0, now() - startTime),
          };
        }
        languageDetection = await session.detectLanguage(
          { samples: probe, sampleRate: probeSampleRate },
          options.signal ? { signal: options.signal } : undefined,
        );
      } catch (error) {
        const isAbort =
          options.signal?.aborted ||
          (error instanceof DOMException && error.name === "AbortError");
        if (isAbort) {
          return {
            ok: false,
            status: "cancelled",
            errorCode: "stt_cancelled",
            message: "Speech language detection was cancelled.",
            elapsedMs: Math.max(0, now() - startTime),
          };
        }
        return {
          ok: false,
          status: "language_required",
          errorCode: "stt_language_required",
          message:
            "Automatic speech language detection failed; please select a source language manually.",
          elapsedMs: Math.max(0, now() - startTime),
        };
      } finally {
        probe.fill(0);
      }

      options.onLanguageDetected?.(languageDetection);
      if (!languageDetection.language) {
        return {
          ok: false,
          status: "language_required",
          languageDetection,
          errorCode: "stt_language_required",
          message:
            "Speech language could not be detected automatically; please select a source language manually.",
          elapsedMs: Math.max(0, now() - startTime),
        };
      }
      outputLanguage = languageDetection.language;
    }

    if (translationEnabled && outputLanguage && options.resolveTargetLanguage) {
      const resolvedTarget =
        await options.resolveTargetLanguage(outputLanguage);
      if (options.signal?.aborted) {
        return {
          ok: false,
          status: "cancelled",
          errorCode: "stt_cancelled",
          message: "Progressive subtitle job was cancelled.",
          elapsedMs: Math.max(0, now() - startTime),
        };
      }
      normalizedTarget =
        normalizeTranslationLanguageTag(resolvedTarget) ?? resolvedTarget;
    }

    // Prepare single reusable Chrome Translator session(s) once source language is known.
    // Explicitly preserve translation readiness / download-required / unsupported states
    // instead of silently discarding translation while STT runs.
    if (translationEnabled && normalizedTarget) {
      if (areSameTranslationLanguage(outputLanguage, normalizedTarget)) {
        translationEnabled = false;
        translationStage = "skipped_same_language";
      } else {
        const plan = await resolveTranslationRoute(
          { sourceLanguage: outputLanguage, targetLanguage: normalizedTarget },
          options.scope,
        );
        options.onRouteResolved?.(plan);
        if (plan.kind === "direct" || plan.kind === "pivot-en") {
          if (
            plan.requiresDownload &&
            options.allowTranslationDownload === false
          ) {
            // Surface explicit consent requirement while continuing to generate original cues.
            translationEnabled = false;
            translationStage = "download_required";
            pendingTranslationPlan = plan;
          } else {
            if (plan.requiresDownload) {
              translationStage = "downloading";
            }
            const prepTr = await prepareRouteTranslator(plan, {
              ...(options.signal ? { signal: options.signal } : {}),
              ...(options.scope ? { scope: options.scope } : {}),
              ...(options.allowTranslationDownload !== undefined
                ? { allowDownload: options.allowTranslationDownload }
                : {}),
              onStateChange: (st) => {
                if (st.state === "downloading") {
                  translationStage = "downloading";
                }
                options.onTranslationStateChange?.(st);
              },
            });
            if (prepTr.ok) {
              routeTranslator = prepTr.translator;
              routeKind = prepTr.translator.routeKind;
              translationStage = "processing";
              // Translate any pre-seeded initial cues that lack cached translation.
              const untranslatedInitial = finalizedUnits.filter(
                (u) => !translatedById.has(u.id),
              );
              if (untranslatedInitial.length > 0) {
                await enqueueForTranslation(untranslatedInitial);
              }
            } else if (prepTr.cancelled || options.signal?.aborted) {
              cancelled = true;
              translationStage = "cancelled";
            } else if (prepTr.status.state === "downloadable") {
              translationEnabled = false;
              translationStage = "download_required";
              pendingTranslationPlan = plan;
            } else {
              translationEnabled = false;
              translationStage =
                prepTr.status.state === "unsupported"
                  ? "unsupported"
                  : "failed";
              translationErrorCode =
                prepTr.status.errorCode ?? prepTr.status.state;
            }
          }
        } else {
          translationEnabled = false;
          translationStage =
            plan.state === "unsupported" ? "unsupported" : "failed";
          translationErrorCode = plan.errorCode ?? plan.state;
        }
      }
    }

    emitSnapshot("processing");

    const baseTimelineOffsetMs = windowedSource
      ? windowedSource.meta.timelineOffsetMs
      : audio.timelineOffsetMs;

    // Build unified window descriptors for playback-priority & seek-aware scheduling.
    const descriptors = windowedSource
      ? windowedSource.windows
      : chunks.map((c, idx) => {
          const prev = idx > 0 ? chunks[idx - 1] : undefined;
          const overlapLead =
            prev && c.sourceStartMs < prev.sourceEndMs
              ? prev.sourceEndMs - c.sourceStartMs
              : 0;
          return {
            index: c.index,
            sourceStartMs: c.sourceStartMs,
            sourceEndMs: c.sourceEndMs,
            coreDurationMs: Math.max(0, c.durationMs - overlapLead),
            durationMs: c.durationMs,
          };
        });

    // Precompute next spoken chunk start timestamp for overlap boundary holding.
    const nextSpokenStartByIndex = new Map<number, number>();
    for (let i = 0; i < descriptors.length; i += 1) {
      for (let j = i + 1; j < descriptors.length; j += 1) {
        const nextDesc = descriptors[j];
        if (!nextDesc) continue;
        if (!windowedSource) {
          const nextChunk = chunks[j];
          if (skipSilence && nextChunk?.isSilence) continue;
        }
        nextSpokenStartByIndex.set(
          i,
          baseTimelineOffsetMs + nextDesc.sourceStartMs,
        );
        break;
      }
    }

    // Account for any already-skipped chunk durations upfront.
    for (const idx of skipChunkIndices) {
      const desc = descriptors[idx];
      if (desc && !completedChunkIndexSet.has(idx)) {
        completedChunkIndexSet.add(idx);
        completedChunkIndices.push(idx);
        completedChunks += 1;
        completedAudioDurationMs += desc.coreDurationMs;
        generatedThroughMs = Math.max(
          generatedThroughMs,
          baseTimelineOffsetMs + desc.sourceEndMs,
        );
      }
    }

    const scheduler = new WindowedPlaybackScheduler({
      windows: descriptors,
      timelineOffsetMs: baseTimelineOffsetMs,
      initialPlayheadMs:
        options.getPriorityStartMs?.() ?? options.priorityStartMs ?? 0,
      lookaheadMs: options.lookaheadMs ?? DEFAULT_LOOKAHEAD_MS,
      maxPendingWindows: DEFAULT_MAX_PENDING_WINDOWS,
      skipIndices: skipChunkIndices,
    });

    let previousChunkOrderIdx: number | null = null;
    while (true) {
      if (options.signal?.aborted) {
        cancelled = true;
        break;
      }
      const livePlayhead =
        options.getPriorityStartMs?.() ?? options.priorityStartMs;
      const i = scheduler.nextWindowIndex(livePlayhead);
      if (i === null) break;
      scheduler.markInFlight(i);

      if (previousChunkOrderIdx !== null && i !== previousChunkOrderIdx + 1) {
        // Flush boundary segments when seeking or wrapping around non-sequentially.
        if (heldBoundary.length > 0 && !options.signal?.aborted) {
          const toFlush = heldBoundary;
          heldBoundary = [];
          await commitSegments(toFlush);
        }
        lastFinalizedSegment = null;
      }
      previousChunkOrderIdx = i;

      let decodedWin: DecodedAudioWindow | null = null;
      let chunkIndex: number;
      let chunkSamples: Float32Array;
      let chunkSampleRate: number;
      let chunkSourceStartMs: number;
      let chunkSourceEndMs: number;
      let chunkDurationMs: number;
      let chunkCoreDurationMs: number;
      let chunkIsSilence: boolean;

      if (windowedSource) {
        decodedWin = await windowedSource.decodeWindow(i);
        chunkIndex = decodedWin.index;
        chunkSamples = decodedWin.samples;
        chunkSampleRate = decodedWin.sampleRate;
        chunkSourceStartMs = decodedWin.sourceStartMs;
        chunkSourceEndMs = decodedWin.sourceEndMs;
        chunkDurationMs = decodedWin.durationMs;
        chunkCoreDurationMs = decodedWin.coreDurationMs;
        chunkIsSilence = decodedWin.isSilence;
      } else {
        const chunk = chunks[i];
        const desc = descriptors[i];
        if (!chunk || !desc) {
          scheduler.markCompleted(i);
          continue;
        }
        chunkIndex = chunk.index;
        chunkSamples = chunk.samples;
        chunkSampleRate = chunk.sampleRate;
        chunkSourceStartMs = chunk.sourceStartMs;
        chunkSourceEndMs = chunk.sourceEndMs;
        chunkDurationMs = chunk.durationMs;
        chunkCoreDurationMs = desc.coreDurationMs;
        chunkIsSilence = chunk.isSilence;
      }

      const chunkAbsStartMs = baseTimelineOffsetMs + chunkSourceStartMs;
      const chunkAbsEndMs = baseTimelineOffsetMs + chunkSourceEndMs;

      if (chunkIsSilence && skipSilence) {
        // Release window memory immediately on silence skip.
        if (decodedWin && windowedSource) {
          windowedSource.releaseWindow(decodedWin);
        } else {
          try {
            chunkSamples.fill(0);
          } catch {
            // Ignore detached buffer.
          }
        }
        // Silence cleanly separates overlapping regions, so flush held boundary segments.
        if (heldBoundary.length > 0) {
          const toFlush = heldBoundary;
          heldBoundary = [];
          await commitSegments(toFlush);
        }
        skippedSilenceChunks += 1;
        scheduler.markCompleted(i);
        if (!completedChunkIndexSet.has(chunkIndex)) {
          completedChunkIndexSet.add(chunkIndex);
          completedChunkIndices.push(chunkIndex);
          completedAudioDurationMs += chunkCoreDurationMs;
        }
        completedChunks += 1;
        generatedThroughMs = Math.max(generatedThroughMs, chunkAbsEndMs);
        emitSnapshot("processing");
        continue;
      }

      spokenChunks += 1;

      try {
        const output = await session.transcribeChunk(
          {
            chunkIndex,
            samples: chunkSamples,
            sampleRate: chunkSampleRate,
            sourceStartMs: chunkAbsStartMs,
            sourceEndMs: chunkAbsEndMs,
            durationMs: chunkDurationMs,
            language: outputLanguage,
          },
          options.signal ? { signal: options.signal } : undefined,
        );

        const chunkSegments: NormalizedSegment[] = [];
        for (const segment of output.segments) {
          const text = segment.text.replace(/\r\n?/g, "\n").trim();
          if (!text) continue;

          const hasOffsets =
            output.timingProvenance !== "unavailable" &&
            segment.startOffsetMs !== null &&
            segment.endOffsetMs !== null &&
            Number.isFinite(segment.startOffsetMs) &&
            Number.isFinite(segment.endOffsetMs) &&
            segment.startOffsetMs >= 0 &&
            segment.endOffsetMs >= segment.startOffsetMs;

          const startMs = hasOffsets
            ? Math.round(chunkAbsStartMs + (segment.startOffsetMs ?? 0))
            : null;
          const endMs = hasOffsets
            ? Math.round(
                chunkAbsStartMs +
                  Math.min(chunkDurationMs, segment.endOffsetMs ?? 0),
              )
            : null;
          const validRange =
            startMs !== null &&
            endMs !== null &&
            Number.isSafeInteger(startMs) &&
            Number.isSafeInteger(endMs) &&
            endMs >= startMs;

          chunkSegments.push({
            chunkIndex,
            chunkStartMs: chunkAbsStartMs,
            chunkEndMs: chunkAbsEndMs,
            startMs: validRange ? startMs : null,
            endMs: validRange ? endMs : null,
            text,
            timingProvenance: validRange
              ? output.timingProvenance
              : "unavailable",
          });
        }

        // Flush previous chunk's held boundary segments now that this chunk is ready.
        const combinedToProcess = [...heldBoundary, ...chunkSegments];
        heldBoundary = [];

        const nextSpokenStartMs = nextSpokenStartByIndex.get(i);
        const overlapsNext =
          nextSpokenStartMs !== undefined && nextSpokenStartMs < chunkAbsEndMs;

        const readyNow: NormalizedSegment[] = [];
        for (const seg of combinedToProcess) {
          if (
            overlapsNext &&
            seg.chunkIndex === chunkIndex &&
            seg.endMs !== null &&
            nextSpokenStartMs !== undefined &&
            seg.endMs > nextSpokenStartMs
          ) {
            // Hold uncertain overlap-zone segment until next overlapping chunk reconciles it.
            heldBoundary.push(seg);
          } else {
            readyNow.push(seg);
          }
        }

        await commitSegments(readyNow);
        scheduler.markCompleted(i);
        if (!completedChunkIndexSet.has(chunkIndex)) {
          completedChunkIndexSet.add(chunkIndex);
          completedChunkIndices.push(chunkIndex);
          completedAudioDurationMs += chunkCoreDurationMs;
        }
        generatedThroughMs = Math.max(
          generatedThroughMs,
          overlapsNext && nextSpokenStartMs !== undefined
            ? nextSpokenStartMs
            : chunkAbsEndMs,
        );
      } catch (error) {
        const isAbort =
          options.signal?.aborted ||
          (error instanceof DOMException && error.name === "AbortError");
        if (isAbort) {
          cancelled = true;
          break;
        }
        // Flush any already valid held segments before recording this chunk failure.
        if (heldBoundary.length > 0) {
          const toFlush = heldBoundary;
          heldBoundary = [];
          await commitSegments(toFlush);
        }
        scheduler.markFailed(i);
        failedSttChunkIndices.push(chunkIndex);
      } finally {
        // Release temporary chunk/window audio memory immediately after transcription.
        if (decodedWin && windowedSource) {
          windowedSource.releaseWindow(decodedWin);
        } else {
          try {
            chunkSamples.fill(0);
          } catch {
            // Ignore detached buffer.
          }
        }
      }

      completedChunks += 1;
      emitSnapshot("processing");
    }

    // Flush remaining held boundary segments at end of stream or cancellation.
    if (heldBoundary.length > 0 && !options.signal?.aborted) {
      const remaining = heldBoundary;
      heldBoundary = [];
      await commitSegments(remaining);
    } else if (heldBoundary.length > 0) {
      // On cancellation, preserve already-recognized boundary segments from
      // completed chunks even if no earlier non-boundary cue was finalized yet.
      const remaining = heldBoundary;
      heldBoundary = [];
      for (const seg of remaining) {
        const baseId = createStableCueId(seg.startMs, seg.endMs, 0);
        const count = usedIdCounts.get(baseId) ?? 0;
        usedIdCounts.set(baseId, count + 1);
        finalizedUnits.push({
          id: createStableCueId(seg.startMs, seg.endMs, count),
          startMs: seg.startMs,
          endMs: seg.endMs,
          text: seg.text,
          timingProvenance: seg.timingProvenance,
          chunkIndex: seg.chunkIndex,
        });
        if (timeToFirstOriginalMs === null) {
          timeToFirstOriginalMs = Math.max(0, now() - startTime);
        }
        if (seg.endMs !== null) {
          generatedThroughMs = Math.max(generatedThroughMs, seg.endMs);
        } else if (seg.startMs !== null) {
          generatedThroughMs = Math.max(generatedThroughMs, seg.startMs);
        }
      }
    }

    sttDone = true;
    notifyConsumer();
    if (consumerPromise) {
      await consumerPromise;
    }
  } finally {
    sttDone = true;
    notifyConsumer();
    notifyProducer();
    options.signal?.removeEventListener("abort", onAbort);
    zeroChunkBuffers(chunks);
    windowedSource?.releaseAll();
    await safeDestroyStt(session);
    routeTranslator?.destroy();
  }

  const elapsedMs = Math.max(0, now() - startTime);

  if (finalizedUnits.length === 0) {
    if (cancelled) {
      return {
        ok: false,
        status: "cancelled",
        errorCode: "stt_cancelled",
        message: "Progressive transcription was cancelled.",
        elapsedMs,
      };
    }
    if (failedSttChunkIndices.length > 0) {
      return {
        ok: false,
        status: "failed",
        errorCode: "stt_failed",
        message: "All spoken audio chunks failed to transcribe.",
        elapsedMs,
      };
    }
    return {
      ok: false,
      status: "empty",
      errorCode: "stt_no_speech",
      message: "No spoken transcript was recognized in the audio.",
      elapsedMs,
    };
  }

  // Finalize truthful translationStage: never report completed translation if
  // download consent was required, route was unsupported/failed, or cues failed.
  if (translationStage === "processing") {
    if (cancelled) {
      translationStage =
        translatedById.size > 0 ? "partially_completed" : "cancelled";
    } else if (
      failedTranslationCueIds.length > 0 ||
      translatedById.size < finalizedUnits.length
    ) {
      translationStage =
        translatedById.size > 0 ? "partially_completed" : "failed";
    } else {
      translationStage = "completed";
    }
  }

  const finalPhase: ProgressiveJobPhase = cancelled ? "cancelled" : "completed";
  const finalSnapshot = makeSnapshot(finalPhase);
  options.onSnapshot?.(finalSnapshot);

  return {
    ok: true,
    snapshot: finalSnapshot,
    track: finalSnapshot.originalTrack as SubtitleTrack,
    translatedTrack: finalSnapshot.translatedTrack,
    ...(finalSnapshot.intermediateEnglishTrack
      ? { intermediateEnglishTrack: finalSnapshot.intermediateEnglishTrack }
      : {}),
    ...(routeKind ? { routeKind } : {}),
    translationStage,
    ...(pendingTranslationPlan ? { pendingTranslationPlan } : {}),
    ...(translationErrorCode ? { translationErrorCode } : {}),
    timingProvenance: finalSnapshot.timingProvenance,
    languageMode,
    requestedLanguage,
    outputLanguage,
    ...(languageDetection ? { languageDetection } : {}),
    completedChunkIndices,
    failedSttChunkIndices,
    failedTranslationCueIds,
    cancelled,
    isPartial: finalSnapshot.isPartial,
    elapsedMs,
  };
}

/**
 * Convenience wrapper for bounded windowed progressive transcription + translation
 * when using a `WindowedAudioSource` (e.g. RIFF/WAVE windowed decoder or zero-copy PCM view).
 */
export async function runProgressiveWindowedSubtitleJob(
  source: WindowedAudioSource,
  options: Omit<ProgressiveSubtitleJobOptions, "windowedSource">,
): Promise<ProgressiveSubtitleJobResult> {
  const placeholderAudio: ExtractedAudioSource = {
    id: source.meta.id,
    sourceType: source.meta.sourceType,
    name: source.meta.name,
    format: source.meta.format,
    kind: source.meta.kind,
    ...(source.meta.pageOrigin ? { pageOrigin: source.meta.pageOrigin } : {}),
    timelineOffsetMs: source.meta.timelineOffsetMs,
    durationMs: source.meta.durationMs,
    sampleRate: source.meta.sampleRate,
    originalChannels: 1,
    byteLength: source.meta.byteLength,
    samples: new Float32Array(0),
    intervals: [],
    speechIntervalCount: source.windows.length,
    silenceIntervalCount: 0,
    silenceRatio: 0,
  };
  return runProgressiveSubtitleJob(placeholderAudio, {
    ...options,
    windowedSource: source,
  });
}

export { createPcmWindowedAudioSource };
