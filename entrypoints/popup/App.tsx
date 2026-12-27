import {
  Check,
  CircleAlert,
  Download,
  RotateCw,
  Settings,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Toaster, toast } from "sonner";
import { CueEditor } from "../../components/cue-editor";
import { GuideView } from "../../components/guide-view";
import { JobProgress } from "../../components/job-progress";
import { MemoEditor } from "../../components/memo-editor";
import type { PreparePairOptions } from "../../components/pair-model";
import { SettingsView } from "../../components/settings-view";
import { StartAction } from "../../components/start-action";
import { SubtitleList } from "../../components/subtitle-list";
import { SubtitlePreview } from "../../components/subtitle-preview";
import { SubtitleToolbar } from "../../components/subtitle-toolbar";
import { Button } from "../../components/ui/button";
import { Separator } from "../../components/ui/separator";
import { Spinner } from "../../components/ui/spinner";
import { Switch } from "../../components/ui/switch";
import { CAPTURE_ACCESS } from "../../lib/activation";
import { checkLanguageDetectorCapability } from "../../lib/ai/capability";
import {
  areSameTranslationLanguage,
  DEFAULT_TARGET_LANGUAGE,
  getTranslationPreferences,
  normalizeTranslationLanguageTag,
  rememberTranslationPair,
  resolveDefaultTargetLanguage,
  saveSourceTargetPreference,
  saveUserPreferences,
  type TranslationLanguagePreferences,
  type TranslationPair,
  type UserPreferencesPatch,
} from "../../lib/ai/languages";
import { detectSubtitleLanguage } from "../../lib/ai/subtitle-language";
import { translateSubtitleTrack } from "../../lib/ai/translation-job";
import {
  prepareRouteTranslator,
  resolveTranslationRoute,
} from "../../lib/ai/translation-route";
import {
  listenErrorKey,
  requestTabStreamId,
  TAB_AUDIO_PERMISSION,
} from "../../lib/audio/tab-audio";
import { detectionHintKey } from "../../lib/detection-state";
import {
  editedTextExport,
  getSessionMemo,
  MAX_DRAFT_LENGTH,
  MAX_MEMO_LENGTH,
  type SubtitleDraft,
  saveSessionMemo,
} from "../../lib/editor";
import {
  saveListeningNoticeAccepted,
  wasListeningNoticeAccepted,
} from "../../lib/listening-notice";
import {
  createMemoTranslations,
  DEFAULT_MEMO_SHORTCUT,
  memoToggleHint,
} from "../../lib/memo-editor";
import { supportsOffscreen } from "../../lib/runner/launcher";
import {
  type GeneratedTranscriptRecord,
  isBroadcastRecord,
} from "../../lib/stt/history";
import {
  deleteWhisperModelCache,
  isWhisperModelCached,
  storedWhisperModelBytes,
  WHISPER_BASE_Q8_TOTAL_BYTES,
} from "../../lib/stt/whisper-model";
import {
  buildEditedTimedTrack,
  type CueEditorSession,
  createCueEditorSession,
  formatEditableTimestamp,
  hasCueEdits,
  revertAllCues,
  revertCue,
  updateCueField,
  validateCueEditorSession,
} from "../../lib/subtitles/cue-editor";
import { countCodePoints } from "../../lib/subtitles/detector";
import {
  evaluateTabExportCoverage,
  prepareReadyExportSave,
} from "../../lib/subtitles/export-coverage";
import { buildExportFile } from "../../lib/subtitles/export-file";
import { textFilename } from "../../lib/subtitles/parser";
import { createUntimedSubtitleTrack } from "../../lib/subtitles/serializer";
import {
  getUiLanguage,
  getUiLocalePreference,
  setUiLocalePreference,
  type UiLocalePreference,
  uiMessage,
  watchUiLocale,
} from "../../lib/ui-locale";
import {
  audioActionHistory,
  failureStageFor,
  isFailureStage,
  isUsableSubtitle,
  jobErrorMessageKey,
  lastFailureStageOf,
  mayBeCaptions,
  panelHintForAudioAction,
  resolveAudioAction,
} from "../../lib/video/audio-action";
import {
  filterSubtitlesForPlayer,
  resolveTabMediaCapability,
} from "../../lib/video/media-capability";
import {
  findFloatingPanel,
  isGeneratedSubtitleTrack,
  openOrUpdateFloatingPanel,
  type PanelEmptyHintKind,
} from "../../lib/video/overlay";
import {
  buildFloatingPanelPayload,
  describeFailure,
} from "../../lib/video/panel-payload";
import {
  computeProgressPercent,
  createEmptyTabPanelState,
  displayedSubtitleView,
  getFloatingPanelPosition,
  hydrateTabPanelState,
  isActiveJobRunning,
  isExportIntentValidForState,
  isTranslationIncomplete,
  type SubtitleViewMode,
  type TabPanelState,
} from "../../lib/video/panel-state";
import {
  filterMeaningfulVideoPlayers,
  findPageMedia,
  offersPlayerChoice,
  seekVideoPlayer,
  selectPreferredVideoPlayer,
  type VideoPlayer,
  videoPlayerDetail,
} from "../../lib/video/players";
import { evaluateReloadRecoveryEligibility } from "../../lib/video/reload-recovery";
import type { AudioResourceSummary } from "../../types/audio";
import type {
  PopupStreamIdRequest,
  PopupTranslationPreparationRequest,
  SubtitleEntry,
  SubtitleExportFormat,
  SubtitlePreviewContent,
  SubtitleTrack,
} from "../../types/subtitle";

type Reply<T> = ({ ok: true } & T) | { ok: false; error?: string };

type DetectionState = {
  enabled: boolean;
  allowed: boolean;
  granted: boolean;
  origin: string | null;
  crossSiteGranted: boolean;
  tabRevision?: number;
  subtitles: SubtitleEntry[];
  audioResources?: AudioResourceSummary[];
  generatedTranscripts?: GeneratedTranscriptRecord[];
  panelState?: TabPanelState | null;
  /** An earlier click waits for the tab's sound, which only a popup can get. */
  continuesListening?: boolean;
  /** Number of bounded recovery reloads already performed for this activation. */
  reloadRecoveryAttempts?: number;
};

const message = (key: string, substitution?: string) =>
  uiMessage(key, substitution);

const localizedError = (error: unknown) => {
  const key = error instanceof Error ? error.message : "";
  return message(
    [
      "timeout",
      "responseTooLarge",
      "permissionDenied",
      "permissionUnavailable",
      "invalidUrl",
      "subtitleUnavailable",
      "thumbnailExcluded",
      "audioUnavailable",
      "audioDurationMismatch",
      "audioUnsupportedStream",
      "audioUnsupportedCodec",
      "audioTrackChoiceNeeded",
      "mediaNotAudio",
      "audioTooLarge",
      "audioTooLong",
      "audioEmpty",
      "audioCancelled",
      "audioDecoderUnavailable",
      "languageUndetermined",
      "languageUnavailable",
      "translationRouteSameLanguage",
      "translationRouteUnavailable",
      "translationUnsupportedBrowser",
      "translationFailed",
      "sttUnavailable",
      "sttFailed",
      "sttNoSpeech",
      "sttLanguageRequired",
      "sttIntegrityFailed",
      "listenNeedsClick",
      "listenFailed",
      "listenOtherVideo",
      "runnerStopped",
      "playerNotFound",
      "mediaUnsupportedLive",
      "mediaUnsupportedDrm",
      "http403",
      "http404",
      "http429",
      "http500",
      "mediaServerRefused",
      "exportAlreadyPending",
      "exportUnfinished",
      "subtitlesNotStored",
    ].includes(key)
      ? key
      : "requestFailed",
  );
};

function buildCueSessionFromTracks(
  originalTrack: SubtitleTrack,
  activeTrack: SubtitleTrack,
): CueEditorSession | null {
  if (originalTrack.timing !== "timed" || activeTrack.timing !== "timed") {
    return null;
  }
  let session = createCueEditorSession(originalTrack);
  if (activeTrack !== originalTrack) {
    for (const cue of activeTrack.cues) {
      session = updateCueField(
        session,
        cue.id,
        "startText",
        formatEditableTimestamp(cue.startMs),
      );
      session = updateCueField(
        session,
        cue.id,
        "endText",
        formatEditableTimestamp(cue.endMs),
      );
      session = updateCueField(session, cue.id, "text", cue.text);
    }
  }
  return session;
}

function sortSubtitlesByLanguagePreference(
  entries: readonly SubtitleEntry[],
): SubtitleEntry[] {
  const uiLang = (
    typeof chrome !== "undefined" &&
    typeof chrome.i18n?.getUILanguage === "function"
      ? chrome.i18n.getUILanguage()
      : "en"
  )
    .toLowerCase()
    .split("-")[0];
  return [...entries].sort((a, b) => {
    const aLang = (a.language ?? "").toLowerCase().split("-")[0];
    const bLang = (b.language ?? "").toLowerCase().split("-")[0];
    const aMatch = aLang && aLang === uiLang ? 1 : 0;
    const bMatch = bLang && bLang === uiLang ? 1 : 0;
    if (aMatch !== bMatch) return bMatch - aMatch;
    return a.detectedAt - b.detectedAt;
  });
}

/**
 * An open popup has the focus. For a moment the page still reports it as its
 * own while it already takes its video away, so the page is not asked.
 */
const PAGE_FOCUSED = false;
/** One-time download of the speech model, as the start button names it. */
const MODEL_SIZE = `${Math.round(WHISPER_BASE_Q8_TOTAL_BYTES / (1024 * 1024))} MB`;
/** Longer than it takes for an edit to be stored and reported back. */
const OWN_EDIT_MS = 1_000;

function downloadBlob(blob: Blob, filename: string): boolean {
  try {
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.style.display = "none";
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
    return true;
  } catch {
    return false;
  }
}

export default function App() {
  const [uiLocale, setUiLocale] = useState(getUiLocalePreference);
  const syncUiLocale = useCallback(() => {
    setUiLocale(getUiLocalePreference());
    document.documentElement.lang = getUiLanguage();
  }, []);
  useEffect(() => watchUiLocale(syncUiLocale), [syncUiLocale]);
  const changeUiLocale = async (next: UiLocalePreference) => {
    try {
      await setUiLocalePreference(next);
      syncUiLocale();
    } catch {
      toast.error(message("requestFailed"));
    }
  };

  const [tabId, setTabId] = useState<number | null>(null);
  /** Names the video on sites whose player does not. */
  const [tabUrl, setTabUrl] = useState<string | null>(null);
  const [state, setState] = useState<DetectionState | null>(null);
  const [panelState, setPanelState] = useState<TabPanelState | null>(null);
  const [items, setItems] = useState<SubtitleEntry[]>([]);
  const [audioItems, setAudioItems] = useState<AudioResourceSummary[]>([]);
  const [generatedRecords, setGeneratedRecords] = useState<
    GeneratedTranscriptRecord[]
  >([]);
  const [draft, setDraft] = useState<SubtitleDraft | null>(null);
  const [cueSession, setCueSession] = useState<CueEditorSession | null>(null);
  const [editorMode, setEditorMode] = useState<"text" | "cues">("text");
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [permissionPending, setPermissionPending] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** The user has started once after reading the listening notice. */
  const [noticeAccepted, setNoticeAccepted] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  /** The start waiting for its notice to be read, and whether from audio. */
  const [startAsked, setStartAsked] = useState<{ audio: boolean } | null>(null);
  /** The model download was part of a click next to which its size was shown. */
  const modelAllowedRef = useRef(false);
  const clearedToastRef = useRef<string | number | null>(null);
  const [reloadPending, setReloadPending] = useState(false);
  const [preferredTarget, setPreferredTarget] = useState<string>(
    DEFAULT_TARGET_LANGUAGE,
  );
  const [userPrefs, setUserPrefs] = useState<TranslationLanguagePreferences>({
    globalTarget: DEFAULT_TARGET_LANGUAGE,
    bySource: {},
    fixedTarget: null,
    autoDetectSource: true,
    defaultSourceLanguage: "",
    autoReloadRecovery: false,
    recentPairs: [],
    memoShortcut: DEFAULT_MEMO_SHORTCUT,
  });
  // Explicit user selection only for ambiguous media — never auto-selected.
  const [selectedMediaId, setSelectedMediaId] = useState<string>("");
  const [consentBusy, setConsentBusy] = useState(false);
  /** Translation models that this popup is getting after a click. */
  const [preparations, setPreparations] = useState(0);
  const preparationRef = useRef({ running: 0, progress: 0 });
  const [primaryPending, setPrimaryPending] = useState(false);
  const [savingExport, setSavingExport] = useState(false);
  /** Export intents observed while this popup instance was open (auto-save once). */
  const seenPreparingIntentIdsRef = useRef(new Set<string>());
  /** Export intents currently being saved (blocks overlapping callbacks/double-clicks). */
  const inFlightSaveIntentIdsRef = useRef(new Set<string>());
  /** Export intents already saved in this popup instance (never duplicate). */
  const downloadedIntentIdsRef = useRef(new Set<string>());
  /**
   * The panel takes over, so the popup closes: at once, or when the tab is
   * being heard, which Chrome allows only while the popup asks for it.
   */
  const [closeFor, setCloseFor] = useState<
    "panel" | "start" | "listening" | null
  >(null);
  /** The user's last keystroke in a subtitle. */
  const lastEditRef = useRef({ id: "", at: 0 });
  /** The subtitles whose edited times cannot be saved until they are right. */
  const unsavedCuesRef = useRef("");
  // Set only after automatic matching could not identify the video's stream.

  // Independent session memo state (never overwritten by detection or subtitle updates).
  const [memo, setMemo] = useState("");
  const [memoView, setMemoView] = useState<SubtitleViewMode>("original");
  const [memoSourceLanguage, setMemoSourceLanguage] = useState("");
  const [memoDetectedLanguage, setMemoDetectedLanguage] = useState("");
  const [memoTranslatedText, setMemoTranslatedText] = useState("");
  const [memoTranslating, setMemoTranslating] = useState(false);
  const [memoNeedsConsent, setMemoNeedsConsent] = useState(false);
  const [memoPendingRouteKind, setMemoPendingRouteKind] = useState<
    "direct" | "pivot-en" | null
  >(null);
  /** Why the text could not be translated; the original stays on screen. */
  const [memoErrorKey, setMemoErrorKey] = useState<string | null>(null);
  const memoAbortRef = useRef<AbortController | null>(null);
  const memoRevisionRef = useRef(0);
  const [memoTranslations] = useState(createMemoTranslations);
  /** The text and pair being translated, so that it is not started twice. */
  const memoRunningRef = useRef("");

  const selectionRequestId = useRef(0);
  const accessRevision = useRef(0);
  const tabRevisionRef = useRef(0);
  const refreshRequestId = useRef(0);
  const autoSelectedTabRevRef = useRef<number>(-1);
  const lastDiscoveryRevRef = useRef<number>(-1);
  const lastDiscoveryAtRef = useRef<number>(0);
  const discoveryInFlightRef = useRef<boolean>(false);
  const continuedRef = useRef(false);
  const continueListeningRef = useRef<
    (asAllowedBefore?: boolean) => Promise<void>
  >(async () => {});
  const autoReloadTriggeredRevRef = useRef<number>(-1);
  const lastToastedErrorJobRef = useRef<string | null>(null);

  const active = !!(state?.enabled && state.allowed && state.granted);
  const detectionHint = detectionHintKey(state, active);
  const pageUnsupported = detectionHint === "detectionUnsupportedPage";
  const showsAccessDisclosure =
    !!state && !state.crossSiteGranted && !active && !pageUnsupported;
  const selected =
    panelState?.selectedSourceKind === "detected" ||
    panelState?.selectedSourceKind === "native"
      ? panelState.selectedSourceId
      : null;
  const selectedGeneratedId =
    panelState?.selectedSourceKind === "generated"
      ? panelState.selectedSourceId
      : null;
  const view: SubtitleViewMode = panelState
    ? displayedSubtitleView(panelState)
    : "original";
  const sourceLanguage = panelState?.sourceLanguage ?? "";
  const detectedSourceLanguage = panelState?.detectedSourceLanguage ?? "";
  const targetLanguage = panelState?.targetLanguage || preferredTarget;
  const players: readonly VideoPlayer[] = useMemo(
    () => filterMeaningfulVideoPlayers(panelState?.players ?? []),
    [panelState?.players],
  );
  const playerId = panelState?.selectedPlayerId ?? null;
  const panelOpen = panelState?.panelOpen ?? false;
  const activeJob = panelState?.activeJob ?? null;

  const isGenerating = Boolean(
    activeJob &&
      (activeJob.kind === "generate" ||
        activeJob.kind === "generate-and-translate") &&
      isActiveJobRunning(activeJob),
  );
  const isTranslating = Boolean(
    activeJob &&
      activeJob.kind === "translate" &&
      isActiveJobRunning(activeJob),
  );
  const hearsTab = Boolean(activeJob?.sourceId.startsWith("tab-audio:"));
  const needsSttConsent =
    activeJob?.status === "needs_stt_consent" ||
    panelState?.generationStatus.state === "needs_consent";
  const needsTranslationConsent =
    activeJob?.status === "needs_translation_consent" ||
    panelState?.translationStatus.state === "needs_consent";
  const translationErrorKey =
    panelState?.translationStatus.state === "error"
      ? panelState.translationStatus.errorKey
      : undefined;

  // One language choice for the tab, also after the popup was closed or the
  // floating panel changed it.
  const tabSourceLanguage = panelState?.sourceLanguage;
  useEffect(() => {
    if (tabSourceLanguage !== undefined) {
      setMemoSourceLanguage(tabSourceLanguage);
    }
  }, [tabSourceLanguage]);

  const selectedPlayer = useMemo(
    () =>
      players.find((p) => p.id === playerId) ??
      selectPreferredVideoPlayer(players),
    [playerId, players],
  );

  const mediaCapability = useMemo(
    () =>
      resolveTabMediaCapability({
        ...(state?.origin ? { origin: state.origin } : {}),
        subtitles: items,
        generatedTranscripts: generatedRecords,
        audioResources: audioItems,
        players,
        selectedPlayer,
      }),
    [
      audioItems,
      generatedRecords,
      items,
      players,
      selectedPlayer,
      state?.origin,
    ],
  );
  const mediaAvailability = mediaCapability.mediaAvailability;
  const generationFailed = panelState?.generationStatus.state === "error";
  const failedStage = lastFailureStageOf(panelState);
  // One decision shared with the panel and the background: read the media,
  // or listen to the tab when it cannot be read. Subtitle files never hide it.
  const audioAction = resolveAudioAction({
    mediaAvailability,
    selectedPlayer,
    ...audioActionHistory(panelState),
  });
  // Never guessed: without a choice, the source is searched for or heard.
  const selectedAmbiguousResource =
    audioAction.kind === "select"
      ? (audioAction.candidates.find((c) => c.id === selectedMediaId) ?? null)
      : null;
  // Captions FrilSub has read (or the player holds) are preferred; audio stays
  // one compact click away.
  const hasUsableSubtitles = filterSubtitlesForPlayer(items, selectedPlayer, {
    tabUrl,
    documentId: panelState?.documentId ?? null,
  }).some(isUsableSubtitle);
  // Listening only moves while the video plays with its sound on; say why it waits.
  const listenNotice =
    activeJob?.noticeKey === "listenMuted"
      ? "listenMuted"
      : activeJob?.noticeKey === "listenWaiting"
        ? "listenWaiting"
        : null;

  const sortedItems = useMemo(
    () => sortSubtitlesByLanguagePreference(items),
    [items],
  );

  // Sync local editable draft from authoritative TabPanelState without breaking active typing
  const hydrateDraftFromPanelState = useCallback((ps: TabPanelState | null) => {
    const { id, at } = lastEditRef.current;
    // The echo of an edit is older than what was typed since.
    if (ps?.selectedSourceId === id && Date.now() - at < OWN_EDIT_MS) return;
    if (ps?.selectedSourceId && ps.selectedSourceId === unsavedCuesRef.current)
      return;
    unsavedCuesRef.current = "";
    if (!ps?.selectedSourceId) {
      setDraft(null);
      setCueSession(null);
      setEditorMode("text");
      return;
    }
    const recognized = ps.recognizedOriginalTrack ?? ps.originalTrack;
    const activeTrack = ps.editedOriginalTrack ?? recognized;
    if (!recognized || !activeTrack) {
      setDraft(null);
      setCueSession(null);
      return;
    }
    setDraft((prev) => {
      if (
        prev &&
        prev.id === ps.selectedSourceId &&
        prev.text === activeTrack.plainText &&
        prev.originalText === recognized.plainText &&
        prev.track?.timing === activeTrack.timing
      ) {
        return prev;
      }
      return {
        id: ps.selectedSourceId as string,
        text: activeTrack.plainText,
        originalText: recognized.plainText,
        filename: ps.selectedFilename ?? "subtitle.vtt",
        track: activeTrack,
        originalTrack: recognized,
      };
    });
    setCueSession((prev) => {
      if (
        activeTrack.timing === "timed" &&
        recognized.timing === "timed" &&
        prev &&
        prev.originalTrack.id === recognized.id &&
        prev.cues.length === activeTrack.cues.length &&
        prev.cues.every((c, idx) => c.text === activeTrack.cues[idx]?.text)
      ) {
        return prev;
      }
      return buildCueSessionFromTracks(recognized, activeTrack);
    });
  }, []);

  // Only reads local storage; never starts a download.
  const [storedModelBytes, setStoredModelBytes] = useState(0);
  /** Null until known: no click may download what was not announced. */
  const [modelMissing, setModelMissing] = useState<boolean | null>(null);
  useEffect(() => {
    if (isGenerating) return;
    let mounted = true;
    void Promise.all([storedWhisperModelBytes(), isWhisperModelCached()])
      .then(([bytes, complete]) => {
        if (!mounted) return;
        setStoredModelBytes(bytes);
        setModelMissing(!complete);
      })
      .catch(() => undefined);
    return () => {
      mounted = false;
    };
  }, [isGenerating]);

  const handleDeleteModel = async () => {
    if (isGenerating) return;
    await deleteWhisperModelCache().catch(() => false);
    const left = await storedWhisperModelBytes().catch(() => 0);
    setStoredModelBytes(left);
    setModelMissing(!(await isWhisperModelCached()));
    if (left === 0) toast.success(message("modelDeleted"));
    else toast.error(message("requestFailed"));
  };

  // Surface actual job errors truthfully via toast once per job error
  useEffect(() => {
    if (
      activeJob?.status === "error" &&
      activeJob.kind === "translate" &&
      activeJob.errorKey &&
      lastToastedErrorJobRef.current !==
        `${activeJob.jobId}:${activeJob.errorKey}`
    ) {
      lastToastedErrorJobRef.current = `${activeJob.jobId}:${activeJob.errorKey}`;
      toast.error(message(activeJob.errorKey) || message("requestFailed"));
    }
  }, [activeJob]);

  // Load user preferences & independent session memo
  useEffect(() => {
    let mounted = true;
    void getTranslationPreferences()
      .then((prefs) => {
        if (!mounted) return;
        setUserPrefs(prefs);
        setPreferredTarget(prefs.fixedTarget || prefs.globalTarget);
        if (!prefs.autoDetectSource) {
          setMemoSourceLanguage((prev) => prev || prefs.defaultSourceLanguage);
        }
      })
      .catch(() => undefined);
    void wasListeningNoticeAccepted()
      .then((accepted) => {
        if (mounted) setNoticeAccepted(accepted);
      })
      // The notice is then shown once more.
      .catch(() => undefined);
    void getSessionMemo()
      .then((savedMemo) => {
        if (mounted) setMemo(savedMemo);
      })
      .catch(() => {
        if (mounted) toast.error(message("memoLoadFailed"));
      });
    return () => {
      mounted = false;
      memoAbortRef.current?.abort();
    };
  }, []);

  // Resolve target tabId
  useEffect(() => {
    const rawParam = new URLSearchParams(window.location.search).get("tabId");
    if (rawParam && /^\d+$/.test(rawParam)) {
      const parsed = Number(rawParam);
      if (Number.isSafeInteger(parsed) && parsed >= 0) {
        setTabId(parsed);
        return;
      }
    }
    void chrome.tabs
      .query({ active: true, currentWindow: true })
      .then((tabs) => {
        const id = tabs[0]?.id;
        if (id !== undefined) setTabId(id);
      })
      .catch(() => undefined);
  }, []);

  const fetchEntry = useCallback(
    async (entry: SubtitleEntry): Promise<SubtitlePreviewContent> => {
      const response = (await chrome.runtime.sendMessage({
        type: "GET_CONTENT",
        tabId,
        id: entry.id,
      })) as Reply<{ content: SubtitlePreviewContent }>;
      if (!response.ok) throw new Error(response.error ?? "requestFailed");
      return response.content;
    },
    [tabId],
  );

  const selectEntry = useCallback(
    async (entry: SubtitleEntry, allowToggleOff = true) => {
      if (tabId === null) return;
      if (allowToggleOff && selected === entry.id) {
        selectionRequestId.current += 1;
        await chrome.runtime
          .sendMessage({
            type: "CLEAR_SUBTITLE_SELECTION",
            tabId,
            revision: tabRevisionRef.current,
          })
          .catch(() => undefined);
        return;
      }
      const requestId = ++selectionRequestId.current;
      setEditorMode("text");
      setLoading(true);
      try {
        const fetched = await fetchEntry(entry);
        if (requestId !== selectionRequestId.current) return;
        const parsed = fetched.extractedText;
        if (parsed === null) {
          toast.error(message("parseUnavailable"));
          return;
        }
        const track: SubtitleTrack =
          fetched.track ??
          createUntimedSubtitleTrack({
            id: entry.id,
            text: parsed,
            origin: "detected",
            ...(entry.language ? { language: entry.language } : {}),
          });
        const detectedLang =
          (track.language
            ? normalizeTranslationLanguageTag(track.language)
            : null) ??
          (entry.language
            ? normalizeTranslationLanguageTag(entry.language)
            : null) ??
          "";
        const res = (await chrome.runtime.sendMessage({
          type: "SELECT_SUBTITLE_SOURCE",
          tabId,
          revision: tabRevisionRef.current,
          sourceKind:
            entry.sourceKind === "native-track" ? "native" : "detected",
          sourceId: entry.id,
          filename: fetched.filename,
          recognizedTrack: track,
          detectedSourceLanguage: detectedLang,
          ...(entry.playerId ? { playerId: entry.playerId } : {}),
        })) as Reply<{ panelState: TabPanelState }>;
        if (res.ok && res.panelState) {
          setPanelState(res.panelState);
          hydrateDraftFromPanelState(res.panelState);
        }
      } catch (error) {
        if (requestId === selectionRequestId.current) {
          toast.error(localizedError(error));
        }
      } finally {
        if (requestId === selectionRequestId.current) setLoading(false);
      }
    },
    [fetchEntry, hydrateDraftFromPanelState, selected, tabId],
  );

  const selectGeneratedRecord = useCallback(
    async (record: GeneratedTranscriptRecord) => {
      if (tabId === null) return;
      if (selectedGeneratedId === record.id) {
        await chrome.runtime
          .sendMessage({
            type: "CLEAR_SUBTITLE_SELECTION",
            tabId,
            revision: tabRevisionRef.current,
          })
          .catch(() => undefined);
        return;
      }
      setEditorMode("text");
      const detectedLang = record.recognizedTrack.language
        ? (normalizeTranslationLanguageTag(record.recognizedTrack.language) ??
          "")
        : "";
      const res = (await chrome.runtime.sendMessage({
        type: "SELECT_SUBTITLE_SOURCE",
        tabId,
        revision: tabRevisionRef.current,
        sourceKind: "generated",
        sourceId: record.id,
        filename: record.filename,
        recognizedTrack: record.recognizedTrack,
        editedTrack: record.editedTrack ?? null,
        detectedSourceLanguage: detectedLang,
      })) as Reply<{ panelState: TabPanelState }>;
      if (res.ok && res.panelState) {
        setPanelState(res.panelState);
        hydrateDraftFromPanelState(res.panelState);
      }
    },
    [hydrateDraftFromPanelState, selectedGeneratedId, tabId],
  );

  // Unified page media & subtitle discovery (runs passively when scripting is already granted)
  const runPageDiscovery = useCallback(
    async (id: number, origin: string, rev: number) => {
      if (discoveryInFlightRef.current) return;
      discoveryInFlightRef.current = true;
      lastDiscoveryRevRef.current = rev;
      lastDiscoveryAtRef.current = Date.now();
      try {
        const hasScripting = await chrome.permissions
          .contains({ permissions: ["scripting"] })
          .catch(() => false);
        if (!hasScripting) return;
        const discovered = await findPageMedia(id, origin).catch(() => null);
        if (!discovered) return;
        const registered = (await chrome.runtime
          .sendMessage({
            type: "REGISTER_DISCOVERED_PAGE_MEDIA",
            tabId: id,
            revision: rev,
            documentId: discovered.documentId,
            focused: PAGE_FOCUSED,
            players: discovered.players,
            trackElements: discovered.trackElements,
            nativeTracks: discovered.nativeTracks,
            directVideoMedia: discovered.directVideoMedia,
            resources: discovered.resources,
          })
          .catch(() => null)) as Reply<DetectionState> | null;
        if (registered?.ok) {
          setState(registered);
          setItems(registered.subtitles);
          setAudioItems(registered.audioResources ?? []);
          setGeneratedRecords(registered.generatedTranscripts ?? []);
          if (registered.panelState) {
            setPanelState(registered.panelState);
            hydrateDraftFromPanelState(registered.panelState);
          }
        }
      } finally {
        discoveryInFlightRef.current = false;
      }
    },
    [hydrateDraftFromPanelState],
  );

  const refresh = useCallback(
    async (id: number) => {
      const requestId = ++refreshRequestId.current;
      const revision = accessRevision.current;
      const response = (await chrome.runtime.sendMessage({
        type: "GET_STATE",
        tabId: id,
      })) as Reply<DetectionState>;
      if (
        !response.ok ||
        requestId !== refreshRequestId.current ||
        revision !== accessRevision.current
      )
        return;

      const nextRev = response.tabRevision ?? 0;
      let reconciledPanel: TabPanelState | null = response.panelState ?? null;
      if (reconciledPanel?.panelOpen) {
        const selectedPlayer = reconciledPanel.players.find(
          (player) => player.id === reconciledPanel?.selectedPlayerId,
        );
        const live = await findFloatingPanel(id, selectedPlayer?.frameId ?? 0);
        if (
          requestId !== refreshRequestId.current ||
          revision !== accessRevision.current
        )
          return;
        if (!live.open) {
          const fixed = (await chrome.runtime
            .sendMessage({
              type: "SET_PANEL_VISIBILITY",
              tabId: id,
              revision: nextRev,
              open: false,
            })
            .catch(() => null)) as Reply<{
            panelState: TabPanelState;
          }> | null;
          if (
            requestId !== refreshRequestId.current ||
            revision !== accessRevision.current
          )
            return;
          if (fixed?.ok && fixed.panelState) {
            reconciledPanel = fixed.panelState;
          }
        }
      }

      tabRevisionRef.current = nextRev;
      if (reconciledPanel?.selectedSourceId) {
        autoSelectedTabRevRef.current = nextRev;
      }
      setState(response);
      setItems(response.subtitles);
      setAudioItems(response.audioResources ?? []);
      setGeneratedRecords(response.generatedTranscripts ?? []);
      setPanelState(reconciledPanel);
      hydrateDraftFromPanelState(reconciledPanel);

      const discoveredPlayers = filterMeaningfulVideoPlayers(
        reconciledPanel?.players ?? [],
      );
      const needsDynamicDiscoveryRefresh =
        lastDiscoveryRevRef.current !== nextRev ||
        (Date.now() - lastDiscoveryAtRef.current >= 1_500 &&
          (discoveredPlayers.length === 0 ||
            discoveredPlayers.some(
              (p) => p.srcKind === "none" || p.duration === null,
            ) ||
            (response.subtitles.length === 0 &&
              (response.audioResources?.length ?? 0) === 0)));

      if (response.origin && needsDynamicDiscoveryRefresh) {
        void runPageDiscovery(id, response.origin, nextRev);
      }
    },
    [hydrateDraftFromPanelState, runPageDiscovery],
  );

  // Auto-select single already-loaded in-memory native subtitle track only.
  // Remote subtitle URLs (webRequest / <track> / performance) always wait for
  // an explicit user click before fetching content (AGENTS.md privacy boundary).
  useEffect(() => {
    if (
      !active ||
      tabId === null ||
      loading ||
      isGenerating ||
      needsSttConsent ||
      needsTranslationConsent ||
      activeJob ||
      items.length !== 1 ||
      panelState?.selectedSourceId ||
      autoSelectedTabRevRef.current === tabRevisionRef.current
    ) {
      return;
    }
    const only = items[0];
    if (only?.sourceKind !== "native-track" || !only.nativeTrack) {
      return;
    }
    autoSelectedTabRevRef.current = tabRevisionRef.current;
    const detectedLang =
      (only.nativeTrack.language
        ? normalizeTranslationLanguageTag(only.nativeTrack.language)
        : null) ??
      (only.language ? normalizeTranslationLanguageTag(only.language) : null) ??
      "";
    const filename = `${only.name.replace(/[^\w.-]+/g, "_") || "subtitles"}.vtt`;
    void chrome.runtime
      .sendMessage({
        type: "SELECT_SUBTITLE_SOURCE",
        tabId,
        revision: tabRevisionRef.current,
        sourceKind: "native",
        sourceId: only.id,
        filename,
        recognizedTrack: only.nativeTrack,
        detectedSourceLanguage: detectedLang,
        ...(only.playerId ? { playerId: only.playerId } : {}),
      })
      .then((res) => {
        const reply = res as Reply<{ panelState: TabPanelState }>;
        if (reply.ok && reply.panelState) {
          setPanelState(reply.panelState);
          hydrateDraftFromPanelState(reply.panelState);
        }
      })
      .catch(() => undefined);
  }, [
    active,
    activeJob,
    hydrateDraftFromPanelState,
    isGenerating,
    items,
    loading,
    needsSttConsent,
    needsTranslationConsent,
    panelState?.selectedSourceId,
    tabId,
  ]);

  // Observe authoritative background storage updates (NEVER aborts jobs on popup unmount!)
  useEffect(() => {
    if (tabId === null) return;
    const update = () => {
      void refresh(tabId).catch(() => undefined);
      void chrome.tabs
        .get(tabId)
        .then((tab) => setTabUrl(tab.url ?? null))
        .catch(() => undefined);
    };
    update();
    const onChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) => {
      if (area !== "session") return;
      if (changes.detectionSettings) {
        accessRevision.current += 1;
        lastDiscoveryRevRef.current = -1;
        lastDiscoveryAtRef.current = 0;
        autoSelectedTabRevRef.current = -1;
        update();
        return;
      }
      if (changes[`panelState:${tabId}`]) {
        const next = hydrateTabPanelState(
          changes[`panelState:${tabId}`]?.newValue as TabPanelState | undefined,
        );
        setPanelState(next);
        hydrateDraftFromPanelState(next);
      }
      if (
        changes[`tab:${tabId}`] ||
        changes[`audioTab:${tabId}`] ||
        changes[`generatedTab:${tabId}`]
      ) {
        update();
      }
    };
    const onNavigation = (
      id: number,
      change: { status?: string; url?: string },
    ) => {
      if (id !== tabId || (change.status !== "loading" && !change.url)) return;
      accessRevision.current += 1;
      lastDiscoveryRevRef.current = -1;
      lastDiscoveryAtRef.current = 0;
      autoSelectedTabRevRef.current = -1;
      setSelectedMediaId("");
      update();
    };
    const onRemoved = () => {
      accessRevision.current += 1;
      lastDiscoveryRevRef.current = -1;
      lastDiscoveryAtRef.current = 0;
      autoSelectedTabRevRef.current = -1;
      update();
    };
    chrome.tabs.onUpdated.addListener(onNavigation);
    chrome.storage.onChanged.addListener(onChanged);
    chrome.permissions.onAdded.addListener(update);
    chrome.permissions.onRemoved.addListener(onRemoved);
    return () => {
      chrome.tabs.onUpdated.removeListener(onNavigation);
      chrome.storage.onChanged.removeListener(onChanged);
      chrome.permissions.onAdded.removeListener(update);
      chrome.permissions.onRemoved.removeListener(onRemoved);
    };
  }, [hydrateDraftFromPanelState, refresh, tabId]);

  // A listening job needs the tab's sound again after a model download. Only an
  // open popup can give it, and only for the tab it was opened on.
  useEffect(() => {
    const onRequest = (
      request: unknown,
      sender: chrome.runtime.MessageSender,
      reply: (value: { streamId?: string; error?: string }) => void,
    ) => {
      const { type, tabId: wanted } = request as PopupStreamIdRequest;
      if (
        sender.id !== chrome.runtime.id ||
        sender.tab ||
        type !== "POPUP_GET_STREAM_ID" ||
        wanted !== tabId
      ) {
        return;
      }
      requestTabStreamId(wanted).then(
        (streamId) => {
          reply({ streamId });
          setCloseFor("listening");
        },
        (error) => reply({ error: listenErrorKey(error) }),
      );
      return true;
    };
    chrome.runtime.onMessage.addListener(onRequest);
    return () => chrome.runtime.onMessage.removeListener(onRequest);
  }, [tabId]);

  // A job waits for a model only as long as this popup is getting it.
  useEffect(() => {
    const onRequest = (
      request: unknown,
      sender: chrome.runtime.MessageSender,
      reply: (value: { preparing: boolean; progress: number }) => void,
    ) => {
      const { type } = request as PopupTranslationPreparationRequest;
      const { running, progress } = preparationRef.current;
      if (
        sender.id !== chrome.runtime.id ||
        type !== "POPUP_TRANSLATION_PREPARATION" ||
        running === 0
      ) {
        return;
      }
      reply({ preparing: true, progress });
    };
    chrome.runtime.onMessage.addListener(onRequest);
    return () => chrome.runtime.onMessage.removeListener(onRequest);
  }, []);

  /**
   * Gets the translation model of a known language pair, if it is missing.
   * Must be called within a click, but nothing has to wait for it.
   */
  const prepareTranslationPair = async (
    source: string,
    target = targetLanguage,
    options: Partial<PreparePairOptions> = {},
  ): Promise<boolean | "again"> => {
    const preparation = preparationRef.current;
    if (preparation.running === 0) preparation.progress = 0;
    preparation.running += 1;
    setPreparations((count) => count + 1);
    try {
      const plan = await resolveTranslationRoute({
        sourceLanguage: source,
        targetLanguage: target,
      });
      if (plan.kind !== "direct" && plan.kind !== "pivot-en") return false;
      if (!plan.requiresDownload) return true;
      const prepared = await prepareRouteTranslator(plan, {
        allowDownload: true,
        ...(options.signal ? { signal: options.signal } : {}),
        onStateChange: ({ progress }) => {
          if (progress === undefined) return;
          preparation.progress = progress;
          options.onProgress?.(progress);
        },
      });
      if (prepared.ok) {
        prepared.translator.destroy();
        return true;
      }
      // Chrome wants another click for the rest; nothing has failed.
      return prepared.status.state === "downloadable" ? "again" : false;
    } catch {
      return false;
    } finally {
      preparation.running -= 1;
      setPreparations((count) => count - 1);
    }
  };

  /** The download button of a pair in Settings. */
  const handlePreparePair = async (
    { source, target }: TranslationPair,
    options: PreparePairOptions,
  ) => {
    // First, while the click still allows a download.
    const preparing = prepareTranslationPair(source, target, options);
    void rememberTranslationPair(source, target).then(setUserPrefs);
    if (!(await preparing) && !options.signal.aborted) {
      toast.error(message("translationFailed"));
    }
  };

  const toggleDetection = async (enabled: boolean) => {
    if (tabId === null || !state) return;
    setPermissionPending(true);
    const id = crypto.randomUUID();
    try {
      if (enabled) {
        if (!state.origin) throw new Error("permissionUnavailable");
        const intent = chrome.runtime.sendMessage({
          type: "BEGIN_ACTIVATION",
          tabId,
          origin: state.origin,
          id,
        }) as Promise<Reply<DetectionState>>;
        const permission = state.crossSiteGranted
          ? Promise.resolve(true)
          : chrome.permissions.request(CAPTURE_ACCESS);
        const [response, granted] = await Promise.all([intent, permission]);
        if (!granted || !response.ok) throw new Error("permissionDenied");
        const finished = (await chrome.runtime.sendMessage({
          type: "FINISH_ACTIVATION",
          tabId,
          id,
        })) as Reply<DetectionState>;
        if (!finished.ok || !finished.enabled || !finished.allowed)
          throw new Error("permissionDenied");
        lastDiscoveryRevRef.current = -1;
        lastDiscoveryAtRef.current = 0;
        autoSelectedTabRevRef.current = -1;
      } else {
        const response = (await chrome.runtime.sendMessage({
          type: "STOP_DETECTION",
          tabId,
        })) as Reply<DetectionState>;
        if (!response.ok) throw new Error("requestFailed");
        setSelectedMediaId("");
      }
      await refresh(tabId);
    } catch (error) {
      if (enabled)
        await chrome.runtime
          .sendMessage({ type: "CANCEL_ACTIVATION", tabId, id })
          .catch(() => undefined);
      toast.error(localizedError(error));
      await refresh(tabId).catch(() => undefined);
    } finally {
      setPermissionPending(false);
    }
  };

  const openFloatingPanel = async () => {
    if (tabId === null || !state?.origin) return;
    const discovered = await findPageMedia(tabId, state.origin);
    let latestState: DetectionState | null = null;
    if (discovered) {
      const reg = (await chrome.runtime
        .sendMessage({
          type: "REGISTER_DISCOVERED_PAGE_MEDIA",
          tabId,
          revision: tabRevisionRef.current,
          documentId: discovered.documentId,
          focused: PAGE_FOCUSED,
          players: discovered.players,
          trackElements: discovered.trackElements,
          nativeTracks: discovered.nativeTracks,
          directVideoMedia: discovered.directVideoMedia,
          resources: discovered.resources,
        })
        .catch(() => null)) as Reply<DetectionState> | null;
      if (reg?.ok) {
        latestState = reg;
        setState(reg);
        setItems(reg.subtitles);
        setAudioItems(reg.audioResources ?? []);
        setGeneratedRecords(reg.generatedTranscripts ?? []);
      }
    }
    // The service worker also knows a player the page hides for now.
    const foundPlayers = filterMeaningfulVideoPlayers(
      latestState?.panelState?.players ?? discovered?.players ?? [],
    );

    const chosen =
      foundPlayers.find((p) => p.id === playerId) ??
      selectPreferredVideoPlayer(foundPlayers);
    const nextPlayerId = chosen?.id ?? null;

    const position = await getFloatingPanelPosition();
    const baseState: TabPanelState =
      latestState?.panelState ??
      panelState ??
      createEmptyTabPanelState(
        tabId,
        tabRevisionRef.current,
        state.origin,
        targetLanguage,
        discovered?.documentId ?? "",
      );
    const mountState: TabPanelState = {
      ...baseState,
      selectedPlayerId: nextPlayerId,
      players: foundPlayers,
      panelOpen: true,
      // The page asks for it in a fullscreen frame by itself.
      panelInPlayerFrame: false,
    };
    const latestSubtitles = latestState?.subtitles ?? items;
    const latestAudio = latestState?.audioResources ?? audioItems;
    const latestGenerated =
      latestState?.generatedTranscripts ?? generatedRecords;
    const latestCap = resolveTabMediaCapability({
      origin: state.origin,
      subtitles: latestSubtitles,
      generatedTranscripts: latestGenerated,
      audioResources: latestAudio,
      players: foundPlayers,
      selectedPlayer: chosen,
    });
    const action = resolveAudioAction({
      mediaAvailability: latestCap.mediaAvailability,
      selectedPlayer: chosen,
      ...audioActionHistory(mountState),
    });
    const mountHint = panelHintForAudioAction(action, {
      hasOriginal: Boolean(
        mountState.originalTrack ?? mountState.recognizedOriginalTrack,
      ),
      hasCandidates:
        latestCap.subtitleCount > 0 || latestCap.generatedCount > 0,
    });
    const mountHintKind: PanelEmptyHintKind = active
      ? mountHint.hintKind
      : "detection_off";
    const canGenerateAudio = active && mountHint.canGenerateAudio;

    const mounted = await openOrUpdateFloatingPanel(
      tabId,
      buildFloatingPanelPayload(mountState, position, mountHintKind, {
        canGenerateAudio,
      }),
    );
    if (!mounted) throw new Error("subtitleUnavailable");

    const res = (await chrome.runtime.sendMessage({
      type: "SET_PANEL_VISIBILITY",
      tabId,
      revision: tabRevisionRef.current,
      open: true,
      playerId: nextPlayerId,
      players: foundPlayers,
    })) as Reply<{ panelState: TabPanelState }>;
    if (res.ok && res.panelState) setPanelState(res.panelState);
    return {
      player: chosen,
      subtitles: latestSubtitles,
      generated: latestGenerated,
      action,
    };
  };

  const handleUpdatePreferences = async (patch: UserPreferencesPatch) => {
    const next = await saveUserPreferences(patch);
    setUserPrefs(next);
    const nextTarget = next.fixedTarget || next.globalTarget;
    setPreferredTarget(nextTarget);
    if (tabId !== null && active) {
      const nextSource = next.autoDetectSource
        ? ""
        : next.defaultSourceLanguage;
      if (
        patch.fixedTarget !== undefined ||
        patch.autoDetectSource !== undefined ||
        patch.defaultSourceLanguage !== undefined
      ) {
        void handleChangeLanguages(
          patch.autoDetectSource !== undefined ||
            patch.defaultSourceLanguage !== undefined
            ? nextSource
            : sourceLanguage,
          patch.fixedTarget !== undefined ? nextTarget : targetLanguage,
          patch.fixedTarget !== undefined && patch.fixedTarget !== null,
        );
      }
    }
  };

  const triggerReloadRecovery = useCallback(
    async (manual: boolean) => {
      if (tabId === null || reloadPending) return;
      setReloadPending(true);
      try {
        const res = (await chrome.runtime
          .sendMessage({
            type: "RECOVER_TAB_RELOAD",
            tabId,
            revision: tabRevisionRef.current,
            manual,
          })
          .catch(() => null)) as { ok?: boolean } | null;
        if (res?.ok) {
          await refresh(tabId).catch(() => undefined);
        }
      } finally {
        setReloadPending(false);
      }
    },
    [refresh, reloadPending, tabId],
  );

  const changeText = (text: string) => {
    if (loading || isGenerating || !draft || tabId === null) return;
    const nextText = text.slice(0, MAX_DRAFT_LENGTH);
    unsavedCuesRef.current = "";
    lastEditRef.current = { id: draft.id, at: Date.now() };
    if (
      draft.originalTrack &&
      draft.originalText !== undefined &&
      nextText === draft.originalText
    ) {
      setDraft({ ...draft, text: nextText, track: draft.originalTrack });
      setCueSession(
        draft.originalTrack.timing === "timed"
          ? createCueEditorSession(draft.originalTrack)
          : null,
      );
      void chrome.runtime
        .sendMessage({
          type: "UPDATE_SUBTITLE_EDIT",
          tabId,
          revision: tabRevisionRef.current,
          sourceId: draft.id,
          editedTrack: null,
        })
        .catch(() => undefined);
      return;
    }

    setCueSession(null);
    setEditorMode("text");
    const { track: _dropped, ...rest } = draft;
    setDraft({ ...rest, text: nextText });
    const baseMeta = draft.originalTrack?.generated;
    const editedUntimed = createUntimedSubtitleTrack({
      id: draft.id,
      text: nextText,
      origin: isGeneratedSubtitleTrack(draft.originalTrack)
        ? "generated"
        : "detected",
      ...(draft.originalTrack?.language
        ? { language: draft.originalTrack.language }
        : {}),
      ...(baseMeta
        ? { generated: { ...baseMeta, timingProvenance: "unavailable" } }
        : {}),
    });
    void chrome.runtime
      .sendMessage({
        type: "UPDATE_SUBTITLE_EDIT",
        tabId,
        revision: tabRevisionRef.current,
        sourceId: draft.id,
        editedTrack: { ...editedUntimed, edited: true },
      })
      .catch(() => undefined);
  };

  const applyCueSession = (nextSession: CueEditorSession) => {
    if (!draft || tabId === null) return;
    lastEditRef.current = { id: draft.id, at: Date.now() };
    setCueSession(nextSession);
    const built = buildEditedTimedTrack(nextSession);
    unsavedCuesRef.current = built.ok ? "" : draft.id;
    if (built.ok) {
      setDraft({ ...draft, text: built.track.plainText, track: built.track });
      void chrome.runtime
        .sendMessage({
          type: "UPDATE_SUBTITLE_EDIT",
          tabId,
          revision: tabRevisionRef.current,
          sourceId: draft.id,
          editedTrack: built.edited ? built.track : null,
        })
        .catch(() => undefined);
    } else {
      const nextText = nextSession.cues
        .map((cue) => cue.text.trim())
        .filter(Boolean)
        .join("\n");
      setDraft({ ...draft, text: nextText });
    }
  };

  const handleRevertAll = () => {
    if (!draft || loading || isGenerating || tabId === null) return;
    unsavedCuesRef.current = "";
    const originalTrack = draft.originalTrack;
    const restoredText = draft.originalText ?? draft.text;
    const { track: _prev, ...rest } = draft;
    setDraft({
      ...rest,
      text: restoredText,
      ...(originalTrack ? { track: originalTrack } : {}),
    });
    if (cueSession) {
      setCueSession(revertAllCues(cueSession));
    } else if (originalTrack?.timing === "timed") {
      setCueSession(createCueEditorSession(originalTrack));
    } else {
      setCueSession(null);
      setEditorMode("text");
    }
    void chrome.runtime
      .sendMessage({
        type: "UPDATE_SUBTITLE_EDIT",
        tabId,
        revision: tabRevisionRef.current,
        sourceId: draft.id,
        editedTrack: null,
      })
      .catch(() => undefined);
  };

  const handleChangeLanguages = async (
    nextSource: string,
    nextTarget: string,
    targetManual?: boolean,
  ) => {
    if (targetManual !== false) {
      setPreferredTarget(nextTarget);
    }
    if (tabId === null) return;
    const res = (await chrome.runtime
      .sendMessage({
        type: "SET_TAB_LANGUAGES",
        tabId,
        revision: tabRevisionRef.current,
        sourceLanguage: nextSource,
        targetLanguage: nextTarget,
        ...(targetManual !== undefined ? { targetManual } : {}),
      })
      .catch(() => null)) as Reply<{ panelState: TabPanelState }> | null;
    if (res?.ok && res.panelState) {
      setPanelState(res.panelState);
      setPreferredTarget(res.panelState.targetLanguage);
    }
  };

  const handleChangeView = async (nextView: SubtitleViewMode) => {
    if (tabId === null) return;
    const res = (await chrome.runtime
      .sendMessage({
        type: "SET_TAB_VIEW",
        tabId,
        revision: tabRevisionRef.current,
        view: nextView,
      })
      .catch(() => null)) as Reply<{ panelState: TabPanelState }> | null;
    if (res?.ok && res.panelState) setPanelState(res.panelState);
  };

  const handleSelectPlayer = async (nextPlayerId: string) => {
    if (tabId === null) return;
    const res = (await chrome.runtime
      .sendMessage({
        type: "SELECT_TAB_PLAYER",
        tabId,
        revision: tabRevisionRef.current,
        playerId: nextPlayerId || null,
      })
      .catch(() => null)) as Reply<{ panelState: TabPanelState }> | null;
    if (res?.ok && res.panelState) {
      setPanelState(res.panelState);
      hydrateDraftFromPanelState(res.panelState);
    }
  };

  const handleStartGeneration = async (
    resource: AudioResourceSummary,
  ): Promise<boolean> => {
    const res = (await chrome.runtime
      .sendMessage({
        type: "START_TAB_GENERATION",
        tabId,
        revision: tabRevisionRef.current,
        resourceId: resource.id,
        sourceLanguage,
        targetLanguage,
        withTranslation: true,
        allowSttModelDownload: modelAllowedRef.current,
        allowTranslationDownload: false,
        ...(selectedPlayer?.currentTimeMs !== undefined
          ? { priorityStartMs: selectedPlayer.currentTimeMs }
          : {}),
        playerId: selectedPlayer?.id ?? playerId,
      })
      .catch(() => ({ ok: false, error: "sttFailed" }))) as Reply<{
      panelState?: TabPanelState;
    }>;
    if (!res.ok) {
      const key = res.error ?? "sttFailed";
      toast.error(
        describeFailure(localizedError(new Error(key)), failureStageFor(key)),
      );
    } else if (res.panelState) {
      setPanelState(res.panelState);
    }
    return res.ok;
  };

  // Answers the speech model prompt for the job that asked. A job listening to
  // the tab goes on listening; it is not restarted as another kind of job.
  const handleConfirmSttConsent = async () => {
    if (tabId === null || !activeJob) return;
    const res = (await chrome.runtime
      .sendMessage({
        type: "CONFIRM_STT_CONSENT",
        tabId,
        jobId: activeJob.jobId,
      })
      .catch(() => ({ ok: false, error: "sttFailed" }))) as Reply<{
      panelState?: TabPanelState;
    }>;
    if (!res.ok) {
      const key = res.error ?? "sttFailed";
      toast.error(
        describeFailure(
          localizedError(new Error(key)),
          failureStageFor(key, "model"),
        ),
      );
    } else if (res.panelState) {
      setPanelState(res.panelState);
      if (panelOpen) setCloseFor(hearsTab ? "listening" : "panel");
    }
  };

  /** Captions of the video, or else its sound. Tells what came of it. */
  const startFromVideo = async (
    preferAudio: boolean,
    allowTranslationDownload = false,
  ): Promise<"started" | "listen" | "failed"> => {
    const res = (await chrome.runtime.sendMessage({
      type: "START_TAB_PRIMARY_ACTION",
      tabId,
      revision: tabRevisionRef.current,
      preferAudio,
      allowSttModelDownload: modelAllowedRef.current,
      allowTranslationDownload,
    })) as Reply<{ panelState?: TabPanelState }> & {
      needsListening?: boolean;
      failedStage?: string;
    };
    if (res.ok) {
      if (res.panelState) setPanelState(res.panelState);
      return "started";
    }
    if (res.needsListening) return "listen";
    if (res.error) {
      toast.error(
        describeFailure(
          message(res.error) || res.error,
          failureStageFor(
            res.error,
            isFailureStage(res.failedStage) ? res.failedStage : undefined,
          ),
        ),
      );
    }
    return "failed";
  };

  /** Hears the tab. The button that led here says so, and what stays private. */
  const startListening = async (
    allowSttModelDownload = modelAllowedRef.current,
  ) => {
    if (tabId === null) return;
    if (!(await chrome.permissions.contains(TAB_AUDIO_PERMISSION))) {
      throw new Error("permissionDenied");
    }
    const res = (await chrome.runtime.sendMessage({
      type: "START_TAB_LISTENING",
      tabId,
      revision: tabRevisionRef.current,
      allowSttModelDownload,
      ...(supportsOffscreen()
        ? {
            streamId: await requestTabStreamId(tabId).catch((error) => {
              throw new Error(listenErrorKey(error));
            }),
          }
        : {}),
    })) as Reply<{ panelState?: TabPanelState }>;
    if (!res.ok) throw new Error(res.error ?? "listenFailed");
    if (res.panelState) setPanelState(res.panelState);
    setCloseFor("listening");
  };

  const runStart = async (steps: () => Promise<void>) => {
    if (tabId === null || !state?.origin || primaryPending) return;
    setPrimaryPending(true);
    try {
      await steps();
      await refresh(tabId);
    } catch (error) {
      const key = error instanceof Error ? error.message : "requestFailed";
      toast.error(describeFailure(localizedError(error), failureStageFor(key)));
    } finally {
      setPrimaryPending(false);
    }
  };

  /**
   * Unified "Generate subtitles" action: prepares required local models under
   * the user's click activation when known, resolves valid captions / cache /
   * validated audio / tab-listening fallback, translates into the configured
   * target language (skipping same-language translation), and opens/updates
   * the floating subtitle overlay automatically.
   */
  const showSubtitles = (preferAudio = false) =>
    runStart(async () => {
      if (isGenerating || isTranslating) return;
      const resumes = Boolean(partialRecord);
      const showsChosen = hasChosen && !preferAudio;
      const needsAudio = preferAudio || resumes || !hasUsableSubtitles;
      // Chrome asks only inside the click, so ask for all it may need.
      const granted = await chrome.permissions.request({
        permissions: [
          "scripting",
          ...(!showsChosen && needsAudio && audioAction.kind !== "unsupported"
            ? (["tabCapture"] as const)
            : []),
        ],
      });
      if (!granted) throw new Error("permissionDenied");

      // Chrome gets a missing translation model only within this click. The panel
      // and the job do not wait for it: the job goes on by itself once it is here.
      const knownSource =
        sourceLanguage ||
        detectedSourceLanguage ||
        panelState?.originalTrack?.language ||
        filterSubtitlesForPlayer(items, selectedPlayer, {
          requireOwnership: true,
          tabUrl,
          documentId: panelState?.documentId ?? null,
          documentRevision: tabRevisionRef.current,
        }).find((entry) => entry.language)?.language ||
        "";
      const normalizedKnownSource = knownSource
        ? (normalizeTranslationLanguageTag(knownSource) ?? "")
        : "";
      const mayDownloadTranslation = Boolean(
        normalizedKnownSource &&
          !areSameTranslationLanguage(normalizedKnownSource, targetLanguage),
      );
      if (mayDownloadTranslation) {
        void prepareTranslationPair(normalizedKnownSource);
      }

      // Opening looks at the page again; go by what is there now.
      const found = panelOpen ? undefined : await openFloatingPanel();

      if (showsChosen) {
        const effectiveChosenSource =
          normalizedKnownSource ||
          (panelState?.originalTrack?.language
            ? (normalizeTranslationLanguageTag(
                panelState.originalTrack.language,
              ) ?? "")
            : "");
        const sameLanguage =
          Boolean(effectiveChosenSource) &&
          areSameTranslationLanguage(effectiveChosenSource, targetLanguage);
        const incompleteTranslation =
          panelState !== null && isTranslationIncomplete(panelState);
        if (
          (!translatedTrack || incompleteTranslation) &&
          !isTranslating &&
          !sameLanguage
        ) {
          await handleStartTranslation(mayDownloadTranslation, true);
        }
        setCloseFor("start");
        return;
      }
      const listensAtOnce =
        (found?.action ?? audioAction).kind === "listen" &&
        // The streams of a broadcast are first checked for encryption.
        !(found ? found.player : selectedPlayer)?.isLive &&
        // The player may have captions that are only turned off.
        (preferAudio || resumes);
      const started = listensAtOnce
        ? "listen"
        : selectedAmbiguousResource
          ? (await handleStartGeneration(selectedAmbiguousResource))
            ? "started"
            : "failed"
          : await startFromVideo(
              preferAudio || resumes,
              mayDownloadTranslation,
            );
      if (started === "listen") await startListening();
      else if (started === "started") setCloseFor("start");
    });

  /** The first start says what it may do; later ones have it in the tooltip. */
  const requestStart = (audio: boolean) => {
    if (startNotices.length > 0 && !noticeAccepted) {
      setStartAsked({ audio });
      return;
    }
    modelAllowedRef.current = false;
    void showSubtitles(audio);
  };

  const confirmStart = () => {
    if (!startAsked) return;
    // Within this click, because Chrome asks for permissions only there.
    modelAllowedRef.current = modelMissing === true;
    void showSubtitles(startAsked.audio);
    setStartAsked(null);
    setNoticeAccepted(true);
    void saveListeningNoticeAccepted().catch(() => undefined);
  };

  const handleStartTranslation = async (
    allowTranslationDownload = false,
    /** The original is as good when it is already in the viewer's language. */
    acceptsOriginal = false,
    preserveView = false,
  ) => {
    if (tabId === null) return;
    const res = (await chrome.runtime
      .sendMessage({
        type: "START_TAB_TRANSLATION",
        tabId,
        revision: tabRevisionRef.current,
        allowTranslationDownload,
        focusRunnerForConsent: false,
        preserveView,
      })
      .catch(() => ({ ok: false, error: "translationFailed" }))) as Reply<{
      panelState?: TabPanelState;
    }>;
    if (!res.ok) {
      if (acceptsOriginal && res.error === "translationRouteSameLanguage") {
        return;
      }
      toast.error(localizedError(new Error(res.error ?? "translationFailed")));
    } else if (res.panelState) {
      setPanelState(res.panelState);
    }
  };

  // Explicit user-activated consent handler inside popup click gesture:
  // prepares/downloads the Chrome Translator model synchronously in the click
  // activation, then delegates translation execution to persistent runner.
  const handleConfirmTranslationConsent = async () => {
    if (tabId === null || consentBusy) return;
    setConsentBusy(true);
    try {
      const resolvedSrc =
        sourceLanguage ||
        detectedSourceLanguage ||
        panelState?.originalTrack?.language ||
        "";
      if (resolvedSrc) {
        const ready = await prepareTranslationPair(resolvedSrc);
        // The question stays, so the next click goes on with it.
        if (ready === "again") return;
        if (!ready) {
          toast.error(message("translationFailed"));
          return;
        }
      }
      await handleStartTranslation(true);
      if (panelOpen) setCloseFor("panel");
    } finally {
      setConsentBusy(false);
    }
  };

  const handleCancelJob = async () => {
    if (tabId === null) return;
    await chrome.runtime
      .sendMessage({
        type: "CANCEL_TAB_JOB",
        tabId,
        revision: tabRevisionRef.current,
        ...(activeJob?.jobId ? { jobId: activeJob.jobId } : {}),
      })
      .catch(() => undefined);
  };

  const downloadEntry = async (
    entry: SubtitleEntry,
    mode: "original" | "text",
  ) => {
    if (tabId === null) return;
    setBusyId(entry.id);
    const revision = accessRevision.current;
    try {
      const edited = mode === "text" ? editedTextExport(draft, entry.id) : null;
      if (edited) {
        downloadBlob(
          new Blob([edited.text], { type: "text/plain;charset=utf-8" }),
          edited.filename,
        );
        return;
      }
      const fetched = await fetchEntry(entry);
      if (revision !== accessRevision.current) return;
      if (mode === "text") {
        const parsed = fetched.extractedText;
        if (parsed === null) {
          toast.error(message("parseUnavailable"));
          return;
        }
        downloadBlob(
          new Blob([parsed], { type: "text/plain;charset=utf-8" }),
          textFilename(fetched.filename),
        );
      } else {
        const raw = atob(fetched.base64);
        const bytes = Uint8Array.from(raw, (character) =>
          character.charCodeAt(0),
        );
        downloadBlob(
          new Blob([bytes], { type: "application/octet-stream" }),
          fetched.filename,
        );
      }
    } catch (error) {
      toast.error(
        error instanceof Error &&
          ["permissionDenied", "thumbnailExcluded"].includes(error.message)
          ? localizedError(error)
          : message("downloadFailed"),
      );
    } finally {
      setBusyId(null);
    }
  };

  const editorText = draft?.text ?? "";
  const cueValidation = useMemo(
    () => (cueSession ? validateCueEditorSession(cueSession) : null),
    [cueSession],
  );
  const hasCueTimingErrors = Boolean(cueValidation?.hasErrors);
  const isEdited = draft
    ? cueSession
      ? hasCueEdits(cueSession)
      : draft.originalText !== undefined && draft.text !== draft.originalText
    : false;
  const isGenerated =
    isGeneratedSubtitleTrack(draft?.track) ||
    isGeneratedSubtitleTrack(draft?.originalTrack);
  const sourceTrack: SubtitleTrack | null =
    draft?.track && draft.track.plainText === draft.text && !hasCueTimingErrors
      ? draft.track
      : draft
        ? createUntimedSubtitleTrack({
            id: draft.id,
            text: draft.text,
            origin: isGenerated ? "generated" : "detected",
          })
        : null;
  const translatedTrack = panelState?.translatedTrack ?? null;
  const displayText =
    view === "translated" && translatedTrack
      ? translatedTrack.plainText
      : view === "translated"
        ? ""
        : editorText;

  const selectedRecord = generatedRecords.find(
    (record) => record.id === selectedGeneratedId,
  );
  // A finished subtitle needs no generate row; an unfinished one can resume.
  const partialRecord =
    selectedRecord?.status === "partial" ? selectedRecord : undefined;

  const coverageOf = (exported: SubtitleViewMode) => {
    if (!panelState) {
      return {
        coverage: { complete: false, readyMs: null, totalMs: null },
        isGenerated,
        isTabListening: hearsTab,
        selectedRecord,
      };
    }
    return evaluateTabExportCoverage(panelState, generatedRecords, exported);
  };

  const clearExportIntent = useCallback(
    async (intentId?: string): Promise<boolean> => {
      if (tabId === null) return false;
      const res = (await chrome.runtime
        .sendMessage({
          type: "CLEAR_EXPORT_INTENT",
          tabId,
          revision: tabRevisionRef.current,
          ...(intentId ? { intentId } : {}),
        })
        .catch(() => null)) as Reply<{
        consumed?: boolean;
        panelState?: TabPanelState;
      }> | null;
      if (res?.ok && res.panelState) {
        setPanelState(res.panelState);
      }
      return Boolean(res?.ok && res.consumed);
    },
    [tabId],
  );

  const exportTrack = (
    format: SubtitleExportFormat,
    exported: SubtitleViewMode,
  ): boolean => {
    if (!sourceTrack || hasCueTimingErrors) return false;
    if (exported === "translated" && !translatedTrack) return false;
    const cov = coverageOf(exported).coverage;
    const isPartial = !cov.complete;
    const file = buildExportFile({
      original: sourceTrack,
      ...(exported === "translated" ? { translated: translatedTrack } : {}),
      format,
      sourceName: draft?.filename ?? "subtitle",
      targetLanguage,
      generated: isGenerated,
      edited: isEdited,
      partial: isPartial,
    });
    if (!file) {
      toast.error(message("timingUnavailable"));
      return false;
    }
    const initiated = downloadBlob(
      new Blob([file.content], { type: file.mimeType }),
      file.filename,
    );
    if (!initiated) {
      toast.error(message("downloadFailed"));
    }
    return initiated;
  };

  // Export a snapshot of available cues without scheduling more processing.
  const exportView = (format: SubtitleExportFormat) => {
    exportTrack(format, view);
  };

  const rawExportIntent = panelState?.exportIntent ?? null;
  const validExportIntent =
    panelState && isExportIntentValidForState(rawExportIntent, panelState)
      ? rawExportIntent
      : null;

  const saveReadyExportIntent = useCallback(
    async (
      intent: NonNullable<TabPanelState["exportIntent"]>,
    ): Promise<boolean> => {
      if (
        inFlightSaveIntentIdsRef.current.has(intent.id) ||
        downloadedIntentIdsRef.current.has(intent.id)
      ) {
        return false;
      }
      const prepared = prepareReadyExportSave({
        intent,
        state: panelState,
        generatedRecords,
        hasCueTimingErrors,
        ...(draft?.filename ? { sourceName: draft.filename } : {}),
      });
      if (!prepared.ok) {
        // Do NOT consume or clear the ready export on serialization or timing failure.
        if (
          prepared.reason === "serialization_failed" ||
          prepared.reason === "timing_errors"
        ) {
          toast.error(message("timingUnavailable"));
        } else if (prepared.reason === "incomplete_coverage") {
          toast.error(message("exportUnfinished"));
        }
        return false;
      }
      inFlightSaveIntentIdsRef.current.add(intent.id);
      setSavingExport(true);
      try {
        // Initiate download synchronously BEFORE clearing the persisted intent
        // so popup closure or a failed save can never lose the ready export.
        const initiated = downloadBlob(
          new Blob([prepared.file.content], { type: prepared.file.mimeType }),
          prepared.file.filename,
        );
        if (!initiated) {
          toast.error(message("downloadFailed"));
          return false;
        }
        downloadedIntentIdsRef.current.add(intent.id);
        await clearExportIntent(intent.id);
        return true;
      } finally {
        inFlightSaveIntentIdsRef.current.delete(intent.id);
        setSavingExport(false);
      }
    },
    [
      clearExportIntent,
      draft?.filename,
      generatedRecords,
      hasCueTimingErrors,
      panelState,
    ],
  );

  // Auto-save exactly once when an export started/observed in this popup
  // finishes cleanly. If the popup was closed while preparing, retain the ready
  // export and show a compact Save action instead of firing silently.
  useEffect(() => {
    if (!validExportIntent) return;
    if (validExportIntent.status === "preparing") {
      seenPreparingIntentIdsRef.current.add(validExportIntent.id);
      return;
    }
    if (
      validExportIntent.status === "ready" &&
      seenPreparingIntentIdsRef.current.has(validExportIntent.id) &&
      !downloadedIntentIdsRef.current.has(validExportIntent.id) &&
      !inFlightSaveIntentIdsRef.current.has(validExportIntent.id)
    ) {
      void saveReadyExportIntent(validExportIntent);
    }
  }, [saveReadyExportIntent, validExportIntent]);

  // Closing gives the page its focus back, which some need to show their video.
  const popupIsBusy =
    primaryPending ||
    reloadPending ||
    settingsOpen ||
    consentBusy ||
    savingExport ||
    // Chrome drops the download when the page that asked for it closes.
    preparations > 0 ||
    memoTranslating ||
    validExportIntent?.status === "preparing" ||
    validExportIntent?.status === "ready" ||
    needsTranslationConsent;
  const waitsForTabSound =
    hearsTab &&
    (needsSttConsent || isActiveJobRunning(activeJob)) &&
    activeJob?.status !== "generating";
  useEffect(() => {
    if (!closeFor || !panelOpen || popupIsBusy || waitsForTabSound) return;
    const status = activeJob?.status;
    if (closeFor !== "panel" && status === "error") {
      // The file could not be read after all: the click covers the sound too.
      const listens = closeFor === "start" && audioAction.kind === "listen";
      setCloseFor(null);
      if (listens) void continueListeningRef.current();
      // Otherwise the failure is explained here, where it can be tried again.
      return;
    }
    if (closeFor === "listening" && status !== "generating") return;
    if (
      closeFor === "start" &&
      (needsSttConsent || status === "starting" || status === "extracting")
    ) {
      return;
    }
    window.close();
  }, [
    activeJob?.status,
    audioAction.kind,
    closeFor,
    needsSttConsent,
    panelOpen,
    popupIsBusy,
    waitsForTabSound,
  ]);

  // The page took its video away at the click, and it has come back since.
  continueListeningRef.current = (asAllowedBefore) =>
    runStart(() => startListening(asAllowedBefore ? false : undefined));
  const continuesListening = Boolean(state?.continuesListening);
  const ready = active && modelMissing !== null;
  useEffect(() => {
    if (!continuesListening || !ready || continuedRef.current) return;
    continuedRef.current = true;
    // The service worker knows what that click allowed.
    void continueListeningRef.current(true);
  }, [continuesListening, ready]);

  const copy = async () => {
    if (!displayText) return;
    try {
      await navigator.clipboard.writeText(displayText);
      toast.success(message("copySuccess"));
    } catch {
      toast.error(message("copyFailed"));
    }
  };

  const handleSeekToCue = async (startMs: number) => {
    if (tabId === null || !state?.origin || !playerId) return;
    try {
      await seekVideoPlayer(
        tabId,
        state.origin,
        playerId,
        startMs,
        selectedPlayer?.frameId ?? 0,
        selectedPlayer?.frameOrigin,
      );
    } catch (error) {
      toast.error(localizedError(error));
    }
  };

  const canExportTimed = Boolean(
    sourceTrack &&
      !hasCueTimingErrors &&
      sourceTrack.timing === "timed" &&
      sourceTrack.generated?.timingProvenance !== "unavailable" &&
      sourceTrack.cues.length > 0,
  );
  const { coverage } = coverageOf(view);
  const canExport = Boolean(
    sourceTrack &&
      !loading &&
      !hasCueTimingErrors &&
      displayText.trim() &&
      (view === "original" || Boolean(translatedTrack?.plainText.trim())),
  );
  const hasActiveSubtitle = Boolean(draft || loading || isGenerating);
  /** A broadcast goes on, so the start button listens again. */
  const heardBroadcast = !isGenerating && isBroadcastRecord(selectedRecord);
  /** The start button shows these subtitles and needs no sound. */
  const hasChosen =
    Boolean(sourceTrack) &&
    !partialRecord &&
    !generationFailed &&
    !heardBroadcast;
  const offersStart =
    (!hasActiveSubtitle ||
      Boolean(partialRecord) ||
      generationFailed ||
      heardBroadcast ||
      !panelOpen) &&
    // Protected video can still have captions.
    (audioAction.kind !== "unsupported" ||
      Boolean(draft) ||
      items.some(mayBeCaptions));
  // With usable captions, audio stays one explicit click away, even while they show.
  const offersAudio =
    hasUsableSubtitles &&
    !partialRecord &&
    audioAction.kind !== "unsupported" &&
    audioAction.kind !== "none";

  // Independent session memo handlers (strictly isolated from detected/generated tracks).
  const memoDisplayText = memoView === "translated" ? memoTranslatedText : memo;

  const invalidateMemoTranslation = () => {
    memoRevisionRef.current += 1;
    memoAbortRef.current?.abort();
    memoAbortRef.current = null;
    memoRunningRef.current = "";
    setMemoTranslating(false);
    setMemoTranslatedText("");
    setMemoNeedsConsent(false);
    setMemoPendingRouteKind(null);
    setMemoErrorKey(null);
  };

  const changeMemo = (text: string) => {
    if (clearedToastRef.current !== null) {
      toast.dismiss(clearedToastRef.current);
      clearedToastRef.current = null;
    }
    const clamped = text.slice(0, MAX_MEMO_LENGTH);
    setMemo(clamped);
    invalidateMemoTranslation();
    if (memoView !== "original") setMemoView("original");
    void saveSessionMemo(clamped).catch(() => {
      toast.error(message("memoSaveFailed"));
    });
  };

  const clearMemo = () => {
    const cleared = memo;
    changeMemo("");
    clearedToastRef.current = toast(message("memoCleared"), {
      action: { label: message("undo"), onClick: () => changeMemo(cleared) },
    });
  };

  const handleChangeMemoSourceLanguage = async (nextSource: string) => {
    setMemoSourceLanguage(nextSource);
    invalidateMemoTranslation();
    const resolvedSrc = nextSource || memoDetectedLanguage;
    let nextTarget = targetLanguage;
    if (resolvedSrc) {
      const prefs = await getTranslationPreferences().catch(() => userPrefs);
      nextTarget = resolveDefaultTargetLanguage({
        fixedTargetLanguage: prefs.fixedTarget,
        resolvedSourceLanguage: resolvedSrc,
        preferencesBySource: prefs.bySource,
        globalPreferredTarget: prefs.globalTarget,
      });
      setPreferredTarget(nextTarget);
    }
    if (tabId !== null && state?.origin) {
      void handleChangeLanguages(nextSource, nextTarget, false);
    }
    if (memo.trim()) {
      setMemoView("translated");
      void handleTranslateMemo(false, nextSource, nextTarget);
    }
  };

  const handleChangeMemoTargetLanguage = async (nextTarget: string) => {
    setPreferredTarget(nextTarget);
    invalidateMemoTranslation();
    const resolvedSrc = memoSourceLanguage || memoDetectedLanguage;
    await saveSourceTargetPreference(resolvedSrc, nextTarget).catch(
      () => undefined,
    );
    if (tabId !== null && state?.origin) {
      void handleChangeLanguages(memoSourceLanguage, nextTarget, true);
    }
    if (memo.trim()) {
      setMemoView("translated");
      void handleTranslateMemo(false, memoSourceLanguage, nextTarget);
    }
  };

  /**
   * Turns the direction around. A translation on screen becomes the text, as it
   * is what the other direction starts from; turning back brings the first text
   * back unchanged.
   */
  const swapMemoLanguages = () => {
    const nextTarget = memoSourceLanguage || memoDetectedLanguage;
    const nextSource = targetLanguage;
    if (!nextTarget) return;
    if (memoView === "translated" && memoTranslatedText) {
      memoTranslations.set(
        memoTranslations.keyOf(memoTranslatedText, nextSource, nextTarget),
        { text: memo, sourceLanguage: nextSource },
      );
      changeMemo(memoTranslatedText);
    } else invalidateMemoTranslation();
    setMemoSourceLanguage(nextSource);
    setPreferredTarget(nextTarget);
    void saveSourceTargetPreference(nextSource, nextTarget).catch(
      () => undefined,
    );
    if (tabId !== null && state?.origin) {
      // What is spoken in the tab's video has not changed.
      void handleChangeLanguages(
        panelState?.sourceLanguage ?? "",
        nextTarget,
        true,
      );
    }
  };

  const handleTranslateMemo = async (
    allowDownload = false,
    sourceOverride?: string,
    targetOverride?: string,
  ) => {
    const snapshotText = memo;
    if (!snapshotText.trim()) return;
    const chosenSource = sourceOverride ?? memoSourceLanguage;
    const effectiveTarget = targetOverride ?? targetLanguage;
    const key = memoTranslations.keyOf(
      snapshotText,
      chosenSource,
      effectiveTarget,
    );
    const known = memoTranslations.get(key);
    if (known) {
      if (!chosenSource) setMemoDetectedLanguage(known.sourceLanguage);
      setMemoTranslatedText(known.text);
      return;
    }
    if (memoRunningRef.current === key) return;
    memoRunningRef.current = key;
    memoAbortRef.current?.abort();
    const controller = new AbortController();
    memoAbortRef.current = controller;
    const requestRev = ++memoRevisionRef.current;
    const isStale = () =>
      controller.signal.aborted || requestRev !== memoRevisionRef.current;
    // Without a translation, the original stays readable and editable.
    const askForDownload = (kind: "direct" | "pivot-en") => {
      setMemoNeedsConsent(true);
      setMemoPendingRouteKind(kind);
      setMemoView("original");
    };
    const giveUp = (errorKey: string) => {
      setMemoErrorKey(errorKey);
      setMemoView("original");
    };
    setMemoTranslating(true);
    setMemoNeedsConsent(false);
    setMemoPendingRouteKind(null);
    setMemoErrorKey(null);
    try {
      let resolvedSource = chosenSource
        ? (normalizeTranslationLanguageTag(chosenSource) ?? "")
        : "";
      if (!resolvedSource) {
        const ldStatus = await checkLanguageDetectorCapability();
        if (isStale()) return;
        if (ldStatus.state === "downloadable" && !allowDownload) {
          askForDownload("direct");
          return;
        }
        if (
          ldStatus.state === "unsupported" ||
          ldStatus.state === "unavailable"
        ) {
          giveUp("languageUnavailable");
          return;
        }
        const detected = await detectSubtitleLanguage(snapshotText, {
          signal: controller.signal,
        });
        if (isStale()) return;
        if (detected) {
          resolvedSource =
            normalizeTranslationLanguageTag(detected) ?? detected;
          setMemoDetectedLanguage(resolvedSource);
        } else {
          giveUp("languageUndetermined");
          return;
        }
      }

      if (areSameTranslationLanguage(resolvedSource, effectiveTarget)) {
        giveUp("translationRouteSameLanguage");
        return;
      }

      const plan = await resolveTranslationRoute({
        sourceLanguage: resolvedSource,
        targetLanguage: effectiveTarget,
      });
      if (isStale()) return;
      if (plan.kind === "unsupported") {
        giveUp("translationUnsupportedBrowser");
        return;
      }
      if (plan.kind === "same-language") {
        giveUp("translationRouteSameLanguage");
        return;
      }
      if (plan.kind === "unavailable") {
        giveUp("translationRouteUnavailable");
        return;
      }
      if (plan.kind === "failure") {
        giveUp("translationFailed");
        return;
      }
      if (plan.requiresDownload && !allowDownload) {
        askForDownload(plan.kind);
        return;
      }

      const untimedMemoTrack = createUntimedSubtitleTrack({
        id: "memo",
        text: snapshotText,
        origin: "manual",
        language: resolvedSource,
      });
      const result = await translateSubtitleTrack(
        untimedMemoTrack,
        { sourceLanguage: resolvedSource, targetLanguage: effectiveTarget },
        {
          signal: controller.signal,
          routePlan: plan,
          allowDownload,
        },
      );
      if (isStale()) return;
      memoTranslations.set(key, {
        text: result.track.plainText,
        sourceLanguage: resolvedSource,
      });
      setMemoTranslatedText(result.track.plainText);
    } catch (error) {
      if (!isStale()) {
        const key = error instanceof Error ? error.message : "";
        giveUp(message(key) ? key : "translationFailed");
      }
    } finally {
      if (memoAbortRef.current === controller) {
        memoAbortRef.current = null;
        memoRunningRef.current = "";
        setMemoTranslating(false);
      }
    }
  };

  const showMemoTranslation = () => {
    if (!memo.trim()) return;
    setMemoView("translated");
    void handleTranslateMemo(false);
  };

  const copyMemo = async () => {
    if (!memoDisplayText) return;
    try {
      await navigator.clipboard.writeText(memoDisplayText);
      toast.success(message("copySuccess"));
    } catch {
      toast.error(message("copyFailed"));
    }
  };

  const exportMemo = (format: SubtitleExportFormat) => {
    if (format !== "txt" || !memoDisplayText.trim()) return;
    const filename =
      memoView === "translated"
        ? `frilsub-memo-${targetLanguage}.txt`
        : "frilsub-memo.txt";
    downloadBlob(
      new Blob([memoDisplayText], { type: "text/plain;charset=utf-8" }),
      filename,
    );
  };

  // Language changes are strictly preference-only until processing is active
  // (using already-available local models automatically; missing models prompt
  // for explicit user-initiated download consent).
  const changeSourceLanguage = (lang: string) => {
    void handleChangeLanguages(lang, targetLanguage, false);
  };
  const changeTargetLanguage = (lang: string) => {
    void handleChangeLanguages(sourceLanguage, lang, true);
  };
  const showStartAction = Boolean(
    state &&
      active &&
      !isGenerating &&
      !needsSttConsent &&
      (offersStart || offersAudio),
  );
  const startLabel = message(
    primaryPending
      ? "activityPreparing"
      : !offersStart
        ? "generateFromAudio"
        : partialRecord
          ? "resumeRemaining"
          : "generateSubtitles",
  );
  const startNotices =
    showStartAction &&
    audioAction.kind !== "unsupported" &&
    !(hasChosen && !offersAudio)
      ? [
          message("startNotice"),
          ...(modelMissing ? [message("startModelNotice", MODEL_SIZE)] : []),
        ]
      : [];
  const asksToStart = startAsked !== null && startNotices.length > 0;

  const isModelDownloading =
    activeJob?.status === "downloading_stt" ||
    activeJob?.status === "downloading_translation";
  const modelDownloadPercent =
    activeJob?.status === "downloading_stt"
      ? panelState?.generationStatus.progress?.downloadPercent
      : activeJob?.status === "downloading_translation"
        ? panelState?.translationStatus.progress?.downloadPercent
        : undefined;

  // Truthful progress for an explicitly requested complete export only.
  const exportProgressPercent = useMemo(() => {
    if (validExportIntent?.status !== "preparing" || !panelState) return null;
    const expCov = evaluateTabExportCoverage(
      panelState,
      generatedRecords,
      validExportIntent.view,
    ).coverage;
    if (expCov.complete) return 100;
    if (expCov.readyMs !== null && expCov.totalMs) {
      return computeProgressPercent({
        completedDurationMs: expCov.readyMs,
        totalDurationMs: expCov.totalMs,
        hasGaps: true,
      });
    }
    if (
      validExportIntent.view === "translated" &&
      sourceTrack?.timing === "timed" &&
      sourceTrack.cues.length > 0
    ) {
      const translatedCount =
        translatedTrack?.timing === "timed"
          ? translatedTrack.cues.filter((c) => c.text.trim()).length
          : 0;
      return computeProgressPercent({
        completedUnits: translatedCount,
        totalUnits: sourceTrack.cues.length,
        hasGaps: true,
      });
    }
    return null;
  }, [
    generatedRecords,
    panelState,
    sourceTrack,
    translatedTrack,
    validExportIntent,
  ]);
  // Bounded reload recovery after DOM + Resource Timing rediscovery found no
  // owned captions or accessible media. Auto-reload runs only when explicitly
  // opted in via Settings and capped at 1 reload per activation.
  const ownedCaptionsCount = useMemo(
    () =>
      filterSubtitlesForPlayer(items, selectedPlayer, {
        requireOwnership: true,
        allPlayers: players,
        playerCount: players.length,
        tabUrl,
        documentId: panelState?.documentId ?? null,
        documentRevision: tabRevisionRef.current,
      }).filter(mayBeCaptions).length,
    [items, panelState?.documentId, players, selectedPlayer, tabUrl],
  );
  const reloadEligibility = useMemo(
    () =>
      evaluateReloadRecoveryEligibility({
        authorized: active,
        hasOwnedSubtitles: hasUsableSubtitles || ownedCaptionsCount > 0,
        mediaAvailability,
        selectedPlayer,
        activeJob,
        attemptsForActivation: state?.reloadRecoveryAttempts ?? 0,
        autoReloadEnabled: userPrefs.autoReloadRecovery,
        pageSafeForAutoReload: true,
      }),
    [
      active,
      activeJob,
      hasUsableSubtitles,
      mediaAvailability,
      ownedCaptionsCount,
      selectedPlayer,
      state?.reloadRecoveryAttempts,
      userPrefs.autoReloadRecovery,
    ],
  );
  useEffect(() => {
    if (
      !active ||
      settingsOpen ||
      reloadPending ||
      discoveryInFlightRef.current ||
      lastDiscoveryRevRef.current !== tabRevisionRef.current ||
      !reloadEligibility.canAutoReload ||
      autoReloadTriggeredRevRef.current === tabRevisionRef.current
    ) {
      return;
    }
    autoReloadTriggeredRevRef.current = tabRevisionRef.current;
    void triggerReloadRecovery(false);
  }, [
    active,
    reloadEligibility.canAutoReload,
    reloadPending,
    settingsOpen,
    triggerReloadRecovery,
  ]);

  const showContextualReload =
    active &&
    !isGenerating &&
    !hasActiveSubtitle &&
    reloadEligibility.canOfferManualReload &&
    (mediaAvailability.kind === "no_media" ||
      mediaAvailability.kind === "unresolved");

  return (
    <main className="popup">
      {/* 1. Header */}
      <div className="header-stack">
        <header className="header">
          <a
            href="https://frillab.com"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="FrilLab"
            className="inline-flex items-center"
          >
            <img src="/frilsub.svg" alt="FrilSub" className="h-6 w-auto" />
          </a>
          <div className="header-controls">
            {!settingsOpen && active && (
              <StartAction
                action={startLabel}
                active={panelOpen}
                notice={startNotices.join("\n")}
                describedBy={
                  startNotices.length ? "start-disclosure" : undefined
                }
                disabled={!showStartAction || primaryPending || isTranslating}
                onAction={() => {
                  requestStart(!offersStart);
                }}
              />
            )}
            <Button
              variant="ghost"
              size="icon"
              className={`panel-toggle-btn ${settingsOpen ? "active" : ""}`}
              aria-label={message("settingsTitle")}
              aria-pressed={settingsOpen}
              title={message("settingsTitle")}
              onClick={() => {
                setGuideOpen(false);
                setSettingsOpen((prev) => !prev);
              }}
            >
              <Settings size={16} aria-hidden="true" />
            </Button>
            <div
              className="flex items-center gap-2"
              title={message(detectionHint ?? "detectionToggle")}
            >
              <span>{message(active ? "detectionOn" : "detectionOff")}</span>
              <Switch
                aria-label={message("detectionToggle")}
                title={message(detectionHint ?? "detectionToggle")}
                aria-describedby={
                  [
                    detectionHint && "detection-hint",
                    showsAccessDisclosure &&
                      !settingsOpen &&
                      "site-access-disclosure",
                  ]
                    .filter(Boolean)
                    .join(" ") || undefined
                }
                checked={active}
                disabled={permissionPending || !state?.origin}
                onCheckedChange={(enabled) => void toggleDetection(enabled)}
              />
              {detectionHint && (settingsOpen || !pageUnsupported) && (
                <span id="detection-hint" className="sr-only">
                  {message(detectionHint)}
                </span>
              )}
            </div>
          </div>
        </header>
        {!settingsOpen && startNotices.length > 0 && (
          <span id="start-disclosure" className="sr-only">
            {startNotices.join(" ")}
          </span>
        )}
        {!settingsOpen && asksToStart && (
          <div className="consent-banner" role="status">
            {startNotices.map((notice) => (
              <p key={notice} className="m-0 text-xs">
                {notice}
              </p>
            ))}
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                className="h-7 px-2.5 text-xs"
                onClick={confirmStart}
              >
                {message("startConfirm")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => setStartAsked(null)}
              >
                {message("cancelAi")}
              </Button>
            </div>
          </div>
        )}
      </div>

      {settingsOpen && guideOpen ? (
        <GuideView onClose={() => setGuideOpen(false)} />
      ) : settingsOpen ? (
        <SettingsView
          uiLocale={uiLocale}
          onChangeUiLocale={(locale) => void changeUiLocale(locale)}
          preferences={userPrefs}
          currentSourceLanguage={sourceLanguage || detectedSourceLanguage}
          currentTargetLanguage={targetLanguage}
          modelCached={modelMissing === null ? null : !modelMissing}
          storedModelBytes={storedModelBytes}
          isGenerating={isGenerating}
          onUpdatePreferences={(patch) => void handleUpdatePreferences(patch)}
          onPreparePair={handlePreparePair}
          onDeleteModel={() => void handleDeleteModel()}
          onOpenGuide={() => setGuideOpen(true)}
          onClose={() => setSettingsOpen(false)}
        />
      ) : (
        <>
          {/* 2. Subtitle resource list / contextual media state */}
          {!state ? (
            <section className="empty-state">{message("loading")}</section>
          ) : !active ? (
            (pageUnsupported || showsAccessDisclosure || state.enabled) && (
              <section className="empty-state">
                {pageUnsupported && (
                  <p id="detection-hint">
                    {message("detectionUnsupportedPage")}
                  </p>
                )}
                {showsAccessDisclosure && (
                  <p id="site-access-disclosure">
                    {message("activationDisclosure")}
                  </p>
                )}
                {state.enabled && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={permissionPending}
                    onClick={() => void toggleDetection(false)}
                  >
                    {message("pauseAll")}
                  </Button>
                )}
              </section>
            )
          ) : (
            <>
              {sortedItems.length > 0 && (
                <SubtitleList
                  items={sortedItems}
                  selectedId={selected}
                  busyId={busyId}
                  onSelect={(entry) => void selectEntry(entry)}
                  onDownload={(entry, mode) => void downloadEntry(entry, mode)}
                />
              )}
              <section className="contextual-media">
                {offersPlayerChoice(
                  players,
                  playerId,
                  panelState?.selectedPlayerManual,
                ) && (
                  <label className="video-choice">
                    <span>{message("videoPlayer")}</span>
                    <select
                      className="media-select"
                      value={selectedPlayer?.id ?? ""}
                      onChange={(event) =>
                        void handleSelectPlayer(event.target.value)
                      }
                    >
                      {players.map((player, index) => (
                        <option key={player.id} value={player.id}>
                          {`${index + 1}${videoPlayerDetail(player)}`}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {generatedRecords.length > 0 && (
                  <ul className="subtitle-list">
                    {generatedRecords.map((record) => {
                      const isSelected = selectedGeneratedId === record.id;
                      const label =
                        record.recognizedTrack.generated?.sourceAudioName ??
                        record.filename;
                      return (
                        <li
                          key={record.id}
                          className={`subtitle-row ${isSelected ? "selected" : ""}`}
                        >
                          <button
                            type="button"
                            className="subtitle-select"
                            aria-pressed={isSelected}
                            title={label}
                            onClick={() => void selectGeneratedRecord(record)}
                          >
                            <span className="check-slot">
                              {isSelected && (
                                <Check size={14} aria-hidden="true" />
                              )}
                            </span>
                            <span className="subtitle-name">{label}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}

                {hearsTab && isGenerating ? (
                  <div className="listening-bar" role="status">
                    <span className="listening-indicator">
                      <span className="listening-dot" aria-hidden="true" />
                      <span className="truncate">
                        {listenNotice
                          ? message(listenNotice)
                          : message("listeningToTab")}
                      </span>
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-6 shrink-0 px-2 text-xs"
                      onClick={() => void handleCancelJob()}
                    >
                      {message("stopListening")}
                    </Button>
                  </div>
                ) : isModelDownloading ? (
                  <JobProgress
                    label={
                      activeJob?.status === "downloading_stt"
                        ? message("stage_model")
                        : message("aiState_downloading")
                    }
                    percent={modelDownloadPercent ?? null}
                  />
                ) : isGenerating ? (
                  !draft && (
                    <div className="inline-status" role="status">
                      <Spinner />
                      <span>{message("activityPreparing")}</span>
                    </div>
                  )
                ) : needsSttConsent && activeJob ? (
                  <div className="consent-banner" role="status">
                    <p className="m-0 text-xs">
                      {message(
                        "sttConsentPrompt",
                        activeJob?.pendingModelSizeBytes
                          ? `${Math.round(activeJob.pendingModelSizeBytes / (1024 * 1024))} MB`
                          : MODEL_SIZE,
                      )}
                    </p>
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="sm"
                        className="h-7 gap-1 px-2.5 text-xs"
                        onClick={() => void handleConfirmSttConsent()}
                      >
                        <Download size={12} aria-hidden="true" />
                        {message("downloadAndGenerate")}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        onClick={() => void handleCancelJob()}
                      >
                        {message("cancelAi")}
                      </Button>
                    </div>
                  </div>
                ) : offersStart || offersAudio ? (
                  <div className="contextual-stack">
                    {offersStart && offersAudio && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 self-start px-2 text-xs text-muted"
                        aria-describedby={
                          startNotices.length ? "start-disclosure" : undefined
                        }
                        disabled={
                          primaryPending || isGenerating || isTranslating
                        }
                        title={startNotices.join("\n")}
                        onClick={() => requestStart(true)}
                      >
                        {message("generateFromAudio")}
                      </Button>
                    )}
                    {audioAction.kind === "select" && (
                      <select
                        className="media-select"
                        aria-label={message("mediaSelectSource")}
                        value={selectedMediaId}
                        onChange={(event) =>
                          setSelectedMediaId(event.target.value)
                        }
                      >
                        <option value="">{message("mediaSelectAuto")}</option>
                        {audioAction.candidates.map((cand) => (
                          <option key={cand.id} value={cand.id}>
                            {cand.name}
                          </option>
                        ))}
                      </select>
                    )}
                    {showContextualReload && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 self-start gap-1.5 px-2 text-xs"
                        disabled={reloadPending}
                        onClick={() => void triggerReloadRecovery(true)}
                      >
                        <RotateCw size={12} aria-hidden="true" />
                        {message("reloadToDetectMedia")}
                      </Button>
                    )}
                  </div>
                ) : audioAction.kind === "unsupported" ? (
                  <section className="empty-state">
                    {!hasUsableSubtitles && <p>{message("emptyTitle")}</p>}
                    <p>{message("mediaUnsupportedDrm")}</p>
                  </section>
                ) : null}
                {generationFailed &&
                  !isGenerating &&
                  !needsSttConsent &&
                  // That notice already gives the reason.
                  audioAction.kind !== "unsupported" && (
                    <p className="failure-note" role="alert">
                      <CircleAlert size={13} aria-hidden="true" />
                      <span>
                        {describeFailure(
                          localizedError(
                            new Error(
                              jobErrorMessageKey(
                                panelState?.generationStatus.errorKey ??
                                  "sttFailed",
                              ),
                            ),
                          ),
                          failedStage,
                        )}
                      </span>
                    </p>
                  )}
              </section>
            </>
          )}

          {/* 3 & 4. Subtitle toolbar + content OR independent session memo editor */}
          {hasActiveSubtitle ? (
            <>
              <Separator />
              <SubtitleToolbar
                view={view}
                onChangeView={(next) => {
                  // Asked for again after it failed; there is nothing to show.
                  if (next === "translated" && translationErrorKey) {
                    void handleStartTranslation(false, false, true);
                  } else void handleChangeView(next);
                }}
                canSwitchView={
                  !needsTranslationConsent || view === "translated"
                }
                hasTranslation={Boolean(translatedTrack)}
                sourceLanguage={sourceLanguage}
                detectedSourceLanguage={detectedSourceLanguage}
                targetLanguage={targetLanguage}
                onChangeSourceLanguage={changeSourceLanguage}
                onChangeTargetLanguage={changeTargetLanguage}
                {...(needsTranslationConsent || isTranslating
                  ? {}
                  : { onPreparePair: handlePreparePair })}
                modelRecheck={preparations}
                translating={isTranslating}
                canCopy={Boolean(displayText)}
                onCopy={() => void copy()}
                canExport={canExport}
                canExportTimed={canExportTimed}
                onExport={exportView}
                {...(!coverage.complete
                  ? { exportNote: message("exportPartial") }
                  : {})}
                hasTimedCues={Boolean(cueSession)}
                editorMode={editorMode}
                onToggleEditorMode={() =>
                  setEditorMode((prev) => (prev === "cues" ? "text" : "cues"))
                }
                isEdited={isEdited}
                onRevertEdits={handleRevertAll}
              />

              {panelState?.generationStatus.noticeKey && !isGenerating && (
                <p className="failure-note" role="alert">
                  <CircleAlert size={13} aria-hidden="true" />
                  <span>{message(panelState.generationStatus.noticeKey)}</span>
                </p>
              )}

              {validExportIntent?.status === "preparing" && (
                <JobProgress
                  label={message(
                    "exportWaiting",
                    validExportIntent.format.toUpperCase(),
                  )}
                  percent={exportProgressPercent}
                  cancelLabel={message("exportWaitingCancel")}
                  onCancel={() => void clearExportIntent(validExportIntent.id)}
                />
              )}

              {validExportIntent?.status === "ready" &&
                !seenPreparingIntentIdsRef.current.has(
                  validExportIntent.id,
                ) && (
                  <div className="progress-meta" role="status">
                    <span className="truncate">
                      {message(
                        "exportReady",
                        validExportIntent.format.toUpperCase(),
                      )}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-6 gap-1 px-2 text-xs"
                        onClick={() =>
                          void saveReadyExportIntent(validExportIntent)
                        }
                      >
                        <Download size={11} aria-hidden="true" />
                        {message("exportSave")}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6"
                        aria-label={message("exportWaitingCancel")}
                        title={message("exportWaitingCancel")}
                        onClick={() =>
                          void clearExportIntent(validExportIntent.id)
                        }
                      >
                        <X size={13} aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                )}

              {validExportIntent?.status === "failed" && (
                <div className="progress-meta" role="alert">
                  <span className="truncate">
                    {message(validExportIntent.errorKey ?? "exportUnfinished")}
                  </span>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 shrink-0"
                    aria-label={message("exportWaitingCancel")}
                    title={message("exportWaitingCancel")}
                    onClick={() => void clearExportIntent(validExportIntent.id)}
                  >
                    <X size={13} aria-hidden="true" />
                  </Button>
                </div>
              )}

              {isTranslating &&
                !isModelDownloading &&
                validExportIntent?.status !== "preparing" &&
                view === "translated" &&
                !translatedTrack && (
                  <div className="inline-status" role="status">
                    <Spinner />
                    <span>{message("translatingSubtitles")}</span>
                  </div>
                )}

              {!isTranslating &&
                !needsTranslationConsent &&
                translationErrorKey &&
                translationErrorKey !== "translationRouteSameLanguage" && (
                  <div className="progress-meta" role="status">
                    <span className="truncate">
                      {message(translationErrorKey) ||
                        message("translationFailed")}
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 shrink-0 px-2 text-xs"
                      onClick={() =>
                        void handleStartTranslation(false, false, true)
                      }
                    >
                      {message("retry")}
                    </Button>
                  </div>
                )}

              {!isTranslating &&
                !isGenerating &&
                !needsTranslationConsent &&
                !translationErrorKey &&
                panelState !== null &&
                isTranslationIncomplete(panelState) && (
                  <div className="progress-meta" role="status">
                    <span className="truncate">
                      {message("translationPartialNotice")}
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 shrink-0 px-2 text-xs"
                      onClick={() =>
                        void handleStartTranslation(false, false, true)
                      }
                    >
                      {message("resumeTranslation")}
                    </Button>
                  </div>
                )}

              {needsTranslationConsent && (
                <div className="consent-banner" role="status">
                  <p className="m-0 text-xs">
                    {message(
                      activeJob?.pendingRouteKind === "pivot-en"
                        ? "translationConsentPivotPrompt"
                        : "translationConsentPrompt",
                    )}
                  </p>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      className="h-7 px-2.5 text-xs"
                      disabled={consentBusy}
                      onClick={() => void handleConfirmTranslationConsent()}
                    >
                      {consentBusy
                        ? message("aiState_downloading")
                        : message("translationDownloadAndRun")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      aria-label={message("cancelAi")}
                      title={message("cancelAi")}
                      onClick={() => void handleCancelJob()}
                    >
                      <X size={13} aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              )}

              {editorMode === "cues" &&
              cueSession &&
              cueValidation &&
              view === "original" ? (
                <CueEditor
                  session={cueSession}
                  validation={cueValidation}
                  readOnly={isGenerating}
                  canSeek={Boolean(playerId)}
                  onChangeField={(cueId, field, value) =>
                    applyCueSession(
                      updateCueField(cueSession, cueId, field, value),
                    )
                  }
                  onRevertCue={(cueId) =>
                    applyCueSession(revertCue(cueSession, cueId))
                  }
                  onSeek={(startMs) => void handleSeekToCue(startMs)}
                />
              ) : (
                <SubtitlePreview
                  text={displayText}
                  readOnly={view !== "original" || isGenerating}
                  loading={loading}
                  maxLength={MAX_DRAFT_LENGTH}
                  placeholder={
                    view === "translated" && !translatedTrack
                      ? message("translationEmptyHint")
                      : ""
                  }
                  onChange={changeText}
                />
              )}
            </>
          ) : (
            <>
              {active && <Separator />}
              <SubtitleToolbar
                view={memoView}
                onChangeView={(next) => {
                  if (next === "translated") showMemoTranslation();
                  else setMemoView("original");
                }}
                viewHint={memoToggleHint(memoView, userPrefs.memoShortcut, {
                  translate: message("translateSubtitles"),
                  original: message("viewOriginal"),
                  newLine: message("newLine"),
                })}
                canSwitchView={
                  Boolean(memo.trim()) || memoView === "translated"
                }
                hasTranslation={Boolean(memoTranslatedText)}
                sourceLanguage={memoSourceLanguage}
                detectedSourceLanguage={
                  memo.trim() ? memoDetectedLanguage : detectedSourceLanguage
                }
                targetLanguage={targetLanguage}
                onChangeSourceLanguage={(lang) =>
                  void handleChangeMemoSourceLanguage(lang)
                }
                onChangeTargetLanguage={(lang) =>
                  void handleChangeMemoTargetLanguage(lang)
                }
                {...(memoNeedsConsent || memoTranslating
                  ? {}
                  : { onPreparePair: handlePreparePair })}
                modelRecheck={preparations}
                translating={memoTranslating}
                canCopy={Boolean(memoDisplayText)}
                onCopy={() => void copyMemo()}
                onClear={clearMemo}
                onSwapLanguages={swapMemoLanguages}
                canExport={Boolean(memoDisplayText.trim())}
                canExportTimed={false}
                onExport={(format) => exportMemo(format)}
                hasTimedCues={false}
                editorMode="text"
                onToggleEditorMode={() => undefined}
                isEdited={false}
                onRevertEdits={() => undefined}
              />

              {memoErrorKey && (
                <p className="failure-note" role="alert">
                  <CircleAlert size={13} aria-hidden="true" />
                  <span>{message(memoErrorKey)}</span>
                </p>
              )}

              {memoTranslating && memoView === "translated" && (
                <div className="inline-status" role="status">
                  <Spinner />
                  <span>{message("translatingSubtitles")}</span>
                </div>
              )}

              {memoNeedsConsent && (
                <div className="consent-banner" role="status">
                  <p className="m-0 text-xs">
                    {message(
                      memoPendingRouteKind === "pivot-en"
                        ? "translationConsentPivotPrompt"
                        : "translationConsentPrompt",
                    )}
                  </p>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      className="h-7 px-2.5 text-xs"
                      disabled={memoTranslating}
                      onClick={() => {
                        setMemoView("translated");
                        void handleTranslateMemo(true);
                      }}
                    >
                      {message("translationDownloadAndRun")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      aria-label={message("cancelAi")}
                      title={message("cancelAi")}
                      onClick={() => setMemoNeedsConsent(false)}
                    >
                      <X size={13} aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              )}

              <MemoEditor
                view={memoView}
                original={memo}
                translation={memoTranslatedText}
                maxLength={MAX_MEMO_LENGTH}
                shortcut={userPrefs.memoShortcut}
                placeholder={
                  memoView === "translated" ? "" : message("editorPlaceholder")
                }
                onChange={changeMemo}
                onTranslate={showMemoTranslation}
                onShowOriginal={() => setMemoView("original")}
              />
            </>
          )}

          {/* 5. Footer */}
          {(sortedItems.length > 0 ||
            hasActiveSubtitle ||
            memoDisplayText.length > 0) && (
            <footer className="popup-footer">
              <span>
                {sortedItems.length > 0
                  ? message(
                      "subtitleCount",
                      new Intl.NumberFormat(getUiLanguage()).format(
                        sortedItems.length,
                      ),
                    )
                  : ""}
              </span>
              <span>
                {!loading
                  ? message(
                      "characterCount",
                      new Intl.NumberFormat(getUiLanguage()).format(
                        countCodePoints(
                          hasActiveSubtitle ? displayText : memoDisplayText,
                        ),
                      ),
                    )
                  : ""}
              </span>
            </footer>
          )}
        </>
      )}

      <Toaster position="bottom-center" closeButton={false} duration={2400} />
    </main>
  );
}
