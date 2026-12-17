import type {
  CachedTranslationPayload,
  SubtitleTrack,
} from "../../types/subtitle";
import {
  DEFAULT_TARGET_LANGUAGE,
  normalizeTranslationLanguageTag,
} from "../ai/languages";
import {
  computeTrackContentRevision,
  MAX_GENERATED_TRACK_CHARS,
} from "../stt/history";
import type { VideoPlayer } from "./players";

export type SubtitleViewMode = "original" | "translated";

export interface FloatingPanelPosition {
  readonly xRatio: number;
  readonly yRatio: number;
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
  readonly generatedThroughMs?: number;
  readonly translatedThroughMs?: number;
  readonly totalDurationMs?: number;
  readonly errorCode?: string;
  readonly errorKey?: string;
  readonly pendingModelSizeBytes?: number;
  readonly pendingRouteKind?: "direct" | "pivot-en";
  readonly updatedAt: number;
}

export interface TabPanelState {
  readonly tabId: number;
  readonly revision: number;
  readonly pageOrigin: string;
  readonly documentId: string;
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
  /** `""` means Auto; otherwise normalized BCP-47 tag. */
  readonly sourceLanguage: string;
  /** Detected or known source language hint when `sourceLanguage === ""`. */
  readonly detectedSourceLanguage: string;
  readonly targetLanguage: string;
  readonly selectedPlayerId: string | null;
  readonly players: readonly VideoPlayer[];
  readonly panelOpen: boolean;
  /** Monotonic counter incremented on explicit user close to block stale async reopens. */
  readonly panelClosedEpoch: number;
  readonly activeJob: TabActiveJob | null;
  readonly translationStatus: PanelTranslationStatus;
  readonly generationStatus: PanelGenerationStatus;
  readonly updatedAt: number;
}

export const DEFAULT_FLOATING_PANEL_POSITION: FloatingPanelPosition = {
  xRatio: 0.5,
  yRatio: 0.86,
};

const PANEL_POSITION_KEY = "floatingPanelPosition";
const MAX_CACHED_TRANSLATIONS_PER_TAB = 12;

export const panelStateKey = (tabId: number) => `panelState:${tabId}`;

let stateWriteQueue: Promise<void> = Promise.resolve();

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
    selectedPlayerId: null,
    players: [],
    panelOpen: false,
    panelClosedEpoch: 0,
    activeJob: null,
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
  },
): TabPanelState {
  return {
    ...existing,
    revision: params.revision,
    selectedSourceKind: null,
    selectedSourceId: null,
    selectedFilename: null,
    recognizedOriginalTrack: null,
    editedOriginalTrack: null,
    originalTrack: null,
    translatedTrack: null,
    translationRouteKind: null,
    translationFailedIds: [],
    detectedSourceLanguage: "",
    view: "original",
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
 * Resolves original/translated track fields for an incoming runner job update.
 * When a generation snapshot replaces the active source track without providing
 * a translated track, clears any previous source's translation state.
 */
export function resolveRunnerUpdateTracks(
  existing: TabPanelState,
  update: {
    recognizedTrack?: SubtitleTrack;
    translatedTrack?: SubtitleTrack | null;
    translationRouteKind?: "direct" | "pivot-en";
    translationFailedIds?: readonly string[];
    filename?: string;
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
    ? null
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
      update.recognizedTrack.id !== existing.selectedSourceId,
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
  const cueChars =
    track.timing === "timed"
      ? track.cues.reduce((sum, cue) => sum + cue.text.length, 0)
      : 0;
  return track.plainText.length + cueChars;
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
        coveredThroughMs: entry.coveredThroughMs,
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

  return JSON.stringify({
    tabId: state.tabId,
    revision: state.revision,
    pageOrigin: state.pageOrigin,
    documentId: state.documentId,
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
    sourceLanguage: state.sourceLanguage,
    detectedSourceLanguage: state.detectedSourceLanguage,
    targetLanguage: state.targetLanguage,
    selectedPlayerId: state.selectedPlayerId,
    players: state.players,
    panelOpen: state.panelOpen,
    panelClosedEpoch: state.panelClosedEpoch,
    activeJob: activeJobSig,
    translationStatus: state.translationStatus,
    generationStatus: state.generationStatus,
  });
}

export function translationCacheKey(
  sourceId: string,
  sourceRevision: string,
  targetLanguage: string,
): string {
  const normTarget =
    normalizeTranslationLanguageTag(targetLanguage) ?? targetLanguage.trim();
  return `${sourceId}|${sourceRevision}|${normTarget}`;
}

export function findCachedTabTranslation(
  state: Pick<TabPanelState, "cachedTranslations">,
  sourceId: string | null,
  activeSourceTrack: SubtitleTrack | null,
  targetLanguage: string,
  effectiveSourceLanguage?: string,
): CachedTranslationPayload | null {
  if (!sourceId || !activeSourceTrack) return null;
  const revision = computeTrackContentRevision(activeSourceTrack);
  const key = translationCacheKey(sourceId, revision, targetLanguage);
  const entry = state.cachedTranslations[key];
  if (!entry) return null;
  const reqSource = (
    effectiveSourceLanguage ||
    activeSourceTrack.language ||
    ""
  ).trim();
  if (reqSource) {
    const normReq = normalizeTranslationLanguageTag(reqSource) ?? reqSource;
    const normEntry =
      normalizeTranslationLanguageTag(entry.sourceLanguage) ??
      entry.sourceLanguage.trim();
    if (normReq !== normEntry) return null;
  }
  return entry;
}

export function upsertCachedTabTranslation(
  existing: Readonly<Record<string, CachedTranslationPayload>>,
  sourceId: string,
  activeSourceTrack: SubtitleTrack,
  entry: CachedTranslationPayload,
): Readonly<Record<string, CachedTranslationPayload>> {
  const sanitizedTrack = sanitizeTrackForSession(entry.translatedTrack);
  if (!sanitizedTrack) return existing;
  const revision = computeTrackContentRevision(activeSourceTrack);
  const key = translationCacheKey(sourceId, revision, entry.targetLanguage);
  const cleanEntry: CachedTranslationPayload = {
    sourceTrackRevision: revision,
    sourceLanguage: entry.sourceLanguage,
    targetLanguage:
      normalizeTranslationLanguageTag(entry.targetLanguage) ??
      entry.targetLanguage,
    routeKind: entry.routeKind,
    status: entry.status,
    coveredThroughMs: entry.coveredThroughMs,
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
  if (update.tabRevision !== current.revision) return true;
  if (!current.activeJob || current.activeJob.jobId !== update.jobId) {
    return true;
  }
  if (
    current.activeJob.status === "cancelled" ||
    current.activeJob.status === "completed" ||
    current.activeJob.status === "error"
  ) {
    return true;
  }
  if (
    update.playerId !== undefined &&
    current.selectedPlayerId !== null &&
    update.playerId !== null &&
    update.playerId !== current.selectedPlayerId
  ) {
    return true;
  }
  return false;
}

export async function getTabPanelState(
  tabId: number,
): Promise<TabPanelState | null> {
  try {
    if (typeof chrome === "undefined" || !chrome.storage?.session) return null;
    const key = panelStateKey(tabId);
    const data = await chrome.storage.session.get(key);
    const value = data[key];
    return value && typeof value === "object" ? (value as TabPanelState) : null;
  } catch {
    return null;
  }
}

export interface SaveTabPanelStateResult {
  readonly ok: boolean;
  readonly state: TabPanelState;
  readonly quotaFallback?: boolean;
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

  return enqueueStateWrite(async (): Promise<SaveTabPanelStateResult> => {
    if (typeof chrome === "undefined" || !chrome.storage?.session) {
      return { ok: true, state: sanitized };
    }
    try {
      await chrome.storage.session.set({ [panelStateKey(tabId)]: sanitized });
      return { ok: true, state: sanitized };
    } catch {
      // Explicit quota fallback: drop secondary caches before retrying and report clearly.
      const minimal: TabPanelState = {
        ...sanitized,
        cachedTranslations: {},
      };
      try {
        await chrome.storage.session.set({ [panelStateKey(tabId)]: minimal });
        return { ok: true, state: minimal, quotaFallback: true };
      } catch {
        return { ok: false, state: sanitized };
      }
    }
  });
}

export async function clearTabPanelState(tabId: number): Promise<void> {
  await enqueueStateWrite(async () => {
    if (typeof chrome === "undefined" || !chrome.storage?.session) return;
    await chrome.storage.session.remove(panelStateKey(tabId));
  });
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
  return { xRatio, yRatio };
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
