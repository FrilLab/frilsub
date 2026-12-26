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
import {
  awaitPreparedRoute,
  type TranslationPreparation,
} from "../ai/translation-wait";
import type { CapabilityStatus, ChromeAIGlobalScope } from "../ai/types";
import {
  createPcmWindowedAudioSource,
  type DecodedAudioWindow,
  NO_END,
  type TimeRange,
  type WindowedAudioSource,
} from "../audio/windowed-decoder";
import { diagnose } from "../diagnostics";
import { segmentAudioBuffer } from "../stt-poc/audio";
import type { AudioChunkWindow, ChunkingOptions } from "../stt-poc/types";
import { normalizeLanguageTag } from "../subtitles/parser";
import {
  createDerivedTimedTrack,
  createUntimedSubtitleTrack,
  type DerivedTimedCueInput,
} from "../subtitles/serializer";
import { timed } from "../timing";
import { audibleStartMs, findAudibleFrames } from "./cue-start";
import { getDefaultLocalSttEngine } from "./engine";
import {
  CLEAR_LANGUAGE_PROBABILITY,
  deservesSecondTry,
  isBelievable,
  otherLanguageHeard,
} from "./hearing";
import {
  isAutoSpeechLanguage,
  normalizeWhisperLanguage,
  WHISPER_AUTO_LANGUAGE,
} from "./languages";
import { trimOverlappingBoundaryDuplicate } from "./pipeline";
import { STT_ENGINE_LOST, STT_INTERRUPTED } from "./whisper-model";
import { createWindowFeed, type WindowFeed } from "./window-feed";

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
  readonly totalDurationMs: number;
  readonly timelineOffsetMs: number;
  /** Recognized or silent media time, without the timeline offset. */
  readonly completedRanges: readonly TimeRange[];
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
  /** All audio was recognized; only translation may still be running. */
  readonly recognitionDone: boolean;
}

/** Changes translation for a running job without repeating speech recognition. */
export interface ProgressiveJobControls {
  /** `null` turns translation off, e.g. when the target is the spoken language. */
  setTranslationTarget(
    targetLanguage: string | null,
    allowDownload: boolean,
  ): void;
  /** The viewer jumped to another position; `getPriorityStartMs` knows it. */
  playheadJumped(): void;
}

export interface ProgressiveSubtitleJobOptions {
  readonly onControls?: (controls: ProgressiveJobControls) => void;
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
  /** Optional explicit download consent guard for translation legs. Defaults to true. */
  readonly allowTranslationDownload?: boolean;
  /** Tells whether the user's click is getting a translation model elsewhere. */
  readonly translationPreparation?: () => Promise<TranslationPreparation | null>;
  /** Optional playback timestamp (ms) to prioritize upcoming chunks before earlier audio. */
  readonly priorityStartMs?: number;
  /** Optional live playhead getter (ms) so seeks dynamically reprioritize unprocessed windows. */
  readonly getPriorityStartMs?: () => number | undefined;
  /** Optional format-aware windowed source (e.g. RIFF/WAVE windowed decoder) to avoid full-PCM allocation. */
  readonly windowedSource?: WindowedAudioSource;
  /** Optional pre-completed chunks/cues (e.g. from session cache or partial retry). */
  readonly initialCues?: readonly TimedSubtitleCue[];
  /** Media time that needs no recognition, without the timeline offset. */
  readonly completedRanges?: readonly TimeRange[];
  readonly initialTranslations?: ReadonlyMap<string, string>;
  /** The user's wording of initial cues, to translate in place of theirs. */
  readonly editedTexts?: ReadonlyMap<string, string>;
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
  /** Longest wait for one translated cue. Defaults to 10s. */
  readonly translationTimeoutMs?: number;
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
      /** Recognized or silent media time, without the timeline offset. */
      readonly completedRanges: readonly TimeRange[];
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
  readonly language: string;
  readonly timingProvenance: Exclude<SubtitleTimingProvenance, "source">;
}

interface FinalizedUnit {
  readonly id: string;
  readonly startMs: number | null;
  readonly endMs: number | null;
  readonly text: string;
  /** Spoken here, which can differ from the language of most of the video. */
  readonly language: string;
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

/** Silence put before a window that is heard a second time. */
const SECOND_TRY_LEAD_MS = 500;

/** Speech for the first guess at the language; more follows if it is unsure. */
const FIRST_PROBE_SECONDS = 10;
/**
 * Another language must go on for this long to become that of the subtitles.
 * Shorter remarks are written down in their own language all the same.
 */
const LANGUAGE_CHANGE_MS = 15_000;
/** Cues translated between two progress reports. */
const TRANSLATION_BATCH_SIZE = 6;
/** Stops a job whose media has become unreachable, keeping finished cues. */
const MAX_CONSECUTIVE_READ_FAILURES = 3;
/** One cue takes well under a second, so this means the translator hangs. */
const TRANSLATION_TIMEOUT_MS = 10_000;
const MAX_CONSECUTIVE_TRANSLATION_TIMEOUTS = 2;
/** Preparing a translator may download a model; this long without news is a hang. */
const TRANSLATOR_STALL_MS = 120_000;

class StalledError extends Error {}

/** Time `work` gets to stop by itself once it is cancelled. */
const CANCEL_GRACE_MS = 500;

/** Runs `work` until it settles or goes `limitMs` without calling `alive`. */
async function withStallLimit<T>(
  limitMs: number,
  parent: AbortSignal | undefined,
  work: (signal: AbortSignal, alive: () => void) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort = () => controller.abort(parent?.reason);
  try {
    return await new Promise<T>((resolve, reject) => {
      abort = () => {
        controller.abort(parent?.reason);
        clearTimeout(timer);
        timer = setTimeout(
          () => reject(new DOMException("Cancelled", "AbortError")),
          CANCEL_GRACE_MS,
        );
      };
      parent?.addEventListener("abort", abort, { once: true });
      const alive = () => {
        if (controller.signal.aborted) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          reject(new StalledError("translation_stalled"));
          controller.abort();
        }, limitMs);
      };
      if (parent?.aborted) abort();
      else alive();
      work(controller.signal, alive).then(resolve, reject);
    });
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener("abort", abort);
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

/** Gives already extracted audio the same shape as media read in windows. */
function createChunkSource(
  audio: ExtractedAudioSource,
  chunks: readonly AudioChunkWindow[],
): WindowedAudioSource {
  return {
    meta: {
      id: audio.id,
      sourceType: audio.sourceType,
      name: audio.name,
      format: audio.format,
      kind: audio.kind,
      timelineOffsetMs: audio.timelineOffsetMs,
      durationMs: audio.durationMs,
      sampleRate: audio.sampleRate,
      byteLength: audio.byteLength,
      decodingStrategy: "pcm-subarray",
    },
    windows: chunks.map((chunk, index) => ({
      ...chunk,
      index,
    })),
    async decodeWindow(index) {
      const chunk = chunks[index];
      if (!chunk) throw new RangeError(`Chunk is not available: ${index}`);
      return {
        ...chunk,
        index,
        ownsSamples: true,
      };
    },
    async readProbeSamples(maxSeconds = 30) {
      const probe = new Float32Array(Math.round(audio.sampleRate * maxSeconds));
      let length = 0;
      for (const { isSilence, samples } of chunks) {
        if (isSilence) continue;
        const part = samples.subarray(0, probe.length - length);
        probe.set(part, length);
        length += part.length;
      }
      return probe.subarray(0, length);
    },
    releaseWindow: ({ samples }) => void samples.fill(0),
    releaseAll() {
      for (const { samples } of chunks) samples.fill(0);
    },
  };
}

/**
 * Unified progressive subtitle generation and translation pipeline (#109).
 *
 * Processes authorized extracted audio chunks offline, reconciles overlapping
 * chunk boundaries before publishing finalized cues with deterministic
 * source-time IDs, and translates finalized batches incrementally using a
 * bounded queue with backpressure or safe sequential fallback.
 */
/**
 * Whisper sometimes reports a word with no duration. Such a cue can be neither
 * shown nor exported, so its text joins the neighbouring cue's real time range.
 */
export function foldZeroLengthSegments<
  T extends { startMs: number | null; endMs: number | null; text: string },
>(segments: readonly T[], language: string): T[] {
  const gap = /^(?:ja|zh|th)\b/.test(language) ? "" : " ";
  const folded: T[] = [];
  let carried = "";
  for (const segment of segments) {
    const text = [carried, segment.text].filter(Boolean).join(gap);
    if (segment.startMs !== null && segment.startMs === segment.endMs) {
      carried = text;
      continue;
    }
    folded.push({ ...segment, text });
    carried = "";
  }
  const last = folded.at(-1);
  if (carried && last) {
    folded[folded.length - 1] = {
      ...last,
      text: [last.text, carried].join(gap),
    };
  }
  return folded;
}

export async function runProgressiveSubtitleJob(
  audio: ExtractedAudioSource,
  options: ProgressiveSubtitleJobOptions,
): Promise<ProgressiveSubtitleJobResult> {
  const now = options.now ?? (() => performance.now());
  const startTime = now();
  const jobId = options.jobId ?? `prog:${audio.id}:${Date.now()}`;

  if (options.signal?.aborted) {
    return {
      ok: false,
      status: "cancelled",
      errorCode: "stt_cancelled",
      message: "Progressive subtitle job was cancelled before starting.",
      elapsedMs: Math.max(0, now() - startTime),
    };
  }

  const emptyAudio = !options.windowedSource && audio.samples.length === 0;
  const source =
    options.windowedSource ??
    createChunkSource(
      audio,
      emptyAudio || audio.sampleRate <= 0
        ? []
        : segmentAudioBuffer(audio.samples, audio.sampleRate, options.chunking),
    );
  const live = source.live;
  /** Windows are cut on demand, so their number is not known ahead. */
  const open = Boolean(live || source.planWindow);
  if (
    open ? !live && source.meta.durationMs <= 0 : source.windows.length === 0
  ) {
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
  const prepared = await timed("model-init", () =>
    engine.prepare({
      language: requestedLanguage,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.onSttStateChange
        ? { onStateChange: options.onSttStateChange }
        : {}),
    }),
  );

  if (!prepared.ok) {
    source.releaseAll();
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

  let outputLanguage = manualLanguage ?? "";
  /** An opening jingle or silence says nothing; the first clear words do. */
  let languageKnown = !autoMode;
  let languageDetection: LocalSttLanguageDetectionResult | undefined;
  let routeTranslator: ReusableRouteTranslator | null = null;
  let routeKind: "direct" | "pivot-en" | undefined;
  let translationWanted = options.mode === "generate-and-translate";
  let translationEnabled = translationWanted;
  let translationStage: ProgressiveTranslationStage = translationEnabled
    ? "preparing"
    : "idle";
  let pendingTranslationPlan: TranslationRoutePlan | undefined;
  let translationErrorCode: string | undefined;
  let translationPrepared = false;
  let targetChosenByUser = false;
  let normalizedTarget = options.targetLanguage
    ? (normalizeTranslationLanguageTag(options.targetLanguage) ??
      options.targetLanguage)
    : undefined;

  // Incremental delta buffers drained on each emitted snapshot.
  let pendingOriginalDeltas: ProgressiveCueDelta[] = [];
  let pendingTranslatedDeltas: ProgressiveCueDelta[] = [];

  // Genuine completed audio & translated duration tracking (independent of seek jumps).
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

  // Seed pre-completed cues if resuming a partial job or reusing cached ranges.
  if (options.initialCues) {
    for (const cue of options.initialCues) {
      finalizedUnits.push({
        id: cue.id,
        startMs: cue.startMs,
        endMs: cue.endMs,
        text: cue.text,
        language: outputLanguage,
        timingProvenance: "accurate",
        chunkIndex: -1,
      });
      usedIdCounts.set(cue.id, 1);
    }
  }

  // Overlap boundary state: holds segments near the end of chunk i until chunk i+1
  // resolves overlap deduplication.
  let heldBoundary: NormalizedSegment[] = [];
  let completedChunks = 0;
  let spokenChunks = 0;
  let feed: WindowFeed | null = null;
  /** Gives up the window being recognized, but not the model. */
  let currentChunk: AbortController | null = null;
  let skippedSilenceChunks = 0;
  let timeToFirstOriginalMs: number | null =
    finalizedUnits.length > 0 ? 0 : null;
  let timeToFirstTranslatedMs: number | null =
    translatedById.size > 0 ? 0 : null;
  let cancelled = false;
  let sttDone = false;
  let mediaErrorCode: string | undefined;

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

  /** Finished media time. Cues still held back do not count as finished. */
  const finishedRanges = (): readonly TimeRange[] => {
    const ranges = feed?.completedRanges() ?? [];
    const held = heldBoundary[0];
    if (!held) return ranges;
    const offsetMs = source.meta.timelineOffsetMs;
    const heldFromMs = (held.startMs ?? held.chunkStartMs) - offsetMs;
    const heldToMs = held.chunkEndMs - offsetMs;
    return ranges.flatMap(([start, end]): TimeRange[] =>
      end <= heldFromMs || start >= heldToMs
        ? [[start, end]]
        : [
            ...(start < heldFromMs ? [[start, heldFromMs] as const] : []),
            ...(end > heldToMs ? [[heldToMs, end] as const] : []),
          ],
    );
  };

  const withinLength = (ms: number) =>
    source.meta.durationMs === NO_END
      ? ms
      : Math.min(source.meta.durationMs, ms);

  const makeSnapshot = (phase: ProgressiveJobPhase): ProgressiveJobSnapshot => {
    const built = buildTracks();
    const isPartial =
      cancelled ||
      failedSttChunkIndices.length > 0 ||
      failedTranslationCueIds.length > 0 ||
      !(feed?.isComplete() ?? false) ||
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
      totalDurationMs: source.meta.durationMs,
      timelineOffsetMs: source.meta.timelineOffsetMs,
      completedRanges: finishedRanges(),
      completedAudioDurationMs: withinLength(feed?.coveredMs() ?? 0),
      completedTranslatedDurationMs: withinLength(
        completedTranslatedDurationMs,
      ),
      completedChunks,
      totalChunks: source.windows.length,
      spokenChunks,
      skippedSilenceChunks,
      failedSttChunkIndices: [...failedSttChunkIndices],
      completedOriginalCues: finalizedUnits.length,
      completedTranslatedCues: translatedById.size,
      failedTranslationCueIds: [...failedTranslationCueIds],
      timingProvenance: built.provenance,
      ...(outputLanguage && languageKnown ? { outputLanguage } : {}),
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
      recognitionDone: sttDone,
    };
  };

  const emitSnapshot = (phase: ProgressiveJobPhase) => {
    options.onSnapshot?.(makeSnapshot(phase));
  };

  // Bumped when the target language changes so late results are discarded.
  let translationEpoch = 0;
  let translationTimeouts = 0;
  /** The translator stopped answering; the remaining cues count as failed. */
  let translationStalled = false;
  /**
   * For cues in another language than most of the video. Null where Chrome has
   * no translator, or none without a download the user was not asked about.
   */
  const otherTranslators = new Map<
    string,
    Promise<ReusableRouteTranslator | null>
  >();
  const dropOtherTranslators = () => {
    for (const other of otherTranslators.values()) {
      void other.then((translator) => translator?.destroy());
    }
    otherTranslators.clear();
  };
  const translatorFrom = (
    language: string,
    main: ReusableRouteTranslator,
  ): Promise<ReusableRouteTranslator | null> | ReusableRouteTranslator => {
    if (!language || areSameTranslationLanguage(language, outputLanguage)) {
      return main;
    }
    const known = otherTranslators.get(language);
    if (known) return known;
    const prepared = withStallLimit(
      TRANSLATOR_STALL_MS,
      options.signal,
      async (signal) => {
        const plan = await resolveTranslationRoute(
          { sourceLanguage: language, targetLanguage: main.targetLanguage },
          options.scope,
        );
        const result = await prepareRouteTranslator(plan, {
          signal,
          ...(options.scope ? { scope: options.scope } : {}),
          allowDownload: false,
        });
        if (!result.ok) return null;
        // Nobody waits for a translator that arrives after the limit.
        if (signal.aborted) result.translator.destroy();
        return result.translator;
      },
    ).catch(() => null);
    otherTranslators.set(language, prepared);
    return prepared;
  };
  const translateUnitBatch = async (batch: readonly FinalizedUnit[]) => {
    const main = routeTranslator;
    if (!main || batch.length === 0) return;
    const epoch = translationEpoch;
    const signal = options.signal ?? new AbortController().signal;
    for (const unit of batch) {
      if (signal.aborted) {
        cancelled = true;
        return;
      }
      if (translationStalled) break;
      if (translatedById.has(unit.id)) continue;
      const text = options.editedTexts?.get(unit.id) ?? unit.text;
      try {
        const alreadyInTarget =
          normalizedTarget !== undefined &&
          areSameTranslationLanguage(unit.language, normalizedTarget);
        const translator = alreadyInTarget
          ? null
          : await translatorFrom(unit.language, main);
        if (epoch !== translationEpoch) return;
        if (!alreadyInTarget && !translator) {
          throw new Error("no translator for this language");
        }
        const res: { text: string; intermediateEnglish?: string } =
          translator === null
            ? { text }
            : await timed("translate-cue", () =>
                withStallLimit(
                  options.translationTimeoutMs ?? TRANSLATION_TIMEOUT_MS,
                  signal,
                  (cueSignal) => translator.translateText(text, cueSignal),
                ),
              );
        if (epoch !== translationEpoch) return;
        translationTimeouts = 0;
        translatedById.set(unit.id, res.text);
        diagnose("cue-translated", () => ({
          fromMs: unit.startMs,
          toMs: unit.endMs,
        }));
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
      } catch (error) {
        if (epoch !== translationEpoch) return;
        if (signal.aborted) {
          cancelled = true;
          return;
        }
        if (!failedTranslationCueIds.includes(unit.id)) {
          failedTranslationCueIds.push(unit.id);
        }
        if (error instanceof StalledError) {
          translationTimeouts += 1;
          if (translationTimeouts >= MAX_CONSECUTIVE_TRANSLATION_TIMEOUTS) {
            translationStalled = true;
            translationErrorCode = "translation_stalled";
          }
        }
      }
    }
    emitSnapshot("processing");
  };

  /** Recognized cues still without a translation, the ones to be seen next first. */
  const nextUntranslated = (): FinalizedUnit[] => {
    const playheadMs =
      options.getPriorityStartMs?.() ?? options.priorityStartMs ?? 0;
    const failed = new Set(failedTranslationCueIds);
    const missing = finalizedUnits.filter(
      ({ id }) => !translatedById.has(id) && !failed.has(id),
    );
    const ahead = missing.filter((unit) => (unit.endMs ?? 0) >= playheadMs);
    return (ahead.length > 0 ? ahead : missing)
      .sort((a, b) => (a.startMs ?? 0) - (b.startMs ?? 0))
      .slice(0, TRANSLATION_BATCH_SIZE);
  };

  const canTranslate = () =>
    routeTranslator !== null &&
    translationEnabled &&
    !translationStalled &&
    !cancelled &&
    !options.signal?.aborted;

  let consumerPromise: Promise<void> | null = null;
  /**
   * Translates whatever is missing, next to recognition and never in its way.
   * Does nothing without a cue to translate, without a translator, or while
   * it is already at work.
   */
  const wakeTranslation = () => {
    if (consumerPromise || !canTranslate()) return;
    if (nextUntranslated().length === 0) return;
    consumerPromise = (async () => {
      while (canTranslate()) {
        const batch = nextUntranslated();
        if (batch.length === 0) break;
        await translateUnitBatch(batch);
      }
    })().finally(() => {
      consumerPromise = null;
      // A cue may have arrived after the last look.
      wakeTranslation();
    });
  };

  const prepareTranslation = async (
    allowDownload: boolean | undefined,
  ): Promise<void> => {
    const epoch = translationEpoch;
    // Prepare single reusable Chrome Translator session(s) once source language is known.
    // Explicitly preserve translation readiness / download-required / unsupported states
    // instead of silently discarding translation while STT runs.
    if (translationEnabled && normalizedTarget) {
      if (areSameTranslationLanguage(outputLanguage, normalizedTarget)) {
        translationEnabled = false;
        translationStage = "skipped_same_language";
      } else {
        let plan = await resolveTranslationRoute(
          { sourceLanguage: outputLanguage, targetLanguage: normalizedTarget },
          options.scope,
        );
        if (plan.requiresDownload && options.translationPreparation) {
          const { translationPreparation: preparation } = options;
          plan = await awaitPreparedRoute(plan, {
            // Another target language makes this wait pointless.
            preparation: async () =>
              epoch === translationEpoch && !cancelled ? preparation() : null,
            signal: options.signal,
            scope: options.scope,
            onWaiting: ({ progress }) => {
              if (epoch !== translationEpoch) return;
              if (translationStage !== "downloading") {
                translationStage = "downloading";
                emitSnapshot("processing");
              }
              options.onTranslationStateChange?.({
                state: "downloading",
                context: "document",
                ...(progress === undefined ? {} : { progress }),
              });
            },
          });
        }
        if (epoch !== translationEpoch) return;
        options.onRouteResolved?.(plan);
        if (plan.kind === "direct" || plan.kind === "pivot-en") {
          if (plan.requiresDownload && allowDownload === false) {
            // Surface explicit consent requirement while continuing to generate original cues.
            translationEnabled = false;
            translationStage = "download_required";
            pendingTranslationPlan = plan;
          } else {
            if (plan.requiresDownload) {
              translationStage = "downloading";
            }
            const prepTr = await withStallLimit(
              TRANSLATOR_STALL_MS,
              options.signal,
              async (signal, alive) => {
                const prepared = await prepareRouteTranslator(plan, {
                  signal,
                  ...(options.scope ? { scope: options.scope } : {}),
                  ...(allowDownload !== undefined ? { allowDownload } : {}),
                  onStateChange: (st) => {
                    alive();
                    if (epoch !== translationEpoch) return;
                    if (
                      st.state === "downloading" &&
                      translationStage !== "downloading"
                    ) {
                      translationStage = "downloading";
                      emitSnapshot("processing");
                    }
                    options.onTranslationStateChange?.(st);
                  },
                });
                // Nobody waits for a translator that arrives after the limit.
                if (signal.aborted && prepared.ok) {
                  prepared.translator.destroy();
                }
                return prepared;
              },
            );
            if (epoch !== translationEpoch) {
              // A newer target superseded this preparation.
              if (prepTr.ok) prepTr.translator.destroy();
              return;
            }
            if (prepTr.ok) {
              routeTranslator = prepTr.translator;
              routeKind = prepTr.translator.routeKind;
              translationStage = "processing";
              wakeTranslation();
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
  };

  const earlierTranslations = new Map<
    string,
    {
      readonly translated: ReadonlyMap<string, string>;
      readonly english: ReadonlyMap<string, string>;
    }
  >();
  let pendingPreparation: Promise<void> | null = null;
  options.onControls?.({
    playheadJumped() {
      if (feed?.reconsider()) currentChunk?.abort();
    },
    setTranslationTarget(targetLanguage, allowDownload) {
      translationEpoch += 1;
      dropOtherTranslators();
      routeTranslator?.destroy();
      routeTranslator = null;
      routeKind = undefined;
      // Kept for the case that the user returns to this language.
      if (normalizedTarget) {
        earlierTranslations.set(normalizedTarget, {
          translated: new Map(translatedById),
          english: new Map(intermediateEnglishById),
        });
      }
      translatedById.clear();
      intermediateEnglishById.clear();
      pendingTranslatedDeltas = [];
      failedTranslationCueIds.length = 0;
      completedTranslatedDurationMs = 0;
      pendingTranslationPlan = undefined;
      translationErrorCode = undefined;
      translationTimeouts = 0;
      translationStalled = false;
      targetChosenByUser = true;
      translationWanted = targetLanguage !== null;
      if (targetLanguage === null) {
        translationEnabled = false;
        translationStage = "skipped_same_language";
        emitSnapshot("processing");
        return;
      }
      translationEnabled = true;
      translationStage = "preparing";
      normalizedTarget =
        normalizeTranslationLanguageTag(targetLanguage) ?? targetLanguage;
      const earlier = earlierTranslations.get(normalizedTarget);
      for (const [id, text] of earlier?.translated ?? []) {
        translatedById.set(id, text);
      }
      for (const [id, text] of earlier?.english ?? []) {
        intermediateEnglishById.set(id, text);
      }
      // Before detection finishes, the normal preparation step picks this up.
      if (!outputLanguage || !translationPrepared) return;
      const run = prepareTranslation(allowDownload)
        .catch(() => {
          translationEnabled = false;
          translationStage = "failed";
        })
        .then(() => emitSnapshot("processing"));
      pendingPreparation = run;
    },
  });

  /**
   * Recognition does not wait for the translator, and a translator that cannot
   * start must not cost the user the original cues.
   */
  const startTranslation = (keepTarget: boolean) => {
    translationPrepared = true;
    const firstEpoch = translationEpoch;
    pendingPreparation = timed("translator-init", async () => {
      if (
        translationEnabled &&
        options.resolveTargetLanguage &&
        !targetChosenByUser &&
        !keepTarget
      ) {
        const resolved = await options.resolveTargetLanguage(outputLanguage);
        // The user chose another language meanwhile.
        if (firstEpoch !== translationEpoch) return;
        normalizedTarget =
          normalizeTranslationLanguageTag(resolved) ?? resolved;
      }
      await prepareTranslation(options.allowTranslationDownload);
    })
      .catch(() => {
        if (firstEpoch !== translationEpoch) return;
        translationEnabled = false;
        translationStage = "failed";
      })
      .then(() => {
        if (firstEpoch === translationEpoch) emitSnapshot("processing");
      });
  };

  /** From here on, the subtitles as a whole are in this language. */
  const adoptLanguage = (
    language: string,
    detection: LocalSttLanguageDetectionResult | undefined,
  ) => {
    outputLanguage = language;
    languageKnown = true;
    if (detection) {
      languageDetection = detection;
      options.onLanguageDetected?.(detection);
    }
    if (translationPrepared) {
      translationEpoch += 1;
      dropOtherTranslators();
      failedTranslationCueIds.length = 0;
      routeTranslator?.destroy();
      routeTranslator = null;
      routeKind = undefined;
      pendingTranslationPlan = undefined;
      translationErrorCode = undefined;
      translationTimeouts = 0;
      translationStalled = false;
      translationEnabled = translationWanted;
      if (translationEnabled) translationStage = "preparing";
    }
    startTranslation(translatedById.size > 0);
  };

  let lastFinalizedSegment: NormalizedSegment | null = null;

  const commitSegments = (segments: readonly NormalizedSegment[]) => {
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
        language: seg.language,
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
    }

    if (newlyFinalized.length > 0) {
      emitSnapshot("processing");
      wakeTranslation();
    }
  };

  const onAbort = () => {
    cancelled = true;
    wakeTranslation();
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });

  const playheadMs = () =>
    Math.max(
      0,
      (options.getPriorityStartMs?.() ?? options.priorityStartMs ?? 0) -
        source.meta.timelineOffsetMs,
    );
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

      const probe = await timed("probe-audio", () =>
        source.readProbeSamples(FIRST_PROBE_SECONDS, playheadMs()),
      );
      const probeSampleRate = source.meta.sampleRate;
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
        // A few seconds usually tell the language; hear more if unsure.
        if ((languageDetection.probability ?? 0) < CLEAR_LANGUAGE_PROBABILITY) {
          const longer = await source.readProbeSamples(30, playheadMs());
          if (longer.length > probe.length) {
            languageDetection = await session.detectLanguage(
              { samples: longer, sampleRate: probeSampleRate },
              options.signal ? { signal: options.signal } : undefined,
            );
          }
          longer.fill(0);
        }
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
        if (error instanceof Error && error.message === STT_ENGINE_LOST) {
          // Choosing a language would not help.
          return {
            ok: false,
            status: "failed",
            errorCode: STT_ENGINE_LOST,
            message: "Speech recognition stopped working.",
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

      // Without a clear answer, recognition starts with the likeliest language
      // and corrects it as soon as somebody speaks.
      const likeliest =
        languageDetection.language ?? languageDetection.candidates[0]?.language;
      languageKnown =
        languageDetection.status === "detected" &&
        (languageDetection.probability ?? 0) >= CLEAR_LANGUAGE_PROBABILITY;
      if (!likeliest || languageKnown) {
        options.onLanguageDetected?.(languageDetection);
      }
      if (!likeliest) {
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
      outputLanguage = likeliest;
    }

    if (languageKnown) startTranslation(false);

    emitSnapshot("processing");

    const baseTimelineOffsetMs = source.meta.timelineOffsetMs;
    feed = createWindowFeed(source, {
      playheadMs,
      completed: options.completedRanges ?? [],
      ...(options.signal ? { signal: options.signal } : {}),
    });
    /** Fixed windows may overlap; both then hear the words in between. */
    const overlapStartMs = (index: number): number | undefined => {
      if (open) return undefined;
      const next = source.windows
        .slice(index + 1)
        .find((window) => !("isSilence" in window && window.isSilence));
      return next && baseTimelineOffsetMs + next.sourceStartMs;
    };

    let previous: DecodedAudioWindow | null = null;
    /** Follows the speaker from window to window. */
    let spokenLanguage = outputLanguage;
    let otherLanguageMs = 0;
    let consecutiveReadFailures = 0;
    while (true) {
      const requestedAt = now();
      const fed = await timed("decode-window", () =>
        (feed as WindowFeed).next(),
      );
      if (options.signal?.aborted) {
        cancelled = true;
        if (fed && "window" in fed) source.releaseWindow(fed.window);
        break;
      }
      if (!fed) break;
      const i = fed.index;

      if ("error" in fed) {
        // One unreadable window must not discard the rest of the recording.
        mediaErrorCode =
          fed.error instanceof Error ? fed.error.message : "audioUnavailable";
        consecutiveReadFailures += 1;
        feed.settle("failed");
        failedSttChunkIndices.push(i);
        completedChunks += 1;
        emitSnapshot("processing");
        if (
          mediaErrorCode === "permissionDenied" ||
          consecutiveReadFailures >= MAX_CONSECUTIVE_READ_FAILURES
        ) {
          break;
        }
        continue;
      }
      consecutiveReadFailures = 0;
      const { window } = fed;
      const readyAt = now();
      const {
        samples: chunkSamples,
        sampleRate: chunkSampleRate,
        sourceStartMs: chunkSourceStartMs,
        sourceEndMs: chunkSourceEndMs,
        durationMs: chunkDurationMs,
      } = window;
      diagnose("window-decoded", () => ({
        index: i,
        fromMs: chunkSourceStartMs,
        toMs: chunkSourceEndMs,
        audioMs: Math.round((chunkSamples.length / chunkSampleRate) * 1000),
        silence: window.isSilence,
        waitedMs: Math.round(readyAt - requestedAt),
      }));

      const follows =
        previous !== null &&
        chunkSourceStartMs > previous.sourceStartMs &&
        chunkSourceStartMs <= previous.sourceEndMs + 50;
      if (previous && !follows) {
        // Another place in the recording: nothing is left to reconcile.
        const toFlush = heldBoundary;
        heldBoundary = [];
        commitSegments(toFlush);
        lastFinalizedSegment = null;
      }
      previous = window;

      const chunkAbsStartMs = baseTimelineOffsetMs + chunkSourceStartMs;
      const chunkAbsEndMs = baseTimelineOffsetMs + chunkSourceEndMs;
      // Audio heard at another playback speed covers more or less media time.
      const mediaPerAudioMs =
        chunkDurationMs > 0
          ? (chunkSourceEndMs - chunkSourceStartMs) / chunkDurationMs
          : 1;

      if (window.isSilence && skipSilence) {
        source.releaseWindow(window);
        // Silence cleanly separates overlapping regions.
        const toFlush = heldBoundary;
        heldBoundary = [];
        commitSegments(toFlush);
        skippedSilenceChunks += 1;
        feed.settle("recognized");
        completedChunks += 1;
        emitSnapshot("processing");
        continue;
      }

      spokenChunks += 1;

      feed.readAhead();

      // Read before recognition, which may take the samples away.
      const audible = findAudibleFrames(chunkSamples, chunkSampleRate);
      currentChunk = new AbortController();
      try {
        const interrupt = currentChunk.signal;
        const recognize = (language: string, samples = chunkSamples) =>
          session.transcribeChunk(
            {
              chunkIndex: i,
              samples,
              sampleRate: chunkSampleRate,
              sourceStartMs: chunkAbsStartMs,
              sourceEndMs: chunkAbsEndMs,
              durationMs:
                chunkDurationMs +
                ((samples.length - chunkSamples.length) / chunkSampleRate) *
                  1000,
              language,
            },
            {
              ...(options.signal ? { signal: options.signal } : {}),
              interrupt,
            },
          );
        let output = await recognize(spokenLanguage);
        const other = autoMode
          ? otherLanguageHeard(output.heard, spokenLanguage)
          : null;
        if (other) {
          spokenLanguage = other;
          output = await recognize(other);
        }
        const again = deservesSecondTry(output.heard, spokenLanguage);
        if (again) {
          const lead = Math.round(
            (SECOND_TRY_LEAD_MS / 1000) * chunkSampleRate,
          );
          const moved = new Float32Array(lead + chunkSamples.length);
          moved.set(chunkSamples, lead);
          const second = await recognize(spokenLanguage, moved);
          moved.fill(0);
          const shift = (ms: number | null) =>
            ms === null ? null : Math.max(0, ms - SECOND_TRY_LEAD_MS);
          if (isBelievable(second.heard, spokenLanguage, languageKnown)) {
            output = {
              ...second,
              segments: second.segments.map((segment) => ({
                ...segment,
                startOffsetMs: shift(segment.startOffsetMs),
                endOffsetMs: shift(segment.endOffsetMs),
              })),
            };
          }
        }
        const believable = isBelievable(
          output.heard,
          spokenLanguage,
          languageKnown,
        );
        diagnose("window-heard", () => ({
          index: i,
          language: spokenLanguage,
          corrected: other !== null,
          again,
          believable,
          noSpeech: output.heard?.noSpeech,
          confidence: output.heard?.confidence,
          looped: output.heard?.looped,
        }));
        if (believable && output.segments.length > 0) {
          otherLanguageMs =
            spokenLanguage === outputLanguage
              ? 0
              : otherLanguageMs + chunkDurationMs;
          // Remarks in the target language need no translator of their own.
          const translatedAlready =
            translatedById.size > 0 &&
            normalizedTarget !== undefined &&
            areSameTranslationLanguage(spokenLanguage, normalizedTarget);
          if (
            !languageKnown ||
            (otherLanguageMs > 0 && finalizedUnits.length === 0) ||
            (otherLanguageMs >= LANGUAGE_CHANGE_MS && !translatedAlready)
          ) {
            adoptLanguage(spokenLanguage, output.heard?.language);
            otherLanguageMs = 0;
          }
        }

        const chunkSegments: NormalizedSegment[] = [];
        for (const segment of believable ? output.segments : []) {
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
            ? Math.round(
                chunkAbsStartMs +
                  audibleStartMs(
                    audible,
                    segment.startOffsetMs ?? 0,
                    segment.endOffsetMs ?? 0,
                  ) *
                    mediaPerAudioMs,
              )
            : null;
          const endMs = hasOffsets
            ? Math.round(
                chunkAbsStartMs +
                  Math.min(chunkDurationMs, segment.endOffsetMs ?? 0) *
                    mediaPerAudioMs,
              )
            : null;
          const validRange =
            startMs !== null &&
            endMs !== null &&
            Number.isSafeInteger(startMs) &&
            Number.isSafeInteger(endMs) &&
            endMs >= startMs;

          chunkSegments.push({
            chunkIndex: i,
            chunkStartMs: chunkAbsStartMs,
            chunkEndMs: chunkAbsEndMs,
            startMs: validRange ? startMs : null,
            endMs: validRange ? endMs : null,
            text,
            language: spokenLanguage,
            timingProvenance: validRange
              ? output.timingProvenance
              : "unavailable",
          });
        }

        // Flush previous chunk's held boundary segments now that this chunk is ready.
        const combinedToProcess = [
          ...heldBoundary,
          ...foldZeroLengthSegments(chunkSegments, spokenLanguage),
        ];
        heldBoundary = [];

        const nextSpokenStartMs = overlapStartMs(i);
        const overlapsNext =
          nextSpokenStartMs !== undefined && nextSpokenStartMs < chunkAbsEndMs;

        const readyNow: NormalizedSegment[] = [];
        for (const seg of combinedToProcess) {
          if (
            overlapsNext &&
            seg.chunkIndex === i &&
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

        feed.settle("recognized");
        commitSegments(readyNow);
        diagnose("window-recognized", () => ({
          index: i,
          fromMs: chunkSourceStartMs,
          toMs: chunkSourceEndMs,
          cues: readyNow.length,
          tookMs: Math.round(now() - readyAt),
        }));
      } catch (error) {
        const isAbort =
          options.signal?.aborted ||
          (error instanceof DOMException && error.name === "AbortError");
        if (isAbort) {
          cancelled = true;
          break;
        }
        if (error instanceof Error && error.message === STT_INTERRUPTED) {
          // The viewer waits elsewhere; this part is recognized another time.
          diagnose("window-interrupted", () => ({
            index: i,
            tookMs: Math.round(now() - readyAt),
          }));
          feed.settle(null);
          spokenChunks -= 1;
          continue;
        }
        // Flush any already valid held segments before recording this chunk failure.
        if (heldBoundary.length > 0) {
          const toFlush = heldBoundary;
          heldBoundary = [];
          commitSegments(toFlush);
        }
        feed.settle("failed");
        failedSttChunkIndices.push(i);
        if (error instanceof Error && error.message === STT_ENGINE_LOST) {
          // What was recognized stays, and the rest can be resumed.
          break;
        }
      } finally {
        // Release window audio immediately after transcription.
        currentChunk = null;
        source.releaseWindow(window);
      }

      completedChunks += 1;
      emitSnapshot("processing");
    }

    // Flush remaining held boundary segments at end of stream or cancellation.
    if (heldBoundary.length > 0 && !options.signal?.aborted) {
      const remaining = heldBoundary;
      heldBoundary = [];
      commitSegments(remaining);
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
          language: seg.language,
          timingProvenance: seg.timingProvenance,
          chunkIndex: seg.chunkIndex,
        });
        if (timeToFirstOriginalMs === null) {
          timeToFirstOriginalMs = Math.max(0, now() - startTime);
        }
      }
    }

    sttDone = true;
    if (!cancelled) emitSnapshot("processing");
    // The language may change again while the last translations finish.
    while (!cancelled) {
      const preparing: Promise<void> | null = pendingPreparation;
      if (preparing) await preparing;
      if (preparing !== pendingPreparation) continue;
      wakeTranslation();
      const translating: Promise<void> | null = consumerPromise;
      if (translating) await translating;
      if (preparing === pendingPreparation && translating === consumerPromise) {
        break;
      }
    }
    if (translationStalled) {
      for (const unit of finalizedUnits) {
        if (
          !translatedById.has(unit.id) &&
          !failedTranslationCueIds.includes(unit.id)
        ) {
          failedTranslationCueIds.push(unit.id);
        }
      }
    }
  } finally {
    sttDone = true;
    // A translator that becomes ready from here on is closed by its own step.
    translationEpoch += 1;
    options.signal?.removeEventListener("abort", onAbort);
    const feedReleased = (feed as WindowFeed | null)?.release();
    source.releaseAll();
    await Promise.all([safeDestroyStt(session), feedReleased]);
    (routeTranslator as ReusableRouteTranslator | null)?.destroy();
    dropOtherTranslators();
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
        errorCode: mediaErrorCode ?? "stt_failed",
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
  const unfinished: ProgressiveTranslationStage = translationStage;
  if (cancelled && ["preparing", "downloading"].includes(unfinished)) {
    translationStage = "cancelled";
  }
  if ((translationStage as ProgressiveTranslationStage) === "processing") {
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
    completedRanges: finalSnapshot.completedRanges,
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
