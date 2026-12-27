import type {
  CachedTranslationPayload,
  PanelIdentity,
  SubtitleExportFormat,
  SubtitleTrack,
} from "../../types/subtitle";
import {
  areSameTranslationLanguage,
  DEFAULT_TARGET_LANGUAGE,
  isSameSpokenLanguage,
  normalizeTranslationLanguageTag,
} from "../ai/languages";
import {
  computeTrackContentRevision,
  MAX_GENERATED_TRACK_CHARS,
} from "../stt/history";
import type { FailureStage } from "./audio-action";
import type { VideoPlayer } from "./players";

export type SubtitleViewMode = "original" | "translated";

export interface FloatingPanelPosition {
  readonly xRatio: number;
  readonly yRatio: number;
  readonly width?: number;
  readonly height?: number;
  /** @deprecated Legacy saved value; automatic typography ignores it. */
  readonly fontSize?: number;
  /** @deprecated Legacy saved value; automatic typography ignores it. */
  readonly fontSizeOffset?: number;
}

export const DEFAULT_PANEL_WIDTH = 420;
export const MIN_PANEL_WIDTH = 280;
export const MAX_PANEL_WIDTH = 1600;
export const MIN_PANEL_HEIGHT = 94;
export const MAX_PANEL_HEIGHT = 900;
export const DEFAULT_PANEL_FONT_SIZE = 16;
export const MIN_PANEL_FONT_SIZE = 12;
export const MAX_PANEL_FONT_SIZE = 96;

export type JobStage =
  | "idle"
  | "preparing"
  | "download_required"
  | "downloading"
  | "processing"
  | "partially_completed"
  | "completed"
  | "cancelled"
  | "unsupported"
  | "failed";

export interface StructuredProgress {
  readonly stage: JobStage;
  readonly completedUnits?: number;
  readonly totalUnits?: number;
  readonly completedDurationMs?: number;
  readonly totalDurationMs?: number;
  readonly failedUnits?: number;
  /** 0–100 integer when determinate, null when indeterminate. Never 100 while gaps or failures remain. */
  readonly percent: number | null;
  readonly downloadPercent?: number;
}

export interface PanelTranslationStatus {
  readonly state:
    | "idle"
    | "detecting"
    | "downloading"
    | "translating"
    | "ready"
    | "needs_consent"
    | "needs_popup"
    | "error";
  readonly progressText?: string;
  readonly errorKey?: string;
  readonly progress?: StructuredProgress;
}

export interface PanelGenerationStatus {
  readonly state:
    | "idle"
    | "extracting"
    | "downloading"
    | "generating"
    | "needs_consent"
    | "error";
  readonly progressText?: string;
  readonly errorKey?: string;
  /** Where generation stopped, when it failed. */
  readonly failedStage?: FailureStage;
  /** Something the user should know although the job itself went well. */
  readonly noticeKey?: string;
  readonly progress?: StructuredProgress;
}

/**
 * Computes a truthful progress percentage (0–100) from genuinely completed
 * units or durations. Returns `null` when total is unknown (indeterminate), and
 * caps at 99% whenever failed units or uncompleted gaps remain.
 */
export function computeProgressPercent(params: {
  readonly completedUnits?: number | undefined;
  readonly totalUnits?: number | undefined;
  readonly completedDurationMs?: number | undefined;
  readonly totalDurationMs?: number | undefined;
  readonly failedUnits?: number | undefined;
  readonly hasGaps?: boolean | undefined;
}): number | null {
  let rawRatio: number | null = null;
  if (
    typeof params.totalUnits === "number" &&
    Number.isFinite(params.totalUnits) &&
    params.totalUnits > 0 &&
    typeof params.completedUnits === "number" &&
    Number.isFinite(params.completedUnits)
  ) {
    rawRatio = Math.max(
      0,
      Math.min(1, params.completedUnits / params.totalUnits),
    );
  } else if (
    typeof params.totalDurationMs === "number" &&
    Number.isFinite(params.totalDurationMs) &&
    params.totalDurationMs > 0 &&
    typeof params.completedDurationMs === "number" &&
    Number.isFinite(params.completedDurationMs)
  ) {
    rawRatio = Math.max(
      0,
      Math.min(1, params.completedDurationMs / params.totalDurationMs),
    );
  }
  if (rawRatio === null) return null;
  const pct = Math.round(rawRatio * 100);
  const incomplete = (params.failedUnits ?? 0) > 0 || Boolean(params.hasGaps);
  if (incomplete && pct >= 100) return 99;
  return Math.max(0, Math.min(100, pct));
}

export type ActiveJobKind = "generate" | "generate-and-translate" | "translate";

export type ActiveJobStatus =
  | "starting"
  | "extracting"
  | "downloading_stt"
  | "generating"
  | "detecting_language"
  | "downloading_translation"
  | "translating"
  | "needs_stt_consent"
  | "needs_translation_consent"
  | "completed"
  | "cancelled"
  | "error";

export interface TabActiveJob {
  readonly jobId: string;
  readonly kind: ActiveJobKind;
  readonly tabRevision: number;
  readonly documentId: string;
  readonly playerId: string | null;
  readonly sourceId: string;
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly status: ActiveJobStatus;
  readonly progressText?: string;
  readonly noticeKey?: string | null;
  /** Recognized or silent media time, as the player counts it. */
  readonly processedRanges?: readonly (readonly [number, number])[];
  /** Timeline offset already added to `processedRanges`. */
  readonly timelineOffsetMs?: number;
  readonly totalDurationMs?: number;
  readonly failedUnits?: number;
  readonly errorCode?: string;
  readonly errorKey?: string;
  readonly failedStage?: FailureStage;
  readonly pendingModelSizeBytes?: number;
  readonly pendingRouteKind?: "direct" | "pivot-en";
  readonly updatedAt: number;
}

export type TabExportIntentStatus = "preparing" | "ready" | "failed";

/**
 * Tab-scoped, session-persisted complete export intent bound to tab revision,
 * media/player identity, source track revision, language, view, and format.
 */
export interface TabExportIntent {
  readonly id: string;
  readonly tabRevision: number;
  readonly mediaIdentity: string;
  readonly sourceId: string | null;
  readonly sourceTrackRevision: string;
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly view: SubtitleViewMode;
  readonly format: SubtitleExportFormat;
  readonly status: TabExportIntentStatus;
  readonly readyFilename?: string;
  readonly errorKey?: string;
  readonly updatedAt: number;
}

export interface TabPanelState {
  readonly tabId: number;
  readonly revision: number;
  readonly pageOrigin: string;
  readonly documentId: string;
  /** `videoPageKey` of the address the players were found at. */
  readonly pageKey?: string;
  readonly selectedSourceKind: "detected" | "generated" | "native" | null;
  readonly selectedSourceId: string | null;
  readonly selectedFilename: string | null;
  /** Immutable originally parsed/recognized track (never overwritten by user edits). */
  readonly recognizedOriginalTrack: SubtitleTrack | null;
  /** Optional user-edited derived track; null when unedited. */
  readonly editedOriginalTrack: SubtitleTrack | null;
  /** Effective original track (`editedOriginalTrack ?? recognizedOriginalTrack`) kept for readers. */
  readonly originalTrack: SubtitleTrack | null;
  readonly translatedTrack: SubtitleTrack | null;
  readonly translationRouteKind: "direct" | "pivot-en" | null;
  readonly translationFailedIds: readonly string[];
  readonly cachedTranslations: Readonly<
    Record<string, CachedTranslationPayload>
  >;
  readonly view: SubtitleViewMode;
  /**
   * The user picked this view. Updates of a job then leave it alone, until
   * the user starts something or other subtitles take over.
   */
  readonly viewChosen?: boolean;
  /**
   * The chosen player's frame is fullscreen and shows the panel meanwhile.
   * Kept here because Chrome may stop the service worker at any time.
   */
  readonly panelInPlayerFrame?: boolean;
  /**
   * Grows whenever the panel changes between the page and a frame, so that late
   * answers, updates and clicks of an earlier change are told apart.
   */
  readonly panelHandover?: number;
  /** `""` means Auto; otherwise normalized BCP-47 tag. */
  readonly sourceLanguage: string;
  /** Detected or known source language hint when `sourceLanguage === ""`. */
  readonly detectedSourceLanguage: string;
  readonly targetLanguage: string;
  /** True when the user explicitly chose `targetLanguage` for the current track. */
  readonly targetLanguageManual?: boolean;
  readonly selectedPlayerId: string | null;
  /** True only after the user explicitly chooses a player. */
  readonly selectedPlayerManual?: boolean;
  /** `playerSourceKey` of the media whose source a search did not settle. */
  readonly unmatchedSource?: string;
  readonly players: readonly VideoPlayer[];
  readonly panelOpen: boolean;
  /** Monotonic counter incremented on explicit user close to block stale async reopens. */
  readonly panelClosedEpoch: number;
  readonly activeJob: TabActiveJob | null;
  readonly exportIntent?: TabExportIntent | null;
  readonly translationStatus: PanelTranslationStatus;
  readonly generationStatus: PanelGenerationStatus;
  readonly updatedAt: number;
}

export const DEFAULT_FLOATING_PANEL_POSITION: FloatingPanelPosition = {
  xRatio: 0.5,
  yRatio: 0.86,
  width: DEFAULT_PANEL_WIDTH,
};

const PANEL_POSITION_KEY = "floatingPanelPosition";
const MAX_CACHED_TRANSLATIONS_PER_TAB = 12;

export const panelStateKey = (tabId: number) => `panelState:${tabId}`;

let stateWriteQueue: Promise<void> = Promise.resolve();
const lastWrittenSignatureByTab = new Map<number, string>();

function enqueueStateWrite<T>(work: () => Promise<T>): Promise<T> {
  const next = stateWriteQueue.then(work);
  stateWriteQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export function createEmptyTabPanelState(
  tabId: number,
  revision: number,
  pageOrigin: string,
  targetLanguage: string = DEFAULT_TARGET_LANGUAGE,
  documentId = "",
): TabPanelState {
  return {
    tabId,
    revision,
    pageOrigin,
    documentId,
    selectedSourceKind: null,
    selectedSourceId: null,
    selectedFilename: null,
    recognizedOriginalTrack: null,
    editedOriginalTrack: null,
    originalTrack: null,
    translatedTrack: null,
    translationRouteKind: null,
    translationFailedIds: [],
    cachedTranslations: {},
    view: "original",
    sourceLanguage: "",
    detectedSourceLanguage: "",
    targetLanguage,
    targetLanguageManual: false,
    selectedPlayerId: null,
    selectedPlayerManual: false,
    players: [],
    panelOpen: false,
    panelClosedEpoch: 0,
    activeJob: null,
    exportIntent: null,
    translationStatus: { state: "idle" },
    generationStatus: { state: "idle" },
    updatedAt: Date.now(),
  };
}

export function isActiveJobRunning(
  job: TabActiveJob | null | undefined,
): boolean {
  if (!job) return false;
  return (
    job.status === "starting" ||
    job.status === "extracting" ||
    job.status === "downloading_stt" ||
    job.status === "generating" ||
    job.status === "detecting_language" ||
    job.status === "downloading_translation" ||
    job.status === "translating"
  );
}

/**
 * Applies incremental cue text deltas onto an existing (or newly seeded)
 * translated `SubtitleTrack` without requiring the runner to serialize and send
 * the entire accumulated subtitle track on every progress batch.
 */
export function applyTranslatedCueDeltas(params: {
  readonly existingTranslated: SubtitleTrack | null;
  readonly sourceTrack: SubtitleTrack | null;
  readonly deltas: readonly { id: string; text: string }[];
  readonly targetLanguage: string;
  readonly sourceLanguage: string;
  readonly routeKind: "direct" | "pivot-en";
}): SubtitleTrack | null {
  const {
    existingTranslated,
    sourceTrack,
    deltas,
    targetLanguage,
    sourceLanguage,
    routeKind,
  } = params;
  if (!sourceTrack || deltas.length === 0) return existingTranslated;
  const deltaMap = new Map<string, string>();
  for (const d of deltas) {
    deltaMap.set(d.id, d.text);
  }

  if (sourceTrack.timing === "untimed") {
    const text = deltaMap.get("text") ?? existingTranslated?.plainText ?? "";
    return {
      ...sourceTrack,
      id: `${sourceTrack.id}:translated:${targetLanguage}`,
      origin: "translated",
      sourceTrackId: sourceTrack.id,
      language: targetLanguage,
      sourceLanguage,
      translationRoute: routeKind,
      timing: "untimed",
      plainText: text,
    };
  }

  const prevById = new Map<string, string>();
  if (
    existingTranslated &&
    existingTranslated.timing === "timed" &&
    existingTranslated.sourceTrackId === sourceTrack.id
  ) {
    for (const cue of existingTranslated.cues) {
      if (cue.text) prevById.set(cue.id, cue.text);
    }
  }
  const mergedCues = sourceTrack.cues.map((cue) => {
    const text = deltaMap.get(cue.id) ?? prevById.get(cue.id) ?? "";
    return { ...cue, text };
  });
  return {
    ...sourceTrack,
    id: `${sourceTrack.id}:translated:${targetLanguage}`,
    origin: "translated",
    sourceTrackId: sourceTrack.id,
    language: targetLanguage,
    sourceLanguage,
    translationRoute: routeKind,
    timing: "timed",
    cues: mergedCues,
    plainText: mergedCues
      .map((c) => c.text)
      .filter(Boolean)
      .join("\n"),
  };
}

/**
 * Transitions tab panel state when starting a new generation job. Clears all
 * source-dependent original/translated subtitle fields so translations from an
 * earlier source can never attach to the newly generated transcript.
 */
export function createGenerationStartingState(
  existing: TabPanelState,
  params: {
    revision: number;
    sourceLanguage: string;
    targetLanguage: string;
    job: TabActiveJob;
    withTranslation: boolean;
    /** The shown subtitles are unfinished and this job goes on with them. */
    resumes?: boolean;
    /** Keep the user's current view unchanged (e.g. export or language change). */
    preserveView?: boolean;
  },
): TabPanelState {
  const keepsTranslation =
    params.resumes &&
    params.withTranslation &&
    existing.translatedTrack?.language === params.targetLanguage;
  return {
    ...existing,
    revision: params.revision,
    ...(params.resumes
      ? {}
      : {
          selectedSourceKind: null,
          selectedSourceId: null,
          selectedFilename: null,
          recognizedOriginalTrack: null,
          editedOriginalTrack: null,
          originalTrack: null,
          detectedSourceLanguage: "",
        }),
    ...(keepsTranslation
      ? {}
      : {
          translatedTrack: null,
          translationRouteKind: null,
          view: params.preserveView
            ? existing.view
            : params.withTranslation
              ? ("translated" as const)
              : ("original" as const),
        }),
    ...(params.preserveView ? {} : { viewChosen: false }),
    translationFailedIds: [],
    sourceLanguage: params.sourceLanguage,
    targetLanguage: params.targetLanguage,
    activeJob: params.job,
    generationStatus: { state: "extracting" },
    translationStatus: params.withTranslation
      ? { state: "translating" }
      : { state: "idle" },
  };
}

/**
 * The view after an update of a job. The translation is what the panel is for,
 * so it is shown as soon as it is on its way. While it cannot be had, the
 * original is better than nothing. A view the user picked stays.
 */
export function viewDuringTranslation(
  current: Pick<TabPanelState, "view" | "viewChosen">,
  next: {
    readonly translatedTrack: SubtitleTrack | null;
    readonly translationStatus: PanelTranslationStatus;
  },
): SubtitleViewMode {
  if (current.viewChosen) return current.view;
  if (next.translatedTrack?.plainText) return "translated";
  switch (next.translationStatus.state) {
    case "detecting":
    case "translating":
      return "translated";
    // A model may take a minute to arrive.
    case "downloading":
    case "needs_consent":
    case "needs_popup":
    case "error":
    // Nothing is being translated, as with subtitles in the viewer's language.
    case "idle":
      return "original";
    default:
      return current.view;
  }
}

/** Finished texts by cue, for a translation that goes on with the rest. */
export function translatedTexts(
  translated: SubtitleTrack | null | undefined,
  source: SubtitleTrack,
  targetLanguage: string,
): Record<string, string> {
  if (
    translated?.timing !== "timed" ||
    source.timing !== "timed" ||
    translated.sourceTrackId !== source.id ||
    !translated.language ||
    normalizeTranslationLanguageTag(translated.language) !==
      normalizeTranslationLanguageTag(targetLanguage)
  ) {
    return {};
  }
  const known = new Set(source.cues.map(({ id }) => id));
  return Object.fromEntries(
    translated.cues
      .filter(({ id, text }) => text.trim() && known.has(id))
      .map(({ id, text }) => [id, text]),
  );
}

/**
 * Keeps an unfinished translation before another language takes its place, so
 * that a return to it goes on where it stopped.
 */
export function rememberPartialTranslation(
  state: TabPanelState,
): TabPanelState["cachedTranslations"] {
  const source = state.originalTrack;
  const { translatedTrack, translationRouteKind, selectedSourceId } = state;
  if (
    !source ||
    !translatedTrack?.plainText ||
    !translatedTrack.language ||
    !translationRouteKind ||
    !selectedSourceId
  ) {
    return state.cachedTranslations;
  }
  const sourceLanguage =
    translatedTrack.sourceLanguage || state.detectedSourceLanguage;
  if (
    findCachedTabTranslation(
      state,
      selectedSourceId,
      source,
      translatedTrack.language,
      sourceLanguage,
    )?.status === "complete"
  ) {
    return state.cachedTranslations;
  }
  return upsertCachedTabTranslation(
    state.cachedTranslations,
    selectedSourceId,
    source,
    {
      sourceTrackRevision: computeTrackContentRevision(source),
      sourceLanguage,
      targetLanguage: translatedTrack.language,
      routeKind: translationRouteKind,
      status: "partial",
      failedIds: state.translationFailedIds,
      translatedTrack,
      updatedAt: Date.now(),
    },
    mediaSessionIdentityForState(state),
  );
}

/**
 * State after the user picks the spoken language as the target. A running
 * generation keeps its job, otherwise its remaining cues would be rejected.
 */
export function sameLanguageState(existing: TabPanelState): TabPanelState {
  const generating =
    isActiveJobRunning(existing.activeJob) &&
    existing.activeJob?.kind !== "translate";
  return {
    ...existing,
    ...(generating
      ? {
          translatedTrack: null,
          translationRouteKind: null,
          translationFailedIds: [],
        }
      : { activeJob: null }),
    // There is nothing to translate, so the original is what to watch.
    view: "original",
    translationStatus: {
      state: "error",
      errorKey: "translationRouteSameLanguage",
    },
  };
}

/**
 * Applies the user's changes to the same cues of a transcript that has grown.
 * Null if there are none, or if they were made to the text as a whole.
 */
export function carryEdits(
  recognized: SubtitleTrack | null,
  edited: SubtitleTrack | null,
  grown: SubtitleTrack,
): SubtitleTrack | null {
  if (
    recognized?.timing !== "timed" ||
    edited?.timing !== "timed" ||
    grown.timing !== "timed"
  ) {
    return null;
  }
  const before = new Map(recognized.cues.map((cue) => [cue.id, cue]));
  const changed = new Map(
    edited.cues
      .filter((cue) => {
        const old = before.get(cue.id);
        return (
          old &&
          (old.text !== cue.text ||
            old.startMs !== cue.startMs ||
            old.endMs !== cue.endMs)
        );
      })
      .map((cue) => [cue.id, cue]),
  );
  let carried = false;
  const cues = grown.cues.map((cue) => {
    const edit = changed.get(cue.id);
    if (!edit || before.get(cue.id)?.text !== cue.text) return cue;
    carried = true;
    const { text, startMs, endMs } = edit;
    return { ...cue, text, startMs, endMs };
  });
  if (!carried) return null;
  return {
    ...grown,
    cues,
    plainText: cues
      .map(({ text }) => text)
      .filter(Boolean)
      .join("\n"),
  };
}

/**
 * Resolves original/translated track fields for an incoming runner job update.
 * When a generation snapshot replaces the active source track without providing
 * a translated track, clears any previous source's translation state.
 */
export function resolveRunnerUpdateTracks(
  existing: TabPanelState,
  update: {
    recognizedTrack?: SubtitleTrack;
    /** The user's version, when a stored transcript is shown again. */
    editedTrack?: SubtitleTrack;
    translatedTrack?: SubtitleTrack | null;
    translationRouteKind?: "direct" | "pivot-en";
    translationFailedIds?: readonly string[];
    filename?: string;
    /** The unfinished transcript that the update goes on with. */
    continuesId?: string;
  },
): {
  recognizedTrack: SubtitleTrack | null;
  editedTrack: SubtitleTrack | null;
  effectiveOriginal: SubtitleTrack | null;
  selectedSourceKind: TabPanelState["selectedSourceKind"];
  selectedSourceId: string | null;
  selectedFilename: string | null;
  translatedTrack: SubtitleTrack | null;
  translationRouteKind: "direct" | "pivot-en" | null;
  translationFailedIds: readonly string[];
} {
  const recognizedTrack =
    update.recognizedTrack ?? existing.recognizedOriginalTrack;
  const editedTrack = update.recognizedTrack
    ? (update.editedTrack ??
      carryEdits(
        existing.recognizedOriginalTrack,
        existing.editedOriginalTrack,
        update.recognizedTrack,
      ))
    : existing.editedOriginalTrack;
  const effectiveOriginal = editedTrack ?? recognizedTrack;

  const selectedSourceKind = update.recognizedTrack
    ? "generated"
    : existing.selectedSourceKind;
  const selectedSourceId = update.recognizedTrack
    ? update.recognizedTrack.id
    : existing.selectedSourceId;
  const selectedFilename = update.filename ?? existing.selectedFilename;

  const sourceReplaced = Boolean(
    update.recognizedTrack &&
      existing.selectedSourceId !== null &&
      update.recognizedTrack.id !== existing.selectedSourceId &&
      update.continuesId !== existing.selectedSourceId,
  );

  const translatedTrack =
    update.translatedTrack !== undefined
      ? update.translatedTrack
      : sourceReplaced
        ? null
        : existing.translatedTrack;
  const translationRouteKind =
    update.translationRouteKind !== undefined
      ? update.translationRouteKind
      : sourceReplaced
        ? null
        : existing.translationRouteKind;
  const translationFailedIds =
    update.translationFailedIds !== undefined
      ? update.translationFailedIds
      : sourceReplaced
        ? []
        : existing.translationFailedIds;

  return {
    recognizedTrack,
    editedTrack,
    effectiveOriginal,
    selectedSourceKind,
    selectedSourceId,
    selectedFilename,
    translatedTrack,
    translationRouteKind,
    translationFailedIds,
  };
}

function trackCharCount(track: SubtitleTrack | null): number {
  if (!track) return 0;
  // The plain text of a timed track only repeats its cues.
  return track.timing === "timed"
    ? track.cues.reduce((sum, cue) => sum + cue.text.length, 0)
    : track.plainText.length;
}

export function sanitizeTrackForSession(
  track: SubtitleTrack | null,
): SubtitleTrack | null {
  if (!track) return null;
  if (trackCharCount(track) > MAX_GENERATED_TRACK_CHARS) return null;
  if (!track.original) return track;
  const { base64: _stripBytes, ...safeOrig } = track.original;
  return { ...track, original: safeOrig };
}

/**
 * Computes a deterministic structural signature of a `TabPanelState` excluding
 * transient `updatedAt` timestamps and stripping raw original bytes.
 */
export function computeTabPanelStateSignature(state: TabPanelState): string {
  const sortedCacheEntries = Object.entries(state.cachedTranslations ?? {})
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, entry]) => [
      key,
      {
        sourceTrackRevision: entry.sourceTrackRevision,
        sourceLanguage: entry.sourceLanguage,
        targetLanguage: entry.targetLanguage,
        routeKind: entry.routeKind,
        status: entry.status,
        failedIds: entry.failedIds,
        translatedTrack: sanitizeTrackForSession(entry.translatedTrack),
      },
    ]);

  const activeJobSig = state.activeJob
    ? {
        ...state.activeJob,
        updatedAt: 0,
      }
    : null;
  const exportIntentSig = state.exportIntent
    ? {
        ...state.exportIntent,
        updatedAt: 0,
      }
    : null;

  return JSON.stringify({
    tabId: state.tabId,
    revision: state.revision,
    pageOrigin: state.pageOrigin,
    documentId: state.documentId,
    pageKey: state.pageKey ?? "",
    selectedSourceKind: state.selectedSourceKind,
    selectedSourceId: state.selectedSourceId,
    selectedFilename: state.selectedFilename,
    recognizedOriginalTrack: sanitizeTrackForSession(
      state.recognizedOriginalTrack,
    ),
    editedOriginalTrack: sanitizeTrackForSession(state.editedOriginalTrack),
    originalTrack: sanitizeTrackForSession(state.originalTrack),
    translatedTrack: sanitizeTrackForSession(state.translatedTrack),
    translationRouteKind: state.translationRouteKind,
    translationFailedIds: state.translationFailedIds,
    cachedTranslations: sortedCacheEntries,
    view: state.view,
    viewChosen: Boolean(state.viewChosen),
    panelInPlayerFrame: Boolean(state.panelInPlayerFrame),
    panelHandover: state.panelHandover ?? 0,
    sourceLanguage: state.sourceLanguage,
    detectedSourceLanguage: state.detectedSourceLanguage,
    targetLanguage: state.targetLanguage,
    targetLanguageManual: Boolean(state.targetLanguageManual),
    selectedPlayerId: state.selectedPlayerId,
    selectedPlayerManual: Boolean(state.selectedPlayerManual),
    ...(state.unmatchedSource
      ? { unmatchedSource: state.unmatchedSource }
      : {}),
    players: state.players,
    panelOpen: state.panelOpen,
    panelClosedEpoch: state.panelClosedEpoch,
    activeJob: activeJobSig,
    exportIntent: exportIntentSig,
    translationStatus: state.translationStatus,
    generationStatus: state.generationStatus,
  });
}

export function translationCacheKey(
  sourceId: string,
  sourceRevision: string,
  targetLanguage: string,
  sourceLanguage?: string,
  sessionIdentity?: string,
): string {
  const normTarget =
    normalizeTranslationLanguageTag(targetLanguage) ?? targetLanguage.trim();
  const normSource = sourceLanguage?.trim()
    ? (normalizeTranslationLanguageTag(sourceLanguage) ?? sourceLanguage.trim())
    : "";
  const sessionPart = sessionIdentity?.trim() ?? "";
  return `${sessionPart}|${sourceId}|${sourceRevision}|${normSource}|${normTarget}`;
}

export function mediaSessionIdentityForState(
  state: Partial<
    Pick<
      TabPanelState,
      "documentId" | "selectedPlayerId" | "pageOrigin" | "players"
    >
  >,
): string {
  const selectedPlayer = state.players?.find(
    (player) => player.id === state.selectedPlayerId,
  );
  const playerIdentity = selectedPlayer?.srcHash
    ? `media:${selectedPlayer.frameId ?? 0}:${selectedPlayer.srcKind ?? "unknown"}:${selectedPlayer.srcHash}`
    : (state.selectedPlayerId ?? "");
  return `${state.pageOrigin ?? ""}:${state.documentId ?? ""}:${playerIdentity}`;
}

/**
 * Verifies that a persisted tab export intent still matches the tab's current
 * revision, media/player identity, source track revision, and requested
 * language so stale or wrong-video/wrong-language downloads can never happen.
 */
export function isExportIntentValidForState(
  intent: TabExportIntent | null | undefined,
  state: TabPanelState,
): boolean {
  if (!intent) return false;
  if (intent.tabRevision !== state.revision) return false;
  if (intent.mediaIdentity !== mediaSessionIdentityForState(state)) {
    return false;
  }
  if (intent.sourceLanguage !== state.sourceLanguage) return false;
  if (
    intent.view === "translated" &&
    !areSameTranslationLanguage(intent.targetLanguage, state.targetLanguage)
  ) {
    return false;
  }
  if (intent.status === "ready") {
    const effectiveOriginal =
      state.editedOriginalTrack ??
      state.originalTrack ??
      state.recognizedOriginalTrack;
    if (!effectiveOriginal) return false;
    if (intent.sourceId !== state.selectedSourceId) return false;
    if (
      intent.sourceTrackRevision !==
      computeTrackContentRevision(effectiveOriginal)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Whether changing `sourceLanguage` on a generated transcript genuinely
 * requires re-recognizing the audio rather than reusing the existing cues.
 */
export function requiresSpeechRerecognition(
  existing: TabPanelState,
  nextSource: string,
): boolean {
  if (nextSource === existing.sourceLanguage) return false;
  const hasGenerated =
    existing.selectedSourceKind === "generated" ||
    (isActiveJobRunning(existing.activeJob) &&
      existing.activeJob?.kind !== "translate");
  if (!hasGenerated) return false;
  const recognized = existing.recognizedOriginalTrack ?? existing.originalTrack;
  const actualOut = recognized?.generated?.outputLanguage
    ? normalizeTranslationLanguageTag(recognized.generated.outputLanguage)
    : recognized?.language
      ? normalizeTranslationLanguageTag(recognized.language)
      : existing.detectedSourceLanguage
        ? normalizeTranslationLanguageTag(existing.detectedSourceLanguage)
        : null;
  if (!nextSource) {
    return recognized?.generated?.languageMode === "manual";
  }
  if (!actualOut) return true;
  return !isSameSpokenLanguage(nextSource, actualOut);
}

/**
 * Whether a committed language change should automatically start or update
 * translation without requiring a manual Translate button.
 */
export function shouldAutoTranslateAfterLanguageChange(
  before: TabPanelState,
  after: TabPanelState,
  cachedStatus: CachedTranslationPayload["status"] | undefined,
): boolean {
  const targetChanged = after.targetLanguage !== before.targetLanguage;
  const sourceChanged = after.sourceLanguage !== before.sourceLanguage;
  const { activeJob } = before;
  if (isActiveJobRunning(activeJob) && activeJob?.kind !== "translate") {
    return targetChanged && activeJob?.kind === "generate-and-translate";
  }
  return (
    after.originalTrack !== null &&
    cachedStatus !== "complete" &&
    (targetChanged || sourceChanged)
  );
}

/**
 * The view after a language change. A view the user picked stays. Otherwise a
 * finished translation is shown, as a new one would be: the original may be in
 * view only because the language before could not be translated.
 */
export function viewAfterLanguageChange(
  existing: Pick<TabPanelState, "view" | "viewChosen">,
  hasTranslation: boolean,
): SubtitleViewMode {
  return hasTranslation && !existing.viewChosen ? "translated" : existing.view;
}

/**
 * What to show for the chosen view. Without any translation, one that failed or
 * waits for a download leaves the original readable instead of nothing.
 */
export function displayedSubtitleView(state: TabPanelState): SubtitleViewMode {
  const blocked =
    state.translationStatus.state === "error" ||
    state.translationStatus.state === "needs_consent";
  return state.view === "translated" && !state.translatedTrack && blocked
    ? "original"
    : state.view;
}

/**
 * Explicit overlay closure stops viewing-only jobs (and always stops
 * selected-tab listening), while preserving a separately requested complete
 * export intent for direct/readable media.
 */
export function shouldStopJobOnOverlayClose(state: TabPanelState): boolean {
  const job = state.activeJob;
  if (
    !isActiveJobRunning(job) &&
    job?.status !== "needs_stt_consent" &&
    job?.status !== "needs_translation_consent"
  ) {
    return false;
  }
  const listening = Boolean(job?.sourceId.startsWith("tab-audio:"));
  if (listening) return true;
  const keepsExport =
    state.exportIntent?.status === "preparing" &&
    isExportIntentValidForState(state.exportIntent, state);
  return !keepsExport;
}

/**
 * Distinguishes ready-to-display partial translations from fully translated
 * tracks (for example after explicit cancellation or partial cue failures).
 */
export function isTranslationIncomplete(state: TabPanelState): boolean {
  const effectiveOriginal =
    state.editedOriginalTrack ??
    state.originalTrack ??
    state.recognizedOriginalTrack;
  if (!effectiveOriginal || !state.translatedTrack) return false;
  if (state.translationFailedIds.length > 0) return true;
  if (
    effectiveOriginal.timing === "timed" &&
    state.translatedTrack.timing === "timed"
  ) {
    const done = new Set(
      state.translatedTrack.cues
        .filter((cue) => cue.text.trim())
        .map((cue) => cue.id),
    );
    return effectiveOriginal.cues.some(
      (cue) => cue.text.trim() && !done.has(cue.id),
    );
  }
  return (
    Boolean(effectiveOriginal.plainText.trim()) &&
    !state.translatedTrack.plainText.trim()
  );
}

/**
 * Resolves the underlying audio resource ID for a generated transcript without
 * mistaking a standalone translation job's `sourceId` (a subtitle track ID)
 * for an audio resource ID.
 */
export function resolveGeneratedAudioResourceId(
  state: Pick<TabPanelState, "activeJob" | "recognizedOriginalTrack">,
): string | null {
  if (state.activeJob && state.activeJob.kind !== "translate") {
    return state.activeJob.sourceId;
  }
  return state.recognizedOriginalTrack?.generated?.sourceAudioId ?? null;
}

export function findCachedTabTranslation(
  state: Pick<TabPanelState, "cachedTranslations"> &
    Partial<
      Pick<TabPanelState, "documentId" | "selectedPlayerId" | "pageOrigin">
    >,
  sourceId: string | null,
  activeSourceTrack: SubtitleTrack | null,
  targetLanguage: string,
  effectiveSourceLanguage?: string,
): CachedTranslationPayload | null {
  if (!sourceId || !activeSourceTrack) return null;
  const revision = computeTrackContentRevision(activeSourceTrack);
  const reqSource = (
    effectiveSourceLanguage ||
    activeSourceTrack.language ||
    ""
  ).trim();
  const normReq = reqSource
    ? (normalizeTranslationLanguageTag(reqSource) ?? reqSource)
    : "";
  const sessionId = mediaSessionIdentityForState(state);

  // Prefer exact key matching session identity + resolved source language.
  const exactKey = translationCacheKey(
    sourceId,
    revision,
    targetLanguage,
    normReq,
    sessionId,
  );
  const legacySessionId = `${state.pageOrigin ?? ""}:${state.documentId ?? ""}:${state.selectedPlayerId ?? ""}`;
  const legacyKey = translationCacheKey(
    sourceId,
    revision,
    targetLanguage,
    normReq,
    legacySessionId,
  );
  let entry =
    state.cachedTranslations[exactKey] ?? state.cachedTranslations[legacyKey];
  if (!entry) {
    // Fallback lookup across entries matching sourceId + revision + target + source
    // (supports cache hits when sourceLanguage was previously inferred or callers omit session metadata).
    const normTarget =
      normalizeTranslationLanguageTag(targetLanguage) ?? targetLanguage.trim();
    entry = Object.entries(state.cachedTranslations).find(([k, v]) => {
      if (v.sourceTrackRevision !== revision) return false;
      const vTarget =
        normalizeTranslationLanguageTag(v.targetLanguage) ??
        v.targetLanguage.trim();
      if (vTarget !== normTarget) return false;
      if (
        !k.includes(`|${sourceId}|${revision}|`) &&
        !k.startsWith(`${sourceId}|${revision}|`)
      ) {
        return false;
      }
      if (
        sessionId !== "::" &&
        k.split("|").length >= 5 &&
        !k.startsWith(`${sessionId}|`)
      ) {
        return false;
      }
      if (normReq) {
        const vSource =
          normalizeTranslationLanguageTag(v.sourceLanguage) ??
          v.sourceLanguage.trim();
        if (vSource && vSource !== normReq) return false;
      }
      return true;
    })?.[1];
  }
  if (!entry) return null;
  if (normReq) {
    const normEntry =
      normalizeTranslationLanguageTag(entry.sourceLanguage) ??
      entry.sourceLanguage.trim();
    if (normEntry && normReq !== normEntry) return null;
  }
  return entry;
}

export function upsertCachedTabTranslation(
  existing: Readonly<Record<string, CachedTranslationPayload>>,
  sourceId: string,
  activeSourceTrack: SubtitleTrack,
  entry: CachedTranslationPayload,
  sessionIdentity?: string,
): Readonly<Record<string, CachedTranslationPayload>> {
  const sanitizedTrack = sanitizeTrackForSession(entry.translatedTrack);
  if (!sanitizedTrack) return existing;
  const revision = computeTrackContentRevision(activeSourceTrack);
  const normSource = entry.sourceLanguage.trim()
    ? (normalizeTranslationLanguageTag(entry.sourceLanguage) ??
      entry.sourceLanguage.trim())
    : "";
  const normTarget =
    normalizeTranslationLanguageTag(entry.targetLanguage) ??
    entry.targetLanguage;
  const key = translationCacheKey(
    sourceId,
    revision,
    normTarget,
    normSource,
    sessionIdentity,
  );
  const cleanEntry: CachedTranslationPayload = {
    sourceTrackRevision: revision,
    sourceLanguage: normSource || entry.sourceLanguage,
    targetLanguage: normTarget,
    routeKind: entry.routeKind,
    status: entry.status,
    failedIds: [...entry.failedIds],
    translatedTrack: sanitizedTrack,
    updatedAt: entry.updatedAt || Date.now(),
  };
  const merged = Object.entries(existing).filter(([k]) => k !== key);
  merged.push([key, cleanEntry]);
  merged.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  return Object.fromEntries(merged.slice(0, MAX_CACHED_TRANSLATIONS_PER_TAB));
}

/**
 * Validates whether an incoming job progress/completion update is fresh for the
 * authoritative tab state. Rejects stale revisions, superseded job IDs, or
 * updates targeting a different player/source.
 */
export function isStaleJobUpdate(
  current: TabPanelState,
  update: {
    readonly tabRevision: number;
    readonly jobId: string;
    readonly playerId?: string | null;
  },
): boolean {
  if (!current.activeJob || current.activeJob.jobId !== update.jobId) {
    return true;
  }
  // Not `current.revision`: the service worker counts anew after a restart,
  // which must not cut off a job that went on meanwhile.
  if (update.tabRevision !== current.activeJob.tabRevision) return true;
  if (
    current.activeJob.status === "cancelled" ||
    current.activeJob.status === "completed" ||
    current.activeJob.status === "error"
  ) {
    return true;
  }
  if (
    update.playerId !== undefined &&
    current.activeJob.playerId !== null &&
    update.playerId !== null &&
    update.playerId !== current.activeJob.playerId
  ) {
    return true;
  }
  return false;
}

export function hydrateTabPanelState(
  raw: TabPanelState | null | undefined,
): TabPanelState | null {
  if (!raw || typeof raw !== "object") return null;
  const hydratedOriginal =
    raw.originalTrack ??
    raw.editedOriginalTrack ??
    raw.recognizedOriginalTrack ??
    null;
  if (hydratedOriginal !== raw.originalTrack) {
    return { ...raw, originalTrack: hydratedOriginal };
  }
  return raw;
}

export async function getTabPanelState(
  tabId: number,
): Promise<TabPanelState | null> {
  try {
    if (typeof chrome === "undefined" || !chrome.storage?.session) return null;
    const key = panelStateKey(tabId);
    const data = await chrome.storage.session.get(key);
    return hydrateTabPanelState(data[key] as TabPanelState | undefined);
  } catch {
    return null;
  }
}

const playerFrameId = (state: TabPanelState): number =>
  state.players.find(({ id }) => id === state.selectedPlayerId)?.frameId ?? 0;

/** The one frame that may show the panel: the page itself is 0. */
export const panelHostFrameId = (state: TabPanelState): number =>
  state.panelInPlayerFrame ? playerFrameId(state) : 0;

/**
 * Keeps who shows the panel right when `next` was made from an older state, or
 * another player is chosen: a fullscreen frame shows only its own player's.
 */
export function withPanelOwner(
  previous: TabPanelState | null | undefined,
  next: TabPanelState,
): TabPanelState {
  if (!previous) return next;
  const handover = previous.panelHandover ?? 0;
  const owned =
    (next.panelHandover ?? 0) < handover
      ? {
          ...next,
          panelInPlayerFrame: Boolean(previous.panelInPlayerFrame),
          panelHandover: handover,
        }
      : next;
  return previous.panelInPlayerFrame &&
    owned.panelInPlayerFrame &&
    playerFrameId(owned) !== playerFrameId(previous)
    ? returnPanelToPage(owned)
    : owned;
}

export const returnPanelToPage = (state: TabPanelState): TabPanelState =>
  state.panelInPlayerFrame
    ? {
        ...state,
        panelInPlayerFrame: false,
        panelHandover: (state.panelHandover ?? 0) + 1,
      }
    : state;

/** Whether a click comes from the panel the user is meant to see. */
export const isCurrentPanel = (
  state: TabPanelState,
  senderFrameId: number,
  panel: PanelIdentity | undefined,
): boolean =>
  senderFrameId === panelHostFrameId(state) &&
  panel?.revision === state.revision &&
  panel.closedEpoch === state.panelClosedEpoch &&
  panel.handover === (state.panelHandover ?? 0);

export interface SaveTabPanelStateResult {
  readonly ok: boolean;
  readonly state: TabPanelState;
  readonly quotaFallback?: boolean;
  readonly skippedUnchanged?: boolean;
}

/**
 * What to show after a reply. Its state was taken before it was sent, so a
 * change that storage has already told about is not undone by it.
 */
export function panelStateAfterReply(
  current: TabPanelState | null,
  reply: TabPanelState | null,
): TabPanelState | null {
  return current && reply && reply.updatedAt < current.updatedAt
    ? current
    : reply;
}

export async function saveTabPanelState(
  tabId: number,
  state: TabPanelState,
): Promise<SaveTabPanelStateResult> {
  const recognized = sanitizeTrackForSession(
    state.recognizedOriginalTrack ?? state.originalTrack,
  );
  const edited = sanitizeTrackForSession(state.editedOriginalTrack);
  const effectiveOriginal = edited ?? recognized;

  const sanitized: TabPanelState = {
    ...state,
    recognizedOriginalTrack: recognized,
    editedOriginalTrack: edited,
    originalTrack: effectiveOriginal,
    translatedTrack: sanitizeTrackForSession(state.translatedTrack),
    updatedAt: Date.now(),
  };

  // Deduplicate `originalTrack` on disk (it is always `editedOriginalTrack ?? recognizedOriginalTrack`)
  // so session storage writes stay ~33-50% smaller for long subtitle tracks.
  const storageRecord: TabPanelState = {
    ...sanitized,
    originalTrack: null,
  };
  // Subtitles too long to keep must not vanish as if they had been saved.
  if (
    (!effectiveOriginal &&
      (state.editedOriginalTrack ??
        state.recognizedOriginalTrack ??
        state.originalTrack)) ||
    (state.editedOriginalTrack && !edited) ||
    (state.translatedTrack && !sanitized.translatedTrack)
  ) {
    return { ok: false, state: sanitized };
  }
  const signature = computeTabPanelStateSignature(sanitized);

  return enqueueStateWrite(async (): Promise<SaveTabPanelStateResult> => {
    if (typeof chrome === "undefined" || !chrome.storage?.session) {
      return { ok: true, state: sanitized };
    }
    if (lastWrittenSignatureByTab.get(tabId) === signature) {
      return { ok: true, state: sanitized, skippedUnchanged: true };
    }
    try {
      await chrome.storage.session.set({
        [panelStateKey(tabId)]: storageRecord,
      });
      lastWrittenSignatureByTab.set(tabId, signature);
      return { ok: true, state: sanitized };
    } catch {
      // Explicit quota fallback: drop secondary caches before retrying and report clearly.
      const minimal: TabPanelState = {
        ...sanitized,
        cachedTranslations: {},
      };
      const minimalStorage: TabPanelState = {
        ...minimal,
        originalTrack: null,
      };
      try {
        await chrome.storage.session.set({
          [panelStateKey(tabId)]: minimalStorage,
        });
        lastWrittenSignatureByTab.set(
          tabId,
          computeTabPanelStateSignature(minimal),
        );
        return { ok: true, state: minimal, quotaFallback: true };
      } catch {
        return { ok: false, state: sanitized };
      }
    }
  });
}

export async function clearTabPanelState(tabId: number): Promise<void> {
  lastWrittenSignatureByTab.delete(tabId);
  await enqueueStateWrite(async () => {
    if (typeof chrome === "undefined" || !chrome.storage?.session) return;
    await chrome.storage.session.remove(panelStateKey(tabId));
  });
}

export function resetTabPanelStateWriteCache(): void {
  lastWrittenSignatureByTab.clear();
}

export function clampPanelDimensions(params: {
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  readonly viewportWidth?: number | undefined;
  readonly viewportHeight?: number | undefined;
  readonly margin?: number | undefined;
}): { readonly width: number; readonly height?: number } {
  const margin = params.margin ?? 8;
  const maxW =
    typeof params.viewportWidth === "number" &&
    Number.isFinite(params.viewportWidth) &&
    params.viewportWidth > 0
      ? Math.max(
          MIN_PANEL_WIDTH,
          Math.min(
            MAX_PANEL_WIDTH,
            Math.floor(params.viewportWidth - margin * 2),
          ),
        )
      : MAX_PANEL_WIDTH;
  const rawW =
    typeof params.width === "number" && Number.isFinite(params.width)
      ? Math.round(params.width)
      : DEFAULT_PANEL_WIDTH;
  const width = Math.min(maxW, Math.max(MIN_PANEL_WIDTH, rawW));

  if (
    typeof params.height === "number" &&
    Number.isFinite(params.height) &&
    params.height > 0
  ) {
    const maxH =
      typeof params.viewportHeight === "number" &&
      Number.isFinite(params.viewportHeight) &&
      params.viewportHeight > 0
        ? Math.max(
            MIN_PANEL_HEIGHT,
            Math.min(MAX_PANEL_HEIGHT, Math.floor(params.viewportHeight * 0.6)),
          )
        : MAX_PANEL_HEIGHT;
    const height = Math.min(
      maxH,
      Math.max(MIN_PANEL_HEIGHT, Math.round(params.height)),
    );
    return { width, height };
  }
  return { width };
}

export function clampPanelFontSize(fontSize: number | undefined): number {
  if (typeof fontSize !== "number" || !Number.isFinite(fontSize)) {
    return DEFAULT_PANEL_FONT_SIZE;
  }
  return Math.min(
    MAX_PANEL_FONT_SIZE,
    Math.max(MIN_PANEL_FONT_SIZE, Math.round(fontSize)),
  );
}

/**
 * Computes subtitle typography from panel geometry only. Width controls
 * proportional scaling; a height fit estimate keeps two subtitle lines inside
 * short panels. Cue text is excluded so typography does not jump between cues.
 */
export function computeResponsiveFontSize(params: {
  readonly width: number;
  readonly height?: number | undefined;
}): number {
  const w = Math.min(
    MAX_PANEL_WIDTH,
    Math.max(
      MIN_PANEL_WIDTH,
      Number.isFinite(params.width) ? params.width : DEFAULT_PANEL_WIDTH,
    ),
  );
  let base = DEFAULT_PANEL_FONT_SIZE * (w / DEFAULT_PANEL_WIDTH);
  if (
    typeof params.height === "number" &&
    Number.isFinite(params.height) &&
    params.height > 0
  ) {
    const h = Math.min(
      MAX_PANEL_HEIGHT,
      Math.max(MIN_PANEL_HEIGHT, params.height),
    );
    const toolbarHeight = w < 400 ? 60 : 33;
    const availableBodyHeight = Math.max(0, h - toolbarHeight - 26);
    const maxFitForHeight = availableBodyHeight / (2 * 1.45);
    if (base > maxFitForHeight) base = Math.floor(maxFitForHeight);
  }

  return clampPanelFontSize(Math.round(base));
}

export function clampPanelPosition(
  pos: Partial<FloatingPanelPosition> | null | undefined,
): FloatingPanelPosition {
  const xRatio =
    typeof pos?.xRatio === "number" && Number.isFinite(pos.xRatio)
      ? Math.min(1, Math.max(0, pos.xRatio))
      : DEFAULT_FLOATING_PANEL_POSITION.xRatio;
  const yRatio =
    typeof pos?.yRatio === "number" && Number.isFinite(pos.yRatio)
      ? Math.min(1, Math.max(0, pos.yRatio))
      : DEFAULT_FLOATING_PANEL_POSITION.yRatio;
  const dims = clampPanelDimensions({
    width: pos?.width,
    height: pos?.height,
  });
  return {
    xRatio,
    yRatio,
    width: dims.width,
    ...(dims.height !== undefined ? { height: dims.height } : {}),
  };
}

export async function getFloatingPanelPosition(): Promise<FloatingPanelPosition> {
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      const data = await chrome.storage.local.get(PANEL_POSITION_KEY);
      const saved = data[PANEL_POSITION_KEY] as
        | Partial<FloatingPanelPosition>
        | undefined;
      if (saved && typeof saved === "object") {
        return clampPanelPosition(saved);
      }
    }
  } catch {
    // Fall back to default position.
  }
  return DEFAULT_FLOATING_PANEL_POSITION;
}

export async function saveFloatingPanelPosition(
  position: FloatingPanelPosition,
): Promise<void> {
  const clamped = clampPanelPosition(position);
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      await chrome.storage.local.set({ [PANEL_POSITION_KEY]: clamped });
    }
  } catch {
    // Ignore storage failures in test environments.
  }
}
