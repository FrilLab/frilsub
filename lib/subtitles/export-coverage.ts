import type { SubtitleTrack } from "../../types/subtitle";
import { areSameTranslationLanguage } from "../ai/languages";
import { mergeRanges, NO_END, type TimeRange } from "../audio/windowed-decoder";
import {
  type GeneratedTranscriptRecord,
  isBroadcastRecord,
} from "../stt/history";
import { missingRanges } from "../stt/playback-schedule";
import {
  isActiveJobRunning,
  isExportIntentValidForState,
  type SubtitleViewMode,
  type TabExportIntent,
  type TabPanelState,
} from "../video/panel-state";
import { buildExportFile, type ExportFile } from "./export-file";

type Ranges = readonly (readonly [number, number])[];

export interface ExportCoverage {
  /** Nothing of the video is missing in the exported file. */
  readonly complete: boolean;
  /** Finished media time, if the length of the media is known. */
  readonly readyMs: number | null;
  readonly totalMs: number | null;
}

/**
 * Normalizes ranges from player time into `[0, durationMs]` media time,
 * dropping degenerate ranges so timeline offsets never cause false gaps or
 * false completeness.
 */
export function normalizeRangesForCoverage(
  ranges: Ranges,
  timelineOffsetMs = 0,
  durationMs?: number,
): TimeRange[] {
  const offset =
    Number.isFinite(timelineOffsetMs) && timelineOffsetMs > 0
      ? timelineOffsetMs
      : 0;
  const maxMs =
    typeof durationMs === "number" &&
    Number.isFinite(durationMs) &&
    durationMs > 0
      ? durationMs
      : null;
  const normalized: TimeRange[] = [];
  for (const [rawStart, rawEnd] of ranges) {
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;
    const start = Math.max(0, rawStart - offset);
    const end =
      maxMs === null ? rawEnd - offset : Math.min(maxMs, rawEnd - offset);
    if (end > start) {
      normalized.push([start, end]);
    }
  }
  return mergeRanges(normalized);
}

/** Whether a generated or detected subtitle covers everything required for export. */
export function exportCoverage(params: {
  readonly original: SubtitleTrack | null;
  /** Set when the translation is exported. */
  readonly translated?: SubtitleTrack | null;
  /** Expected target language when checking translation completeness. */
  readonly targetLanguage?: string | undefined;
  /** Recognized or silent media time; absent for subtitles from a file. */
  readonly ranges?: Ranges | undefined;
  /** Timeline offset already present in `ranges` (default 0). */
  readonly timelineOffsetMs?: number | undefined;
  readonly durationMs?: number | undefined;
  /** Non-zero when any audio window or translation cue failed. */
  readonly failedCount?: number | undefined;
  /** True for selected-tab listening where unplayed audio cannot be promised. */
  readonly isTabListening?: boolean | undefined;
}): ExportCoverage {
  const {
    original,
    translated,
    targetLanguage,
    durationMs,
    timelineOffsetMs = 0,
    failedCount = 0,
    isTabListening = false,
  } = params;
  const hasFailures = failedCount > 0;
  const finiteDuration =
    typeof durationMs === "number" &&
    Number.isFinite(durationMs) &&
    durationMs > 0
      ? durationMs
      : null;

  // Live broadcasts have no known end: never promise unplayed audio.
  if (durationMs === NO_END) {
    const covered = params.ranges
      ? normalizeRangesForCoverage(params.ranges, timelineOffsetMs)
      : [];
    const readyMs = covered.reduce((sum, [start, end]) => sum + end - start, 0);
    return {
      complete: false,
      readyMs: readyMs > 0 ? readyMs : null,
      totalMs: null,
    };
  }

  let rangesComplete: boolean;
  let readyMs: number | null = null;
  if (params.ranges !== undefined) {
    if (finiteDuration !== null) {
      const normalized = normalizeRangesForCoverage(
        params.ranges,
        timelineOffsetMs,
        finiteDuration,
      );
      const gaps = missingRanges(finiteDuration, normalized);
      const missingMs = gaps.reduce(
        (sum, [start, end]) => sum + end - start,
        0,
      );
      readyMs = Math.max(0, finiteDuration - missingMs);
      rangesComplete = !hasFailures && missingMs === 0;
    } else {
      rangesComplete = false;
    }
  } else {
    rangesComplete = !hasFailures;
  }

  const translationComplete =
    translated === undefined ||
    (!hasFailures && !hasUntranslated(original, translated, targetLanguage));

  const complete =
    original !== null &&
    rangesComplete &&
    translationComplete &&
    (!isTabListening ||
      (params.ranges !== undefined &&
        finiteDuration !== null &&
        rangesComplete));

  return {
    complete,
    readyMs,
    totalMs: finiteDuration,
  };
}

function hasUntranslated(
  original: SubtitleTrack | null,
  translated: SubtitleTrack | null,
  targetLanguage?: string,
): boolean {
  if (!original || !translated) return true;
  if (
    targetLanguage &&
    translated.language &&
    !areSameTranslationLanguage(translated.language, targetLanguage)
  ) {
    return true;
  }
  if (translated.sourceTrackId && translated.sourceTrackId !== original.id) {
    return true;
  }
  if (original.timing !== "timed" || translated.timing !== "timed") {
    return Boolean(original.plainText.trim()) && !translated.plainText.trim();
  }
  const done = new Set(
    translated.cues.filter(({ text }) => text.trim()).map(({ id }) => id),
  );
  return original.cues.some(({ id, text }) => text.trim() && !done.has(id));
}

/** Leaves out cues without text, so that none is exported as if it were empty. */
export function withoutEmptyCues(track: SubtitleTrack): SubtitleTrack {
  return track.timing === "timed"
    ? { ...track, cues: track.cues.filter(({ text }) => text.trim()) }
    : track;
}

export interface TabExportCoverageResult {
  readonly coverage: ExportCoverage;
  readonly isGenerated: boolean;
  readonly isTabListening: boolean;
  readonly selectedRecord: GeneratedTranscriptRecord | undefined;
}

/**
 * Single source of truth for export coverage shared by background and popup.
 * Handles generated tracks, existing subtitle files, active jobs, seek-driven
 * disjoint ranges, timeline offsets, failed ranges, and selected-tab listening.
 */
export function evaluateTabExportCoverage(
  state: TabPanelState,
  generatedRecords: readonly GeneratedTranscriptRecord[],
  view: SubtitleViewMode,
): TabExportCoverageResult {
  const effectiveOriginal =
    state.editedOriginalTrack ??
    state.originalTrack ??
    state.recognizedOriginalTrack;
  const selectedRecord =
    state.selectedSourceKind === "generated"
      ? generatedRecords.find((r) => r.id === state.selectedSourceId)
      : undefined;
  const isGenerated =
    state.selectedSourceKind === "generated" ||
    effectiveOriginal?.origin === "generated";
  const isGenRunning =
    isActiveJobRunning(state.activeJob) &&
    state.activeJob?.kind !== "translate";
  const isTabListening =
    (isGenRunning &&
      Boolean(state.activeJob?.sourceId.startsWith("tab-audio:"))) ||
    Boolean(
      selectedRecord?.cacheIdentity?.sourceAudioId.startsWith("tab-audio:"),
    ) ||
    isBroadcastRecord(selectedRecord);

  let ranges: Ranges | undefined;
  let timelineOffsetMs = 0;
  let durationMs: number | undefined;
  let audioFailedCount = 0;

  if (isGenerated) {
    if (isGenRunning) {
      ranges = state.activeJob?.processedRanges ?? [];
      timelineOffsetMs =
        state.activeJob?.timelineOffsetMs ??
        effectiveOriginal?.generated?.timelineOffsetMs ??
        0;
      durationMs = state.activeJob?.totalDurationMs;
      audioFailedCount = state.activeJob?.failedUnits ?? 0;
    } else if (selectedRecord) {
      audioFailedCount =
        selectedRecord.failedChunkIndices?.length ??
        effectiveOriginal?.generated?.partialFailureCount ??
        0;
      if (isBroadcastRecord(selectedRecord)) {
        ranges = selectedRecord.completedRanges ?? [];
        durationMs = NO_END;
      } else if (
        selectedRecord.status === "complete" &&
        audioFailedCount === 0
      ) {
        ranges = selectedRecord.completedRanges;
        durationMs = selectedRecord.cacheIdentity?.durationMs;
      } else {
        ranges = selectedRecord.completedRanges ?? [];
        durationMs = selectedRecord.cacheIdentity?.durationMs;
      }
    } else {
      ranges = [];
      audioFailedCount = effectiveOriginal?.generated?.partialFailureCount ?? 0;
    }
  }

  const failedCount =
    audioFailedCount +
    (view === "translated" ? (state.translationFailedIds?.length ?? 0) : 0);

  const coverage = exportCoverage({
    original: effectiveOriginal,
    ...(view === "translated"
      ? {
          translated: state.translatedTrack,
          targetLanguage: state.targetLanguage,
        }
      : {}),
    ...(ranges !== undefined ? { ranges } : {}),
    timelineOffsetMs,
    durationMs,
    failedCount,
    isTabListening,
  });

  return {
    coverage,
    isGenerated,
    isTabListening,
    selectedRecord,
  };
}

export type ReadyExportSaveResult =
  | { readonly ok: true; readonly file: ExportFile }
  | {
      readonly ok: false;
      readonly reason:
        | "stale_intent"
        | "incomplete_coverage"
        | "timing_errors"
        | "missing_track"
        | "serialization_failed";
    };

/**
 * Validates current tab state, media/source revision, language, view, format,
 * and complete coverage at save time before building a ready export file.
 * Never forces `partial: false` unless actual coverage is verified complete,
 * and returns a structured failure without mutating or clearing the intent.
 */
export function prepareReadyExportSave(params: {
  readonly intent: TabExportIntent | null | undefined;
  readonly state: TabPanelState | null | undefined;
  readonly generatedRecords: readonly GeneratedTranscriptRecord[];
  readonly hasCueTimingErrors?: boolean;
  readonly sourceName?: string;
}): ReadyExportSaveResult {
  const {
    intent,
    state,
    generatedRecords,
    hasCueTimingErrors = false,
  } = params;
  if (!intent || !state || intent.status !== "ready") {
    return { ok: false, reason: "stale_intent" };
  }
  if (!isExportIntentValidForState(intent, state)) {
    return { ok: false, reason: "stale_intent" };
  }
  if (hasCueTimingErrors) {
    return { ok: false, reason: "timing_errors" };
  }
  const effectiveOriginal =
    state.editedOriginalTrack ??
    state.originalTrack ??
    state.recognizedOriginalTrack;
  if (!effectiveOriginal) {
    return { ok: false, reason: "missing_track" };
  }
  if (intent.view === "translated" && !state.translatedTrack) {
    return { ok: false, reason: "missing_track" };
  }
  const { coverage, isGenerated } = evaluateTabExportCoverage(
    state,
    generatedRecords,
    intent.view,
  );
  if (!coverage.complete) {
    return { ok: false, reason: "incomplete_coverage" };
  }
  const file = buildExportFile({
    original: effectiveOriginal,
    ...(intent.view === "translated"
      ? { translated: state.translatedTrack }
      : {}),
    format: intent.format,
    sourceName: params.sourceName ?? state.selectedFilename ?? "subtitle",
    targetLanguage: intent.targetLanguage,
    generated: isGenerated,
    edited: Boolean(state.editedOriginalTrack),
    partial: false,
  });
  if (!file) {
    return { ok: false, reason: "serialization_failed" };
  }
  return { ok: true, file };
}
