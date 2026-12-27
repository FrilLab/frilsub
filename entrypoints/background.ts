import {
  ACTIVATION_KEY,
  HOST_ACCESS,
  hasCrossSiteAccess,
  validActivation,
} from "../lib/activation";
import {
  areSameTranslationLanguage,
  getTranslationPreferences,
  isSameSpokenLanguage,
  normalizeTranslationLanguageTag,
  resolveDefaultTargetLanguage,
  resolveSourceLanguage,
  saveSourceTargetPreference,
} from "../lib/ai/languages";
import { detectLanguageWithoutModel } from "../lib/ai/subtitle-language";
import {
  describeVideoElementMedia,
  detectAudioResource,
  isReplayableAudio,
} from "../lib/audio/detector";
import {
  createPageBlobEntry,
  type PageBlobPart,
  readBlobInDocument,
} from "../lib/audio/page-blob";
import {
  type ManifestMatch,
  type ManifestSubtitleRendition,
  matchManifestToDuration,
} from "../lib/audio/segmented-vod";
import {
  addAudioResource,
  clearTabAudioResources,
  findAudioResource,
  getTabAudioResources,
  sanitizeAudioEntry,
} from "../lib/audio/storage";
import {
  canListenToPlayer,
  createTabAudioEntry,
  TAB_AUDIO_PERMISSION,
  tabAudioId,
} from "../lib/audio/tab-audio";
import { isAudioResourceScopedToPlayer } from "../lib/audio/validation";
import { NO_END } from "../lib/audio/windowed-decoder";
import { setTabAppearance } from "../lib/badge";
import {
  createCaptureListener,
  releaseUnpairedCaptureAccess,
} from "../lib/capture-listener";
import {
  addSite,
  canCapture,
  getDetectionSettings,
  saveDetectionSettings,
} from "../lib/detection-state";
import { diagnose } from "../lib/diagnostics";
import { wasListeningNoticeAccepted } from "../lib/listening-notice";
import {
  isExtensionMessage,
  isPanelClockMessage,
  isPanelRuntimeMessage,
  isRunnerRuntimeMessage,
} from "../lib/messaging";
import { videoPageKey } from "../lib/page-key";
import {
  hasHostAccess,
  isReplayable,
  isSafeSubtitleMime,
  webOrigin,
} from "../lib/permissions";
import { formatProgressText, RUNNER_PORT } from "../lib/runner/host";
import { createRunnerLauncher, isRunnerUrl } from "../lib/runner/launcher";
import {
  addSubtitle,
  clearTab,
  excludeSubtitle,
  findSubtitle,
  getTabSubtitles,
  recordSubtitleStreamSegments,
  setSubtitleStatus,
} from "../lib/storage";
import {
  clearDetectedGeneratedTranscripts,
  clearTabGeneratedTranscripts,
  computeTrackContentRevision,
  findMatchingCachedTranslation,
  getTabGeneratedTranscripts,
  isBroadcastRecord,
  removeGeneratedTranscript,
  saveGeneratedTranscript,
  saveGeneratedTranslation,
  updateGeneratedTranscriptEdit,
} from "../lib/stt/history";
import { isAutoSpeechLanguage } from "../lib/stt/languages";
import { detectSubtitle } from "../lib/subtitles/detector";
import { evaluateTabExportCoverage } from "../lib/subtitles/export-coverage";
import { buildExportFile } from "../lib/subtitles/export-file";
import {
  fetchSubtitle,
  isPermanentFetchFailure,
} from "../lib/subtitles/fetcher";
import {
  encodeSubtitleBytes,
  parseSubtitleTrack,
} from "../lib/subtitles/parser";
import {
  createDerivedTimedTrack,
  createUntimedSubtitleTrack,
  serializeSubtitleTrack,
} from "../lib/subtitles/serializer";
import {
  assessSubtitleOwnership,
  validateNativeSubtitleTrack,
  validateParsedSubtitleContent,
} from "../lib/subtitles/validation";
import { createTabRevisions } from "../lib/tab-revisions";
import { initializeUiLocale, uiMessage, watchUiLocale } from "../lib/ui-locale";
import {
  audioActionHistory,
  isAcquisitionFailure,
  isFailureStage,
  lastFailureStageOf,
  mayBeCaptions,
  panelHintForAudioAction,
  playerSourceKey,
  resolveAudioAction,
} from "../lib/video/audio-action";
import {
  captionsAfterPress,
  pressCaptionButtonInDocument,
  reachesFarEnough,
  releaseCaptionButtonInDocument,
} from "../lib/video/caption-button";
import {
  hasMedia,
  watchForReturningVideoInDocument,
  withHiddenPlayers,
} from "../lib/video/hidden-players";
import {
  filterGeneratedTranscriptsForPlayer,
  filterSubtitlesForPlayer,
  resolveTabMediaCapability,
} from "../lib/video/media-capability";
import {
  type FloatingPanelPayload,
  getFloatingPanelStatus,
  isFrameFullscreenInDocument,
  openOrUpdateFloatingPanel,
  type PanelEmptyHintKind,
  type PanelSource,
  pushFloatingPanelUpdate,
  reportPanelClockInDocument,
  stopOtherPanels,
  stopVideoOverlay,
} from "../lib/video/overlay";
import { buildFloatingPanelPayload } from "../lib/video/panel-payload";
import {
  applyTranslatedCueDeltas,
  clearTabPanelState,
  computeProgressPercent,
  createEmptyTabPanelState,
  createGenerationStartingState,
  findCachedTabTranslation,
  getFloatingPanelPosition,
  getTabPanelState,
  isActiveJobRunning,
  isCurrentPanel,
  isExportIntentValidForState,
  isStaleJobUpdate,
  isTranslationIncomplete,
  mediaSessionIdentityForState,
  type PanelGenerationStatus,
  type PanelTranslationStatus,
  panelHostFrameId,
  rememberPartialTranslation,
  requiresSpeechRerecognition,
  resolveGeneratedAudioResourceId,
  resolveRunnerUpdateTracks,
  returnPanelToPage,
  sameLanguageState,
  saveFloatingPanelPosition,
  saveTabPanelState,
  shouldAutoTranslateAfterLanguageChange,
  shouldStopJobOnOverlayClose,
  type TabActiveJob,
  type TabExportIntent,
  type TabPanelState,
  translatedTexts,
  upsertCachedTabTranslation,
  viewAfterLanguageChange,
  viewDuringTranslation,
  withPanelOwner,
} from "../lib/video/panel-state";
import { reportPlaybackInDocument } from "../lib/video/playback-clock";
import {
  type DiscoveredPageMedia,
  filterMeaningfulVideoPlayers,
  findPageMedia,
  hasSameVerifiedMediaIdentity,
  isProtectionElsewhere,
  listMediaRequestsInDocument,
  seekVideoPlayer,
  selectPreferredVideoPlayer,
  type VideoPlayer,
} from "../lib/video/players";
import {
  checkPageSafeForAutoReloadInDocument,
  clearTabReloadRecovery,
  evaluateReloadRecoveryEligibility,
  getTabReloadRecovery,
  saveTabReloadRecovery,
} from "../lib/video/reload-recovery";
import type { AudioEntry } from "../types/audio";
import type {
  CachedTranslationPayload,
  CancelledGeneration,
  ExtensionMessage,
  PanelClockMessage,
  PanelIdentity,
  PanelRuntimeMessage,
  PopupStreamIdRequest,
  RunnerRuntimeMessage,
  SubtitlePreviewContent,
} from "../types/subtitle";

const MAX_IN_FLIGHT = 2;
const requests = new Map<AbortController, number>();
const revisions = createTabRevisions();
// Nothing is compared or stored before the revisions of an earlier service
// worker are back.
let queue: Promise<void> = revisions.ready;

/** The page that runs subtitle jobs. */
const runner = createRunnerLauncher();
/** Tabs whose job was started from the floating panel, which cannot ask. */
const panelStartedTabs = new Set<number>();

/**
 * Clicks on "Generate subtitles" that wait for a video its page has taken away:
 * first for the video, then for the popup, if the tab has to be heard.
 */
const waitingStarts = new Map<
  number,
  {
    readonly at: number;
    readonly allowSttModelDownload: boolean;
    readonly waitsFor: "video" | "popup";
  }
>();
/** Shorter than Chrome lets an idle service worker live. */
const WAITING_START_MS = 25_000;

/**
 * Jobs of a click that also covers listening. If their file turns out to be
 * unreadable after the popup has closed, the popup opens again to listen.
 */
const mayListenInstead = new Map<
  number,
  { readonly jobId: unknown; readonly allowSttModelDownload: boolean }
>();

/** Tabs whose click is looking for captions or sound right now. */
const startingTabs = new Map<number, symbol>();

function waitingStart(tabId: number, waitsFor: "video" | "popup") {
  const start = waitingStarts.get(tabId);
  return start?.waitsFor === waitsFor &&
    Date.now() - start.at < WAITING_START_MS
    ? start
    : undefined;
}

/** Chrome forgets an unused stream ID after about ten seconds. */
const STREAM_ID_LIFETIME_MS = 8_000;
/** A tab's sound as granted by the click on "listen", to be used once. */
let clickedStream: {
  readonly tabId: number;
  readonly streamId: string;
  readonly at: number;
} | null = null;

/** Panel state without any subtitles, for when another video took over. */
const NO_SUBTITLES = {
  selectedSourceKind: null,
  selectedSourceId: null,
  selectedFilename: null,
  recognizedOriginalTrack: null,
  editedOriginalTrack: null,
  originalTrack: null,
  translatedTrack: null,
  translationRouteKind: null,
  translationFailedIds: [],
  view: "original",
  viewChosen: false,
  detectedSourceLanguage: "",
  exportIntent: null,
} as const satisfies Partial<TabPanelState>;

function revisionFor(tabId: number): number {
  return revisions.current(tabId);
}

function serial<T>(operation: () => Promise<T>): Promise<T> {
  const next = queue.then(operation);
  queue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function invalidate(tabId?: number) {
  revisions.invalidate(tabId);
  for (const [controller, id] of requests) {
    if (tabId === undefined || id === tabId) controller.abort();
  }
}

/**
 * Lets the user answer a model download from a click, which Chrome requires:
 * in the popup, or in the runner tab of an older Chrome. Only called after the
 * user asked for it in the panel. Where neither opens, the panel says what to do.
 */
async function showConsent(tabId: number): Promise<void> {
  if (!(await runner.showTab())) await openPopup(tabId);
}

async function isPopupOpen(windowId?: number): Promise<boolean> {
  if (typeof chrome.runtime.getContexts !== "function") return false;
  const open = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.POPUP],
    ...(windowId === undefined ? {} : { windowIds: [windowId] }),
  });
  return open.length > 0;
}

/** Whether the page that sent a message is still there to get the reply. */
async function isStillOpen(documentId: string | undefined): Promise<boolean> {
  // Such a Chrome cannot open the popup again either.
  if (!documentId || typeof chrome.runtime.getContexts !== "function") {
    return true;
  }
  const open = await chrome.runtime.getContexts({ documentIds: [documentId] });
  return open.length > 0;
}

/** Opens the toolbar popup on this tab, where Chrome allows it. */
async function openPopup(tabId: number): Promise<boolean> {
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (!tab?.active || typeof chrome.action.openPopup !== "function") {
    return false;
  }
  if (await isPopupOpen(tab.windowId)) return true;
  return chrome.action.openPopup({ windowId: tab.windowId }).then(
    () => true,
    () => false,
  );
}

/** Told when finished subtitles are only on screen and may be lost. */
const NOT_STORED = "subtitlesNotStored";

/** Ends jobs whose page is gone, so that none is shown as running forever. */
async function endLostJobs(): Promise<void> {
  const data = await chrome.storage.session.get(null).catch(() => ({}));
  const running = Object.entries(data as Record<string, TabPanelState>).filter(
    ([key, state]) =>
      /^panelState:\d+$/.test(key) && isActiveJobRunning(state?.activeJob),
  );
  if (running.length === 0) return;
  const alive = (await runner.ping())?.jobIds ?? [];
  for (const [key, state] of running) {
    if (!state.activeJob || alive.includes(state.activeJob.jobId)) continue;
    const failure = { errorKey: "runnerStopped" } as const;
    const failed = { state: "error", ...failure } as const;
    await persistAndPushPanelState(Number(key.slice(11)), {
      ...state,
      activeJob: { ...state.activeJob, status: "error", ...failure },
      ...(state.activeJob.kind === "translate"
        ? { translationStatus: failed }
        : {
            generationStatus: failed,
            translationStatus: {
              state: state.translatedTrack ? "ready" : "idle",
            },
          }),
    });
  }
}

async function cancelRunnerJob(
  tabId?: number,
  jobId?: string,
): Promise<CancelledGeneration | null> {
  if (tabId !== undefined) {
    panelStartedTabs.delete(tabId);
    waitingStarts.delete(tabId);
    mayListenInstead.delete(tabId);
    const reply = (await chrome.runtime
      .sendMessage({
        type: "RUNNER_CANCEL_JOB",
        tabId,
        ...(jobId ? { jobId } : {}),
      })
      .catch(() => null)) as { partial?: CancelledGeneration | null } | null;
    return reply?.partial ?? null;
  }
  panelStartedTabs.clear();
  waitingStarts.clear();
  mayListenInstead.clear();
  const data = await chrome.storage.session.get(null).catch(() => ({}));
  for (const key of Object.keys(data)) {
    if (/^panelState:\d+$/.test(key)) {
      const id = Number(key.slice(11));
      await chrome.runtime
        .sendMessage({ type: "RUNNER_CANCEL_JOB", tabId: id })
        .catch(() => undefined);
    }
  }
  return null;
}

/** Stops a job the user cancelled, keeping the subtitles already finished. */
async function cancelJobKeepingProgress(
  tabId: number,
  jobId?: string,
  keepExportIntent = false,
): Promise<TabPanelState | null> {
  const partial = await cancelRunnerJob(tabId, jobId);
  const existing = await getTabPanelState(tabId);
  if (!existing) return null;
  const tracks = partial
    ? resolveRunnerUpdateTracks(existing, {
        recognizedTrack: partial.recognizedTrack,
        filename: partial.filename,
        ...(partial.continuesId ? { continuesId: partial.continuesId } : {}),
      })
    : null;
  const record = partial
    ? await saveGeneratedTranscript(
        tabId,
        partial.recognizedTrack,
        partial.filename,
        {
          status: "partial",
          completedRanges: partial.completedRanges,
          failedChunkIndices: partial.failedChunkIndices,
          ...(partial.cacheIdentity
            ? { cacheIdentity: partial.cacheIdentity }
            : {}),
          ...(tracks?.editedTrack ? { editedTrack: tracks.editedTrack } : {}),
          ...(partial.translation ? { translation: partial.translation } : {}),
          ...(partial.continuesId ? { continuesId: partial.continuesId } : {}),
        },
      )
    : null;
  const partialTranslation =
    Boolean(existing.translatedTrack) && isTranslationIncomplete(existing);
  return {
    ...existing,
    ...(tracks
      ? {
          selectedSourceKind: tracks.selectedSourceKind,
          selectedSourceId: tracks.selectedSourceId,
          selectedFilename: tracks.selectedFilename,
          recognizedOriginalTrack: tracks.recognizedTrack,
          editedOriginalTrack: tracks.editedTrack,
          originalTrack: tracks.effectiveOriginal,
        }
      : {}),
    cachedTranslations: rememberPartialTranslation(existing),
    view: existing.translatedTrack ? existing.view : "original",
    activeJob: null,
    ...(keepExportIntent ? {} : { exportIntent: null }),
    generationStatus: {
      state: "idle",
      ...(partial && !record ? { noticeKey: NOT_STORED } : {}),
    },
    translationStatus: existing.translatedTrack
      ? {
          state: "ready",
          ...(partialTranslation
            ? {
                progress: {
                  stage: "partially_completed" as const,
                  percent: null,
                },
              }
            : {}),
        }
      : { state: "idle" },
  };
}

function i18nMessage(key: string, fallback: string): string {
  try {
    const val = uiMessage(key);
    return val || fallback;
  } catch {
    return fallback;
  }
}

async function computePanelHintAndCapability(
  tabId: number,
  state: TabPanelState,
): Promise<{
  readonly hintKind: PanelEmptyHintKind;
  readonly canGenerateAudio: boolean;
  readonly canResume: boolean;
  readonly canOpenPopup: boolean;
  readonly isStarting?: boolean;
  readonly sources: readonly PanelSource[];
}> {
  const origin = await authorizedOrigin(tabId);
  const canOpenPopup = typeof chrome.action.openPopup === "function";
  if (!origin) {
    return {
      hintKind: "detection_off",
      canGenerateAudio: false,
      canResume: false,
      canOpenPopup,
      sources: [],
    };
  }
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  const currentRevision = revisionFor(tabId);
  const [rawAudio, rawSubtitles, generatedTranscripts] = await Promise.all([
    getTabAudioResources(tabId),
    getTabSubtitles(tabId),
    getTabGeneratedTranscripts(tabId),
  ]);
  const audioResources = rawAudio
    .filter((entry) => entry.pageOrigin === origin)
    .map(sanitizeAudioEntry);
  const subtitles = rawSubtitles.filter((entry) => entry.pageOrigin === origin);
  const meaningfulPlayers = filterMeaningfulVideoPlayers(state.players);
  const selectedPlayer =
    meaningfulPlayers.find((p) => p.id === state.selectedPlayerId) ??
    selectPreferredVideoPlayer(meaningfulPlayers);
  const scopedGenerated = filterGeneratedTranscriptsForPlayer(
    generatedTranscripts,
    selectedPlayer,
    audioResources,
    meaningfulPlayers.length,
    { documentId: state.documentId, documentRevision: currentRevision },
  );
  const capability = resolveTabMediaCapability({
    origin,
    tabUrl: tab?.url ?? null,
    documentId: state.documentId,
    documentRevision: currentRevision,
    subtitles,
    generatedTranscripts,
    audioResources,
    players: meaningfulPlayers,
    selectedPlayer,
  });
  const effectiveOriginal =
    state.editedOriginalTrack ??
    state.originalTrack ??
    state.recognizedOriginalTrack;
  const action = resolveAudioAction({
    mediaAvailability: capability.mediaAvailability,
    selectedPlayer,
    ...audioActionHistory(state),
  });
  return {
    ...panelHintForAudioAction(action, {
      hasOriginal: Boolean(effectiveOriginal),
      hasCandidates:
        capability.subtitleCount > 0 || capability.generatedCount > 0,
    }),
    canResume:
      action.kind === "generate" &&
      state.selectedSourceKind === "generated" &&
      scopedGenerated.some(
        ({ id, status }) =>
          id === state.selectedSourceId && status === "partial",
      ),
    canOpenPopup,
    isStarting:
      startingTabs.has(tabId) ||
      waitingStart(tabId, "video") !== undefined ||
      waitingStart(tabId, "popup") !== undefined,
    sources: [
      ...filterSubtitlesForPlayer(subtitles, selectedPlayer, {
        allPlayers: meaningfulPlayers,
        playerCount: meaningfulPlayers.length,
        tabUrl: tab?.url ?? null,
        documentId: state.documentId,
        documentRevision: currentRevision,
      })
        .filter(mayBeCaptions)
        .map(({ id, name }) => ({
          kind: "subtitle" as const,
          id,
          label: name,
        })),
      ...scopedGenerated.map(({ id, filename, recognizedTrack }) => ({
        kind: "generated" as const,
        id,
        label: recognizedTrack.generated?.sourceAudioName ?? filename,
      })),
      ...(action.kind === "select" && !effectiveOriginal
        ? action.candidates.map(({ id, name }) => ({
            kind: "media" as const,
            id,
            label: name,
          }))
        : []),
    ],
  };
}

const playerFrameIds = (...states: readonly (TabPanelState | null)[]) =>
  states.flatMap((state) => state?.players.map((p) => p.frameId ?? 0) ?? []);

/**
 * Shows the panel where it belongs and closes every other one. Returns false
 * without any panel: one that is closed is never opened again.
 */
async function movePanel(
  tabId: number,
  payload: FloatingPanelPayload,
  state: TabPanelState,
): Promise<boolean> {
  const frames = [...new Set([0, ...playerFrameIds(state)])];
  const found = await Promise.all(
    frames.map((frameId) => getFloatingPanelStatus(tabId, frameId)),
  );
  if (!found.some(({ open }) => open)) return false;
  // The page's own panel stays, hidden: it notices the end of fullscreen.
  await stopOtherPanels(tabId, [0, payload.hostFrameId], frames);
  return openOrUpdateFloatingPanel(tabId, payload).catch(() => false);
}

/** Whether the player's frame is what fills the screen, or is within it. */
async function isPlayerFrameFullscreen(
  tabId: number,
  frameId: number,
  fullscreenIndex: number | undefined,
): Promise<boolean> {
  const [result] = await chrome.scripting
    .executeScript({
      target: { tabId, frameIds: [frameId] },
      func: isFrameFullscreenInDocument,
      args: [fullscreenIndex ?? null],
    })
    .catch(() => []);
  return result?.result === true;
}

/**
 * Passes the clock of the chosen player, in a frame, to the panel shown by
 * the page itself. False stops the report.
 */
async function relayPanelClock(
  tabId: number,
  frameId: number,
  frameOrigin: string | null,
  message: PanelClockMessage,
): Promise<boolean> {
  // The panel itself says whether it still needs the clock: the popup shows
  // it before the state records it as open.
  const state = await getTabPanelState(tabId);
  const player = state?.players.find(({ id }) => id === message.playerId);
  if (
    !state ||
    !player ||
    player.id !== state.selectedPlayerId ||
    frameId === 0 ||
    (player.frameId ?? 0) !== frameId ||
    (player.frameOrigin ?? state.pageOrigin) !== frameOrigin
  ) {
    return false;
  }
  const reply = (await chrome.tabs
    .sendMessage(
      tabId,
      {
        type: "FRILSUB_PANEL_CLOCK",
        playerId: message.playerId,
        event: message.event,
        clock: message.clock,
      },
      { frameId: 0 },
    )
    .catch(() => null)) as { ok?: boolean } | null;
  return reply?.ok === true;
}

async function panelPayloadFor(
  tabId: number,
  state: TabPanelState,
): Promise<FloatingPanelPayload> {
  await initializeUiLocale();
  const [position, hintInfo] = await Promise.all([
    getFloatingPanelPosition(),
    computePanelHintAndCapability(tabId, state),
  ]);
  return buildFloatingPanelPayload(
    state,
    position,
    hintInfo.hintKind,
    hintInfo,
  );
}

async function persistAndPushPanelState(
  tabId: number,
  nextState: TabPanelState,
): Promise<{
  ok: boolean;
  panelState: TabPanelState;
  panelPushFailed?: boolean;
}> {
  const previous = await getTabPanelState(tabId);
  const saved = await saveTabPanelState(
    tabId,
    withPanelOwner(previous, nextState),
  );
  if (!saved.ok) {
    return { ok: false, panelState: saved.state };
  }
  if (!saved.state.panelOpen) {
    return { ok: true, panelState: saved.state };
  }
  if (
    previous &&
    (previous.panelHandover ?? 0) !== (saved.state.panelHandover ?? 0)
  ) {
    await stopOtherPanels(
      tabId,
      [0, panelHostFrameId(saved.state)],
      playerFrameIds(previous, saved.state),
    );
  }
  const payload = await panelPayloadFor(tabId, saved.state);
  if (
    !(await pushFloatingPanelUpdate(tabId, payload)) &&
    !(await movePanel(tabId, payload, saved.state))
  ) {
    // Reconcile stored visibility with actual DOM controller status so we never
    // report the panel as active when it is not mounted.
    const live = await getFloatingPanelStatus(tabId, payload.hostFrameId);
    if (!live.open && saved.state.panelInPlayerFrame) {
      // The fullscreen frame is gone or was loaded again.
      return persistAndPushPanelState(tabId, returnPanelToPage(saved.state));
    }
    if (!live.open) {
      const reconciled: TabPanelState = {
        ...saved.state,
        panelOpen: false,
      };
      const resaved = await saveTabPanelState(tabId, reconciled);
      return {
        ok: resaved.ok,
        panelState: resaved.state,
        panelPushFailed: true,
      };
    }
  }
  return { ok: true, panelState: saved.state };
}

async function getOrCreatePanelState(
  tabId: number,
  origin: string,
): Promise<TabPanelState> {
  const existing = await getTabPanelState(tabId);
  if (existing && existing.pageOrigin === origin) {
    return existing;
  }
  const prefs = await getTranslationPreferences();
  const base = createEmptyTabPanelState(
    tabId,
    revisionFor(tabId),
    origin,
    prefs.fixedTarget || prefs.globalTarget,
  );
  return {
    ...base,
    sourceLanguage: prefs.autoDetectSource ? "" : prefs.defaultSourceLanguage,
  };
}

async function resetCapture(clearActivation = true, clearAllGenerated = true) {
  await cancelRunnerJob();
  const tabs = await chrome.tabs.query({});
  await Promise.all(
    tabs.map((tab) =>
      tab.id === undefined ? Promise.resolve() : stopVideoOverlay(tab.id),
    ),
  );
  const data = await chrome.storage.session.get(null);
  const subtitleKeys = Object.keys(data).filter((key) => /^tab:\d+$/.test(key));
  const streamPartKeys = Object.keys(data).filter((key) =>
    /^tabStreamParts:\d+$/.test(key),
  );
  const audioKeys = Object.keys(data).filter((key) =>
    /^audioTab:\d+$/.test(key),
  );
  const generatedKeys = Object.keys(data).filter((key) =>
    /^generatedTab:\d+$/.test(key),
  );
  const panelKeys = Object.keys(data).filter((key) =>
    /^panelState:\d+$/.test(key),
  );
  const reloadKeys = Object.keys(data).filter((key) =>
    /^reloadRecovery:\d+$/.test(key),
  );
  await chrome.storage.session.remove([
    ...subtitleKeys,
    ...streamPartKeys,
    ...audioKeys,
    ...panelKeys,
    ...reloadKeys,
    ...(clearAllGenerated ? generatedKeys : []),
    "captureScope",
    ...(clearActivation ? [ACTIVATION_KEY] : []),
  ]);
  if (!clearAllGenerated) {
    await Promise.all(
      generatedKeys.map((key) =>
        clearDetectedGeneratedTranscripts(Number(key.slice(13))),
      ),
    );
  }
  await Promise.all(
    subtitleKeys.map((key) => setTabAppearance(Number(key.slice(4)), false, 0)),
  );
}

async function authorizedOrigin(tabId: number): Promise<string | undefined> {
  const settings = await getDetectionSettings();
  if (!settings.enabled || !(await hasCrossSiteAccess())) return undefined;
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (!tab) return undefined;
  const origin = webOrigin(tab.url);
  if (
    !origin ||
    !canCapture(settings, origin) ||
    (tab.pendingUrl && webOrigin(tab.pendingUrl) !== origin) ||
    !(await hasHostAccess(origin))
  )
    return undefined;
  return origin;
}

async function cancelPendingForTab(tabId: number) {
  const data = await chrome.storage.session.get(ACTIVATION_KEY);
  const pending = data[ACTIVATION_KEY];
  if (validActivation(pending) && pending.tabId === tabId)
    await chrome.storage.session.remove(ACTIVATION_KEY);
}

async function completeActivation() {
  const data = await chrome.storage.session.get(ACTIVATION_KEY);
  const pending = data[ACTIVATION_KEY];
  if (!validActivation(pending)) {
    if (pending) await chrome.storage.session.remove(ACTIVATION_KEY);
    return;
  }
  if (!(await capture.sync())) return;
  const tab = await chrome.tabs.get(pending.tabId).catch(() => undefined);
  if (
    !tab?.active ||
    tab.pendingUrl ||
    webOrigin(tab.url) !== pending.origin ||
    !(await hasHostAccess(pending.origin))
  ) {
    await chrome.storage.session.remove(ACTIVATION_KEY);
    return;
  }
  const settings = await getDetectionSettings();
  await saveDetectionSettings(
    addSite({ ...settings, enabled: true }, pending.origin),
  );
  await chrome.storage.session.remove(ACTIVATION_KEY);
  await refreshAllActions();
}

async function stateFor(tabId: number) {
  await initializeUiLocale();
  const settings = await getDetectionSettings();
  const tab = await chrome.tabs.get(tabId);
  const origin = webOrigin(tab.url);
  const crossSiteGranted = await hasCrossSiteAccess();
  const granted =
    crossSiteGranted &&
    !!origin &&
    (!tab.pendingUrl || webOrigin(tab.pendingUrl) === origin) &&
    (await hasHostAccess(origin));
  const allowed = !!origin && settings.sites.includes(origin);
  const active = settings.enabled && granted && allowed;
  const subtitles = active
    ? (await getTabSubtitles(tabId)).filter(
        (entry) => entry.pageOrigin === origin,
      )
    : [];
  const audioResources = active
    ? (await getTabAudioResources(tabId))
        .filter((entry) => entry.pageOrigin === origin)
        .map(sanitizeAudioEntry)
    : [];
  const generatedTranscripts = await getTabGeneratedTranscripts(tabId);
  const existingPanelState = await getTabPanelState(tabId);
  const panelState =
    existingPanelState && existingPanelState.pageOrigin === (origin ?? "")
      ? existingPanelState
      : null;
  const reloadRec = await getTabReloadRecovery(tabId);
  const reloadRecoveryAttempts =
    reloadRec && reloadRec.origin === (origin ?? "") ? reloadRec.attempts : 0;
  await setTabAppearance(tabId, active, subtitles.length);
  return {
    ok: true,
    enabled: settings.enabled,
    allowed,
    granted,
    crossSiteGranted,
    origin,
    tabRevision: revisionFor(tabId),
    subtitles,
    audioResources,
    generatedTranscripts,
    panelState,
    continuesListening: waitingStart(tabId, "popup") !== undefined,
    reloadRecoveryAttempts,
  };
}

async function refreshAllActions() {
  const tabs = await chrome.tabs.query({});
  await Promise.all(
    tabs.map((tab) =>
      tab.id === undefined
        ? Promise.resolve()
        : stateFor(tab.id).catch(() => undefined),
    ),
  );
}

async function reconcileCapture() {
  if (await capture.sync()) {
    await completeActivation();
  } else {
    invalidate();
    const settings = await getDetectionSettings();
    if (settings.enabled || settings.sites.length)
      await saveDetectionSettings({ enabled: false, sites: [] });
    await resetCapture(false);
    const pending = await chrome.storage.session.get(ACTIVATION_KEY);
    if (!validActivation(pending[ACTIVATION_KEY]))
      await releaseUnpairedCaptureAccess();
  }
  await refreshAllActions();
}

/** Accepts requests made by the page itself or by an iframe the user authorized. */
async function isPageRequest(
  details: { readonly initiator?: string; readonly frameId: number },
  origin: string,
): Promise<boolean> {
  const initiator = webOrigin(details.initiator);
  if (!initiator) return false;
  return (
    initiator === origin ||
    (details.frameId > 0 && (await hasHostAccess(initiator)))
  );
}

const capture = createCaptureListener((details): undefined => {
  if (details.tabId < 0) return;
  const headerValue = (name: string) =>
    details.responseHeaders?.find(
      (header) => header.name.toLowerCase() === name,
    )?.value ?? "";
  const contentType = headerValue("content-type");

  if (
    details.type === "sub_frame" &&
    details.statusCode >= 200 &&
    details.statusCode !== 204 &&
    (details.statusCode < 300 || details.statusCode >= 400) &&
    !/^\s*attachment/i.test(headerValue("content-disposition"))
  ) {
    // The frame of the chosen player goes to another page; Chrome tells
    // nothing about that when only the tab's own address is watched.
    void serial(async () => {
      const state = await getTabPanelState(details.tabId);
      const player = state?.players.find(
        ({ id }) => id === state.selectedPlayerId,
      );
      if (!player || player.frameId !== details.frameId) return;
      const tab = await chrome.tabs.get(details.tabId);
      invalidate(details.tabId);
      await forgetPage(details.tabId, tab.url);
    }).catch(() => undefined);
    return;
  }

  if (isReplayable(details.method, details.statusCode, details.type)) {
    if (isSafeSubtitleMime(contentType)) {
      const candidate = detectSubtitle(details.url, contentType);
      if (candidate && webOrigin(details.url)) {
        const observed = revisions.observe(details.tabId);
        void serial(async () => {
          const observedRevision = await observed;
          const origin = await authorizedOrigin(details.tabId);
          if (
            !origin ||
            !(await isPageRequest(details, origin)) ||
            !(await hasHostAccess(details.url)) ||
            observedRevision !== revisionFor(details.tabId)
          )
            return;
          const added = await addSubtitle(details.tabId, {
            id: crypto.randomUUID(),
            url: details.url,
            name: candidate.name,
            format: candidate.format,
            contentType,
            detectedAt: Date.now(),
            pageOrigin: origin,
            frameId: details.frameId,
            documentRevision: observedRevision,
            sourceKind: "network",
          });
          if (added) {
            await stateFor(details.tabId);
            const openPanel = await getTabPanelState(details.tabId);
            if (openPanel?.panelOpen) {
              await persistAndPushPanelState(details.tabId, openPanel);
            }
          }
        }).catch(() => undefined);
        return;
      }
    }
  }

  if (isReplayableAudio(details.method, details.statusCode, details.type)) {
    const audioCandidate = detectAudioResource(
      details.url,
      contentType,
      headerValue("content-length") || undefined,
      headerValue("content-range") || undefined,
      { initiatorType: details.type },
    );
    if (!audioCandidate || !webOrigin(details.url)) return;
    const observed = revisions.observe(details.tabId);
    void serial(async () => {
      const observedRevision = await observed;
      const origin = await authorizedOrigin(details.tabId);
      if (
        !origin ||
        !(await isPageRequest(details, origin)) ||
        !(await hasHostAccess(details.url)) ||
        observedRevision !== revisionFor(details.tabId)
      )
        return;
      await addAudioResource(details.tabId, {
        id: crypto.randomUUID(),
        url: details.url,
        urlHash: audioCandidate.urlHash,
        canonicalPath: audioCandidate.canonicalPath,
        name: audioCandidate.name,
        format: audioCandidate.format,
        kind: audioCandidate.kind,
        contentType,
        contentLength: audioCandidate.contentLength,
        timelineOffsetMs: audioCandidate.timelineOffsetMs,
        detectedAt: Date.now(),
        pageOrigin: origin,
        frameId: details.frameId,
        documentRevision: observedRevision,
        ...(audioCandidate.unsupportedReason
          ? { unsupportedReason: audioCandidate.unsupportedReason }
          : {}),
      });
      const openPanel = await getTabPanelState(details.tabId);
      if (openPanel?.panelOpen) {
        await persistAndPushPanelState(details.tabId, openPanel);
      }
    }).catch(() => undefined);
  }
});

async function startTranslationForTab(
  tabId: number,
  options: {
    allowTranslationDownload?: boolean;
    focusRunnerForConsent?: boolean;
    preserveView?: boolean;
  } = {},
): Promise<Record<string, unknown>> {
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  const origin = webOrigin(tab?.url);
  if (!origin) return { ok: false, error: "invalidTab" };

  const existing = await getOrCreatePanelState(tabId, origin);
  const effectiveSourceTrack =
    existing.editedOriginalTrack ??
    existing.originalTrack ??
    existing.recognizedOriginalTrack;
  if (!effectiveSourceTrack || !existing.selectedSourceId) {
    return { ok: false, error: "subtitleUnavailable" };
  }

  const effectiveSourceLang = resolveSourceLanguage({
    explicitSourceLanguage: existing.sourceLanguage,
    trackLanguage: effectiveSourceTrack.language,
    detectedSourceLanguage: existing.detectedSourceLanguage,
  });

  // Handle identical source and target languages gracefully without starting a job.
  if (
    effectiveSourceLang &&
    areSameTranslationLanguage(effectiveSourceLang, existing.targetLanguage)
  ) {
    const next = sameLanguageState(existing);
    const res = await persistAndPushPanelState(tabId, next);
    if (next.activeJob) {
      await chrome.runtime
        .sendMessage({
          type: "RUNNER_SET_TRANSLATION",
          tabId,
          jobId: next.activeJob.jobId,
          targetLanguage: null,
          allowTranslationDownload: false,
        })
        .catch(() => undefined);
    }
    return {
      ok: false,
      error: "translationRouteSameLanguage",
      panelState: res.panelState,
    };
  }

  // 1. Check tab session cache & generated cache first (instant reuse, 0 ms STT).
  let cached = findCachedTabTranslation(
    existing,
    existing.selectedSourceId,
    effectiveSourceTrack,
    existing.targetLanguage,
    effectiveSourceLang,
  );
  if (!cached && existing.selectedSourceKind === "generated") {
    const generated = await getTabGeneratedTranscripts(tabId);
    const record = generated.find((r) => r.id === existing.selectedSourceId);
    if (record) {
      cached = findMatchingCachedTranslation(
        record,
        effectiveSourceTrack,
        existing.targetLanguage,
        effectiveSourceLang,
      );
    }
  }
  // What is translated already is shown at once and not translated again.
  const known = [existing.translatedTrack, cached?.translatedTrack].find(
    (track) =>
      Object.keys(
        translatedTexts(track, effectiveSourceTrack, existing.targetLanguage),
      ).length > 0,
  );
  if (cached && cached.status === "complete") {
    const baseNext: TabPanelState = {
      ...existing,
      translatedTrack: cached.translatedTrack,
      translationRouteKind: cached.routeKind,
      translationFailedIds: [...cached.failedIds],
      view:
        options.preserveView || existing.viewChosen
          ? existing.view
          : "translated",
      activeJob: null,
      translationStatus: { state: "ready" },
    };
    const next = await reconcileExportIntent(tabId, baseNext, {
      jobEnded: true,
    });
    const res = await persistAndPushPanelState(tabId, next);
    return { ok: res.ok, fromCache: true, panelState: res.panelState };
  }

  // A running generation job changes its own translation, keeping its speech
  // recognition progress instead of being replaced.
  const running = existing.activeJob;
  if (running && isActiveJobRunning(running) && running.kind !== "translate") {
    if (
      running.kind === "generate-and-translate" &&
      running.targetLanguage === existing.targetLanguage &&
      (existing.translationStatus.state === "translating" ||
        existing.translationStatus.state === "downloading")
    ) {
      return {
        ok: true,
        deduplicated: true,
        jobId: running.jobId,
        panelState: existing,
      };
    }
    if (options.focusRunnerForConsent) panelStartedTabs.add(tabId);
    else panelStartedTabs.delete(tabId);
    const res = await persistAndPushPanelState(tabId, {
      ...existing,
      activeJob: {
        ...running,
        kind: "generate-and-translate",
        targetLanguage: existing.targetLanguage,
      },
      translatedTrack: null,
      translationRouteKind: null,
      translationFailedIds: [],
      view:
        options.preserveView || existing.viewChosen
          ? existing.view
          : "translated",
      translationStatus: {
        state: "translating",
        progress: { stage: "preparing", percent: null },
      },
    });
    await chrome.runtime
      .sendMessage({
        type: "RUNNER_SET_TRANSLATION",
        tabId,
        jobId: running.jobId,
        targetLanguage: existing.targetLanguage,
        allowTranslationDownload: Boolean(options.allowTranslationDownload),
      })
      .catch(() => undefined);
    return { ok: res.ok, jobId: running.jobId, panelState: res.panelState };
  }

  // 2. Deduplicate identical in-flight translation requests across popup/panel/background.
  if (
    isActiveJobRunning(existing.activeJob) &&
    existing.activeJob?.kind === "translate" &&
    existing.activeJob.tabRevision === revisionFor(tabId) &&
    existing.activeJob.sourceId === existing.selectedSourceId &&
    existing.activeJob.sourceLanguage === existing.sourceLanguage &&
    existing.activeJob.targetLanguage === existing.targetLanguage
  ) {
    return {
      ok: true,
      deduplicated: true,
      jobId: existing.activeJob.jobId,
      panelState: existing,
    };
  }

  // Enforce single active job per tab by cancelling any superseded job.
  if (isActiveJobRunning(existing.activeJob)) {
    await cancelRunnerJob(tabId, existing.activeJob?.jobId);
  }

  const jobId = `tr:${tabId}:${crypto.randomUUID()}`;
  const rev = revisionFor(tabId);
  const job: TabActiveJob = {
    jobId,
    kind: "translate",
    tabRevision: rev,
    documentId: existing.documentId,
    playerId: existing.selectedPlayerId,
    sourceId: existing.selectedSourceId,
    sourceLanguage: existing.sourceLanguage,
    targetLanguage: existing.targetLanguage,
    status: "starting",
    updatedAt: Date.now(),
  };

  if (options.focusRunnerForConsent) {
    panelStartedTabs.add(tabId);
  } else {
    panelStartedTabs.delete(tabId);
  }

  const startingState: TabPanelState = {
    ...existing,
    revision: rev,
    activeJob: job,
    translatedTrack: known ?? null,
    translationFailedIds: [],
    view:
      options.preserveView || existing.viewChosen
        ? existing.view
        : "translated",
    translationStatus: { state: "translating" },
  };
  await persistAndPushPanelState(tabId, startingState);

  if (!(await runner.ensure())) {
    const failedState: TabPanelState = {
      ...startingState,
      activeJob: { ...job, status: "error", errorKey: "translationFailed" },
      translationStatus: { state: "error", errorKey: "translationFailed" },
    };
    await persistAndPushPanelState(tabId, failedState);
    return { ok: false, error: "translationFailed" };
  }

  const selectedPlayer = existing.players.find(
    (p) => p.id === existing.selectedPlayerId,
  );
  const priorityStartMs =
    selectedPlayer &&
    typeof selectedPlayer.currentTimeMs === "number" &&
    Number.isFinite(selectedPlayer.currentTimeMs) &&
    selectedPlayer.currentTimeMs > 0
      ? selectedPlayer.currentTimeMs
      : undefined;

  await chrome.runtime
    .sendMessage({
      type: "RUNNER_START_TRANSLATION",
      tabId,
      tabRevision: rev,
      jobId,
      playerId: existing.selectedPlayerId,
      frameId:
        existing.players.find(({ id }) => id === existing.selectedPlayerId)
          ?.frameId ?? 0,
      sourceTrack: effectiveSourceTrack,
      sourceLanguage: existing.sourceLanguage,
      detectedSourceLanguage: existing.detectedSourceLanguage,
      targetLanguage: existing.targetLanguage,
      allowTranslationDownload: Boolean(options.allowTranslationDownload),
      ...(known
        ? {
            initialTranslations: translatedTexts(
              known,
              effectiveSourceTrack,
              existing.targetLanguage,
            ),
          }
        : {}),
      ...(priorityStartMs !== undefined ? { priorityStartMs } : {}),
    })
    .catch(() => undefined);

  return { ok: true, jobId, panelState: startingState };
}

/**
 * Reconciles a tab's active export intent against current coverage.
 * Transitions `"preparing"` -> `"ready"` once verified complete, or `"failed"`
 * when the backing job ends without full coverage.
 */
async function reconcileExportIntent(
  tabId: number,
  state: TabPanelState,
  options: {
    readonly jobEnded?: boolean;
    readonly errorKey?: string;
    readonly allowTranslationFollowUp?: boolean;
  } = {},
): Promise<TabPanelState> {
  const intent = state.exportIntent;
  if (intent?.status !== "preparing") return state;
  if (!isExportIntentValidForState(intent, state)) {
    return { ...state, exportIntent: null };
  }
  const effectiveOriginal =
    state.editedOriginalTrack ??
    state.originalTrack ??
    state.recognizedOriginalTrack;
  const generatedRecords = await getTabGeneratedTranscripts(tabId);
  const { coverage, isGenerated } = evaluateTabExportCoverage(
    state,
    generatedRecords,
    intent.view,
  );
  if (coverage.complete && effectiveOriginal) {
    const file = buildExportFile({
      original: effectiveOriginal,
      ...(intent.view === "translated"
        ? { translated: state.translatedTrack }
        : {}),
      format: intent.format,
      sourceName: state.selectedFilename ?? "subtitle",
      targetLanguage: intent.targetLanguage,
      generated: isGenerated,
      edited: Boolean(state.editedOriginalTrack),
      partial: false,
    });
    if (file) {
      return {
        ...state,
        exportIntent: {
          ...intent,
          status: "ready",
          sourceId: state.selectedSourceId,
          sourceTrackRevision: computeTrackContentRevision(effectiveOriginal),
          readyFilename: file.filename,
          updatedAt: Date.now(),
        },
      };
    }
  }
  if (options.jobEnded) {
    if (state.generationStatus.noticeKey === NOT_STORED && !effectiveOriginal) {
      return {
        ...state,
        exportIntent: {
          ...intent,
          status: "failed",
          errorKey: NOT_STORED,
          updatedAt: Date.now(),
        },
      };
    }
    // If recognition completed cleanly and only translation remains, let the
    // caller kick off translation rather than failing the export intent.
    if (
      options.allowTranslationFollowUp &&
      intent.view === "translated" &&
      !options.errorKey &&
      state.translationStatus.state !== "error" &&
      state.translationStatus.state !== "needs_consent" &&
      state.translationFailedIds.length === 0
    ) {
      const origCov = evaluateTabExportCoverage(
        state,
        generatedRecords,
        "original",
      );
      if (origCov.coverage.complete && effectiveOriginal) {
        return state;
      }
    }
    return {
      ...state,
      exportIntent: {
        ...intent,
        status: "failed",
        errorKey: options.errorKey ?? "exportUnfinished",
        updatedAt: Date.now(),
      },
    };
  }
  return state;
}

/**
 * Unified language application shared by popup and floating overlay.
 * Applies immediately, reuses valid caches, preserves Original/Translation view,
 * cancels superseded translation work, never reruns STT for target-only changes,
 * and properly invalidates cues/cache if speech source correction requires STT.
 */
async function applyLanguageChangeForTab(
  tabId: number,
  existing: TabPanelState,
  params: {
    readonly sourceLanguage: string;
    readonly targetLanguage: string;
    readonly targetManual?: boolean;
    readonly allowTranslationDownload?: boolean;
    readonly focusRunnerForConsent: boolean;
  },
): Promise<Record<string, unknown>> {
  const nextSource = params.sourceLanguage
    ? (normalizeTranslationLanguageTag(params.sourceLanguage) ?? "")
    : "";
  const activeTrack =
    existing.editedOriginalTrack ??
    existing.originalTrack ??
    existing.recognizedOriginalTrack;
  const effectiveSrc = resolveSourceLanguage({
    explicitSourceLanguage: nextSource,
    trackLanguage: activeTrack?.language,
    detectedSourceLanguage: existing.detectedSourceLanguage,
  });

  const sourceChanged = nextSource !== existing.sourceLanguage;
  const targetExplicitlyChanged =
    params.targetManual !== false &&
    normalizeTranslationLanguageTag(params.targetLanguage) !==
      normalizeTranslationLanguageTag(existing.targetLanguage);
  const prefs = await getTranslationPreferences();

  let nextTarget: string;
  let nextTargetManual = Boolean(existing.targetLanguageManual);
  if (targetExplicitlyChanged || params.targetManual === true) {
    nextTarget =
      normalizeTranslationLanguageTag(params.targetLanguage) ??
      existing.targetLanguage;
    nextTargetManual = true;
    await saveSourceTargetPreference(effectiveSrc, nextTarget);
  } else if (sourceChanged && !nextTargetManual) {
    nextTarget = resolveDefaultTargetLanguage({
      fixedTargetLanguage: prefs.fixedTarget,
      resolvedSourceLanguage: effectiveSrc,
      preferencesBySource: prefs.bySource,
      globalPreferredTarget: prefs.globalTarget,
    });
  } else {
    nextTarget =
      normalizeTranslationLanguageTag(params.targetLanguage) ??
      existing.targetLanguage;
  }

  // If correcting the speech recognition source language genuinely requires
  // re-recognition, invalidate affected cues and mislabeled cache rather than
  // silently relabeling them.
  if (requiresSpeechRerecognition(existing, nextSource)) {
    const wasListening = isListening(existing);
    const oldSourceId = existing.selectedSourceId;
    const oldAudioId = resolveGeneratedAudioResourceId(existing);
    const oldWasAuto =
      existing.recognizedOriginalTrack?.generated?.languageMode !== "manual";
    await cancelRunnerJob(tabId);
    if (
      oldSourceId &&
      existing.selectedSourceKind === "generated" &&
      oldWasAuto
    ) {
      await removeGeneratedTranscript(tabId, oldSourceId);
    }
    const filteredCache = Object.fromEntries(
      Object.entries(existing.cachedTranslations).filter(
        ([k]) => !oldSourceId || !k.includes(`|${oldSourceId}|`),
      ),
    );
    const cleared: TabPanelState = {
      ...existing,
      selectedSourceKind: null,
      selectedSourceId: null,
      selectedFilename: null,
      recognizedOriginalTrack: null,
      editedOriginalTrack: null,
      originalTrack: null,
      translatedTrack: null,
      translationRouteKind: null,
      translationFailedIds: [],
      cachedTranslations: filteredCache,
      sourceLanguage: nextSource,
      detectedSourceLanguage: "",
      targetLanguage: nextTarget,
      targetLanguageManual: nextTargetManual,
      view: existing.view,
      activeJob: null,
      exportIntent: null,
      generationStatus: { state: "idle" },
      translationStatus: { state: "idle" },
    };
    const res = await persistAndPushPanelState(tabId, cleared);
    if (
      res.ok &&
      !wasListening &&
      oldAudioId &&
      !oldAudioId.startsWith("tab-audio:")
    ) {
      const resource = await findAudioResource(tabId, oldAudioId);
      if (resource && resource.kind !== "unsupported-stream") {
        const player = cleared.players.find(
          (p) => p.id === cleared.selectedPlayerId,
        );
        return startGenerationForTab(tabId, {
          resourceId: resource.id,
          sourceLanguage: nextSource,
          targetLanguage: nextTarget,
          withTranslation: !areSameTranslationLanguage(nextSource, nextTarget),
          allowSttModelDownload: false,
          allowTranslationDownload: Boolean(params.allowTranslationDownload),
          focusRunnerForConsent: params.focusRunnerForConsent,
          preserveView: true,
          priorityStartMs: player?.currentTimeMs,
          playerId: cleared.selectedPlayerId,
        });
      }
    }
    return { ok: res.ok, panelState: res.panelState };
  }

  if (existing.activeJob?.kind === "translate") {
    await cancelRunnerJob(tabId, existing.activeJob.jobId);
  }

  let cached = findCachedTabTranslation(
    existing,
    existing.selectedSourceId,
    activeTrack,
    nextTarget,
    effectiveSrc,
  );
  if (
    !cached &&
    existing.selectedSourceKind === "generated" &&
    existing.selectedSourceId &&
    activeTrack
  ) {
    const generated = await getTabGeneratedTranscripts(tabId);
    const record = generated.find((r) => r.id === existing.selectedSourceId);
    if (record) {
      cached = findMatchingCachedTranslation(
        record,
        activeTrack,
        nextTarget,
        effectiveSrc,
      );
    }
  }

  const candidateNext: TabPanelState = {
    ...existing,
    sourceLanguage: nextSource,
    targetLanguage: nextTarget,
    targetLanguageManual: nextTargetManual,
    translatedTrack: cached ? cached.translatedTrack : null,
    translationRouteKind: cached ? cached.routeKind : null,
    translationFailedIds: cached ? [...cached.failedIds] : [],
    view: viewAfterLanguageChange(existing, Boolean(cached)),
    activeJob:
      existing.activeJob?.kind === "translate" ? null : existing.activeJob,
    cachedTranslations: rememberPartialTranslation(existing),
    translationStatus: cached ? { state: "ready" } : { state: "idle" },
  };
  const next: TabPanelState = {
    ...candidateNext,
    exportIntent: isExportIntentValidForState(
      existing.exportIntent,
      candidateNext,
    )
      ? (existing.exportIntent ?? null)
      : null,
  };
  const res = await persistAndPushPanelState(tabId, next);
  if (
    res.ok &&
    shouldAutoTranslateAfterLanguageChange(existing, next, cached?.status)
  ) {
    const started = await startTranslationForTab(tabId, {
      allowTranslationDownload: Boolean(params.allowTranslationDownload),
      focusRunnerForConsent: params.focusRunnerForConsent,
      preserveView: true,
    });
    return started.error === "translationRouteSameLanguage"
      ? { ok: true, panelState: started.panelState }
      : started;
  }
  return { ok: res.ok, panelState: res.panelState };
}

/** A start is a wish for the translation, whatever was looked at before. */
async function forgetChosenView(tabId: number): Promise<void> {
  const state = await getTabPanelState(tabId);
  if (state?.viewChosen) {
    await saveTabPanelState(tabId, { ...state, viewChosen: false });
  }
}

function isListening(state: TabPanelState): boolean {
  const { activeJob } = state;
  return (
    isActiveJobRunning(activeJob) &&
    activeJob?.playerId !== null &&
    activeJob?.sourceId === tabAudioId(activeJob?.playerId ?? "")
  );
}

/** The state of an allowed tab while this job runs there, otherwise null. */
async function stateOfCurrentJob(job: {
  readonly tabId: number;
  readonly jobId: string;
}): Promise<TabPanelState | null> {
  const state = await getTabPanelState(job.tabId);
  return state?.activeJob?.jobId === job.jobId &&
    isActiveJobRunning(state.activeJob) &&
    (await authorizedOrigin(job.tabId)) === state.pageOrigin
    ? state
    : null;
}

/** Starts hearing the tab for a player whose media FrilSub cannot read. */
async function startListeningForTab(
  tabId: number,
  options: { readonly allowSttModelDownload?: boolean } = {},
): Promise<Record<string, unknown>> {
  const origin = await authorizedOrigin(tabId);
  if (!origin || !(await chrome.permissions.contains(TAB_AUDIO_PERMISSION))) {
    return { ok: false, error: "permissionDenied" };
  }
  const state = await getOrCreatePanelState(tabId, origin);
  const player = state.players.find(
    (candidate) => candidate.id === state.selectedPlayerId,
  );
  if (!player) return { ok: false, error: "playerNotFound" };
  if (
    audioActionHistory(state).foundUnsupported ||
    !canListenToPlayer(player)
  ) {
    return { ok: false, error: "mediaUnsupportedDrm" };
  }
  return startGenerationForTab(tabId, {
    resourceId: tabAudioId(player.id),
    tabAudio: createTabAudioEntry(player, origin),
    sourceLanguage: state.sourceLanguage,
    targetLanguage: state.targetLanguage,
    withTranslation: true,
    allowSttModelDownload: Boolean(options.allowSttModelDownload),
    focusRunnerForConsent: true,
    playerId: player.id,
  });
}

/**
 * Consent to the speech model for the job that asked for it. The waiting job
 * goes on as it was: a listening job keeps listening to the same tab and is
 * never turned into reading a media file.
 */
async function confirmSttConsentForTab(
  tabId: number,
  jobId: string,
): Promise<Record<string, unknown>> {
  const state = await getTabPanelState(tabId);
  const job = state?.activeJob;
  if (!job || job.jobId !== jobId || job.status !== "needs_stt_consent") {
    return { ok: false, error: "staleRevision" };
  }
  const reply = (await chrome.runtime
    .sendMessage({ type: "RUNNER_CONFIRM_STT_CONSENT", tabId, jobId })
    .catch(() => null)) as { ok?: boolean } | null;
  if (reply?.ok) return { ok: true, panelState: state };
  // The background page lost the job (closed or reloaded): start it again.
  if (job.sourceId.startsWith("tab-audio:")) {
    return startListeningForTab(tabId, { allowSttModelDownload: true });
  }
  return startGenerationForTab(tabId, {
    resourceId: job.sourceId,
    sourceLanguage: job.sourceLanguage,
    targetLanguage: job.targetLanguage,
    withTranslation: job.kind === "generate-and-translate",
    allowSttModelDownload: true,
    focusRunnerForConsent: false,
    playerId: job.playerId,
  });
}

/** Gets the model a job waits for, after a click in the floating panel. */
async function downloadModelFromPanel(
  tabId: number,
  state: TabPanelState,
): Promise<Record<string, unknown>> {
  const jobId = state.activeJob?.jobId ?? "";
  if (state.generationStatus.state === "needs_consent") {
    return confirmSttConsentForTab(tabId, jobId).catch(localizedFailure);
  }
  if (state.translationStatus.state !== "needs_consent") return { ok: true };
  const reply = (await chrome.runtime
    .sendMessage({ type: "RUNNER_CONFIRM_TRANSLATION_CONSENT", tabId, jobId })
    .catch(() => null)) as { ok?: boolean } | null;
  // Where the click does not reach the background page, the popup asks.
  return reply?.ok || (await openPopup(tabId))
    ? { ok: true }
    : { ok: false, error: i18nMessage("panelConsentNeeded", "") };
}

async function startGenerationForTab(
  tabId: number,
  params: {
    readonly resourceId: string;
    /** Set only by the user's separate "listen to this tab" action. */
    readonly tabAudio?: AudioEntry;
    readonly sourceLanguage: string;
    readonly targetLanguage: string;
    readonly withTranslation: boolean;
    readonly allowSttModelDownload?: boolean;
    readonly allowTranslationDownload?: boolean;
    readonly focusRunnerForConsent?: boolean;
    readonly preserveView?: boolean;
    readonly priorityStartMs?: number | undefined;
    readonly playerId?: string | null | undefined;
  },
): Promise<Record<string, unknown>> {
  const origin = await authorizedOrigin(tabId);
  if (!origin) throw new Error("permissionDenied");
  const item =
    params.tabAudio ?? (await findAudioResource(tabId, params.resourceId));
  if (!item || item.pageOrigin !== origin || !webOrigin(item.url)) {
    throw new Error("audioUnavailable");
  }
  if (!(await hasHostAccess(item.url))) throw new Error("permissionDenied");
  if (item.kind === "unsupported-stream") {
    throw new Error("audioUnsupportedStream");
  }

  const existing = await getOrCreatePanelState(tabId, origin);
  const requestedKind = params.withTranslation
    ? "generate-and-translate"
    : "generate";
  // Deduplicate identical in-flight generation jobs across contexts.
  if (
    isActiveJobRunning(existing.activeJob) &&
    existing.activeJob?.kind === requestedKind &&
    existing.activeJob.tabRevision === revisionFor(tabId) &&
    existing.activeJob.sourceId === item.id &&
    existing.activeJob.sourceLanguage === params.sourceLanguage &&
    existing.activeJob.targetLanguage === params.targetLanguage
  ) {
    return {
      ok: true,
      deduplicated: true,
      jobId: existing.activeJob.jobId,
      panelState: existing,
    };
  }
  if (isActiveJobRunning(existing.activeJob)) {
    await cancelRunnerJob(tabId, existing.activeJob?.jobId);
  }

  if (params.focusRunnerForConsent) {
    panelStartedTabs.add(tabId);
  } else {
    panelStartedTabs.delete(tabId);
  }

  const jobId = `gen:${tabId}:${crypto.randomUUID()}`;
  const rev = revisionFor(tabId);
  const job: TabActiveJob = {
    jobId,
    kind: requestedKind,
    tabRevision: rev,
    documentId: existing.documentId,
    playerId: params.playerId ?? existing.selectedPlayerId,
    sourceId: item.id,
    sourceLanguage: params.sourceLanguage,
    targetLanguage: params.targetLanguage,
    status: "starting",
    updatedAt: Date.now(),
  };
  const player = existing.players.find(({ id }) => id === job.playerId);
  const [existingGenerated, rawTabAudio] = await Promise.all([
    getTabGeneratedTranscripts(tabId),
    getTabAudioResources(tabId),
  ]);
  const sanitizedTabAudio = rawTabAudio
    .filter((entry) => entry.pageOrigin === origin)
    .map(sanitizeAudioEntry);
  const meaningfulPlayers = filterMeaningfulVideoPlayers(existing.players);
  const eligibleForResume = filterGeneratedTranscriptsForPlayer(
    existingGenerated,
    player,
    sanitizedTabAudio,
    meaningfulPlayers.length,
    { documentId: existing.documentId, documentRevision: rev },
  );
  const resumed = eligibleForResume.find(
    ({ id, status, cacheIdentity }) =>
      existing.selectedSourceKind === "generated" &&
      id === existing.selectedSourceId &&
      status === "partial" &&
      // Another spoken language means recognizing it all again.
      (params.sourceLanguage
        ? isSameSpokenLanguage(
            cacheIdentity?.outputLanguage ?? "",
            params.sourceLanguage,
          )
        : isAutoSpeechLanguage(cacheIdentity?.requestedLanguage ?? "")),
  );

  const startingState = createGenerationStartingState(existing, {
    revision: rev,
    sourceLanguage: params.sourceLanguage,
    targetLanguage: params.targetLanguage,
    job,
    withTranslation: params.withTranslation,
    resumes: resumed !== undefined,
    ...(params.preserveView ? { preserveView: true } : {}),
  });
  await persistAndPushPanelState(tabId, startingState);

  if (!(await runner.ensure())) {
    const failedState: TabPanelState = {
      ...startingState,
      activeJob: {
        ...job,
        status: "error",
        errorKey: "sttFailed",
        failedStage: "model",
      },
      generationStatus: {
        state: "error",
        errorKey: "sttFailed",
        failedStage: "model",
      },
    };
    await persistAndPushPanelState(tabId, failedState);
    return { ok: false, error: "sttFailed", failedStage: "model" };
  }

  const observedUrls =
    item.kind === "hls-manifest" || item.kind === "dash-manifest"
      ? await observedMediaUrls(tabId, origin, player)
      : [];
  const accepted = (await chrome.runtime
    .sendMessage({
      type: "RUNNER_START_GENERATION",
      tabId,
      tabRevision: rev,
      jobId,
      playerId: job.playerId,
      ...(player?.srcHash ? { playerMediaKey: player.srcHash } : {}),
      ...(existing.documentId ? { documentId: existing.documentId } : {}),
      frameId: player?.frameId ?? 0,
      mediaKey: player ? playerSourceKey(player) : "",
      ...(player?.isLive
        ? { playerDurationMs: NO_END }
        : player?.duration
          ? { playerDurationMs: player.duration * 1000 }
          : {}),
      resource: item,
      ...(observedUrls.length > 0 ? { observedUrls } : {}),
      sourceLanguage: params.sourceLanguage,
      targetLanguage: params.targetLanguage,
      withTranslation: params.withTranslation,
      allowSttModelDownload: Boolean(params.allowSttModelDownload),
      allowTranslationDownload: Boolean(params.allowTranslationDownload),
      ...(params.priorityStartMs !== undefined
        ? { priorityStartMs: params.priorityStartMs }
        : {}),
      existingGeneratedRecords: existingGenerated,
      ...(resumed ? { resumeRecordId: resumed.id } : {}),
    })
    .catch(() => null)) as { ok?: boolean } | null;
  if (!accepted?.ok) {
    // The page that runs the model never took the job: say so, not a spinner.
    const current = await getTabPanelState(tabId);
    if (current?.activeJob?.jobId === jobId) {
      const failedState: TabPanelState = {
        ...current,
        activeJob: {
          ...job,
          status: "error",
          errorKey: "sttFailed",
          failedStage: "model",
        },
        generationStatus: {
          state: "error",
          errorKey: "sttFailed",
          failedStage: "model",
        },
      };
      await persistAndPushPanelState(tabId, failedState);
    }
    return { ok: false, error: "sttFailed", failedStage: "model" };
  }

  return { ok: true, jobId, panelState: startingState };
}

/** Has the page tell when its video may be there again. */
function watchForReturningVideo(tabId: number): void {
  void chrome.scripting
    .executeScript({
      target: { tabId, allFrames: true },
      func: watchForReturningVideoInDocument,
    })
    .catch(() => undefined);
}

const RETURN_CHECKS = 8;
const RETURN_CHECK_INTERVAL_MS = 500;
const tabsCheckedForReturn = new Set<number>();

/** Remembers the video of a page that is in focus again, once it has loaded. */
async function rememberReturnedVideo(tabId: number): Promise<void> {
  if (tabsCheckedForReturn.has(tabId)) return;
  tabsCheckedForReturn.add(tabId);
  try {
    const revision = revisionFor(tabId);
    for (let check = 0; check < RETURN_CHECKS; check += 1) {
      const origin = await authorizedOrigin(tabId);
      if (!origin || revision !== revisionFor(tabId)) return;
      const found = await findPageMedia(tabId, origin).catch(() => null);
      if (!found?.focused) return;
      if (found.players.some(hasMedia)) {
        await serial(async () => {
          const state = await getTabPanelState(tabId);
          if (
            revision === revisionFor(tabId) &&
            (await authorizedOrigin(tabId)) === origin &&
            // A running job holds on to the player it was started for.
            !isActiveJobRunning(state?.activeJob ?? null)
          ) {
            await registerDiscoveredMediaForTab(tabId, origin, found);
          }
        });
        await continueWaitingStart(tabId, origin, revision);
        return;
      }
      await new Promise((resolve) =>
        setTimeout(resolve, RETURN_CHECK_INTERVAL_MS),
      );
    }
  } finally {
    tabsCheckedForReturn.delete(tabId);
  }
}

/** Keeps the user's click until the page shows its video, for a short time. */
function waitForVideo(tabId: number, allowSttModelDownload: boolean): void {
  holdStart(tabId, { allowSttModelDownload, waitsFor: "video" });
  watchForReturningVideo(tabId);
}

function holdStart(
  tabId: number,
  what: {
    readonly allowSttModelDownload: boolean;
    readonly waitsFor: "video" | "popup";
  },
): void {
  const start = { at: Date.now(), ...what };
  waitingStarts.set(tabId, start);
  setTimeout(() => {
    void serial(async () => {
      if (waitingStarts.get(tabId) !== start) return;
      waitingStarts.delete(tabId);
      const state = await getTabPanelState(tabId);
      // Takes back the note that it waits.
      if (state) await persistAndPushPanelState(tabId, state);
    }).catch(() => undefined);
  }, WAITING_START_MS);
}

/** Goes on with the user's click now that the page shows its video again. */
async function continueWaitingStart(
  tabId: number,
  origin: string,
  revision: number,
): Promise<void> {
  const start = waitingStart(tabId, "video");
  if (!start) return;
  waitingStarts.delete(tabId);
  const reply = await runPrimaryActionForTab(tabId, origin, revision, {
    focusRunnerForConsent: true,
    allowSttModelDownload: start.allowSttModelDownload,
  });
  if (reply.needsListening) {
    await listenInPopup(tabId, start.allowSttModelDownload);
  } else {
    mayListenInstead.set(tabId, { ...start, jobId: reply.jobId });
  }
}

/** Only the popup can ask Chrome for the sound. It goes on by itself. */
async function listenInPopup(
  tabId: number,
  allowSttModelDownload: boolean,
): Promise<boolean> {
  holdStart(tabId, { allowSttModelDownload, waitsFor: "popup" });
  const opened = await openPopup(tabId);
  if (!opened) waitingStarts.delete(tabId);
  // Not awaited: a failed job's report comes here from inside the queue.
  void tellPanel(tabId);
  return opened;
}

/** Whether a start in the panel may go on with the tab's sound by itself. */
async function mayListenFromPanel(): Promise<boolean> {
  // Before that, the popup first says what a start may do.
  return (
    (await wasListeningNoticeAccepted()) &&
    (await chrome.permissions.contains(TAB_AUDIO_PERMISSION))
  );
}

/** Whether a failed job's click goes on with listening, now without a popup. */
async function shouldListenInstead(
  tabId: number,
  jobId: string,
  state: TabPanelState,
): Promise<boolean> {
  const { generationStatus } = state;
  return (
    mayListenInstead.get(tabId)?.jobId === jobId &&
    generationStatus.state === "error" &&
    isAcquisitionFailure(lastFailureStageOf(state)) &&
    !audioActionHistory(state).foundUnsupported &&
    canListenToPlayer(
      state.players.find(({ id }) => id === state.activeJob?.playerId),
    ) &&
    (await chrome.permissions.contains(TAB_AUDIO_PERMISSION)) &&
    // An open popup sees the failure and goes on by itself.
    !(await isPopupOpen())
  );
}

/** The page each tab shows, to tell a new video from a jump within one. */
const videoPages = new Map<number, string>();
let videoPagesRestored = false;
void revisions.ready
  .then(() => chrome.storage.session.get(null))
  .then((data) => {
    for (const [key, value] of Object.entries(data)) {
      const pageKey = (value as TabPanelState | null)?.pageKey;
      const tabId = Number(/^panelState:(\d+)$/.exec(key)?.[1] ?? Number.NaN);
      if (pageKey && !Number.isNaN(tabId) && !videoPages.has(tabId)) {
        videoPages.set(tabId, pageKey);
      }
    }
  })
  .catch(() => undefined)
  .finally(() => {
    videoPagesRestored = true;
  });

/** Whether the tab still holds the very document its players were found in. */
async function showsSamePage(tabId: number, pageKey: string): Promise<boolean> {
  const state = await getTabPanelState(tabId);
  if (!state?.documentId || state.pageKey !== pageKey) return false;
  const [injected] = await chrome.scripting
    .executeScript({
      target: { tabId, frameIds: [0] },
      func: () =>
        (
          globalThis as typeof globalThis & {
            __frilsubPlayers?: { documentId?: string };
          }
        ).__frilsubPlayers?.documentId ?? null,
    })
    .catch(() => []);
  return injected?.result === state.documentId;
}

/** Forgets everything about the page, or the player's frame, a tab has left. */
async function forgetPage(tabId: number, nextUrl: string | undefined) {
  await cancelRunnerJob(tabId);
  await stopVideoOverlay(tabId);
  await clearTab(tabId);
  await clearTabAudioResources(tabId);
  await clearTabGeneratedTranscripts(tabId);
  await clearTabPanelState(tabId);
  await cancelPendingForTab(tabId);
  const nextOrigin = webOrigin(nextUrl);
  const existingRecovery = await getTabReloadRecovery(tabId);
  if (
    existingRecovery &&
    nextOrigin &&
    existingRecovery.origin !== nextOrigin
  ) {
    await clearTabReloadRecovery(tabId);
  }
  await stateFor(tabId);
}

async function registerDiscoveredMediaForTab(
  tabId: number,
  tabOrigin: string,
  discovered: Pick<
    DiscoveredPageMedia,
    | "documentId"
    | "focused"
    | "players"
    | "trackElements"
    | "nativeTracks"
    | "directVideoMedia"
    | "resources"
  >,
): Promise<TabPanelState> {
  const existingPanel = await getOrCreatePanelState(tabId, tabOrigin);
  const seen = withHiddenPlayers(existingPanel, discovered);
  const players = filterMeaningfulVideoPlayers(seen.players);
  if (
    discovered.focused === false &&
    (seen.hidden || !players.some(hasMedia))
  ) {
    watchForReturningVideo(tabId);
  }
  const existingPlayerStillPresent =
    existingPanel.selectedPlayerId &&
    players.some((p) => p.id === existingPanel.selectedPlayerId);
  const preferred = selectPreferredVideoPlayer(players);
  const preserveManualPlayer =
    (Boolean(existingPanel.selectedPlayerManual) ||
      isListening(existingPanel)) &&
    Boolean(existingPlayerStillPresent);
  const nextPlayerId = preserveManualPlayer
    ? existingPanel.selectedPlayerId
    : (preferred?.id ?? null);
  const previousSelectedPlayer = existingPanel.players.find(
    (player) => player.id === existingPanel.selectedPlayerId,
  );
  const nextSelectedPlayer = players.find(
    (player) => player.id === nextPlayerId,
  );
  const automaticMediaChanged =
    existingPanel.selectedPlayerId !== null &&
    existingPanel.selectedPlayerId !== nextPlayerId &&
    !hasSameVerifiedMediaIdentity(previousSelectedPlayer, nextSelectedPlayer);
  const sameElementNewMedia =
    existingPanel.selectedPlayerId === nextPlayerId &&
    Boolean(previousSelectedPlayer?.srcHash) &&
    Boolean(nextSelectedPlayer?.srcHash) &&
    previousSelectedPlayer?.srcHash !== nextSelectedPlayer?.srcHash;
  const mediaReplaced =
    automaticMediaChanged ||
    (sameElementNewMedia && !isListening(existingPanel));
  if (mediaReplaced) await cancelRunnerJob(tabId);

  const currentRevision = revisionFor(tabId);
  const authOrigin = await authorizedOrigin(tabId);
  if (authOrigin && authOrigin === tabOrigin) {
    let addedAnySubtitle = false;
    const existingSubtitles = await getTabSubtitles(tabId);
    const registeredSubtitleUrls = new Set(existingSubtitles.map((s) => s.url));
    const playerById = new Map(discovered.players.map((p) => [p.id, p]));

    // 1. Register or upgrade `<track>` subtitle elements associated with discovered videos.
    for (const trackEl of discovered.trackElements) {
      if (trackEl.kind === "chapters" || trackEl.kind === "metadata") {
        // The page says what this file is; a request seen for it is not captions.
        if (registeredSubtitleUrls.has(trackEl.src)) {
          await setSubtitleStatus(
            tabId,
            { url: trackEl.src },
            trackEl.kind,
            trackEl.kind,
          );
        }
        continue;
      }
      if (!webOrigin(trackEl.src)) continue;
      if (!(await hasHostAccess(trackEl.src))) continue;
      const ownerPlayer = playerById.get(trackEl.playerId);
      const trackFrameId = trackEl.frameId ?? ownerPlayer?.frameId ?? 0;
      const trackMediaKey = trackEl.playerMediaKey ?? ownerPlayer?.srcHash;
      const candidate = detectSubtitle(trackEl.src, "text/vtt") ?? {
        format: "vtt" as const,
        name: trackEl.label || "subtitles.vtt",
      };
      // `addSubtitle` also upgrades ownership metadata on already-observed network URLs.
      const added = await addSubtitle(tabId, {
        id: crypto.randomUUID(),
        url: trackEl.src,
        name: trackEl.label
          ? `${trackEl.label}${trackEl.srclang ? ` (${trackEl.srclang})` : ""}`
          : candidate.name,
        format: candidate.format,
        contentType: "text/vtt",
        detectedAt: Date.now(),
        pageOrigin: authOrigin,
        playerId: trackEl.playerId,
        ...(trackMediaKey ? { playerMediaKey: trackMediaKey } : {}),
        frameId: trackFrameId,
        documentId: discovered.documentId,
        documentRevision: currentRevision,
        ...(trackEl.srclang ? { language: trackEl.srclang } : {}),
        sourceKind: "track-element",
      });
      if (added) {
        registeredSubtitleUrls.add(trackEl.src);
        addedAnySubtitle = true;
      }
    }

    // 2. Recover already-loaded subtitle URLs from PerformanceResourceTiming.
    for (const {
      url: resUrl,
      contentType = "",
      frameId,
      initiatorType,
    } of discovered.resources) {
      if (registeredSubtitleUrls.has(resUrl)) continue;
      const effectiveType =
        contentType || (initiatorType === "track" ? "text/vtt" : "");
      const candidate = detectSubtitle(resUrl, effectiveType);
      if (!candidate || !webOrigin(resUrl)) continue;
      if (!(await hasHostAccess(resUrl))) continue;
      const added = await addSubtitle(tabId, {
        id: crypto.randomUUID(),
        url: resUrl,
        name: candidate.name,
        format: candidate.format,
        contentType: effectiveType,
        detectedAt: Date.now(),
        pageOrigin: authOrigin,
        ...(frameId !== undefined ? { frameId } : {}),
        documentId: discovered.documentId,
        documentRevision: currentRevision,
        sourceKind: "performance",
      });
      if (added) {
        registeredSubtitleUrls.add(resUrl);
        addedAnySubtitle = true;
      }
    }

    // 3. Register already-loaded native HTMLVideoElement textTracks cues.
    //    Validate content before registering, and only skip a native track if
    //    that same player already has a URL-backed `<track>` for the same language/label.
    const latestTabSubtitles = await getTabSubtitles(tabId);
    for (const nt of discovered.nativeTracks) {
      const syntheticUrl = `${authOrigin}/#frilsub-native-${nt.id}`;
      if (registeredSubtitleUrls.has(syntheticUrl)) continue;
      const ownerPlayer = playerById.get(nt.playerId);
      const ntLang = (nt.language || "").toLowerCase().split("-")[0] ?? "";
      const duplicatedByTrackElement = latestTabSubtitles.some(
        (sub) =>
          sub.sourceKind === "track-element" &&
          sub.playerId === nt.playerId &&
          ((ntLang &&
            (sub.language ?? "").toLowerCase().split("-")[0] === ntLang) ||
            (nt.label &&
              sub.name.toLowerCase().startsWith(nt.label.toLowerCase()))),
      );
      if (duplicatedByTrackElement) continue;
      const built = createDerivedTimedTrack({
        id: nt.id,
        origin: "generated",
        format: "vtt",
        ...(nt.language ? { language: nt.language } : {}),
        cues: nt.cues.map((c, idx) => ({
          id: `native-cue-${idx}-${c.startMs}`,
          sourceIndex: idx,
          startMs: c.startMs,
          endMs: c.endMs,
          text: c.text,
        })),
      });
      if (!built.ok) continue;
      const nativeDetectedTrack = {
        ...built.track,
        origin: "detected" as const,
      };
      const nativeCheck = validateNativeSubtitleTrack(
        nativeDetectedTrack,
        ownerPlayer?.duration ? ownerPlayer.duration * 1000 : null,
      );
      if (!nativeCheck.valid) continue;
      const ntFrameId = nt.frameId ?? ownerPlayer?.frameId ?? 0;
      const ntMediaKey = nt.playerMediaKey ?? ownerPlayer?.srcHash;
      const added = await addSubtitle(tabId, {
        id: nt.id,
        url: syntheticUrl,
        name: nt.label,
        format: "vtt",
        contentType: "text/vtt",
        detectedAt: Date.now(),
        pageOrigin: authOrigin,
        playerId: nt.playerId,
        ...(ntMediaKey ? { playerMediaKey: ntMediaKey } : {}),
        frameId: ntFrameId,
        documentId: nt.documentId,
        documentRevision: currentRevision,
        ...(nt.language ? { language: nt.language } : {}),
        sourceKind: "native-track",
        nativeTrack: nativeDetectedTrack,
        status: "valid",
        validationReason: "ok",
      });
      if (added) {
        registeredSubtitleUrls.add(syntheticUrl);
        addedAnySubtitle = true;
      }
    }

    // 4. Recover media loaded before activation: each video's own source, and
    //    what the page requested: manifests, files, and signs of a stream.
    const recoveredMedia = [
      ...discovered.directVideoMedia.map((media) => ({
        url: media.url,
        contentType: "",
        candidate: describeVideoElementMedia(media.url),
        frameId: media.frameId ?? playerById.get(media.playerId)?.frameId,
      })),
      ...discovered.resources.map(
        ({ url, contentType = "", frameId, initiatorType }) => ({
          url,
          contentType,
          candidate: detectAudioResource(
            url,
            contentType,
            undefined,
            undefined,
            initiatorType ? { initiatorType } : {},
          ),
          frameId,
        }),
      ),
    ];
    for (const { url, contentType, candidate, frameId } of recoveredMedia) {
      if (!candidate || !(await hasHostAccess(url))) continue;
      await addAudioResource(tabId, {
        ...candidate,
        id: crypto.randomUUID(),
        url,
        contentType,
        detectedAt: Date.now(),
        pageOrigin: authOrigin,
        documentId: discovered.documentId,
        documentRevision: currentRevision,
        ...(frameId !== undefined ? { frameId } : {}),
      });
    }

    if (addedAnySubtitle) {
      await stateFor(tabId);
    }
  }

  const pageKey = videoPageKey(
    (await chrome.tabs.get(tabId).catch(() => undefined))?.url,
  );
  if (pageKey) videoPages.set(tabId, pageKey);
  const { unmatchedSource: _prevUnmatched, ...basePanelForReplacement } =
    existingPanel;
  const updatedPanel: TabPanelState = {
    ...(mediaReplaced ? basePanelForReplacement : existingPanel),
    revision: currentRevision,
    documentId: discovered.documentId,
    ...(pageKey ? { pageKey } : {}),
    players,
    selectedPlayerId: nextPlayerId,
    selectedPlayerManual: preserveManualPlayer,
    ...(mediaReplaced
      ? {
          selectedSourceKind: null,
          selectedSourceId: null,
          selectedFilename: null,
          recognizedOriginalTrack: null,
          editedOriginalTrack: null,
          originalTrack: null,
          translatedTrack: null,
          translationRouteKind: null,
          translationFailedIds: [],
          view: "original" as const,
          viewChosen: false,
          activeJob: null,
          translationStatus: { state: "idle" as const },
          generationStatus: { state: "idle" as const },
        }
      : sameElementNewMedia && existingPanel.generationStatus.state === "error"
        ? // What went wrong with the previous video says nothing about this one.
          { generationStatus: { state: "idle" as const } }
        : {}),
  };
  const saved = await persistAndPushPanelState(tabId, updatedPanel);
  return saved.panelState;
}

async function authorizePanelSender(
  tabId: number,
  senderOrigin: string,
  senderFrameId: number,
  /** Left out only for what a covered or outdated panel may still say. */
  action?: { readonly panel?: PanelIdentity | undefined },
): Promise<{ readonly tabOrigin: string; readonly existing: TabPanelState }> {
  const hasScripting = await chrome.permissions.contains({
    permissions: ["scripting"],
  });
  if (!hasScripting) throw new Error("permissionDenied");
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  const tabOrigin = webOrigin(tab?.url);
  if (!tabOrigin || !senderOrigin) {
    throw new Error("permissionDenied");
  }

  if (
    senderFrameId !== 0 &&
    senderOrigin !== tabOrigin &&
    !(await hasHostAccess(senderOrigin))
  ) {
    throw new Error("permissionDenied");
  }

  const existing = await getOrCreatePanelState(tabId, tabOrigin);
  if (existing.pageOrigin && existing.pageOrigin !== tabOrigin) {
    throw new Error("permissionDenied");
  }
  const selectedPlayer = existing.players.find(
    (player) => player.id === existing.selectedPlayerId,
  );
  const selectedFrameId = selectedPlayer?.frameId ?? 0;
  const selectedFrameOrigin = selectedPlayer?.frameOrigin ?? tabOrigin;
  // The panel is shown by the page itself, or by the player's frame.
  const fromPage = senderFrameId === 0 && senderOrigin === tabOrigin;
  if (
    !fromPage &&
    (senderFrameId !== selectedFrameId || senderOrigin !== selectedFrameOrigin)
  ) {
    // Left over in the frame of a player that is no longer chosen.
    await stopVideoOverlay(tabId, senderFrameId);
    throw new Error("permissionDenied");
  }
  if (action && !isCurrentPanel(existing, senderFrameId, action.panel)) {
    const hostFrameId = panelHostFrameId(existing);
    await stopOtherPanels(tabId, [0, hostFrameId], [senderFrameId]);
    // It shows the user's choice already, which was not taken over.
    if (existing.panelOpen) {
      await pushFloatingPanelUpdate(
        tabId,
        await panelPayloadFor(tabId, existing),
      );
    }
    throw new Error("stalePanel");
  }
  return { tabOrigin, existing };
}

async function discoverAndRegisterPageMediaOutsideSerial(
  tabId: number,
  tabOrigin: string,
  expectedRevision: number,
): Promise<TabPanelState | null> {
  const hasScripting = await chrome.permissions
    .contains({ permissions: ["scripting"] })
    .catch(() => false);
  if (!hasScripting) return null;
  const discovered = await findPageMedia(tabId, tabOrigin).catch(() => null);
  if (!discovered) return null;
  return serial(async () => {
    if (expectedRevision !== revisionFor(tabId)) return null;
    const authOrigin = await authorizedOrigin(tabId);
    if (!authOrigin || authOrigin !== tabOrigin) return null;
    return registerDiscoveredMediaForTab(tabId, tabOrigin, discovered);
  });
}

async function handlePanelPrimaryAction(
  tabId: number,
  senderOrigin: string,
  senderFrameId: number,
  request: {
    readonly resourceId?: string;
    readonly resume?: boolean;
    readonly panel?: PanelIdentity | undefined;
  },
): Promise<Record<string, unknown>> {
  const init = await serial(async () => {
    const { tabOrigin, existing } = await authorizePanelSender(
      tabId,
      senderOrigin,
      senderFrameId,
      request,
    );
    const existingSource =
      existing.editedOriginalTrack ??
      existing.originalTrack ??
      existing.recognizedOriginalTrack;
    if (existingSource && existing.selectedSourceId && !request.resume) {
      const res = await startTranslationForTab(tabId, {
        allowTranslationDownload: false,
        focusRunnerForConsent: true,
        preserveView: true,
      });
      if (!res.ok && typeof res.error === "string") {
        return {
          done: true as const,
          reply: {
            ...res,
            error: i18nMessage(res.error, res.error),
          },
        };
      }
      return { done: true as const, reply: res };
    }
    await forgetChosenView(tabId);

    const authOrigin = await authorizedOrigin(tabId);
    if (!authOrigin || authOrigin !== tabOrigin) {
      return {
        done: true as const,
        reply: {
          ok: false,
          error: i18nMessage("panelHintDetectionOff", "Detection is OFF."),
        },
      };
    }

    if (request.resourceId) {
      const player = existing.players.find(
        ({ id }) => id === existing.selectedPlayerId,
      );
      return {
        done: true as const,
        reply: await startGenerationForTab(tabId, {
          resourceId: request.resourceId,
          sourceLanguage: existing.sourceLanguage,
          targetLanguage: existing.targetLanguage,
          withTranslation: true,
          focusRunnerForConsent: true,
          priorityStartMs: player?.currentTimeMs,
          playerId: existing.selectedPlayerId,
        }).catch(localizedFailure),
      };
    }

    return {
      done: false as const,
      authOrigin,
      requestRevision: revisionFor(tabId),
    };
  });

  if (init.done) return init.reply;
  const reply = await runPrimaryActionForTab(
    tabId,
    init.authOrigin,
    init.requestRevision,
    {
      focusRunnerForConsent: true,
      preferAudio: Boolean(request.resume),
    },
  );
  if (reply.ok && reply.jobId && (await mayListenFromPanel())) {
    mayListenInstead.set(tabId, {
      jobId: reply.jobId,
      allowSttModelDownload: false,
    });
  }
  if (
    !reply.needsListening ||
    init.requestRevision !== revisionFor(tabId) ||
    !(await getTabPanelState(tabId))?.panelOpen
  ) {
    return reply;
  }
  const opened = (await mayListenFromPanel())
    ? await listenInPopup(tabId, false)
    : await openPopup(tabId);
  return opened ? { ok: true } : reply;
}

function localizedFailure(error: unknown) {
  const key = error instanceof Error ? error.message : "requestFailed";
  return { ok: false, error: i18nMessage(key, key) };
}

/** Shows the subtitles the user chose in the panel. */
async function selectSourceFromPanel(
  tabId: number,
  kind: "subtitle" | "generated",
  id: string,
): Promise<Record<string, unknown>> {
  const revision = revisionFor(tabId);
  const select = { type: "SELECT_SUBTITLE_SOURCE", tabId, revision } as const;
  if (kind === "generated") {
    const record = (await getTabGeneratedTranscripts(tabId)).find(
      (entry) => entry.id === id,
    );
    if (!record) throw new Error("subtitleUnavailable");
    return handle({
      ...select,
      sourceKind: "generated",
      sourceId: id,
      filename: record.filename,
      recognizedTrack: record.recognizedTrack,
      editedTrack: record.editedTrack ?? null,
    });
  }
  const entry = await findSubtitle(tabId, id);
  if (!entry) throw new Error("subtitleUnavailable");
  const fetched = (await handle({ type: "GET_CONTENT", tabId, id })) as {
    ok: boolean;
    error?: string;
    content?: SubtitlePreviewContent;
  };
  if (!fetched.content) throw new Error(fetched.error ?? "requestFailed");
  const { extractedText, filename, track } = fetched.content;
  if (extractedText === null) throw new Error("parseUnavailable");
  const recognizedTrack =
    track ??
    createUntimedSubtitleTrack({
      id,
      text: extractedText,
      origin: "detected",
      ...(entry.language ? { language: entry.language } : {}),
    });
  return handle({
    ...select,
    sourceKind: entry.sourceKind === "native-track" ? "native" : "detected",
    sourceId: id,
    filename,
    recognizedTrack,
    detectedSourceLanguage:
      normalizeTranslationLanguageTag(
        recognizedTrack.language ?? entry.language ?? "",
      ) ?? "",
  });
}

async function readPlayerBlob(
  tabId: number,
  source: { readonly srcHash: string; readonly frameId: number },
  frameOrigin: string,
  start: number,
  end: number,
): Promise<PageBlobPart | null> {
  const [injected] = await chrome.scripting
    .executeScript({
      target: { tabId, frameIds: [source.frameId] },
      func: readBlobInDocument,
      args: [frameOrigin, source.srcHash, start, end],
    })
    .catch(() => []);
  return injected?.result ?? null;
}

/**
 * Addresses requested by the player's document, oldest first. They tell which
 * of a stream's audio tracks plays; nothing is fetched because of them.
 */
async function observedMediaUrls(
  tabId: number,
  tabOrigin: string,
  player: VideoPlayer | undefined,
): Promise<string[]> {
  const frameId = player?.frameId ?? 0;
  const [entries, injected] = await Promise.all([
    getTabAudioResources(tabId),
    chrome.scripting
      .executeScript({
        target: { tabId, frameIds: [frameId] },
        func: listMediaRequestsInDocument,
        args: [player?.frameOrigin ?? tabOrigin],
      })
      .catch(() => []),
  ]);
  return [
    ...entries
      .filter((entry) => (entry.frameId ?? frameId) === frameId)
      .map((entry) => entry.url),
    ...(injected[0]?.result ?? []),
  ];
}

type SourceSearch =
  | ManifestMatch
  /** Nothing was looked for: the player names its file, or none is needed. */
  | { readonly kind: "skipped" };

/**
 * A `blob:` player does not name its source. After the user asks for subtitles,
 * read the file behind it if the page holds one, or else identify the one
 * stream of the player's own document whose length matches.
 */
async function registerManifestSubtitleRenditions(
  tabId: number,
  authOrigin: string,
  renditions: readonly ManifestSubtitleRendition[],
  context: {
    readonly playerId: string;
    readonly playerMediaKey?: string;
    readonly frameId: number;
    readonly documentId: string;
    readonly documentRevision: number;
  },
): Promise<string[]> {
  const registeredIds: string[] = [];
  for (const sub of renditions) {
    if (!webOrigin(sub.url) || !(await hasHostAccess(sub.url))) continue;
    const id = crypto.randomUUID();
    const added = await addSubtitle(tabId, {
      id,
      url: sub.url,
      name: sub.label
        ? `${sub.label}${sub.language ? ` (${sub.language})` : ""}`
        : sub.language || "subtitles.vtt",
      format: sub.format,
      contentType: sub.format === "vtt" ? "text/vtt" : "",
      detectedAt: Date.now(),
      pageOrigin: authOrigin,
      playerId: context.playerId,
      ...(context.playerMediaKey
        ? { playerMediaKey: context.playerMediaKey }
        : {}),
      frameId: context.frameId,
      documentId: context.documentId,
      documentRevision: context.documentRevision,
      manifestUrl: sub.manifestUrl,
      ...(sub.language ? { language: sub.language } : {}),
      sourceKind: "manifest-rendition",
    });
    if (added) registeredIds.push(id);
  }
  return registeredIds;
}

async function findSelectedPlayerSource(
  tabId: number,
  authOrigin: string,
  revision: number,
): Promise<SourceSearch> {
  const isCurrent = () => revision === revisionFor(tabId);
  const target = await serial(async () => {
    if (!isCurrent()) return null;
    const panel = await getOrCreatePanelState(tabId, authOrigin);
    const meaningfulPlayers = filterMeaningfulVideoPlayers(panel.players);
    const player =
      meaningfulPlayers.find((p) => p.id === panel.selectedPlayerId) ??
      selectPreferredVideoPlayer(meaningfulPlayers);
    if (
      !player ||
      player.srcKind === "direct" ||
      (!player.duration && !player.isLive) ||
      player.drmProtected
    ) {
      return null;
    }
    const entries = (await getTabAudioResources(tabId)).filter(
      (entry) => entry.pageOrigin === authOrigin,
    );
    const sanitizedEntries = entries.map(sanitizeAudioEntry);
    const eligibleGenerated = filterGeneratedTranscriptsForPlayer(
      await getTabGeneratedTranscripts(tabId),
      player,
      sanitizedEntries,
      meaningfulPlayers.length,
      { documentId: panel.documentId, documentRevision: revision },
    );
    // Only skip discovery when a COMPLETED transcript actually belongs to THIS
    // selected player (never let another video's transcript block discovery!).
    if (
      eligibleGenerated.some(
        (record) => record.status !== "partial" && !isBroadcastRecord(record),
      )
    ) {
      return null;
    }
    const scopeCheck = {
      documentId: panel.documentId,
      documentRevision: revision,
    };
    return {
      player,
      protectionElsewhere: isProtectionElsewhere(player, panel.players),
      documentId: panel.documentId,
      language: panel.sourceLanguage,
      knownFile: entries.find(
        (entry) =>
          entry.kind === "page-blob" &&
          entry.urlHash === player.srcHash &&
          isAudioResourceScopedToPlayer(entry, player, scopeCheck).ok,
      ),
      manifests: entries.filter(
        (entry) =>
          (entry.kind === "hls-manifest" || entry.kind === "dash-manifest") &&
          isAudioResourceScopedToPlayer(entry, player, scopeCheck).ok,
      ),
    };
  });
  if (!target) return { kind: "skipped" };
  const { player, manifests } = target;
  if (target.knownFile) return { kind: "match", id: target.knownFile.id };
  if (player.srcKind === "blob" && player.srcHash && !player.isLive) {
    const part = await readPlayerBlob(
      tabId,
      { srcHash: player.srcHash, frameId: player.frameId ?? 0 },
      player.frameOrigin ?? authOrigin,
      0,
      1,
    );
    const entry = part && createPageBlobEntry(player, authOrigin, part.size);
    if (entry) {
      const scopedEntry: AudioEntry = {
        ...entry,
        documentId: target.documentId,
        documentRevision: revision,
      };
      const added = await serial(
        async () => isCurrent() && (await addAudioResource(tabId, scopedEntry)),
      );
      if (added) return { kind: "match", id: scopedEntry.id };
    }
  }
  if (manifests.length === 0) return { kind: "none" };
  const match = await matchManifestToDuration(
    manifests,
    player.isLive ? null : (player.duration ?? 0) * 1000,
    {
      authorizeUrl: hasHostAccess,
      selection: {
        language: target.language,
        observedUrls: await observedMediaUrls(tabId, authOrigin, player),
      },
    },
  );
  if (
    match.kind === "unsupported" &&
    match.besideOpenBroadcast &&
    target.protectionElsewhere
  ) {
    return { kind: "none" };
  }
  if (match.kind === "match" && match.subtitles?.length && isCurrent()) {
    await serial(async () => {
      if (!isCurrent()) return;
      await registerManifestSubtitleRenditions(
        tabId,
        authOrigin,
        match.subtitles ?? [],
        {
          playerId: player.id,
          ...(player.srcHash ? { playerMediaKey: player.srcHash } : {}),
          frameId: player.frameId ?? 0,
          documentId: target.documentId,
          documentRevision: revision,
        },
      );
    });
  }
  return match;
}

/**
 * Single shared "get subtitles for this video" path for the popup and the
 * floating panel: existing captions first, then a cached generated transcript,
 * then local generation from the selected video's authorized audio.
 */
/** Translates subtitles found for the viewer, if they need it. */
async function translateFoundSubtitles(
  tabId: number,
  options: {
    readonly focusRunnerForConsent: boolean;
    readonly allowTranslationDownload?: boolean;
  },
): Promise<Record<string, unknown>> {
  const reply = await startTranslationForTab(tabId, {
    allowTranslationDownload: Boolean(options.allowTranslationDownload),
    focusRunnerForConsent: options.focusRunnerForConsent,
  });
  if (reply.ok || typeof reply.error !== "string") return reply;
  // Already in the viewer's language: they are shown as they are.
  return reply.error === "translationRouteSameLanguage"
    ? { ok: true, panelState: reply.panelState }
    : { ...reply, error: i18nMessage(reply.error, reply.error) };
}

/** How long a player may take to request its captions, and to go on doing so. */
const PLAYER_CAPTIONS_WAIT_MS = 2_500;
const PLAYER_CAPTIONS_SETTLE_MS = 300;

/**
 * Turns on the captions of the chosen player and waits for the file it then
 * requests. Null when it has no button for that. The caller turns them off
 * again with `release`. Only for a user's click on "Generate subtitles".
 */
async function captionsFromPlayerButton(
  tabId: number,
  authOrigin: string,
  revision: number,
  playerId: string,
): Promise<{
  readonly candidates: ReturnType<typeof filterSubtitlesForPlayer>;
  readonly mayBePart: boolean;
  release(): Promise<void>;
} | null> {
  const isCurrent = async () =>
    revision === revisionFor(tabId) &&
    (await authorizedOrigin(tabId)) === authOrigin;
  if (!(await isCurrent())) return null;
  const panel = await getTabPanelState(tabId);
  const player = panel?.players.find(({ id }) => id === playerId);
  if (!panel || !player || player.isLive || player.drmProtected) return null;
  const frameId = player.frameId ?? 0;
  const frameOrigin = player.frameOrigin ?? authOrigin;
  if (frameOrigin !== authOrigin && !(await hasHostAccess(frameOrigin))) {
    return null;
  }
  const known = new Set((await getTabSubtitles(tabId)).map(({ url }) => url));
  const target = { tabId, frameIds: [frameId] };
  const [injected] = await chrome.scripting
    .executeScript({
      target,
      func: pressCaptionButtonInDocument,
      args: [frameOrigin, playerId],
    })
    .catch(() => []);
  diagnose("caption-button", () => ({ pressed: injected?.result === true }));
  if (!injected?.result) return null;
  const release = async () => {
    await chrome.scripting
      .executeScript({
        target,
        func: releaseCaptionButtonInDocument,
        args: [frameOrigin],
      })
      .catch(() => undefined);
  };

  const mayBePart = true;
  const tabUrl = (await chrome.tabs.get(tabId).catch(() => undefined))?.url;
  const fresh = async () =>
    (await getTabSubtitles(tabId)).filter(({ url }) => !known.has(url));
  const until = Date.now() + PLAYER_CAPTIONS_WAIT_MS;
  while (Date.now() < until && (await fresh()).length === 0) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await new Promise((resolve) =>
    setTimeout(resolve, PLAYER_CAPTIONS_SETTLE_MS),
  );
  if (!(await isCurrent())) return { candidates: [], mayBePart, release };
  const entries = await fresh();
  const owned = filterSubtitlesForPlayer(entries, player, {
    allPlayers: panel.players,
    tabUrl: tabUrl ?? null,
    documentId: panel.documentId,
    documentRevision: revision,
    requireOwnership: true,
  }).filter((entry) => entry.sourceKind === "network" && mayBeCaptions(entry));
  if (owned.length > 0) return { candidates: owned, mayBePart: false, release };
  const requested = captionsAfterPress(entries, known, {
    frameId,
    pageOrigin: authOrigin,
  });
  if (!requested) return { candidates: [], mayBePart, release };
  // Its own button asked for it, so from now on it counts as this player's.
  const associated = {
    ...requested,
    playerId,
    ...(player.srcHash ? { playerMediaKey: player.srcHash } : {}),
  };
  await addSubtitle(tabId, associated);
  return { candidates: [associated], mayBePart, release };
}

/** Has the panel show what the tab waits for now. Never awaited in `serial`. */
async function tellPanel(tabId: number): Promise<void> {
  await serial(async () => {
    const state = await getTabPanelState(tabId);
    if (state?.panelOpen) await persistAndPushPanelState(tabId, state);
  }).catch(() => undefined);
}

/** Finds subtitles or their source, and tells the panel meanwhile. */
async function runPrimaryActionForTab(
  tabId: number,
  ...rest: Parameters<typeof findAndStart> extends [number, ...infer Rest]
    ? Rest
    : never
): Promise<Record<string, unknown>> {
  const start = Symbol();
  startingTabs.set(tabId, start);
  await tellPanel(tabId);
  try {
    return await findAndStart(tabId, ...rest);
  } finally {
    if (startingTabs.get(tabId) === start) {
      startingTabs.delete(tabId);
      await tellPanel(tabId);
    }
  }
}

async function findAndStart(
  tabId: number,
  authOrigin: string,
  requestRevision: number,
  options: {
    readonly focusRunnerForConsent: boolean;
    readonly preferAudio?: boolean;
    readonly withTranslation?: boolean;
    readonly preserveView?: boolean;
    readonly allowSttModelDownload?: boolean;
    readonly allowTranslationDownload?: boolean;
    /** Go on later if the page shows its video only while it is in focus. */
    readonly waitForVideo?: boolean;
  },
): Promise<Record<string, unknown>> {
  // Refresh page media discovery outside the global serial queue so
  // executeScript does not block other tabs or cancellations.
  await discoverAndRegisterPageMediaOutsideSerial(
    tabId,
    authOrigin,
    requestRevision,
  );

  // Plan phase inside the serial queue: prioritize player-scoped native tracks
  // or gather player-scoped URL-backed subtitle candidates for network fetch.
  const plan = await serial(async () => {
    if (
      requestRevision !== revisionFor(tabId) ||
      (await authorizedOrigin(tabId)) !== authOrigin
    ) {
      return {
        done: true as const,
        reply: {
          ok: false,
          error: i18nMessage(
            "subtitleUnavailable",
            "This subtitle is no longer available.",
          ),
        },
      };
    }

    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    const tabUrl = tab?.url ?? null;
    const latestState = await getOrCreatePanelState(tabId, authOrigin);
    const rawSubtitles = await getTabSubtitles(tabId);
    const tabSubtitles = rawSubtitles.filter(
      (entry) => entry.pageOrigin === authOrigin,
    );
    const meaningfulPlayers = filterMeaningfulVideoPlayers(latestState.players);
    const selectedPlayer =
      meaningfulPlayers.find((p) => p.id === latestState.selectedPlayerId) ??
      selectPreferredVideoPlayer(meaningfulPlayers);
    const expectedPlayerId = selectedPlayer?.id ?? latestState.selectedPlayerId;
    const playerDurationMs =
      selectedPlayer?.duration !== null &&
      selectedPlayer?.duration !== undefined &&
      Number.isFinite(selectedPlayer.duration) &&
      selectedPlayer.duration > 0
        ? selectedPlayer.duration * 1000
        : null;
    const otherPlayerTrackUrls = new Set(
      tabSubtitles
        .filter(
          (entry) =>
            entry.playerId &&
            selectedPlayer &&
            entry.playerId !== selectedPlayer.id,
        )
        .map((entry) => entry.url),
    );
    const ownershipCtx = {
      selectedPlayer,
      allPlayers: meaningfulPlayers,
      tabUrl,
      documentId: latestState.documentId,
      documentRevision: requestRevision,
      otherPlayerTrackUrls,
    };

    // Only auto-select subtitles with verified ownership evidence for the
    // selected player. Unrelated or unowned files stay in the list for manual
    // inspection/download but are never auto-selected.
    const eligibleSubtitles = filterSubtitlesForPlayer(
      tabSubtitles,
      selectedPlayer,
      {
        ...ownershipCtx,
        playerCount: meaningfulPlayers.length,
        requireOwnership: true,
      },
    );

    const ownershipRank = (
      entry: (typeof eligibleSubtitles)[number],
    ): number => {
      const ev = assessSubtitleOwnership(entry, ownershipCtx).evidence;
      if (ev === "explicit_native" || ev === "explicit_track_element") return 3;
      if (ev === "manifest_rendition") return 2;
      if (ev === "corroborated_media") return 1;
      return 0;
    };

    const uiLang = (
      typeof chrome !== "undefined" &&
      typeof chrome.i18n?.getUILanguage === "function"
        ? chrome.i18n.getUILanguage()
        : "en"
    )
      .toLowerCase()
      .split("-")[0];
    const sorted = [...eligibleSubtitles].sort((a, b) => {
      const rankDiff = ownershipRank(b) - ownershipRank(a);
      if (rankDiff !== 0) return rankDiff;
      const aLang = (a.language ?? "").toLowerCase().split("-")[0];
      const bLang = (b.language ?? "").toLowerCase().split("-")[0];
      const aMatch = aLang && aLang === uiLang ? 1 : 0;
      const bMatch = bLang && bLang === uiLang ? 1 : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;
      return a.detectedAt - b.detectedAt;
    });

    if (options.preferAudio) {
      return {
        done: false as const,
        expectedPlayerId,
        playerDurationMs,
        urlCandidates: [],
      };
    }

    // If a validated eligible native TextTrack exists, select and translate immediately.
    const nativeCandidate = sorted.find(
      (c) =>
        c.sourceKind === "native-track" &&
        c.nativeTrack &&
        validateNativeSubtitleTrack(c.nativeTrack, playerDurationMs).valid,
    );
    if (nativeCandidate?.nativeTrack) {
      const recognizedTrack = nativeCandidate.nativeTrack;
      const filename = `${nativeCandidate.name.replace(/[^\w.-]+/g, "_") || "subtitles"}.vtt`;
      const detectedLang =
        (recognizedTrack.language
          ? normalizeTranslationLanguageTag(recognizedTrack.language)
          : null) ??
        (nativeCandidate.language
          ? normalizeTranslationLanguageTag(nativeCandidate.language)
          : null) ??
        "";
      const effectiveSrc = resolveSourceLanguage({
        explicitSourceLanguage: latestState.sourceLanguage,
        trackLanguage: recognizedTrack.language,
        detectedSourceLanguage: detectedLang,
      });
      const prefs = await getTranslationPreferences();
      const resolvedTarget = resolveDefaultTargetLanguage({
        explicitTargetLanguage: latestState.targetLanguageManual
          ? latestState.targetLanguage
          : null,
        fixedTargetLanguage: prefs.fixedTarget,
        resolvedSourceLanguage: effectiveSrc,
        preferencesBySource: prefs.bySource,
        globalPreferredTarget: prefs.globalTarget,
      });
      await persistAndPushPanelState(tabId, {
        ...latestState,
        revision: revisionFor(tabId),
        selectedSourceKind: "native",
        selectedSourceId: nativeCandidate.id,
        selectedFilename: filename,
        recognizedOriginalTrack: recognizedTrack,
        editedOriginalTrack: null,
        originalTrack: recognizedTrack,
        translatedTrack: null,
        translationRouteKind: null,
        translationFailedIds: [],
        detectedSourceLanguage: detectedLang,
        targetLanguage: resolvedTarget,
      });
      return {
        done: true as const,
        reply: await translateFoundSubtitles(tabId, options),
      };
    }

    const urlCandidates = sorted.filter(
      (c) =>
        c.sourceKind !== "native-track" &&
        mayBeCaptions(c) &&
        Boolean(webOrigin(c.url)),
    );
    return {
      done: false as const,
      expectedPlayerId,
      playerDurationMs,
      urlCandidates,
    };
  });

  if (plan.done) return plan.reply;
  const { expectedPlayerId, playerDurationMs, urlCandidates } = plan;

  // Fetch & validate URL-backed subtitle candidates OUTSIDE the global serial
  // queue with tracked AbortControllers.
  const tryUrlCandidates = async (
    candidates: typeof urlCandidates,
    /** The file may be only a part of the captions. */
    mayBePart = false,
  ): Promise<
    | { readonly status: "done"; readonly reply: Record<string, unknown> }
    | { readonly status: "stale"; readonly reply: Record<string, unknown> }
    | { readonly status: "none" }
  > => {
    for (const candidate of candidates) {
      const controller = new AbortController();
      let registered = false;
      try {
        const authorized = await serial(async () => {
          if (
            requestRevision !== revisionFor(tabId) ||
            (await authorizedOrigin(tabId)) !== authOrigin
          ) {
            return "stale" as const;
          }
          const currentPanel = await getTabPanelState(tabId);
          if (
            expectedPlayerId !== null &&
            currentPanel?.selectedPlayerId !== null &&
            currentPanel?.selectedPlayerId !== expectedPlayerId
          ) {
            return "stale" as const;
          }
          const item = await findSubtitle(tabId, candidate.id);
          if (
            !item ||
            item.pageOrigin !== authOrigin ||
            !webOrigin(item.url) ||
            !(await hasHostAccess(item.url))
          ) {
            return "skip" as const;
          }
          if (requests.size >= MAX_IN_FLIGHT) {
            return "busy" as const;
          }
          requests.set(controller, tabId);
          registered = true;
          return "ok" as const;
        });

        if (authorized === "stale") {
          return {
            status: "stale",
            reply: {
              ok: false,
              error: i18nMessage(
                "subtitleUnavailable",
                "This subtitle is no longer available.",
              ),
            },
          };
        }
        if (authorized === "busy") {
          return {
            status: "done",
            reply: {
              ok: false,
              error: i18nMessage(
                "requestFailed",
                "Could not fetch this subtitle.",
              ),
            },
          };
        }
        if (authorized === "skip") continue;

        const fetched = await fetchSubtitle(
          candidate.url,
          candidate.name,
          candidate.format,
          controller.signal,
          {
            authorizeUrl: hasHostAccess,
            ...(candidate.language ? { language: candidate.language } : {}),
            onPlaylistSegments: async (urls) => {
              if (requestRevision !== revisionFor(tabId)) return;
              if ((await recordSubtitleStreamSegments(tabId, urls)) > 0) {
                await stateFor(tabId);
              }
            },
          },
        );
        const analysis = parseSubtitleTrack(fetched.text, candidate.format, {
          trackId: candidate.id,
          filename: fetched.filename,
          contentType: fetched.contentType,
          ...(candidate.language ? { language: candidate.language } : {}),
        });
        const validation = validateParsedSubtitleContent(analysis, {
          rawText: fetched.text,
          playerDurationMs,
        });

        const applied = await serial(async () => {
          if (
            controller.signal.aborted ||
            requestRevision !== revisionFor(tabId) ||
            (await authorizedOrigin(tabId)) !== authOrigin ||
            !(await hasHostAccess(candidate.url)) ||
            !(await findSubtitle(tabId, candidate.id))
          ) {
            return { status: "stale" as const };
          }
          const latestState = await getOrCreatePanelState(tabId, authOrigin);
          if (
            expectedPlayerId !== null &&
            latestState.selectedPlayerId !== null &&
            latestState.selectedPlayerId !== expectedPlayerId
          ) {
            return { status: "stale" as const };
          }
          if (validation.status === "thumbnail") {
            await excludeSubtitle(tabId, candidate.id);
            await stateFor(tabId);
            return { status: "continue" as const };
          }
          await setSubtitleStatus(
            tabId,
            { id: candidate.id },
            validation.status,
            validation.reason,
          );
          if (
            analysis.kind === "unreadable" ||
            analysis.kind === "thumbnail" ||
            !validation.valid ||
            (mayBePart && !reachesFarEnough(analysis.track, playerDurationMs))
          ) {
            diagnose("subtitle-rejected", () => ({
              sourceKind: candidate.sourceKind,
              reason: validation.reason,
              status: validation.status,
            }));
            return { status: "continue" as const };
          }

          const recognizedTrack = analysis.track;
          const detectedLang =
            (recognizedTrack.language
              ? normalizeTranslationLanguageTag(recognizedTrack.language)
              : null) ??
            (candidate.language
              ? normalizeTranslationLanguageTag(candidate.language)
              : null) ??
            "";
          const effectiveSrc = resolveSourceLanguage({
            explicitSourceLanguage: latestState.sourceLanguage,
            trackLanguage: recognizedTrack.language,
            detectedSourceLanguage: detectedLang,
          });
          const prefs = await getTranslationPreferences();
          const resolvedTarget = resolveDefaultTargetLanguage({
            explicitTargetLanguage: latestState.targetLanguageManual
              ? latestState.targetLanguage
              : null,
            fixedTargetLanguage: prefs.fixedTarget,
            resolvedSourceLanguage: effectiveSrc,
            preferencesBySource: prefs.bySource,
            globalPreferredTarget: prefs.globalTarget,
          });
          await persistAndPushPanelState(tabId, {
            ...latestState,
            revision: revisionFor(tabId),
            selectedSourceKind: "detected",
            selectedSourceId: candidate.id,
            selectedFilename: fetched.filename,
            recognizedOriginalTrack: recognizedTrack,
            editedOriginalTrack: null,
            originalTrack: recognizedTrack,
            translatedTrack: null,
            translationRouteKind: null,
            translationFailedIds: [],
            detectedSourceLanguage: detectedLang,
            targetLanguage: resolvedTarget,
          });
          return {
            status: "done" as const,
            reply: await translateFoundSubtitles(tabId, options),
          };
        });

        if (applied.status === "stale") {
          return {
            status: "stale",
            reply: {
              ok: false,
              error: i18nMessage(
                "subtitleUnavailable",
                "This subtitle is no longer available.",
              ),
            },
          };
        }
        if (applied.status === "done") {
          return { status: "done", reply: applied.reply };
        }
      } catch (error) {
        if (
          controller.signal.aborted ||
          requestRevision !== revisionFor(tabId)
        ) {
          return {
            status: "stale",
            reply: {
              ok: false,
              error: i18nMessage(
                "subtitleUnavailable",
                "This subtitle is no longer available.",
              ),
            },
          };
        }
        // An unreachable file is not captions; go on to the next source. One
        // that only failed for now is tried again at the next click.
        if (isPermanentFetchFailure(error)) {
          await setSubtitleStatus(
            tabId,
            { id: candidate.id },
            "inaccessible",
            "inaccessible",
          );
        }
      } finally {
        if (registered) requests.delete(controller);
      }
    }
    return { status: "none" };
  };

  const firstPass = await tryUrlCandidates(urlCandidates);
  if (firstPass.status !== "none") return firstPass.reply;

  const search = await findSelectedPlayerSource(
    tabId,
    authOrigin,
    requestRevision,
  );

  // If manifest matching discovered verified subtitle renditions on the
  // matched manifest (and user did not request audio-only regeneration), try
  // those captions BEFORE running STT.
  if (
    !options.preferAudio &&
    search.kind === "match" &&
    search.subtitles &&
    search.subtitles.length > 0 &&
    search.manifestUrl
  ) {
    const manifestCandidates = await serial(async () => {
      if (requestRevision !== revisionFor(tabId)) return [];
      const subs = await getTabSubtitles(tabId);
      return subs.filter(
        (entry) =>
          entry.pageOrigin === authOrigin &&
          entry.sourceKind === "manifest-rendition" &&
          entry.manifestUrl === search.manifestUrl &&
          mayBeCaptions(entry),
      );
    });
    if (manifestCandidates.length > 0) {
      const manifestPass = await tryUrlCandidates(manifestCandidates);
      if (manifestPass.status !== "none") return manifestPass.reply;
    }
  }

  // The player may have captions that it requests only once they are on.
  if (!options.preferAudio && expectedPlayerId !== null) {
    const pressed = await captionsFromPlayerButton(
      tabId,
      authOrigin,
      requestRevision,
      expectedPlayerId,
    );
    if (pressed) {
      try {
        const pass = await tryUrlCandidates(
          pressed.candidates,
          pressed.mayBePart,
        );
        if (pass.status !== "none") return pass.reply;
      } finally {
        await pressed.release();
      }
    }
  }

  // Final phase inside serial: reuse player-scoped generated transcript or fall
  // back automatically to accessible audio generation for the selected video.
  return serial(async () => {
    if (
      requestRevision !== revisionFor(tabId) ||
      (await authorizedOrigin(tabId)) !== authOrigin
    ) {
      return {
        ok: false,
        error: i18nMessage(
          "subtitleUnavailable",
          "This subtitle is no longer available.",
        ),
      };
    }

    const latestState = await getOrCreatePanelState(tabId, authOrigin);
    if (
      expectedPlayerId !== null &&
      latestState.selectedPlayerId !== null &&
      latestState.selectedPlayerId !== expectedPlayerId
    ) {
      return {
        ok: false,
        error: i18nMessage(
          "subtitleUnavailable",
          "This subtitle is no longer available.",
        ),
      };
    }

    const [rawSubtitles, rawAudio, generatedRecords] = await Promise.all([
      getTabSubtitles(tabId),
      getTabAudioResources(tabId),
      getTabGeneratedTranscripts(tabId),
    ]);
    const subtitles = rawSubtitles.filter(
      (entry) => entry.pageOrigin === authOrigin,
    );
    const audioResources = rawAudio
      .filter((entry) => entry.pageOrigin === authOrigin)
      .map(sanitizeAudioEntry);
    const meaningfulPlayers = filterMeaningfulVideoPlayers(latestState.players);
    const selectedPlayer =
      meaningfulPlayers.find((p) => p.id === latestState.selectedPlayerId) ??
      selectPreferredVideoPlayer(meaningfulPlayers);

    const eligibleGenerated = filterGeneratedTranscriptsForPlayer(
      generatedRecords,
      selectedPlayer,
      audioResources,
      meaningfulPlayers.length,
      {
        documentId: latestState.documentId,
        documentRevision: requestRevision,
      },
    );
    const capability = resolveTabMediaCapability({
      origin: authOrigin,
      documentId: latestState.documentId,
      documentRevision: requestRevision,
      subtitles,
      generatedTranscripts: generatedRecords,
      audioResources,
      players: meaningfulPlayers,
      selectedPlayer,
    });
    const avail = capability.mediaAvailability;
    const resourceId =
      avail.kind === "accessible"
        ? avail.resource.id
        : avail.kind === "ambiguous"
          ? search.kind === "match"
            ? avail.candidates.find((c) => c.id === search.id)?.id
            : undefined
          : undefined;

    diagnose("source-search", () => ({
      playerId: selectedPlayer?.id,
      playheadMs: selectedPlayer?.currentTimeMs,
      availability: avail.kind,
      search: search.kind,
      reason: search.kind === "unsupported" ? search.reason : undefined,
      kind: audioResources.find(({ id }) => id === resourceId)?.kind,
    }));

    // A partial transcript resumes generation when its media is still reachable.
    const record = eligibleGenerated.find(
      (entry) =>
        !isBroadcastRecord(entry) &&
        (entry.status !== "partial" || !resourceId),
    );
    if (record) {
      const activeTrack = record.editedTrack ?? record.recognizedTrack;
      const detectedLang = record.recognizedTrack.language
        ? (normalizeTranslationLanguageTag(record.recognizedTrack.language) ??
          "")
        : "";
      const effectiveSrc = resolveSourceLanguage({
        explicitSourceLanguage: latestState.sourceLanguage,
        trackLanguage: record.recognizedTrack.language,
        detectedSourceLanguage: detectedLang,
      });
      const prefs = await getTranslationPreferences();
      const resolvedTarget = resolveDefaultTargetLanguage({
        explicitTargetLanguage: latestState.targetLanguageManual
          ? latestState.targetLanguage
          : null,
        fixedTargetLanguage: prefs.fixedTarget,
        resolvedSourceLanguage: effectiveSrc,
        preferencesBySource: prefs.bySource,
        globalPreferredTarget: prefs.globalTarget,
      });
      await persistAndPushPanelState(tabId, {
        ...latestState,
        revision: revisionFor(tabId),
        selectedSourceKind: "generated",
        selectedSourceId: record.id,
        selectedFilename: record.filename,
        recognizedOriginalTrack: record.recognizedTrack,
        editedOriginalTrack: record.editedTrack ?? null,
        originalTrack: activeTrack,
        detectedSourceLanguage: detectedLang,
        targetLanguage: resolvedTarget,
      });
      return translateFoundSubtitles(tabId, options);
    }

    if (resourceId) {
      try {
        const genRes = await startGenerationForTab(tabId, {
          resourceId,
          sourceLanguage: latestState.sourceLanguage,
          targetLanguage: latestState.targetLanguage,
          withTranslation: options.withTranslation !== false,
          allowSttModelDownload: Boolean(options.allowSttModelDownload),
          allowTranslationDownload: Boolean(options.allowTranslationDownload),
          focusRunnerForConsent: options.focusRunnerForConsent,
          ...(options.preserveView ? { preserveView: true } : {}),
          priorityStartMs: selectedPlayer?.currentTimeMs,
          playerId: selectedPlayer?.id ?? latestState.selectedPlayerId,
        });
        if (!genRes.ok && typeof genRes.error === "string") {
          return { ...genRes, error: i18nMessage(genRes.error, genRes.error) };
        }
        return genRes;
      } catch (error) {
        const key = error instanceof Error ? error.message : "sttFailed";
        return { ok: false, error: i18nMessage(key, key) };
      }
    }

    if (selectedPlayer && search.kind === "unsupported") {
      const errorKey = "mediaUnsupportedDrm";
      const failedStage = "acquisition" as const;
      await persistAndPushPanelState(tabId, {
        ...latestState,
        generationStatus: { state: "error", errorKey, failedStage },
      });
      return { ok: false, failedStage, error: i18nMessage(errorKey, errorKey) };
    }
    if (
      options.waitForVideo &&
      !selectedPlayer?.drmProtected &&
      !(selectedPlayer && hasMedia(selectedPlayer))
    ) {
      waitForVideo(tabId, Boolean(options.allowSttModelDownload));
      const res = await persistAndPushPanelState(tabId, {
        ...latestState,
        generationStatus: { state: "idle" },
      });
      return { ok: true, panelState: res.panelState };
    }
    // Remember the search, so that the choice or listening is offered next.
    const unmatchedSource = selectedPlayer
      ? playerSourceKey(selectedPlayer)
      : undefined;
    if (unmatchedSource && search.kind === "none") {
      await persistAndPushPanelState(tabId, {
        ...latestState,
        unmatchedSource,
      });
    }
    const action = resolveAudioAction({
      mediaAvailability: avail,
      selectedPlayer,
      unmatchedSource,
    });
    if (avail.kind === "ambiguous") {
      return {
        ok: false,
        needsSource: true,
        // Hearing the tab is certain to be the right sound.
        needsListening: action.kind === "select" && action.canListen,
        error: i18nMessage(
          "mediaSelectSource",
          "Select media source to generate subtitles.",
        ),
      };
    }
    if (action.kind === "unsupported") {
      return {
        ok: false,
        failedStage: "acquisition",
        error: i18nMessage(
          "mediaUnsupportedDrm",
          "DRM-protected video audio cannot be accessed.",
        ),
      };
    }
    if (action.kind === "listen") {
      // Only the popup can start listening, after its button said so.
      return {
        ok: false,
        needsListening: true,
        failedStage: "acquisition",
        error: i18nMessage(
          "panelHintUnsupportedStream",
          "This player does not share its media. Open FrilSub from the toolbar to make subtitles from the tab's sound.",
        ),
      };
    }
    return {
      ok: false,
      failedStage: selectedPlayer ? "acquisition" : "player",
      error: i18nMessage(
        selectedPlayer ? "mediaUnsupportedSegmented" : "playerNotFound",
        selectedPlayer
          ? "This player does not expose its audio."
          : "No video or audio player was found on this page yet.",
      ),
    };
  });
}

/** Only an open popup can ask Chrome for the sound of its tab. */
async function streamIdFromPopup(
  tabId: number,
): Promise<{ streamId?: string; error?: string } | null> {
  const reply = await chrome.runtime
    .sendMessage({
      type: "POPUP_GET_STREAM_ID",
      tabId,
    } satisfies PopupStreamIdRequest)
    .catch(() => null);
  return reply ?? null;
}

/**
 * The language to translate into follows from the detected one. An export that
 * waits for the job is still the one the user asked for.
 */
function withIntentTarget(
  state: TabPanelState,
  targetLanguage: string,
): Pick<TabPanelState, "exportIntent"> {
  const intent = state.exportIntent ?? null;
  return {
    exportIntent:
      intent?.status === "preparing" &&
      intent.targetLanguage === state.targetLanguage
        ? { ...intent, targetLanguage }
        : intent,
  };
}

async function handleRunnerMessage(
  message: RunnerRuntimeMessage,
): Promise<Record<string, unknown>> {
  if (message.type === "RUNNER_READY") {
    runner.ready();
    return { ok: true };
  }

  if (message.type === "RUNNER_CHECK_ACCESS") {
    return { ok: await hasHostAccess(message.origin) };
  }

  if (message.type === "RUNNER_DETECT_LANGUAGE") {
    return {
      ok: true,
      language: await detectLanguageWithoutModel(message.sample),
    };
  }

  if (message.type === "RUNNER_REPORT_PLAYBACK") {
    if (message.active) {
      // After the updates sent before it: a job that just got the consent for
      // the speech model counts as running only from its next one.
      const state = await serial(() => stateOfCurrentJob(message));
      const player = state?.players.find(({ id }) => id === message.playerId);
      if (
        state?.activeJob?.playerId !== message.playerId ||
        (player?.frameId ?? 0) !== message.frameId
      ) {
        return { ok: false, error: "staleJob" };
      }
    }
    const [injected] = await chrome.scripting.executeScript({
      target: { tabId: message.tabId, frameIds: [message.frameId] },
      func: reportPlaybackInDocument,
      args: [message.playerId, message.jobId, message.active],
    });
    return { ok: injected?.result === true };
  }

  if (message.type === "RUNNER_GET_STREAM_ID") {
    // The sound of a tab is only for the listening job the user started there.
    const state = await serial(() => stateOfCurrentJob(message));
    if (
      !state ||
      !isListening(state) ||
      !(await chrome.permissions.contains(TAB_AUDIO_PERMISSION))
    ) {
      return { ok: false, error: "staleJob" };
    }
    const clicked = clickedStream;
    clickedStream = null;
    if (
      clicked?.tabId === message.tabId &&
      Date.now() - clicked.at < STREAM_ID_LIFETIME_MS
    ) {
      return { ok: true, streamId: clicked.streamId };
    }
    // The click was too long ago, as after a model download: ask the popup.
    let reply = await streamIdFromPopup(message.tabId);
    if (!reply && (await openPopup(message.tabId))) {
      for (let attempt = 0; !reply && attempt < 20; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 150));
        reply = await streamIdFromPopup(message.tabId);
      }
    }
    return reply?.streamId
      ? { ok: true, streamId: reply.streamId }
      : { ok: false, error: reply?.error ?? "listenNeedsClick" };
  }

  if (message.type === "RUNNER_READ_PAGE_BLOB") {
    const state = await getTabPanelState(message.tabId);
    const job = state?.activeJob;
    const item =
      job?.jobId === message.jobId
        ? await findAudioResource(message.tabId, job.sourceId ?? "")
        : undefined;
    if (
      !state ||
      item?.kind !== "page-blob" ||
      !item.urlHash ||
      (await authorizedOrigin(message.tabId)) !== state.pageOrigin ||
      !(await hasHostAccess(item.url))
    ) {
      return { ok: false, error: "staleJob" };
    }
    const part = await readPlayerBlob(
      message.tabId,
      { srcHash: item.urlHash, frameId: item.frameId ?? 0 },
      new URL(item.url).origin,
      message.start,
      message.end,
    );
    return { ok: part !== null, part };
  }

  if (message.type === "RUNNER_IDLE_CLOSE") {
    await runner.closeTab();
    return { ok: true };
  }

  if (message.type === "RUNNER_CONSENT_ANSWERED") {
    if (await runner.isTabShown()) {
      await chrome.tabs
        .update(message.tabId, { active: true })
        .catch(() => undefined);
    }
    return { ok: true };
  }

  if (
    message.type === "RUNNER_FIND_STREAMS" ||
    message.type === "RUNNER_CHECK_PROTECTION"
  ) {
    const state = await getTabPanelState(message.tabId);
    const origin = await authorizedOrigin(message.tabId);
    const player = state?.players.find(
      ({ id }) => id === state.activeJob?.playerId,
    );
    if (
      !state ||
      !origin ||
      !player ||
      !isListening(state) ||
      isStaleJobUpdate(state, message)
    ) {
      return { ok: false, error: "staleJob" };
    }
    if (message.type === "RUNNER_CHECK_PROTECTION") {
      // The same check as before listening, now that more streams are known.
      const search = await findSelectedPlayerSource(
        message.tabId,
        origin,
        message.tabRevision,
      );
      return { ok: true, refused: search.kind === "unsupported" };
    }
    // Only of the player's own document. Its sound tells which one it shows.
    const streams = (await getTabAudioResources(message.tabId)).filter(
      (entry) =>
        entry.kind === "hls-manifest" &&
        entry.pageOrigin === origin &&
        isAudioResourceScopedToPlayer(entry, player, {
          documentId: state.documentId,
          documentRevision: message.tabRevision,
        }).ok,
    );
    return { ok: true, streams: streams.map(({ url }) => url) };
  }

  if (message.type === "RUNNER_RESOLVE_TARGET_LANGUAGE") {
    return serial(async () => {
      const existing = await getTabPanelState(message.tabId);
      if (
        !existing ||
        isStaleJobUpdate(existing, {
          tabRevision: message.tabRevision,
          jobId: message.jobId,
        }) ||
        !existing.activeJob
      ) {
        return { ok: false, error: "staleJob" };
      }

      const detectedSourceLanguage = normalizeTranslationLanguageTag(
        message.sourceLanguage,
      );
      if (!detectedSourceLanguage) {
        return { ok: false, error: "invalidLanguage" };
      }

      const effectiveSource = resolveSourceLanguage({
        explicitSourceLanguage: existing.sourceLanguage,
        trackLanguage: existing.originalTrack?.language,
        detectedSourceLanguage,
      });
      const prefs = await getTranslationPreferences();
      const targetLanguage = existing.targetLanguageManual
        ? existing.targetLanguage
        : resolveDefaultTargetLanguage({
            fixedTargetLanguage: prefs.fixedTarget,
            resolvedSourceLanguage: effectiveSource,
            preferencesBySource: prefs.bySource,
            globalPreferredTarget: prefs.globalTarget,
          });
      const nextState: TabPanelState = {
        ...existing,
        detectedSourceLanguage,
        targetLanguage,
        activeJob: { ...existing.activeJob, targetLanguage },
        ...withIntentTarget(existing, targetLanguage),
      };
      const res = await persistAndPushPanelState(message.tabId, nextState);
      return {
        ok: res.ok,
        targetLanguage: res.panelState?.targetLanguage ?? targetLanguage,
      };
    });
  }

  return serial(async () => {
    const existing = await getTabPanelState(message.tabId);
    if (!existing) return { ok: false, error: "staleState" };

    if (
      isStaleJobUpdate(existing, {
        tabRevision: message.tabRevision,
        jobId: message.jobId,
        ...(message.playerId !== undefined
          ? { playerId: message.playerId }
          : {}),
      })
    ) {
      return { ok: false, error: "staleJob" };
    }

    const activeJob = existing.activeJob;
    if (!activeJob) return { ok: false, error: "staleJob" };
    const progressText = message.progress
      ? formatProgressText(message.progress)
      : undefined;

    const nextJob: TabActiveJob = {
      ...activeJob,
      status: message.status,
      ...(progressText !== undefined ? { progressText } : {}),
      ...(message.completedRanges
        ? {
            processedRanges: message.completedRanges.map(
              ([start, end]) =>
                [
                  start + (message.timelineOffsetMs ?? 0),
                  end + (message.timelineOffsetMs ?? 0),
                ] as const,
            ),
          }
        : {}),
      ...(message.timelineOffsetMs !== undefined
        ? { timelineOffsetMs: message.timelineOffsetMs }
        : {}),
      ...(message.totalDurationMs !== undefined
        ? { totalDurationMs: message.totalDurationMs }
        : {}),
      ...(message.failedUnits !== undefined
        ? { failedUnits: message.failedUnits }
        : {}),
      ...(message.errorCode !== undefined
        ? { errorCode: message.errorCode }
        : {}),
      ...(message.errorKey !== undefined ? { errorKey: message.errorKey } : {}),
      ...(message.status === "error" && isFailureStage(message.failedStage)
        ? { failedStage: message.failedStage }
        : {}),
      ...(message.noticeKey !== undefined
        ? { noticeKey: message.noticeKey }
        : {}),
      ...(message.pendingModelSizeBytes !== undefined
        ? { pendingModelSizeBytes: message.pendingModelSizeBytes }
        : {}),
      ...(message.pendingRouteKind !== undefined
        ? { pendingRouteKind: message.pendingRouteKind }
        : {}),
      updatedAt: Date.now(),
    };

    const isGenJob =
      activeJob.kind === "generate" ||
      activeJob.kind === "generate-and-translate";

    let nextGenStatus: PanelGenerationStatus = existing.generationStatus;
    let nextTrStatus: PanelTranslationStatus = existing.translationStatus;

    if (isGenJob) {
      if (message.status === "extracting") {
        nextGenStatus = {
          state: "extracting",
          ...(progressText ? { progressText } : {}),
          progress: { stage: "preparing", percent: null },
        };
      } else if (message.status === "downloading_stt") {
        nextGenStatus = {
          state: "downloading",
          ...(progressText ? { progressText } : {}),
          progress: {
            stage: "downloading",
            percent: message.downloadPercent ?? null,
            ...(message.downloadPercent !== undefined
              ? { downloadPercent: message.downloadPercent }
              : {}),
          },
        };
      } else if (message.status === "generating") {
        // The runner knows about translation still to come; never show a
        // running job as complete.
        const genPct =
          typeof message.percent === "number" &&
          Number.isFinite(message.percent)
            ? Math.max(0, Math.min(99, message.percent))
            : null;
        nextGenStatus = {
          state: "generating",
          ...(progressText ? { progressText } : {}),
          progress: {
            stage: "processing",
            ...(message.completedUnits !== undefined
              ? { completedUnits: message.completedUnits }
              : {}),
            ...(message.totalUnits !== undefined
              ? { totalUnits: message.totalUnits }
              : {}),
            ...(message.completedDurationMs !== undefined
              ? { completedDurationMs: message.completedDurationMs }
              : {}),
            ...(message.totalDurationMs !== undefined
              ? { totalDurationMs: message.totalDurationMs }
              : {}),
            ...(message.failedUnits !== undefined
              ? { failedUnits: message.failedUnits }
              : {}),
            percent: genPct,
          },
        };
      } else if (message.status === "needs_stt_consent") {
        nextGenStatus = {
          state: "needs_consent",
          progress: { stage: "download_required", percent: null },
        };
      } else if (message.status === "error") {
        nextGenStatus = {
          state: "error",
          ...(message.errorKey ? { errorKey: message.errorKey } : {}),
          ...(isFailureStage(message.failedStage)
            ? { failedStage: message.failedStage }
            : {}),
          progress: { stage: "failed", percent: null },
        };
      } else {
        nextGenStatus = {
          state: "idle",
          ...(message.noticeKey ? { noticeKey: message.noticeKey } : {}),
        };
      }
    }

    // A transcript found again in the cache comes with the user's edits.
    const reused =
      message.recognizedTrack && existing.selectedSourceId === null
        ? (await getTabGeneratedTranscripts(message.tabId)).find(
            ({ id }) => id === message.recognizedTrack?.id,
          )
        : undefined;
    const resolvedTracks = resolveRunnerUpdateTracks(existing, {
      ...(reused?.editedTrack ? { editedTrack: reused.editedTrack } : {}),
      ...(message.recognizedTrack
        ? { recognizedTrack: message.recognizedTrack }
        : {}),
      ...(message.translatedTrack !== undefined
        ? { translatedTrack: message.translatedTrack }
        : {}),
      ...(message.translationRouteKind
        ? { translationRouteKind: message.translationRouteKind }
        : {}),
      ...(message.translationFailedIds
        ? { translationFailedIds: message.translationFailedIds }
        : {}),
      ...(message.filename ? { filename: message.filename } : {}),
      ...(message.continuesId ? { continuesId: message.continuesId } : {}),
    });

    const {
      recognizedTrack,
      editedTrack,
      effectiveOriginal,
      selectedSourceKind,
      selectedSourceId,
      selectedFilename,
      translationRouteKind,
      translationFailedIds,
    } = resolvedTracks;

    const mergedDetectedSource =
      message.detectedSourceLanguage ?? existing.detectedSourceLanguage;

    // Merge incremental cue deltas onto translatedTrack without re-sending the entire track.
    const translatedTrack =
      message.translatedCueDeltas &&
      message.translatedCueDeltas.length > 0 &&
      message.translatedTrack === undefined
        ? applyTranslatedCueDeltas({
            existingTranslated: resolvedTracks.translatedTrack,
            sourceTrack: effectiveOriginal,
            deltas: message.translatedCueDeltas,
            targetLanguage: existing.targetLanguage,
            sourceLanguage:
              existing.sourceLanguage ||
              mergedDetectedSource ||
              effectiveOriginal?.language ||
              "",
            routeKind:
              message.translationRouteKind ?? translationRouteKind ?? "direct",
          })
        : resolvedTracks.translatedTrack;

    if (
      activeJob.kind === "translate" ||
      activeJob.kind === "generate-and-translate"
    ) {
      if (message.translationStage === "download_required") {
        nextTrStatus = {
          state: "needs_consent",
          progress: { stage: "download_required", percent: null },
        };
      } else if (message.translationStage === "unsupported") {
        nextTrStatus = {
          state: "error",
          errorKey:
            message.translationErrorKey ?? "translationUnsupportedBrowser",
          progress: { stage: "unsupported", percent: null },
        };
      } else if (message.translationStage === "skipped_same_language") {
        nextTrStatus = { state: "idle" };
      } else if (message.translationStage === "failed") {
        nextTrStatus = {
          state: "error",
          errorKey:
            message.translationErrorKey ?? "translationRouteUnavailable",
          progress: { stage: "failed", percent: null },
        };
      } else if (message.status === "detecting_language") {
        nextTrStatus = {
          state: "detecting",
          ...(progressText ? { progressText } : {}),
          progress: { stage: "preparing", percent: null },
        };
      } else if (message.status === "downloading_translation") {
        nextTrStatus = {
          state: "downloading",
          ...(progressText ? { progressText } : {}),
          progress: {
            stage: "downloading",
            percent: message.downloadPercent ?? null,
            ...(message.downloadPercent !== undefined
              ? { downloadPercent: message.downloadPercent }
              : {}),
          },
        };
      } else if (message.status === "translating") {
        const trPct = computeProgressPercent({
          completedUnits: message.completedUnits,
          totalUnits: message.totalUnits,
          completedDurationMs: message.completedDurationMs,
          totalDurationMs: message.totalDurationMs,
          failedUnits: message.failedUnits,
          hasGaps: message.hasGaps,
        });
        nextTrStatus = {
          state: "translating",
          ...(progressText ? { progressText } : {}),
          progress: {
            stage: "processing",
            ...(message.completedUnits !== undefined
              ? { completedUnits: message.completedUnits }
              : {}),
            ...(message.totalUnits !== undefined
              ? { totalUnits: message.totalUnits }
              : {}),
            ...(message.completedDurationMs !== undefined
              ? { completedDurationMs: message.completedDurationMs }
              : {}),
            ...(message.totalDurationMs !== undefined
              ? { totalDurationMs: message.totalDurationMs }
              : {}),
            ...(message.failedUnits !== undefined
              ? { failedUnits: message.failedUnits }
              : {}),
            percent: trPct,
          },
        };
      } else if (message.status === "needs_translation_consent") {
        nextTrStatus = {
          state: "needs_consent",
          progress: { stage: "download_required", percent: null },
        };
      } else if (message.status === "error" && activeJob.kind === "translate") {
        nextTrStatus = {
          state: "error",
          ...(message.errorKey ? { errorKey: message.errorKey } : {}),
          progress: { stage: "failed", percent: null },
        };
      } else if (
        message.status === "generating" &&
        message.translationStage !== "idle"
      ) {
        // Translation follows recognition, so it has no end point of its own yet.
        nextTrStatus = {
          state: "translating",
          progress: { stage: "processing", percent: null },
        };
      } else if (translatedTrack) {
        const partial =
          message.translationStage === "partially_completed" ||
          (message.failedUnits ?? 0) > 0 ||
          translationFailedIds.length > 0;
        nextTrStatus = {
          state: "ready",
          progress: {
            stage: partial ? "partially_completed" : "completed",
            ...(message.completedUnits !== undefined
              ? { completedUnits: message.completedUnits }
              : {}),
            ...(message.totalUnits !== undefined
              ? { totalUnits: message.totalUnits }
              : {}),
            ...(message.failedUnits !== undefined
              ? { failedUnits: message.failedUnits }
              : {}),
            percent: partial ? 99 : 100,
          },
        };
      } else if (
        message.status === "cancelled" ||
        message.status === "completed" ||
        // No subtitles were made, so none are being translated either.
        message.status === "error"
      ) {
        nextTrStatus = { state: "idle" };
      }
    } else if (!translatedTrack) {
      nextTrStatus = { state: "idle" };
    }

    const needsConsent =
      message.status === "needs_translation_consent" ||
      message.status === "needs_stt_consent" ||
      message.translationStage === "download_required";
    // An open panel has a button for it. The popup would take the focus, and
    // many pages then stop their video.
    const askNow =
      needsConsent &&
      !existing.panelOpen &&
      panelStartedTabs.delete(message.tabId);

    let nextCached = existing.cachedTranslations;

    const ended =
      message.status === "completed" || message.status === "cancelled";
    const stores =
      (ended || message.checkpoint === true) && Boolean(selectedFilename);

    const translation: CachedTranslationPayload | undefined =
      stores &&
      translatedTrack &&
      effectiveOriginal &&
      message.translationRouteKind
        ? {
            sourceTrackRevision: computeTrackContentRevision(effectiveOriginal),
            sourceLanguage:
              translatedTrack.sourceLanguage ??
              message.detectedSourceLanguage ??
              existing.sourceLanguage ??
              existing.detectedSourceLanguage,
            targetLanguage: translatedTrack.language ?? existing.targetLanguage,
            routeKind: message.translationRouteKind,
            status:
              message.status !== "completed" ||
              (message.translationFailedIds?.length ?? 0) > 0
                ? "partial"
                : "complete",
            failedIds: message.translationFailedIds ?? [],
            translatedTrack,
            ...(message.intermediateEnglishTrack
              ? { intermediateEnglishTrack: message.intermediateEnglishTrack }
              : {}),
            updatedAt: Date.now(),
          }
        : undefined;

    const storesTranscript =
      stores && message.recognizedTrack?.origin === "generated";
    if (
      storesTranscript &&
      message.recognizedTrack &&
      selectedFilename &&
      !(await saveGeneratedTranscript(
        message.tabId,
        message.recognizedTrack,
        selectedFilename,
        {
          ...(message.cacheIdentity
            ? { cacheIdentity: message.cacheIdentity }
            : {}),
          status:
            message.checkpoint || message.isPartial ? "partial" : "complete",
          ...(editedTrack ? { editedTrack } : {}),
          ...(translation ? { translation } : {}),
          ...(message.continuesId ? { continuesId: message.continuesId } : {}),
          ...(message.completedRanges
            ? { completedRanges: message.completedRanges }
            : {}),
          ...(message.failedChunkIndices
            ? { failedChunkIndices: message.failedChunkIndices }
            : {}),
        },
      )) &&
      ended
    ) {
      nextGenStatus = { ...nextGenStatus, noticeKey: NOT_STORED };
    }

    if (ended && translation && effectiveOriginal && selectedSourceId) {
      nextCached = upsertCachedTabTranslation(
        existing.cachedTranslations,
        selectedSourceId,
        effectiveOriginal,
        translation,
        mediaSessionIdentityForState(existing),
      );
      if (selectedSourceKind === "generated" && !storesTranscript) {
        await saveGeneratedTranslation(
          message.tabId,
          selectedSourceId,
          translation,
        );
      }
    }

    const nextView = viewDuringTranslation(existing, {
      translatedTrack,
      translationStatus: nextTrStatus,
    });

    // When speech/text language is newly detected and user didn't manually pin a
    // target language, recalculate targetLanguage using per-source preferences.
    let resolvedNextTarget = existing.targetLanguage;
    if (
      message.detectedSourceLanguage &&
      !existing.targetLanguageManual &&
      !translatedTrack
    ) {
      const prefs = await getTranslationPreferences();
      resolvedNextTarget = resolveDefaultTargetLanguage({
        fixedTargetLanguage: prefs.fixedTarget,
        resolvedSourceLanguage: resolveSourceLanguage({
          explicitSourceLanguage: existing.sourceLanguage,
          detectedSourceLanguage: message.detectedSourceLanguage,
        }),
        preferencesBySource: prefs.bySource,
        globalPreferredTarget: prefs.globalTarget,
      });
    }

    const baseNextState: TabPanelState = {
      ...existing,
      selectedSourceKind,
      selectedSourceId,
      selectedFilename,
      recognizedOriginalTrack: recognizedTrack,
      editedOriginalTrack: editedTrack,
      originalTrack: effectiveOriginal,
      translatedTrack,
      translationRouteKind,
      translationFailedIds,
      cachedTranslations: nextCached,
      detectedSourceLanguage:
        message.detectedSourceLanguage ?? existing.detectedSourceLanguage,
      targetLanguage: resolvedNextTarget,
      ...withIntentTarget(existing, resolvedNextTarget),
      view: nextView,
      // Explicitly preserve existing panelOpen & panelClosedEpoch — late updates
      // NEVER reopen a panel closed by the user.
      panelOpen: existing.panelOpen,
      panelClosedEpoch: existing.panelClosedEpoch,
      activeJob: ended
        ? null
        : { ...nextJob, targetLanguage: resolvedNextTarget },
      generationStatus: nextGenStatus,
      translationStatus: nextTrStatus,
      // What was heard belongs to the earlier video, not to this one. After a
      // reload, the same times mean another part of the broadcast.
      ...(message.errorKey === "listenOtherVideo" ||
      message.noticeKey === "listenReloaded"
        ? NO_SUBTITLES
        : {}),
    };

    const nextState = await reconcileExportIntent(
      message.tabId,
      baseNextState,
      {
        jobEnded: ended || message.status === "error",
        ...(message.status === "error" && message.errorKey
          ? { errorKey: message.errorKey }
          : {}),
        allowTranslationFollowUp:
          message.status === "completed" && activeJob.kind !== "translate",
      },
    );

    const res = await persistAndPushPanelState(message.tabId, nextState);
    if (!res.ok) {
      // No room for more. Keep what is stored and end the job, which would
      // otherwise seem to go on forever.
      await cancelRunnerJob(message.tabId, activeJob.jobId);
      const translating = activeJob.kind === "translate";
      await persistAndPushPanelState(message.tabId, {
        ...existing,
        cachedTranslations: {},
        exportIntent: null,
        activeJob: null,
        generationStatus: translating
          ? existing.generationStatus
          : { state: "error", errorKey: NOT_STORED },
        translationStatus: translating
          ? { state: "error", errorKey: NOT_STORED }
          : { state: "idle" },
      });
      return { ok: false, error: NOT_STORED };
    }
    if (
      message.status === "completed" &&
      activeJob.kind !== "translate" &&
      nextState.exportIntent?.status === "preparing" &&
      nextState.exportIntent.view === "translated" &&
      !isActiveJobRunning(nextState.activeJob)
    ) {
      await startTranslationForTab(message.tabId, {
        allowTranslationDownload: false,
        focusRunnerForConsent: false,
        preserveView: true,
      });
    }
    if (askNow) await showConsent(message.tabId);
    if (
      message.status === "error" &&
      (await shouldListenInstead(message.tabId, message.jobId, nextState))
    ) {
      const allowed = mayListenInstead.get(message.tabId);
      mayListenInstead.delete(message.tabId);
      await listenInPopup(
        message.tabId,
        allowed?.allowSttModelDownload === true,
      );
    }
    return { ok: true };
  });
}

/**
 * After a bounded recovery reload completes on the intended tab & origin,
 * waits briefly for media readiness and safely restores playback position
 * without restarting tab audio capture or altering user preferences.
 */
async function completeReloadRecoveryAfterLoad(
  tabId: number,
  origin: string,
  resumeTimeMs: number | null,
): Promise<void> {
  const revision = revisionFor(tabId);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    if (revision !== revisionFor(tabId)) return;
    if ((await authorizedOrigin(tabId)) !== origin) return;
    const discovered = await findPageMedia(tabId, origin).catch(() => null);
    if (discovered) {
      const updated = await serial(async () => {
        if (revision !== revisionFor(tabId)) return null;
        if ((await authorizedOrigin(tabId)) !== origin) return null;
        return registerDiscoveredMediaForTab(tabId, origin, discovered);
      });
      const players = filterMeaningfulVideoPlayers(updated?.players ?? []);
      const preferred = selectPreferredVideoPlayer(players);
      if (preferred && (preferred.duration !== null || preferred.isLive)) {
        if (
          resumeTimeMs !== null &&
          resumeTimeMs > 2_000 &&
          !preferred.isLive &&
          preferred.duration !== null &&
          resumeTimeMs < preferred.duration * 1000 - 1_000
        ) {
          await seekVideoPlayer(
            tabId,
            origin,
            preferred.id,
            Math.round(resumeTimeMs),
            preferred.frameId ?? 0,
            preferred.frameOrigin,
          ).catch(() => false);
        }
        return;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

export default defineBackground(() => {
  const localeReady = initializeUiLocale();
  watchUiLocale(() => {
    // Refresh existing presentation only; never open a panel or launch a job.
    void serial(async () => {
      const data = await chrome.storage.session.get(null);
      for (const key of Object.keys(data)) {
        if (!/^panelState:\d+$/.test(key)) continue;
        const tabId = Number(key.slice(11));
        const state = await getTabPanelState(tabId);
        if (state?.panelOpen) {
          await pushFloatingPanelUpdate(
            tabId,
            await panelPayloadFor(tabId, state),
          ).catch(() => false);
        }
      }
      await refreshAllActions();
    }).catch(() => undefined);
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (runner.isOwnTab(tabId)) return;
    if (changeInfo.status === "complete") {
      const currentOrigin = webOrigin(tab.url);
      if (currentOrigin) {
        void serial(async () => {
          const rec = await getTabReloadRecovery(tabId);
          if (
            !rec?.pendingRestore ||
            rec.pendingRestore.origin !== currentOrigin
          ) {
            return null;
          }
          const { resumeTimeMs } = rec.pendingRestore;
          await saveTabReloadRecovery(tabId, {
            origin: rec.origin,
            attempts: rec.attempts,
          });
          return resumeTimeMs;
        })
          .then((resumeTimeMs) => {
            if (resumeTimeMs !== null && resumeTimeMs !== undefined) {
              return completeReloadRecoveryAfterLoad(
                tabId,
                currentOrigin,
                resumeTimeMs,
              );
            }
          })
          .catch(() => undefined);
      }
      return;
    }
    if (changeInfo.status !== "loading" && !changeInfo.url) return;
    const pageKey = videoPageKey(changeInfo.url);
    const known = videoPages.get(tabId);
    if (pageKey) videoPages.set(tabId, pageKey);
    if (pageKey && (known === pageKey || (!known && !videoPagesRestored))) {
      // A jump to another time or part of the page. A page that was really
      // loaded again has another document.
      void serial(async () => {
        if (await showsSamePage(tabId, pageKey)) return;
        invalidate(tabId);
        await forgetPage(tabId, changeInfo.url);
      }).catch(() => undefined);
      return;
    }
    invalidate(tabId);
    void serial(() => forgetPage(tabId, changeInfo.url ?? tab.url)).catch(
      () => undefined,
    );
  });
  chrome.tabs.onActivated.addListener(({ tabId }) => {
    if (runner.isOwnTab(tabId)) return;
    void serial(() => stateFor(tabId)).catch(() => undefined);
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    if (runner.isOwnTab(tabId)) {
      runner.forgetTab();
      panelStartedTabs.clear();
      // Mark any tabs with in-flight runner jobs as cancelled cleanly.
      void serial(async () => {
        const data = await chrome.storage.session.get(null).catch(() => ({}));
        for (const [k, v] of Object.entries(data)) {
          if (/^panelState:\d+$/.test(k) && v && typeof v === "object") {
            const st = v as TabPanelState;
            if (
              isActiveJobRunning(st.activeJob) ||
              st.activeJob?.status === "needs_stt_consent" ||
              st.activeJob?.status === "needs_translation_consent"
            ) {
              const id = Number(k.slice(11));
              await persistAndPushPanelState(id, {
                ...st,
                activeJob: null,
                generationStatus: { state: "idle" },
                translationStatus: st.translatedTrack
                  ? { state: "ready" }
                  : { state: "idle" },
              });
            }
          }
        }
      }).catch(() => undefined);
      return;
    }
    invalidate(tabId);
    void serial(async () => {
      await cancelRunnerJob(tabId);
      await clearTab(tabId);
      await clearTabAudioResources(tabId);
      await clearTabGeneratedTranscripts(tabId);
      await clearTabPanelState(tabId);
      await clearTabReloadRecovery(tabId);
      await cancelPendingForTab(tabId);
      revisions.forget(tabId);
      videoPages.delete(tabId);
    }).catch(() => undefined);
  });
  chrome.permissions.onAdded.addListener((permission) => {
    if (
      permission.permissions?.includes("webRequest") ||
      permission.origins?.some(
        (origin) =>
          HOST_ACCESS.includes(origin) ||
          origin === "<all_urls>" ||
          origin === "*://*/*",
      )
    )
      void serial(reconcileCapture).catch(() => undefined);
  });
  chrome.permissions.onRemoved.addListener(() => {
    capture.detach();
    invalidate();
    void serial(async () => {
      await saveDetectionSettings({ enabled: false, sites: [] });
      await resetCapture();
      await releaseUnpairedCaptureAccess();
      await refreshAllActions();
    }).catch(() => undefined);
  });

  chrome.runtime.onMessage.addListener(
    (message: unknown, sender, sendResponse) => {
      if (sender.id !== chrome.runtime.id) return;

      const popupUrl = chrome.runtime.getURL("popup.html");
      const fromPopup =
        sender.url === popupUrl ||
        (typeof sender.url === "string" &&
          sender.url.startsWith(`${popupUrl}?`));
      const fromRunner = isRunnerUrl(sender.url);

      if (fromRunner && isRunnerRuntimeMessage(message)) {
        if (typeof sender.tab?.id === "number") {
          runner.setTab(sender.tab.id);
        }
        void Promise.all([revisions.ready, localeReady])
          .then(() => handleRunnerMessage(message))
          .then(sendResponse)
          .catch((error: unknown) => {
            sendResponse({
              ok: false,
              error: error instanceof Error ? error.message : "requestFailed",
            });
          });
        return true;
      }

      if ((fromPopup || fromRunner) && isExtensionMessage(message)) {
        void Promise.all([revisions.ready, localeReady])
          .then(() => handle(message, sender.documentId))
          .then(sendResponse)
          .catch((error: unknown) => {
            sendResponse({
              ok: false,
              error: error instanceof Error ? error.message : "requestFailed",
            });
          });
        return true;
      }

      if (
        !fromPopup &&
        !fromRunner &&
        typeof sender.tab?.id === "number" &&
        isPanelClockMessage(message)
      ) {
        void relayPanelClock(
          sender.tab.id,
          sender.frameId ?? 0,
          webOrigin(sender.url),
          message,
        ).then(
          (ok) => sendResponse({ ok }),
          () => sendResponse({ ok: false }),
        );
        return true;
      }

      if (
        !fromPopup &&
        !fromRunner &&
        typeof sender.tab?.id === "number" &&
        isPanelRuntimeMessage(message)
      ) {
        const senderTabId = sender.tab.id;
        const senderOrigin = webOrigin(sender.url);
        if (!senderOrigin) return;
        void Promise.all([revisions.ready, localeReady])
          .then(() =>
            handlePanelMessage(
              senderTabId,
              senderOrigin,
              sender.frameId ?? 0,
              message,
            ),
          )
          .then(sendResponse)
          .catch((error: unknown) => {
            sendResponse({
              ok: false,
              error: error instanceof Error ? error.message : "requestFailed",
            });
          });
        return true;
      }
    },
  );

  chrome.runtime.onConnect.addListener((port) => {
    if (port.sender?.id !== chrome.runtime.id || port.name !== RUNNER_PORT) {
      return;
    }
    port.onDisconnect.addListener(() => {
      void serial(endLostJobs).catch(() => undefined);
    });
  });

  capture.attach();
  void serial(endLostJobs).catch(() => undefined);
  void serial(reconcileCapture).catch(() => undefined);
});

async function handlePanelMessage(
  tabId: number,
  senderOrigin: string,
  senderFrameId: number,
  message: PanelRuntimeMessage,
): Promise<Record<string, unknown>> {
  // Handle PANEL_REQUEST_TRANSLATE and PANEL_VIDEO_REPLACED outside a single
  // monolithic serial lock so subtitle network fetches and page discovery
  // executeScript calls never block other tabs, cancellations, or cleanup.
  if (message.type === "PAGE_VIDEO_MAY_BE_BACK") {
    await rememberReturnedVideo(tabId);
    return { ok: true };
  }

  if (message.type === "PANEL_REQUEST_TRANSLATE") {
    return handlePanelPrimaryAction(
      tabId,
      senderOrigin,
      senderFrameId,
      message,
    );
  }

  if (message.type === "PANEL_OPEN_POPUP") {
    await serial(() =>
      authorizePanelSender(tabId, senderOrigin, senderFrameId, message),
    );
    return (await openPopup(tabId))
      ? { ok: true }
      : { ok: false, error: i18nMessage("listenNeedsClick", "") };
  }

  if (message.type === "PANEL_SELECT_SOURCE") {
    await serial(() =>
      authorizePanelSender(tabId, senderOrigin, senderFrameId, message),
    );
    return selectSourceFromPanel(tabId, message.kind, message.id).catch(
      localizedFailure,
    );
  }

  if (message.type === "PANEL_VIDEO_REPLACED") {
    // An advert swaps the source too. Listening follows the media's length.
    const current = await getTabPanelState(tabId);
    if (current && isListening(current)) return { ok: true };
    const cleared = await serial(async () => {
      const { tabOrigin, existing } = await authorizePanelSender(
        tabId,
        senderOrigin,
        senderFrameId,
        message,
      );
      await cancelRunnerJob(tabId);
      const next: TabPanelState = {
        ...existing,
        ...NO_SUBTITLES,
        activeJob: null,
        translationStatus: { state: "idle" },
        // Why listening to a broadcast ended still holds.
        generationStatus: {
          state: "idle",
          ...(existing.generationStatus.noticeKey === "listenReloaded"
            ? { noticeKey: "listenReloaded" }
            : {}),
        },
      };
      const res = await persistAndPushPanelState(tabId, next);
      const authOrigin = await authorizedOrigin(tabId);
      return {
        ok: res.ok,
        panelState: res.panelState,
        refreshOrigin:
          authOrigin && authOrigin === tabOrigin ? authOrigin : null,
        requestRevision: revisionFor(tabId),
      };
    });
    if (cleared.refreshOrigin) {
      const refreshed = await discoverAndRegisterPageMediaOutsideSerial(
        tabId,
        cleared.refreshOrigin,
        cleared.requestRevision,
      );
      if (refreshed) {
        return { ok: true, panelState: refreshed };
      }
    }
    return { ok: cleared.ok, panelState: cleared.panelState };
  }

  return serial(async () => {
    const { existing } = await authorizePanelSender(
      tabId,
      senderOrigin,
      senderFrameId,
      // The page notices fullscreen while its panel is covered, and closing is
      // what the user wants whichever panel it was.
      message.type === "PANEL_PLAYER_FULLSCREEN" ||
        message.type === "PANEL_WATCH_PLAYER" ||
        message.type === "PANEL_CLOSED_BY_USER"
        ? undefined
        : message,
    );

    if (message.type === "PANEL_SET_POSITION") {
      await saveFloatingPanelPosition(message.position);
      return { ok: true };
    }

    if (message.type === "PANEL_CLOSED_BY_USER") {
      if ((message.panel?.closedEpoch ?? 0) < existing.panelClosedEpoch) {
        return { ok: true, panelState: existing };
      }
      let base = existing;
      if (shouldStopJobOnOverlayClose(existing)) {
        const cancelled = await cancelJobKeepingProgress(
          tabId,
          undefined,
          true,
        );
        if (cancelled) base = cancelled;
      }
      const next: TabPanelState = {
        ...returnPanelToPage(base),
        panelOpen: false,
        panelClosedEpoch: existing.panelClosedEpoch + 1,
      };
      waitingStarts.delete(tabId);
      // Closed while fullscreen: the page's own panel waits for its return.
      await stopOtherPanels(tabId, [], [0, ...playerFrameIds(existing)]);
      const saved = await saveTabPanelState(tabId, next);
      return { ok: saved.ok, panelState: saved.state };
    }

    if (message.type === "PANEL_WATCH_PLAYER") {
      const player = existing.players.find(
        ({ id }) => id === message.playerId && id === existing.selectedPlayerId,
      );
      const frameId = player?.frameId ?? 0;
      if (!player || frameId === 0 || senderFrameId !== 0) return { ok: false };
      const [result] = await chrome.scripting
        .executeScript({
          target: { tabId, frameIds: [frameId] },
          func: reportPanelClockInDocument,
          args: [player.id],
        })
        .catch(() => []);
      return { ok: result?.result === true };
    }

    if (message.type === "PANEL_PLAYER_FULLSCREEN") {
      if (senderFrameId !== 0) return { ok: false };
      const handover = existing.panelHandover ?? 0;
      // Overtaken by a later change. The page goes on from the current number.
      if (message.handover <= handover) return { ok: false, handover };
      const closedEpoch = message.panel?.closedEpoch ?? 0;
      if (closedEpoch < existing.panelClosedEpoch) {
        await stopOtherPanels(tabId, [], [0, ...playerFrameIds(existing)]);
        return { ok: false };
      }
      const frameId =
        existing.players.find(({ id }) => id === existing.selectedPlayerId)
          ?.frameId ?? 0;
      const onPage: TabPanelState = {
        ...existing,
        panelOpen: true,
        panelInPlayerFrame: false,
        panelHandover: message.handover,
      };
      if (!message.active) {
        // Whichever player is chosen by now, no frame keeps a panel.
        const saved = await persistAndPushPanelState(tabId, onPage);
        return { ok: saved.ok && !saved.panelPushFailed };
      }
      if (!existing.panelOpen || frameId === 0) return { ok: false };
      if (
        !(await isPlayerFrameFullscreen(
          tabId,
          frameId,
          message.fullscreenIndex,
        ))
      ) {
        // Another frame of the page, such as an advert, went fullscreen, or
        // the page cannot tell which one and the player's is only slow.
        return { ok: false, refused: message.fullscreenIndex !== undefined };
      }
      const next: TabPanelState = { ...onPage, panelInPlayerFrame: true };
      await stopOtherPanels(tabId, [0, frameId], playerFrameIds(existing));
      const shown = await openOrUpdateFloatingPanel(
        tabId,
        await panelPayloadFor(tabId, next),
      ).catch(() => false);
      if (!shown) await stopVideoOverlay(tabId, frameId);
      // Later updates go to where the panel really is.
      await saveTabPanelState(tabId, shown ? next : onPage);
      return { ok: shown };
    }

    if (message.type === "PANEL_SET_VIEW") {
      const next: TabPanelState = {
        ...existing,
        view: message.view,
        viewChosen: true,
      };
      const saved = await saveTabPanelState(tabId, next);
      if (
        saved.ok &&
        message.view === "translated" &&
        next.originalTrack &&
        !next.translatedTrack &&
        !isActiveJobRunning(next.activeJob) &&
        next.translationStatus.state === "idle"
      ) {
        const started = await startTranslationForTab(tabId, {
          allowTranslationDownload: false,
          focusRunnerForConsent: true,
          preserveView: true,
        });
        return started.error === "translationRouteSameLanguage"
          ? { ok: true, panelState: started.panelState }
          : started;
      }
      return { ok: saved.ok, panelState: saved.state };
    }

    if (message.type === "PANEL_SELECT_PLAYER") {
      const requestedPlayer = existing.players.find(
        (player) => player.id === message.playerId,
      );
      // The panel offers the players in the chosen player's frame.
      const panelFrameId =
        senderFrameId === 0
          ? (existing.players.find(
              (player) => player.id === existing.selectedPlayerId,
            )?.frameId ?? 0)
          : senderFrameId;
      if (
        message.playerId &&
        (!requestedPlayer || (requestedPlayer.frameId ?? 0) !== panelFrameId)
      ) {
        throw new Error("permissionDenied");
      }
      const switched = message.playerId !== existing.selectedPlayerId;
      if (switched) {
        await cancelRunnerJob(tabId);
      }
      const next: TabPanelState = switched
        ? {
            ...existing,
            selectedPlayerId: message.playerId || null,
            selectedPlayerManual: Boolean(message.playerId),
            selectedSourceKind: null,
            selectedSourceId: null,
            selectedFilename: null,
            recognizedOriginalTrack: null,
            editedOriginalTrack: null,
            originalTrack: null,
            translatedTrack: null,
            translationRouteKind: null,
            translationFailedIds: [],
            view: "original",
            viewChosen: false,
            activeJob: null,
            exportIntent: null,
            translationStatus: { state: "idle" },
            generationStatus: { state: "idle" },
          }
        : {
            ...existing,
            selectedPlayerId: message.playerId || null,
            selectedPlayerManual: Boolean(message.playerId),
          };
      const res = await persistAndPushPanelState(tabId, next);
      return { ok: res.ok, panelState: res.panelState };
    }

    if (message.type === "PANEL_SET_LANGUAGES") {
      return applyLanguageChangeForTab(tabId, existing, {
        sourceLanguage: message.sourceLanguage,
        targetLanguage: message.targetLanguage,
        ...(message.targetManual !== undefined
          ? { targetManual: message.targetManual }
          : {}),
        allowTranslationDownload: false,
        focusRunnerForConsent: true,
      });
    }

    if (message.type === "PANEL_DOWNLOAD_MODEL") {
      return downloadModelFromPanel(tabId, existing);
    }

    if (message.type === "PANEL_CANCEL_JOB") {
      const next = await cancelJobKeepingProgress(tabId);
      if (!next) return { ok: true };
      const res = await persistAndPushPanelState(tabId, next);
      return { ok: res.ok, panelState: res.panelState };
    }

    return { ok: false };
  });
}

async function handle(
  message: ExtensionMessage,
  senderDocumentId?: string,
): Promise<Record<string, unknown>> {
  if (message.type === "GET_STATE")
    return serial(() => stateFor(message.tabId));

  if (message.type === "REGISTER_DISCOVERED_PAGE_MEDIA") {
    return serial(async () => {
      if (message.revision !== revisionFor(message.tabId)) {
        return { ok: false, error: "staleRevision" };
      }
      const tab = await chrome.tabs.get(message.tabId).catch(() => undefined);
      const tabOrigin = webOrigin(tab?.url);
      if (!tabOrigin) return { ok: false, error: "invalidTab" };

      await registerDiscoveredMediaForTab(message.tabId, tabOrigin, {
        documentId: message.documentId,
        ...(message.focused === undefined ? {} : { focused: message.focused }),
        players: message.players as unknown as VideoPlayer[],
        trackElements: message.trackElements,
        nativeTracks: message.nativeTracks,
        directVideoMedia: message.directVideoMedia,
        resources: message.resources,
      });
      return stateFor(message.tabId);
    });
  }

  if (message.type === "SELECT_SUBTITLE_SOURCE") {
    return serial(async () => {
      if (message.revision !== revisionFor(message.tabId)) {
        return { ok: false, error: "staleRevision" };
      }
      const tab = await chrome.tabs.get(message.tabId).catch(() => undefined);
      const origin = webOrigin(tab?.url);
      if (!origin) return { ok: false, error: "invalidTab" };
      const existing = await getOrCreatePanelState(message.tabId, origin);

      if (
        existing.activeJob &&
        existing.activeJob.sourceId !== message.sourceId
      ) {
        await cancelRunnerJob(message.tabId, existing.activeJob.jobId);
      }

      const activeTrack = message.editedTrack ?? message.recognizedTrack;
      const detectedLang =
        message.detectedSourceLanguage ??
        (message.recognizedTrack.language
          ? (normalizeTranslationLanguageTag(
              message.recognizedTrack.language,
            ) ?? "")
          : "");
      const effectiveSrc = resolveSourceLanguage({
        explicitSourceLanguage: existing.sourceLanguage,
        trackLanguage: message.recognizedTrack.language,
        detectedSourceLanguage: detectedLang,
      });
      const prefs = await getTranslationPreferences();
      const sourceSwitched = message.sourceId !== existing.selectedSourceId;
      const resolvedTarget = resolveDefaultTargetLanguage({
        explicitTargetLanguage:
          !sourceSwitched && existing.targetLanguageManual
            ? existing.targetLanguage
            : null,
        fixedTargetLanguage: prefs.fixedTarget,
        resolvedSourceLanguage: effectiveSrc,
        preferencesBySource: prefs.bySource,
        globalPreferredTarget: prefs.globalTarget,
      });

      let cached = findCachedTabTranslation(
        existing,
        message.sourceId,
        activeTrack,
        resolvedTarget,
        effectiveSrc,
      );
      if (!cached && message.sourceKind === "generated") {
        const generated = await getTabGeneratedTranscripts(message.tabId);
        const record = generated.find((r) => r.id === message.sourceId);
        if (record) {
          cached = findMatchingCachedTranslation(
            record,
            activeTrack,
            resolvedTarget,
            effectiveSrc,
          );
        }
      }

      const next: TabPanelState = {
        ...existing,
        revision: message.revision,
        selectedSourceKind: message.sourceKind,
        selectedSourceId: message.sourceId,
        selectedFilename: message.filename,
        recognizedOriginalTrack: message.recognizedTrack,
        editedOriginalTrack: message.editedTrack ?? null,
        originalTrack: activeTrack,
        translatedTrack: cached ? cached.translatedTrack : null,
        translationRouteKind: cached ? cached.routeKind : null,
        translationFailedIds: cached ? [...cached.failedIds] : [],
        detectedSourceLanguage: detectedLang,
        targetLanguage: resolvedTarget,
        targetLanguageManual: sourceSwitched
          ? false
          : Boolean(existing.targetLanguageManual),
        ...(sourceSwitched
          ? {
              view: cached ? ("translated" as const) : ("original" as const),
              viewChosen: false,
            }
          : {}),
        ...(message.playerId !== undefined
          ? { selectedPlayerId: message.playerId }
          : {}),
        activeJob:
          existing.activeJob?.sourceId === message.sourceId
            ? existing.activeJob
            : null,
        ...(sourceSwitched ? { exportIntent: null } : {}),
        translationStatus: cached ? { state: "ready" } : { state: "idle" },
      };
      const res = await persistAndPushPanelState(message.tabId, next);
      return { ok: res.ok, panelState: res.panelState };
    });
  }

  if (message.type === "CLEAR_SUBTITLE_SELECTION") {
    return serial(async () => {
      if (message.revision !== revisionFor(message.tabId)) {
        return { ok: false, error: "staleRevision" };
      }
      const tab = await chrome.tabs.get(message.tabId).catch(() => undefined);
      const origin = webOrigin(tab?.url);
      if (!origin) return { ok: false, error: "invalidTab" };
      const existing = await getOrCreatePanelState(message.tabId, origin);
      if (existing.activeJob?.kind === "translate") {
        await cancelRunnerJob(message.tabId, existing.activeJob.jobId);
      }
      const next: TabPanelState = {
        ...existing,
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
        viewChosen: false,
        activeJob:
          existing.activeJob?.kind === "translate" ? null : existing.activeJob,
        exportIntent: null,
        translationStatus: { state: "idle" },
      };
      const res = await persistAndPushPanelState(message.tabId, next);
      return { ok: res.ok, panelState: res.panelState };
    });
  }

  if (message.type === "UPDATE_SUBTITLE_EDIT") {
    return serial(async () => {
      if (message.revision !== revisionFor(message.tabId)) {
        return { ok: false, error: "staleRevision" };
      }
      const existing = await getTabPanelState(message.tabId);
      if (!existing || existing.selectedSourceId !== message.sourceId) {
        return { ok: false, error: "staleState" };
      }
      if (existing.activeJob?.kind === "translate") {
        await cancelRunnerJob(message.tabId, existing.activeJob.jobId);
      }
      const activeTrack =
        message.editedTrack ?? existing.recognizedOriginalTrack;
      // Preserve immutable recognizedOriginalTrack; re-check cached translation
      // in case the user reverted edits back to the original recognized track.
      const effectiveSrc =
        existing.sourceLanguage || existing.detectedSourceLanguage;
      const cached = findCachedTabTranslation(
        existing,
        existing.selectedSourceId,
        activeTrack,
        existing.targetLanguage,
        effectiveSrc,
      );
      const next: TabPanelState = {
        ...existing,
        editedOriginalTrack: message.editedTrack,
        originalTrack: activeTrack,
        translatedTrack: cached ? cached.translatedTrack : null,
        translationRouteKind: cached ? cached.routeKind : null,
        translationFailedIds: cached ? [...cached.failedIds] : [],
        view: cached ? existing.view : "original",
        activeJob:
          existing.activeJob?.kind === "translate" ? null : existing.activeJob,
        exportIntent: null,
        translationStatus: cached ? { state: "ready" } : { state: "idle" },
      };
      if (existing.selectedSourceKind === "generated") {
        await updateGeneratedTranscriptEdit(
          message.tabId,
          message.sourceId,
          message.editedTrack,
        );
      }
      const res = await persistAndPushPanelState(message.tabId, next);
      return {
        ok: res.ok,
        panelState: res.panelState,
        records: await getTabGeneratedTranscripts(message.tabId),
      };
    });
  }

  if (message.type === "SET_TAB_LANGUAGES") {
    return serial(async () => {
      if (message.revision !== revisionFor(message.tabId)) {
        return { ok: false, error: "staleRevision" };
      }
      const tab = await chrome.tabs.get(message.tabId).catch(() => undefined);
      const origin = webOrigin(tab?.url);
      if (!origin) return { ok: false, error: "invalidTab" };
      const existing = await getOrCreatePanelState(message.tabId, origin);
      return applyLanguageChangeForTab(message.tabId, existing, {
        sourceLanguage: message.sourceLanguage,
        targetLanguage: message.targetLanguage,
        ...(message.targetManual !== undefined
          ? { targetManual: message.targetManual }
          : {}),
        allowTranslationDownload: false,
        focusRunnerForConsent: false,
      });
    });
  }

  if (message.type === "SET_TAB_VIEW") {
    return serial(async () => {
      if (message.revision !== revisionFor(message.tabId)) {
        return { ok: false, error: "staleRevision" };
      }
      const existing = await getTabPanelState(message.tabId);
      if (!existing) return { ok: false, error: "staleState" };
      const res = await persistAndPushPanelState(message.tabId, {
        ...existing,
        view: message.view,
        viewChosen: true,
      });
      if (
        res.ok &&
        message.view === "translated" &&
        existing.originalTrack &&
        !existing.translatedTrack &&
        !isActiveJobRunning(existing.activeJob) &&
        existing.translationStatus.state === "idle"
      ) {
        const started = await startTranslationForTab(message.tabId, {
          allowTranslationDownload: false,
          focusRunnerForConsent: false,
          preserveView: true,
        });
        return started.error === "translationRouteSameLanguage"
          ? { ok: true, panelState: started.panelState }
          : started;
      }
      return { ok: res.ok, panelState: res.panelState };
    });
  }

  if (message.type === "SELECT_TAB_PLAYER") {
    return serial(async () => {
      if (message.revision !== revisionFor(message.tabId)) {
        return { ok: false, error: "staleRevision" };
      }
      const tab = await chrome.tabs.get(message.tabId).catch(() => undefined);
      const origin = webOrigin(tab?.url);
      if (!origin) return { ok: false, error: "invalidTab" };
      const existing = await getOrCreatePanelState(message.tabId, origin);
      const switched = message.playerId !== existing.selectedPlayerId;
      if (switched) {
        await cancelRunnerJob(message.tabId);
      }
      const next: TabPanelState = switched
        ? {
            ...existing,
            selectedPlayerId: message.playerId,
            selectedPlayerManual: true,
            ...(message.players
              ? { players: message.players as unknown as VideoPlayer[] }
              : {}),
            selectedSourceKind: null,
            selectedSourceId: null,
            selectedFilename: null,
            recognizedOriginalTrack: null,
            editedOriginalTrack: null,
            originalTrack: null,
            translatedTrack: null,
            translationRouteKind: null,
            translationFailedIds: [],
            view: "original",
            viewChosen: false,
            activeJob: null,
            exportIntent: null,
            translationStatus: { state: "idle" },
            generationStatus: { state: "idle" },
          }
        : {
            ...existing,
            selectedPlayerId: message.playerId,
            selectedPlayerManual: true,
            ...(message.players
              ? { players: message.players as unknown as VideoPlayer[] }
              : {}),
          };
      const res = await persistAndPushPanelState(message.tabId, next);
      return { ok: res.ok, panelState: res.panelState };
    });
  }

  if (message.type === "SET_PANEL_VISIBILITY") {
    return serial(async () => {
      if (message.revision !== revisionFor(message.tabId)) {
        return { ok: false, error: "staleRevision" };
      }
      const tab = await chrome.tabs.get(message.tabId).catch(() => undefined);
      const origin = webOrigin(tab?.url);
      if (!origin) return { ok: false, error: "invalidTab" };
      const existing = await getOrCreatePanelState(message.tabId, origin);
      // Opened or closed from the popup, the panel starts on the page again;
      // it hands over by itself if the player's frame is still fullscreen.
      const next: TabPanelState = {
        ...returnPanelToPage(existing),
        panelOpen: message.open,
        panelClosedEpoch: message.open
          ? existing.panelClosedEpoch
          : existing.panelClosedEpoch + 1,
        ...(message.playerId !== undefined
          ? { selectedPlayerId: message.playerId, selectedPlayerManual: true }
          : {}),
        ...(message.players
          ? { players: message.players as unknown as VideoPlayer[] }
          : {}),
      };
      if (!message.open) {
        await stopOtherPanels(
          message.tabId,
          [],
          [0, ...playerFrameIds(existing)],
        );
      }
      // The popup has just shown it; this adds what else it can offer.
      const saved = await persistAndPushPanelState(message.tabId, next);
      return { ok: saved.ok, panelState: saved.panelState };
    });
  }

  if (message.type === "START_TAB_GENERATION") {
    return serial(async () => {
      if (message.revision !== revisionFor(message.tabId)) {
        return { ok: false, error: "staleRevision" };
      }
      return startGenerationForTab(message.tabId, {
        resourceId: message.resourceId,
        sourceLanguage: message.sourceLanguage,
        targetLanguage: message.targetLanguage,
        withTranslation: message.withTranslation,
        allowSttModelDownload: Boolean(message.allowSttModelDownload),
        allowTranslationDownload: Boolean(message.allowTranslationDownload),
        focusRunnerForConsent: false,
        priorityStartMs: message.priorityStartMs,
        playerId: message.playerId,
      });
    });
  }

  if (message.type === "START_TAB_LISTENING") {
    return serial(async () => {
      if (message.revision !== revisionFor(message.tabId)) {
        return { ok: false, error: "staleRevision" };
      }
      clickedStream = message.streamId
        ? {
            tabId: message.tabId,
            streamId: message.streamId,
            at: Date.now(),
          }
        : null;
      const allowSttModelDownload =
        Boolean(message.allowSttModelDownload) ||
        waitingStart(message.tabId, "popup")?.allowSttModelDownload === true;
      waitingStarts.delete(message.tabId);
      return startListeningForTab(message.tabId, { allowSttModelDownload });
    });
  }

  if (message.type === "CONFIRM_STT_CONSENT") {
    return serial(() => confirmSttConsentForTab(message.tabId, message.jobId));
  }

  if (message.type === "START_TAB_PRIMARY_ACTION") {
    const origin = await serial(() => authorizedOrigin(message.tabId));
    if (!origin) return { ok: false, error: "permissionDenied" };
    if (message.revision !== revisionFor(message.tabId)) {
      return { ok: false, error: "staleRevision" };
    }
    await serial(() => forgetChosenView(message.tabId));
    // The popup may close by then, so it opens again for a translation model.
    const allowSttModelDownload = message.allowSttModelDownload === true;
    const allowTranslationDownload = message.allowTranslationDownload === true;
    const reply = await runPrimaryActionForTab(
      message.tabId,
      origin,
      message.revision,
      {
        focusRunnerForConsent: true,
        preferAudio: message.preferAudio === true,
        allowSttModelDownload,
        allowTranslationDownload,
        waitForVideo: true,
      },
    );
    if (reply.ok && reply.jobId) {
      mayListenInstead.set(message.tabId, {
        jobId: reply.jobId,
        allowSttModelDownload,
      });
    }
    // The popup closes when the viewer clicks the page. Its click also covers
    // the tab's sound, so it goes on all the same.
    if (
      reply.needsListening &&
      message.revision === revisionFor(message.tabId) &&
      !(await isStillOpen(senderDocumentId)) &&
      (await getTabPanelState(message.tabId))?.panelOpen
    ) {
      await listenInPopup(message.tabId, allowSttModelDownload);
    }
    return reply;
  }

  if (message.type === "RECOVER_TAB_RELOAD") {
    const origin = await serial(() => authorizedOrigin(message.tabId));
    if (!origin) return { ok: false, error: "permissionDenied" };
    if (message.revision !== revisionFor(message.tabId)) {
      return { ok: false, error: "staleRevision" };
    }
    const isManual = message.manual === true;
    const prefs = await getTranslationPreferences();
    let pageSafe = true;
    if (!isManual) {
      const hasScripting = await chrome.permissions
        .contains({ permissions: ["scripting"] })
        .catch(() => false);
      if (!hasScripting) {
        return { ok: false, reason: "unsafe_unsaved_work" };
      }
      const [probe] = await chrome.scripting
        .executeScript({
          target: { tabId: message.tabId, frameIds: [0] },
          func: checkPageSafeForAutoReloadInDocument,
          args: [origin],
        })
        .catch(() => []);
      pageSafe = probe?.result === true;
    }
    return serial(async () => {
      if (message.revision !== revisionFor(message.tabId)) {
        return { ok: false, error: "staleRevision" };
      }
      const currentOrigin = await authorizedOrigin(message.tabId);
      if (!currentOrigin || currentOrigin !== origin) {
        return { ok: false, error: "permissionDenied" };
      }
      const existing = await getOrCreatePanelState(message.tabId, origin);
      const tab = await chrome.tabs.get(message.tabId).catch(() => undefined);
      const [rawSubtitles, rawAudio, generated] = await Promise.all([
        getTabSubtitles(message.tabId),
        getTabAudioResources(message.tabId),
        getTabGeneratedTranscripts(message.tabId),
      ]);
      const meaningfulPlayers = filterMeaningfulVideoPlayers(existing.players);
      const selectedPlayer =
        meaningfulPlayers.find((p) => p.id === existing.selectedPlayerId) ??
        selectPreferredVideoPlayer(meaningfulPlayers);
      const audioResources = rawAudio
        .filter((e) => e.pageOrigin === origin)
        .map(sanitizeAudioEntry);
      const ownedSubs = filterSubtitlesForPlayer(
        rawSubtitles.filter((e) => e.pageOrigin === origin && mayBeCaptions(e)),
        selectedPlayer,
        {
          requireOwnership: true,
          allPlayers: meaningfulPlayers,
          playerCount: meaningfulPlayers.length,
          tabUrl: tab?.url ?? null,
          documentId: existing.documentId,
          documentRevision: message.revision,
        },
      );
      const capability = resolveTabMediaCapability({
        origin,
        tabUrl: tab?.url ?? null,
        documentId: existing.documentId,
        documentRevision: message.revision,
        subtitles: rawSubtitles.filter((e) => e.pageOrigin === origin),
        generatedTranscripts: generated,
        audioResources,
        players: meaningfulPlayers,
        selectedPlayer,
      });
      const rec = await getTabReloadRecovery(message.tabId);
      const attempts = rec && rec.origin === origin ? rec.attempts : 0;
      const eligibility = evaluateReloadRecoveryEligibility({
        authorized: true,
        hasOwnedSubtitles: ownedSubs.length > 0,
        mediaAvailability: capability.mediaAvailability,
        selectedPlayer,
        activeJob: existing.activeJob,
        attemptsForActivation: attempts,
        autoReloadEnabled: isManual ? true : prefs.autoReloadRecovery,
        pageSafeForAutoReload: isManual ? true : pageSafe,
      });
      if (!eligibility.canAutoReload) {
        return { ok: false, reason: eligibility.reason };
      }
      const resumeTimeMs =
        selectedPlayer &&
        !selectedPlayer.isLive &&
        typeof selectedPlayer.currentTimeMs === "number" &&
        Number.isFinite(selectedPlayer.currentTimeMs) &&
        selectedPlayer.currentTimeMs > 2_000
          ? Math.round(selectedPlayer.currentTimeMs)
          : null;
      await saveTabReloadRecovery(message.tabId, {
        origin,
        attempts: attempts + 1,
        pendingRestore: {
          origin,
          resumeTimeMs,
          requestedAt: Date.now(),
        },
      });
      invalidate(message.tabId);
      await chrome.tabs.reload(message.tabId);
      return { ok: true, reloaded: true };
    });
  }

  if (message.type === "START_TAB_TRANSLATION") {
    return serial(async () => {
      if (message.revision !== revisionFor(message.tabId)) {
        return { ok: false, error: "staleRevision" };
      }
      if (!message.preserveView) {
        await forgetChosenView(message.tabId);
      }
      return startTranslationForTab(message.tabId, {
        allowTranslationDownload: Boolean(message.allowTranslationDownload),
        focusRunnerForConsent: Boolean(message.focusRunnerForConsent),
        preserveView: Boolean(message.preserveView),
      });
    });
  }

  if (message.type === "REQUEST_TAB_EXPORT") {
    const authOrigin = await serial(() => authorizedOrigin(message.tabId));
    if (!authOrigin) return { ok: false, error: "permissionDenied" };
    if (message.revision !== revisionFor(message.tabId)) {
      return { ok: false, error: "staleRevision" };
    }

    const plan = await serial(async () => {
      if (message.revision !== revisionFor(message.tabId)) {
        return { kind: "error" as const, error: "staleRevision" };
      }
      const existing = await getOrCreatePanelState(message.tabId, authOrigin);
      const effectiveOriginal =
        existing.editedOriginalTrack ??
        existing.originalTrack ??
        existing.recognizedOriginalTrack;
      if (!effectiveOriginal) {
        return { kind: "error" as const, error: "subtitleUnavailable" };
      }
      // Never silently replace an active pending export request with a
      // different format or view; deduplicate identical requests cleanly.
      if (
        existing.exportIntent?.status === "preparing" &&
        isExportIntentValidForState(existing.exportIntent, existing)
      ) {
        if (
          existing.exportIntent.format === message.format &&
          existing.exportIntent.view === message.view
        ) {
          return {
            kind: "started" as const,
            intentId: existing.exportIntent.id,
            panelState: existing,
          };
        }
        return {
          kind: "error" as const,
          error: "exportAlreadyPending",
          panelState: existing,
        };
      }
      const generatedRecords = await getTabGeneratedTranscripts(message.tabId);
      const { coverage, isTabListening } = evaluateTabExportCoverage(
        existing,
        generatedRecords,
        message.view,
      );
      if (coverage.complete) {
        return { kind: "immediate" as const, panelState: existing };
      }
      if (isTabListening) {
        return {
          kind: "partial_only" as const,
          panelState: existing,
        };
      }

      const intent: TabExportIntent = {
        id: `exp:${message.tabId}:${crypto.randomUUID()}`,
        tabRevision: message.revision,
        mediaIdentity: mediaSessionIdentityForState(existing),
        sourceId: existing.selectedSourceId,
        sourceTrackRevision: computeTrackContentRevision(effectiveOriginal),
        sourceLanguage: existing.sourceLanguage,
        targetLanguage: existing.targetLanguage,
        view: message.view,
        format: message.format,
        status: "preparing",
        updatedAt: Date.now(),
      };
      const withIntent: TabPanelState = {
        ...existing,
        exportIntent: intent,
      };
      const saved = await persistAndPushPanelState(message.tabId, withIntent);

      const origCoverage = evaluateTabExportCoverage(
        withIntent,
        generatedRecords,
        "original",
      );
      if (origCoverage.coverage.complete && message.view === "translated") {
        const trRes = await startTranslationForTab(message.tabId, {
          allowTranslationDownload: Boolean(message.allowTranslationDownload),
          focusRunnerForConsent: false,
          preserveView: true,
        });
        if (!trRes.ok) {
          const cleared = await persistAndPushPanelState(message.tabId, {
            ...((trRes.panelState as TabPanelState | undefined) ?? withIntent),
            exportIntent: null,
          });
          return {
            kind: "error" as const,
            error:
              typeof trRes.error === "string"
                ? trRes.error
                : "translationFailed",
            panelState: cleared.panelState,
          };
        }
        return {
          kind: "started" as const,
          intentId: intent.id,
          panelState:
            (trRes.panelState as TabPanelState | undefined) ?? saved.panelState,
        };
      }

      const running = withIntent.activeJob;
      if (
        running &&
        isActiveJobRunning(running) &&
        running.kind !== "translate"
      ) {
        if (
          message.view === "translated" &&
          (running.kind === "generate" ||
            running.targetLanguage !== withIntent.targetLanguage)
        ) {
          const upgraded = await persistAndPushPanelState(message.tabId, {
            ...withIntent,
            activeJob: {
              ...running,
              kind: "generate-and-translate",
              targetLanguage: withIntent.targetLanguage,
            },
            translationStatus: {
              state: "translating",
              progress: { stage: "preparing", percent: null },
            },
          });
          await chrome.runtime
            .sendMessage({
              type: "RUNNER_SET_TRANSLATION",
              tabId: message.tabId,
              jobId: running.jobId,
              targetLanguage: withIntent.targetLanguage,
              allowTranslationDownload: Boolean(
                message.allowTranslationDownload,
              ),
            })
            .catch(() => undefined);
          return {
            kind: "started" as const,
            intentId: intent.id,
            panelState: upgraded.panelState,
          };
        }
        return {
          kind: "started" as const,
          intentId: intent.id,
          panelState: saved.panelState,
        };
      }

      return {
        kind: "needs_generation" as const,
        intentId: intent.id,
        panelState: saved.panelState,
      };
    });

    if (plan.kind === "immediate") {
      return { ok: true, immediate: true, panelState: plan.panelState };
    }
    if (plan.kind === "partial_only") {
      return {
        ok: false,
        partialOnly: true,
        error: "exportPartial",
        panelState: plan.panelState,
      };
    }
    if (plan.kind === "error") {
      return {
        ok: false,
        error: plan.error,
        ...(plan.panelState ? { panelState: plan.panelState } : {}),
      };
    }
    if (plan.kind === "started") {
      return {
        ok: true,
        intentId: plan.intentId,
        panelState: plan.panelState,
      };
    }

    // Resume or start direct-media recognition to fill missing ranges.
    const genRes = await runPrimaryActionForTab(
      message.tabId,
      authOrigin,
      message.revision,
      {
        focusRunnerForConsent: false,
        preferAudio: true,
        withTranslation: message.view === "translated",
        preserveView: true,
        allowSttModelDownload: Boolean(message.allowSttModelDownload),
        allowTranslationDownload: Boolean(message.allowTranslationDownload),
      },
    );
    if (!genRes.ok) {
      await serial(async () => {
        const cur = await getTabPanelState(message.tabId);
        if (cur?.exportIntent?.id === plan.intentId) {
          await persistAndPushPanelState(message.tabId, {
            ...cur,
            exportIntent: {
              ...cur.exportIntent,
              status: "failed",
              errorKey: "exportUnfinished",
              updatedAt: Date.now(),
            },
          });
        }
      });
      return {
        ok: false,
        error:
          typeof genRes.error === "string" ? genRes.error : "exportUnfinished",
        panelState: await getTabPanelState(message.tabId),
      };
    }
    return {
      ok: true,
      intentId: plan.intentId,
      panelState:
        (genRes.panelState as TabPanelState | undefined) ??
        (await getTabPanelState(message.tabId)),
    };
  }

  if (message.type === "CLEAR_EXPORT_INTENT") {
    return serial(async () => {
      const existing = await getTabPanelState(message.tabId);
      if (!existing?.exportIntent) {
        return { ok: true, consumed: false, panelState: existing };
      }
      if (message.intentId && existing.exportIntent.id !== message.intentId) {
        return { ok: true, consumed: false, panelState: existing };
      }
      const res = await persistAndPushPanelState(message.tabId, {
        ...existing,
        exportIntent: null,
      });
      return { ok: res.ok, consumed: res.ok, panelState: res.panelState };
    });
  }

  if (message.type === "CANCEL_TAB_JOB") {
    return serial(async () => {
      const next = await cancelJobKeepingProgress(message.tabId, message.jobId);
      if (!next) return { ok: true };
      const res = await persistAndPushPanelState(message.tabId, next);
      return { ok: res.ok, panelState: res.panelState };
    });
  }

  if (message.type === "STOP_DETECTION") {
    invalidate();
    return serial(async () => {
      const settings = await getDetectionSettings();
      await saveDetectionSettings({ ...settings, enabled: false });
      await resetCapture(true, false);
      await refreshAllActions();
      return stateFor(message.tabId);
    });
  }
  if (message.type === "BEGIN_ACTIVATION") {
    return serial(async () => {
      const tab = await chrome.tabs.get(message.tabId);
      const origin = webOrigin(tab.url);
      if (!tab.active || !origin || origin !== message.origin || tab.pendingUrl)
        throw new Error("permissionDenied");
      await chrome.storage.session.set({
        [ACTIVATION_KEY]: {
          id: message.id,
          tabId: message.tabId,
          origin,
          createdAt: Date.now(),
        },
      });
      await completeActivation();
      return stateFor(message.tabId);
    });
  }
  if (message.type === "FINISH_ACTIVATION") {
    return serial(async () => {
      const data = await chrome.storage.session.get(ACTIVATION_KEY);
      const pending = data[ACTIVATION_KEY];
      if (
        validActivation(pending) &&
        pending.id === message.id &&
        pending.tabId === message.tabId
      )
        await completeActivation();
      return stateFor(message.tabId);
    });
  }
  if (message.type === "CANCEL_ACTIVATION") {
    return serial(async () => {
      const data = await chrome.storage.session.get(ACTIVATION_KEY);
      const pending = data[ACTIVATION_KEY];
      if (
        validActivation(pending) &&
        pending.id === message.id &&
        pending.tabId === message.tabId
      )
        await chrome.storage.session.remove(ACTIVATION_KEY);
      return { ok: true };
    });
  }
  if (message.type === "SAVE_GENERATED_TRANSCRIPT") {
    return serial(async () => {
      if (message.revision !== revisionFor(message.tabId)) {
        return { ok: false, error: "staleRevision" };
      }
      const saved = await saveGeneratedTranscript(
        message.tabId,
        message.track,
        message.filename,
        {
          ...(message.cacheIdentity
            ? { cacheIdentity: message.cacheIdentity }
            : {}),
          ...(message.status ? { status: message.status } : {}),
          ...(message.completedRanges
            ? { completedRanges: message.completedRanges }
            : {}),
          ...(message.failedChunkIndices
            ? { failedChunkIndices: message.failedChunkIndices }
            : {}),
        },
      );
      return {
        ok: saved !== null,
        records: await getTabGeneratedTranscripts(message.tabId),
      };
    });
  }
  if (message.type === "UPDATE_GENERATED_EDIT") {
    return serial(async () => {
      if (message.revision !== revisionFor(message.tabId)) {
        return { ok: false, error: "staleRevision" };
      }
      await updateGeneratedTranscriptEdit(
        message.tabId,
        message.id,
        message.editedTrack,
      );
      return {
        ok: true,
        records: await getTabGeneratedTranscripts(message.tabId),
      };
    });
  }
  if (message.type === "SAVE_GENERATED_TRANSLATION") {
    return serial(async () => {
      if (message.revision !== revisionFor(message.tabId)) {
        return { ok: false, error: "staleRevision" };
      }
      const saved = await saveGeneratedTranslation(
        message.tabId,
        message.id,
        message.entry,
      );
      return {
        ok: saved !== null,
        records: await getTabGeneratedTranscripts(message.tabId),
      };
    });
  }
  if (message.type === "REMOVE_GENERATED_TRANSCRIPT") {
    return serial(async () => {
      if (message.revision !== revisionFor(message.tabId)) {
        return { ok: false, error: "staleRevision" };
      }
      await removeGeneratedTranscript(message.tabId, message.id);
      return {
        ok: true,
        records: await getTabGeneratedTranscripts(message.tabId),
      };
    });
  }
  if (message.type === "CLEAR_GENERATED_TRANSCRIPTS") {
    return serial(async () => {
      if (message.revision !== revisionFor(message.tabId)) {
        return { ok: false, error: "staleRevision" };
      }
      await clearTabGeneratedTranscripts(message.tabId);
      return {
        ok: true,
        records: [],
      };
    });
  }
  if (message.type === "AUTHORIZE_AUDIO_FETCH") {
    return serial(async () => {
      const origin = await authorizedOrigin(message.tabId);
      if (!origin) throw new Error("permissionDenied");
      const item = await findAudioResource(message.tabId, message.id);
      if (!item || item.pageOrigin !== origin || !webOrigin(item.url))
        throw new Error("audioUnavailable");
      if (!(await hasHostAccess(item.url))) throw new Error("permissionDenied");
      if (item.kind === "unsupported-stream")
        throw new Error("audioUnsupportedStream");
      return { ok: true, resource: item };
    });
  }
  // GET_CONTENT
  const controller = new AbortController();
  const requestRevision = revisionFor(message.tabId);
  try {
    const entry = await serial(async () => {
      const origin = await authorizedOrigin(message.tabId);
      if (!origin) throw new Error("permissionDenied");
      const item = await findSubtitle(message.tabId, message.id);
      if (!item || item.pageOrigin !== origin)
        throw new Error("subtitleUnavailable");
      if (item.sourceKind === "native-track" && item.nativeTrack) {
        return item;
      }
      if (!webOrigin(item.url)) throw new Error("subtitleUnavailable");
      if (!(await hasHostAccess(item.url))) throw new Error("permissionDenied");
      if (requestRevision !== revisionFor(message.tabId))
        throw new Error("subtitleUnavailable");
      if (requests.size >= MAX_IN_FLIGHT) throw new Error("requestFailed");
      requests.set(controller, message.tabId);
      return item;
    });

    if (entry.sourceKind === "native-track" && entry.nativeTrack) {
      const vtt = serializeSubtitleTrack(entry.nativeTrack, "vtt");
      return {
        ok: true,
        content: {
          // There is no file; write one that really is WebVTT.
          base64: encodeSubtitleBytes(
            new TextEncoder().encode(
              vtt.ok ? vtt.content : entry.nativeTrack.plainText,
            ),
          ),
          contentType: "text/vtt",
          filename: `${entry.name.replace(/[^\w.-]+/g, "_") || "subtitles"}.vtt`,
          extractedText: entry.nativeTrack.plainText,
          track: entry.nativeTrack,
        },
      };
    }

    let content: Awaited<ReturnType<typeof fetchSubtitle>>;
    try {
      content = await fetchSubtitle(
        entry.url,
        entry.name,
        entry.format,
        controller.signal,
        {
          authorizeUrl: hasHostAccess,
          ...(entry.language ? { language: entry.language } : {}),
          onPlaylistSegments: async (urls) => {
            if (requestRevision !== revisionFor(message.tabId)) return;
            if ((await recordSubtitleStreamSegments(message.tabId, urls)) > 0) {
              await stateFor(message.tabId);
            }
          },
        },
      );
    } catch (error) {
      if (
        !controller.signal.aborted &&
        requestRevision === revisionFor(message.tabId) &&
        isPermanentFetchFailure(error)
      ) {
        await setSubtitleStatus(
          message.tabId,
          { id: entry.id },
          "inaccessible",
        );
      }
      throw error;
    }
    const analysis = parseSubtitleTrack(content.text, entry.format, {
      trackId: entry.id,
      filename: content.filename,
      contentType: content.contentType,
    });
    const validation = validateParsedSubtitleContent(analysis, {
      rawText: content.text,
    });
    const status = validation.status;
    return await serial(async () => {
      if (
        controller.signal.aborted ||
        requestRevision !== revisionFor(message.tabId) ||
        (await authorizedOrigin(message.tabId)) !== entry.pageOrigin ||
        !(await hasHostAccess(entry.url)) ||
        !(await findSubtitle(message.tabId, message.id))
      )
        throw new Error("subtitleUnavailable");
      if (analysis.kind === "thumbnail" || status === "thumbnail") {
        await excludeSubtitle(message.tabId, entry.id);
        await stateFor(message.tabId);
        return { ok: false, error: "thumbnailExcluded" };
      }
      await setSubtitleStatus(
        message.tabId,
        { id: entry.id },
        status,
        validation.reason,
      );
      return {
        ok: true,
        content: {
          base64: content.base64,
          contentType: content.contentType,
          filename: content.filename,
          extractedText: validation.valid ? analysis.text : null,
          ...(validation.valid && "track" in analysis
            ? { track: analysis.track }
            : {}),
        },
      };
    });
  } finally {
    requests.delete(controller);
  }
}
