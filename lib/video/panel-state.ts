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
    | "error";
  readonly progressText?: string;
  readonly errorKey?: string;
}

export interface TabPanelState {
  readonly tabId: number;
  readonly revision: number;
  readonly pageOrigin: string;
  readonly selectedSourceKind: "detected" | "generated" | null;
  readonly selectedSourceId: string | null;
  readonly selectedFilename: string | null;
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
): TabPanelState {
  return {
    tabId,
    revision,
    pageOrigin,
    selectedSourceKind: null,
    selectedSourceId: null,
    selectedFilename: null,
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
    translationStatus: { state: "idle" },
    generationStatus: { state: "idle" },
    updatedAt: Date.now(),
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
 * transient `updatedAt` timestamps and stripping raw original bytes so popup
 * writes and storage-change echoes compare identically and never trigger sync loops.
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

  return JSON.stringify({
    tabId: state.tabId,
    revision: state.revision,
    pageOrigin: state.pageOrigin,
    selectedSourceKind: state.selectedSourceKind,
    selectedSourceId: state.selectedSourceId,
    selectedFilename: state.selectedFilename,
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

export async function saveTabPanelState(
  tabId: number,
  state: TabPanelState,
): Promise<TabPanelState> {
  const sanitized: TabPanelState = {
    ...state,
    originalTrack: sanitizeTrackForSession(state.originalTrack),
    translatedTrack: sanitizeTrackForSession(state.translatedTrack),
    updatedAt: Date.now(),
  };
  await enqueueStateWrite(async () => {
    if (typeof chrome === "undefined" || !chrome.storage?.session) return;
    try {
      await chrome.storage.session.set({ [panelStateKey(tabId)]: sanitized });
    } catch {
      // Quota fallback: drop cached translations before retrying.
      const minimal: TabPanelState = {
        ...sanitized,
        cachedTranslations: {},
      };
      await chrome.storage.session
        .set({ [panelStateKey(tabId)]: minimal })
        .catch(() => undefined);
    }
  });
  return sanitized;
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
