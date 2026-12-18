import {
  Captions,
  Check,
  CircleAlert,
  Download,
  Ear,
  Globe,
  Sparkles,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Toaster, toast } from "sonner";
import { CueEditor } from "../../components/cue-editor";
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
  formatTranslationLanguageLabel,
  getSessionTargetLanguage,
  getTranslationPreferences,
  normalizeTranslationLanguageTag,
  resolveDefaultTargetLanguage,
  saveSourceTargetPreference,
  TRANSLATION_CATALOG_LANGUAGES,
} from "../../lib/ai/languages";
import { detectSubtitleLanguage } from "../../lib/ai/subtitle-language";
import { translateSubtitleTrack } from "../../lib/ai/translation-job";
import {
  prepareRouteTranslator,
  resolveTranslationRoute,
} from "../../lib/ai/translation-route";
import { TAB_AUDIO_PERMISSION } from "../../lib/audio/tab-audio";
import {
  editedTextExport,
  getSessionMemo,
  MAX_DRAFT_LENGTH,
  MAX_MEMO_LENGTH,
  type SubtitleDraft,
  saveSessionMemo,
} from "../../lib/editor";
import type { GeneratedTranscriptRecord } from "../../lib/stt/history";
import {
  deleteWhisperModelCache,
  storedWhisperModelBytes,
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
import { textFilename } from "../../lib/subtitles/parser";
import {
  createUntimedSubtitleTrack,
  serializeSubtitleTrack,
  subtitleExportFilename,
} from "../../lib/subtitles/serializer";
import {
  failureStageFor,
  isFailureStage,
  isUsableSubtitle,
  jobErrorMessageKey,
  lastFailureStageOf,
  panelHintForAudioAction,
  resolveAudioAction,
} from "../../lib/video/audio-action";
import {
  filterSubtitlesForPlayer,
  resolveTabMediaCapability,
} from "../../lib/video/media-capability";
import {
  getFloatingPanelStatus,
  isGeneratedSubtitleTrack,
  openOrUpdateFloatingPanel,
  type PanelEmptyHintKind,
  stopVideoOverlay,
} from "../../lib/video/overlay";
import {
  buildFloatingPanelPayload,
  describeFailure,
} from "../../lib/video/panel-payload";
import {
  createEmptyTabPanelState,
  getFloatingPanelPosition,
  hydrateTabPanelState,
  isActiveJobRunning,
  type SubtitleViewMode,
  type TabPanelState,
} from "../../lib/video/panel-state";
import {
  filterMeaningfulVideoPlayers,
  findPageMedia,
  seekVideoPlayer,
  selectPreferredVideoPlayer,
  type VideoPlayer,
} from "../../lib/video/players";
import type { AudioResourceSummary } from "../../types/audio";
import type {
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
};

const message = (key: string, substitution?: string) =>
  chrome.i18n.getMessage(key, substitution);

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
      "audioUnsupportedStream",
      "audioUnsupportedCodec",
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
      "playerNotFound",
      "mediaUnsupportedLive",
      "mediaUnsupportedDrm",
      "http403",
      "http404",
      "http429",
      "http500",
      "mediaServerRefused",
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

export default function App() {
  const [tabId, setTabId] = useState<number | null>(null);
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
  const [panelPending, setPanelPending] = useState(false);
  const [preferredTarget, setPreferredTarget] = useState<string>(
    DEFAULT_TARGET_LANGUAGE,
  );
  // Explicit user selection only for ambiguous media — never auto-selected.
  const [selectedMediaId, setSelectedMediaId] = useState<string>("");
  const [preGenLangOpen, setPreGenLangOpen] = useState(false);
  const [consentBusy, setConsentBusy] = useState(false);
  const [primaryPending, setPrimaryPending] = useState(false);
  // A compact "listen" button first opens the explanation and the real start.
  const [listenDetailsOpen, setListenDetailsOpen] = useState(false);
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
  const memoAbortRef = useRef<AbortController | null>(null);
  const memoRevisionRef = useRef(0);

  const selectionRequestId = useRef(0);
  const accessRevision = useRef(0);
  const tabRevisionRef = useRef(0);
  const refreshRequestId = useRef(0);
  const autoSelectedTabRevRef = useRef<number>(-1);
  const lastDiscoveryRevRef = useRef<number>(-1);
  const lastDiscoveryAtRef = useRef<number>(0);
  const discoveryInFlightRef = useRef<boolean>(false);
  const lastToastedErrorJobRef = useRef<string | null>(null);

  const active = !!(state?.enabled && state.allowed && state.granted);
  const selected =
    panelState?.selectedSourceKind === "detected" ||
    panelState?.selectedSourceKind === "native"
      ? panelState.selectedSourceId
      : null;
  const selectedGeneratedId =
    panelState?.selectedSourceKind === "generated"
      ? panelState.selectedSourceId
      : null;
  const view: SubtitleViewMode = panelState?.view ?? "original";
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
  const needsSttConsent =
    activeJob?.status === "needs_stt_consent" ||
    panelState?.generationStatus.state === "needs_consent";
  const needsTranslationConsent =
    activeJob?.status === "needs_translation_consent" ||
    panelState?.translationStatus.state === "needs_consent";
  const activeGenProgress = panelState?.generationStatus.progress;
  const activeTrProgress = panelState?.translationStatus.progress;
  const translationErrorKey =
    panelState?.translationStatus.state === "error"
      ? panelState.translationStatus.errorKey
      : undefined;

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
    lastFailureStage: failedStage,
  });
  // Captions FrilSub has read (or the player holds) are preferred; audio stays
  // one compact click away.
  const hasUsableSubtitles = filterSubtitlesForPlayer(
    items,
    selectedPlayer,
  ).some(isUsableSubtitle);
  // Listening only moves while the video plays with its sound on; say why it waits.
  const listenNotice =
    activeJob?.noticeKey === "listenMuted"
      ? "listenMuted"
      : activeJob?.noticeKey === "listenWaiting"
        ? "listenWaiting"
        : null;
  useEffect(() => {
    if (audioAction.kind !== "listen") setListenDetailsOpen(false);
  }, [audioAction.kind]);

  const sortedItems = useMemo(
    () => sortSubtitlesByLanguagePreference(items),
    [items],
  );

  // Sync local editable draft from authoritative TabPanelState without breaking active typing
  const hydrateDraftFromPanelState = useCallback((ps: TabPanelState | null) => {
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
  useEffect(() => {
    if (isGenerating) return;
    let mounted = true;
    void storedWhisperModelBytes()
      .then((bytes) => {
        if (mounted) setStoredModelBytes(bytes);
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

  // Load remembered target language preference & independent session memo
  useEffect(() => {
    let mounted = true;
    void getSessionTargetLanguage()
      .then((savedTarget) => {
        if (mounted) setPreferredTarget(savedTarget);
      })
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
            players: discovered.players,
            trackElements: discovered.trackElements,
            nativeTracks: discovered.nativeTracks,
            directVideoMedia: discovered.directVideoMedia,
            resourceUrls: discovered.resourceUrls,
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
        const live = await getFloatingPanelStatus(
          id,
          selectedPlayer?.frameId ?? 0,
        );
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
    const update = () => void refresh(tabId).catch(() => undefined);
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

  const toggleFloatingPanel = async () => {
    if (tabId === null || !state?.origin || panelPending) return;
    setPanelPending(true);
    try {
      if (panelOpen) {
        await stopVideoOverlay(tabId, selectedPlayer?.frameId ?? 0);
        const res = (await chrome.runtime.sendMessage({
          type: "SET_PANEL_VISIBILITY",
          tabId,
          revision: tabRevisionRef.current,
          open: false,
        })) as Reply<{ panelState: TabPanelState }>;
        if (res.ok && res.panelState) setPanelState(res.panelState);
        return;
      }

      // Request optional scripting permission ONLY on explicit floating panel activation.
      const granted = await chrome.permissions.request({
        permissions: ["scripting"],
      });
      if (!granted) throw new Error("permissionDenied");

      const discovered = await findPageMedia(tabId, state.origin);
      const foundPlayers = filterMeaningfulVideoPlayers(
        discovered ? discovered.players : [],
      );
      let latestState: DetectionState | null = null;
      if (discovered) {
        const reg = (await chrome.runtime
          .sendMessage({
            type: "REGISTER_DISCOVERED_PAGE_MEDIA",
            tabId,
            revision: tabRevisionRef.current,
            documentId: discovered.documentId,
            players: discovered.players,
            trackElements: discovered.trackElements,
            nativeTracks: discovered.nativeTracks,
            directVideoMedia: discovered.directVideoMedia,
            resourceUrls: discovered.resourceUrls,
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
      const mountHint = panelHintForAudioAction(
        resolveAudioAction({
          mediaAvailability: latestCap.mediaAvailability,
          selectedPlayer: chosen,
          lastFailureStage: lastFailureStageOf(mountState),
        }),
        {
          hasOriginal: Boolean(
            mountState.originalTrack ?? mountState.recognizedOriginalTrack,
          ),
          hasCandidates:
            latestCap.subtitleCount > 0 || latestCap.generatedCount > 0,
        },
      );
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
      if (res.ok && res.panelState) {
        setPanelState(res.panelState);
      }
    } catch (error) {
      toast.error(localizedError(error));
    } finally {
      setPanelPending(false);
    }
  };

  const changeText = (text: string) => {
    if (loading || isGenerating || !draft || tabId === null) return;
    const nextText = text.slice(0, MAX_DRAFT_LENGTH);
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
    setCueSession(nextSession);
    const built = buildEditedTimedTrack(nextSession);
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
    options?: {
      allowSttModelDownload?: boolean;
      allowTranslationDownload?: boolean;
    },
  ) => {
    if (tabId === null) return;
    setPreGenLangOpen(false);
    const res = (await chrome.runtime
      .sendMessage({
        type: "START_TAB_GENERATION",
        tabId,
        revision: tabRevisionRef.current,
        resourceId: resource.id,
        sourceLanguage,
        targetLanguage,
        withTranslation: true,
        allowSttModelDownload: Boolean(options?.allowSttModelDownload),
        allowTranslationDownload: Boolean(options?.allowTranslationDownload),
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
    }
  };

  // One action for "get subtitles for this video". The page can only be
  // inspected for its <video> with the optional scripting permission, so it is
  // requested here, inside the click that needs it.
  const handlePrimaryAction = async (preferAudio = false) => {
    if (tabId === null || primaryPending) return;
    setPrimaryPending(true);
    setPreGenLangOpen(false);
    try {
      const granted = await chrome.permissions.request({
        permissions: ["scripting"],
      });
      if (!granted) throw new Error("permissionDenied");
      const res = (await chrome.runtime.sendMessage({
        type: "START_TAB_PRIMARY_ACTION",
        tabId,
        revision: tabRevisionRef.current,
        ...(preferAudio ? { preferAudio: true } : {}),
      })) as Reply<{ panelState?: TabPanelState }> & {
        needsSource?: boolean;
        needsListening?: boolean;
        failedStage?: string;
      };
      if (res.ok && res.panelState) setPanelState(res.panelState);
      else if (
        !res.ok &&
        res.error &&
        !res.needsSource &&
        !res.needsListening
      ) {
        const text = message(res.error) || res.error;
        toast.error(
          describeFailure(
            text,
            failureStageFor(
              res.error,
              isFailureStage(res.failedStage) ? res.failedStage : undefined,
            ),
          ),
        );
      }
      await refresh(tabId);
    } catch (error) {
      const key = error instanceof Error ? error.message : "requestFailed";
      toast.error(describeFailure(localizedError(error), failureStageFor(key)));
    } finally {
      setPrimaryPending(false);
    }
  };

  // A separate, explicit start: hearing the tab is never a silent fallback.
  const handleStartListening = async () => {
    if (tabId === null || primaryPending) return;
    setPrimaryPending(true);
    setPreGenLangOpen(false);
    try {
      if (!(await chrome.permissions.request(TAB_AUDIO_PERMISSION))) {
        throw new Error("permissionDenied");
      }
      const res = (await chrome.runtime.sendMessage({
        type: "START_TAB_LISTENING",
        tabId,
        revision: tabRevisionRef.current,
      })) as Reply<{ panelState?: TabPanelState }>;
      if (!res.ok) throw new Error(res.error ?? "listenFailed");
      if (res.panelState) setPanelState(res.panelState);
      if (!res.panelState?.panelOpen) await toggleFloatingPanel();
    } catch (error) {
      const key = error instanceof Error ? error.message : "listenFailed";
      toast.error(
        describeFailure(
          localizedError(error),
          failureStageFor(key, "acquisition"),
        ),
      );
    } finally {
      setPrimaryPending(false);
    }
  };

  const handleStartTranslation = async (allowTranslationDownload = false) => {
    if (tabId === null) return;
    const res = (await chrome.runtime
      .sendMessage({
        type: "START_TAB_TRANSLATION",
        tabId,
        revision: tabRevisionRef.current,
        allowTranslationDownload,
        focusRunnerForConsent: false,
      })
      .catch(() => ({ ok: false, error: "translationFailed" }))) as Reply<{
      panelState?: TabPanelState;
    }>;
    if (!res.ok) {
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
        const plan = await resolveTranslationRoute({
          sourceLanguage: resolvedSrc,
          targetLanguage,
        });
        if (plan.kind === "direct" || plan.kind === "pivot-en") {
          const prep = await prepareRouteTranslator(plan, {
            allowDownload: true,
          });
          if (prep.ok) {
            prep.translator.destroy();
          } else {
            toast.error(message("translationFailed"));
            return;
          }
        }
      }
      await handleStartTranslation(true);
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

  const downloadBlob = (blob: Blob, filename: string) => {
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.style.display = "none";
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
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

  const exportView = (format: SubtitleExportFormat) => {
    if (!sourceTrack || hasCueTimingErrors) return;
    if (
      view === "translated" &&
      (!translatedTrack || (panelState?.translationFailedIds.length ?? 0) > 0)
    ) {
      return;
    }
    const track =
      view === "translated" && translatedTrack ? translatedTrack : sourceTrack;
    const result = serializeSubtitleTrack(track, format);
    if (!result.ok) {
      toast.error(message("timingUnavailable"));
      return;
    }
    const exportTargetLang = translatedTrack?.language ?? targetLanguage;
    downloadBlob(
      new Blob([result.content], { type: result.mimeType }),
      subtitleExportFilename(
        draft?.filename ?? "subtitle",
        format,
        isGenerated
          ? view === "translated"
            ? `generated-${exportTargetLang}`
            : isEdited
              ? "generated-edited"
              : "generated"
          : view === "translated"
            ? exportTargetLang
            : isEdited
              ? "edited"
              : "original",
      ),
    );
  };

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
      sourceTrack.cues.length > 0 &&
      sourceTrack.cues.every((cue) => cue.endMs !== null),
  );
  const canExport = Boolean(
    sourceTrack &&
      !loading &&
      !hasCueTimingErrors &&
      displayText.trim() &&
      (view === "original" ||
        (translatedTrack &&
          (panelState?.translationFailedIds.length ?? 0) === 0)),
  );
  const hasActiveSubtitle = Boolean(draft || loading || isGenerating);
  // A finished subtitle needs no generate row; an unfinished one can resume.
  const partialRecord = generatedRecords.find(
    (record) =>
      record.id === selectedGeneratedId && record.status === "partial",
  );
  const showMediaActions = !hasActiveSubtitle || Boolean(partialRecord);
  // With usable captions, audio stays one explicit click away, even while they show.
  const offerCompactAudio =
    hasUsableSubtitles &&
    (audioAction.kind === "generate" || audioAction.kind === "listen");

  // Independent session memo handlers (strictly isolated from detected/generated tracks).
  const memoDisplayText = memoView === "translated" ? memoTranslatedText : memo;

  const invalidateMemoTranslation = () => {
    memoRevisionRef.current += 1;
    memoAbortRef.current?.abort();
    memoAbortRef.current = null;
    setMemoTranslating(false);
    setMemoTranslatedText("");
    setMemoNeedsConsent(false);
    setMemoPendingRouteKind(null);
  };

  const changeMemo = (text: string) => {
    const clamped = text.slice(0, MAX_MEMO_LENGTH);
    setMemo(clamped);
    invalidateMemoTranslation();
    if (memoView !== "original") setMemoView("original");
    void saveSessionMemo(clamped).catch(() => {
      toast.error(message("memoSaveFailed"));
    });
  };

  const handleChangeMemoSourceLanguage = async (nextSource: string) => {
    setMemoSourceLanguage(nextSource);
    invalidateMemoTranslation();
    const resolvedSrc = nextSource || memoDetectedLanguage;
    if (resolvedSrc) {
      const prefs = await getTranslationPreferences().catch(() => ({
        bySource: {},
        globalTarget: preferredTarget,
      }));
      const nextTarget = resolveDefaultTargetLanguage({
        resolvedSourceLanguage: resolvedSrc,
        preferencesBySource: prefs.bySource,
        globalPreferredTarget: prefs.globalTarget,
      });
      setPreferredTarget(nextTarget);
    }
    if (tabId !== null && state?.origin) {
      void handleChangeLanguages(nextSource, targetLanguage, false);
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
  };

  const handleTranslateMemo = async (allowDownload = false) => {
    const snapshotText = memo;
    if (!snapshotText.trim() || memoTranslating) return;
    memoAbortRef.current?.abort();
    const controller = new AbortController();
    memoAbortRef.current = controller;
    const requestRev = ++memoRevisionRef.current;
    const isStale = () =>
      controller.signal.aborted || requestRev !== memoRevisionRef.current;
    setMemoTranslating(true);
    setMemoNeedsConsent(false);
    setMemoPendingRouteKind(null);
    try {
      let resolvedSource = memoSourceLanguage
        ? (normalizeTranslationLanguageTag(memoSourceLanguage) ?? "")
        : "";
      if (!resolvedSource) {
        const ldStatus = await checkLanguageDetectorCapability();
        if (isStale()) return;
        if (ldStatus.state === "downloadable" && !allowDownload) {
          setMemoNeedsConsent(true);
          setMemoPendingRouteKind("direct");
          return;
        }
        if (
          ldStatus.state === "unsupported" ||
          ldStatus.state === "unavailable"
        ) {
          toast.error(message("languageUnavailable"));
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
          toast.error(message("languageUndetermined"));
          return;
        }
      }

      const effectiveTarget = targetLanguage;
      if (areSameTranslationLanguage(resolvedSource, effectiveTarget)) {
        toast.error(message("translationRouteSameLanguage"));
        return;
      }

      const plan = await resolveTranslationRoute({
        sourceLanguage: resolvedSource,
        targetLanguage: effectiveTarget,
      });
      if (isStale()) return;
      if (plan.kind === "unsupported") {
        toast.error(message("translationUnsupportedBrowser"));
        return;
      }
      if (plan.kind === "same-language") {
        toast.error(message("translationRouteSameLanguage"));
        return;
      }
      if (plan.kind === "unavailable") {
        toast.error(message("translationRouteUnavailable"));
        return;
      }
      if (plan.kind === "failure") {
        toast.error(message("translationFailed"));
        return;
      }
      if (plan.state === "downloadable" && !allowDownload) {
        setMemoNeedsConsent(true);
        setMemoPendingRouteKind(plan.kind);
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
      setMemoTranslatedText(result.track.plainText);
      setMemoView("translated");
    } catch (error) {
      if (!isStale()) {
        toast.error(localizedError(error));
      }
    } finally {
      if (memoAbortRef.current === controller) {
        memoAbortRef.current = null;
        setMemoTranslating(false);
      }
    }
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

  // Strict ambiguous handling: NEVER auto-select the first candidate.
  const selectedAmbiguousResource =
    audioAction.kind === "select"
      ? (audioAction.candidates.find((c) => c.id === selectedMediaId) ?? null)
      : null;

  const extraSource =
    sourceLanguage && !TRANSLATION_CATALOG_LANGUAGES.includes(sourceLanguage)
      ? [sourceLanguage]
      : [];
  const extraTarget =
    targetLanguage && !TRANSLATION_CATALOG_LANGUAGES.includes(targetLanguage)
      ? [targetLanguage]
      : [];

  return (
    <main className="popup">
      {/* 1. Header */}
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
          <Button
            variant="ghost"
            size="icon"
            className={`panel-toggle-btn ${panelOpen ? "active" : ""}`}
            aria-label={message(
              panelOpen ? "hideFloatingPanel" : "showFloatingPanel",
            )}
            aria-pressed={panelOpen}
            title={message(
              panelOpen ? "hideFloatingPanel" : "showFloatingPanel",
            )}
            disabled={panelPending || !state?.origin}
            onClick={() => void toggleFloatingPanel()}
          >
            <Captions size={16} aria-hidden="true" />
          </Button>
          <div className="flex items-center gap-2">
            <span>{message(active ? "detectionOn" : "detectionOff")}</span>
            <Switch
              aria-label={message("detectionToggle")}
              checked={active}
              disabled={permissionPending || !state?.origin}
              onCheckedChange={(enabled) => void toggleDetection(enabled)}
            />
          </div>
        </div>
      </header>

      {/* 2. Subtitle resource list / contextual media state */}
      {!state ? (
        <section className="empty-state">{message("loading")}</section>
      ) : !active ? (
        <section className="empty-state">
          <p>{message(state.enabled ? "siteInactive" : "detectionPaused")}</p>
          {!state.crossSiteGranted && <p>{message("activationDisclosure")}</p>}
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
                          {isSelected && <Check size={14} aria-hidden="true" />}
                        </span>
                        <span className="subtitle-name">{label}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}

            {isGenerating ? (
              <div className="progress-block" role="status">
                <div className="progress-meta">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Spinner />
                    <span className="truncate">
                      {activeJob?.progressText ||
                        panelState?.generationStatus.progressText ||
                        message("generatingSubtitles")}
                    </span>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 shrink-0 px-2 text-xs"
                    onClick={() => void handleCancelJob()}
                  >
                    {message("cancelAi")}
                  </Button>
                </div>
                <div
                  className="progress-track"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={activeGenProgress?.percent ?? undefined}
                >
                  <div
                    className={`progress-fill ${activeGenProgress?.percent === null || activeGenProgress?.percent === undefined ? "indeterminate" : ""}`}
                    style={
                      activeGenProgress?.percent !== null &&
                      activeGenProgress?.percent !== undefined
                        ? { width: `${activeGenProgress.percent}%` }
                        : undefined
                    }
                  />
                </div>
                {listenNotice && (
                  <p className="failure-note" role="alert">
                    <CircleAlert size={12} aria-hidden="true" />
                    {message(listenNotice)}
                  </p>
                )}
              </div>
            ) : needsSttConsent && activeJob ? (
              <div className="consent-banner" role="status">
                <p className="m-0 text-xs">
                  {message(
                    "sttConsentPrompt",
                    activeJob?.pendingModelSizeBytes
                      ? `${Math.round(activeJob.pendingModelSizeBytes / (1024 * 1024))} MB`
                      : "76 MB",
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
            ) : !showMediaActions &&
              !offerCompactAudio ? null : offerCompactAudio &&
              !listenDetailsOpen ? (
              <div className="contextual-row justify-end">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1.5 px-2 text-xs"
                  disabled={primaryPending}
                  onClick={() => {
                    if (audioAction.kind === "listen") {
                      setListenDetailsOpen(true);
                    } else if (audioAction.resource) {
                      void handleStartGeneration(audioAction.resource);
                    } else {
                      void handlePrimaryAction(true);
                    }
                  }}
                >
                  {audioAction.kind === "listen" ? (
                    <Ear size={12} aria-hidden="true" />
                  ) : (
                    <Sparkles size={12} aria-hidden="true" />
                  )}
                  {message(
                    audioAction.kind === "listen"
                      ? "listenStart"
                      : "generateFromAudio",
                  )}
                </Button>
              </div>
            ) : audioAction.kind === "generate" ? (
              <div className="contextual-stack">
                <div className="contextual-row">
                  <p className="m-0 text-xs text-muted">
                    {partialRecord
                      ? message("cachePartialNotice")
                      : message(
                          sortedItems.some(
                            (entry) => entry.status === undefined,
                          )
                            ? "candidatesUnchecked"
                            : audioAction.resource
                              ? "mediaReadyToGenerate"
                              : "emptyTitle",
                        )}
                  </p>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      className={`toolbar-icon-btn ${preGenLangOpen ? "active" : ""}`}
                      aria-label={message("languageSettings")}
                      aria-expanded={preGenLangOpen}
                      title={message("languageSettings")}
                      onClick={() => setPreGenLangOpen((prev) => !prev)}
                    >
                      <Globe size={14} aria-hidden="true" />
                    </Button>
                    <Button
                      size="sm"
                      className="h-7 shrink-0 gap-1.5 px-2.5 text-xs"
                      disabled={primaryPending}
                      onClick={() => void handlePrimaryAction()}
                    >
                      <Sparkles size={12} aria-hidden="true" />
                      {message(
                        partialRecord ? "resumeRemaining" : "generateSubtitles",
                      )}
                    </Button>
                  </div>
                </div>
                {preGenLangOpen && (
                  <div
                    className="toolbar-popover"
                    role="dialog"
                    aria-label={message("languageSettings")}
                  >
                    <label className="popover-field">
                      <span>{message("sourceLanguage")}</span>
                      <select
                        value={sourceLanguage}
                        onChange={(e) =>
                          void handleChangeLanguages(
                            e.target.value,
                            targetLanguage,
                            false,
                          )
                        }
                      >
                        <option value="">{message("languageAuto")}</option>
                        {[...TRANSLATION_CATALOG_LANGUAGES, ...extraSource].map(
                          (tag) => (
                            <option key={tag} value={tag}>
                              {formatTranslationLanguageLabel(tag)}
                            </option>
                          ),
                        )}
                      </select>
                    </label>
                    <label className="popover-field">
                      <span>{message("targetLanguage")}</span>
                      <select
                        value={targetLanguage}
                        onChange={(e) =>
                          void handleChangeLanguages(
                            sourceLanguage,
                            e.target.value,
                            true,
                          )
                        }
                      >
                        {[...TRANSLATION_CATALOG_LANGUAGES, ...extraTarget].map(
                          (tag) => (
                            <option key={tag} value={tag}>
                              {formatTranslationLanguageLabel(tag)}
                            </option>
                          ),
                        )}
                      </select>
                    </label>
                  </div>
                )}
              </div>
            ) : audioAction.kind === "select" ? (
              <div className="contextual-stack">
                <p className="m-0 text-xs text-muted">
                  {message("mediaSelectSource")}
                </p>
                <div className="flex items-center gap-1.5">
                  <select
                    className="media-select"
                    aria-label={message("mediaSelectSource")}
                    value={selectedMediaId}
                    onChange={(event) => setSelectedMediaId(event.target.value)}
                  >
                    <option value="">
                      {message("mediaSelectPlaceholder")}
                    </option>
                    {audioAction.candidates.map((cand) => (
                      <option key={cand.id} value={cand.id}>
                        {cand.name}
                      </option>
                    ))}
                  </select>
                  <Button
                    variant="ghost"
                    size="icon"
                    className={`toolbar-icon-btn ${preGenLangOpen ? "active" : ""}`}
                    aria-label={message("languageSettings")}
                    aria-expanded={preGenLangOpen}
                    title={message("languageSettings")}
                    onClick={() => setPreGenLangOpen((prev) => !prev)}
                  >
                    <Globe size={14} aria-hidden="true" />
                  </Button>
                  <Button
                    size="sm"
                    className="h-7 shrink-0 gap-1 px-2.5 text-xs"
                    disabled={!selectedAmbiguousResource}
                    onClick={() => {
                      if (selectedAmbiguousResource) {
                        void handleStartGeneration(selectedAmbiguousResource);
                      }
                    }}
                  >
                    <Sparkles size={12} aria-hidden="true" />
                    {message("generateSubtitles")}
                  </Button>
                </div>
                {preGenLangOpen && (
                  <div
                    className="toolbar-popover"
                    role="dialog"
                    aria-label={message("languageSettings")}
                  >
                    <label className="popover-field">
                      <span>{message("sourceLanguage")}</span>
                      <select
                        value={sourceLanguage}
                        onChange={(e) =>
                          void handleChangeLanguages(
                            e.target.value,
                            targetLanguage,
                            false,
                          )
                        }
                      >
                        <option value="">{message("languageAuto")}</option>
                        {[...TRANSLATION_CATALOG_LANGUAGES, ...extraSource].map(
                          (tag) => (
                            <option key={tag} value={tag}>
                              {formatTranslationLanguageLabel(tag)}
                            </option>
                          ),
                        )}
                      </select>
                    </label>
                    <label className="popover-field">
                      <span>{message("targetLanguage")}</span>
                      <select
                        value={targetLanguage}
                        onChange={(e) =>
                          void handleChangeLanguages(
                            sourceLanguage,
                            e.target.value,
                            true,
                          )
                        }
                      >
                        {[...TRANSLATION_CATALOG_LANGUAGES, ...extraTarget].map(
                          (tag) => (
                            <option key={tag} value={tag}>
                              {formatTranslationLanguageLabel(tag)}
                            </option>
                          ),
                        )}
                      </select>
                    </label>
                  </div>
                )}
              </div>
            ) : audioAction.kind === "listen" ? (
              <section className="empty-state">
                <p>
                  {message(
                    partialRecord ? "cachePartialNotice" : "listenTitle",
                  )}
                </p>
                <p>{message("listenBody")}</p>
                <Button
                  size="sm"
                  className="mt-2 h-7 gap-1.5 px-2.5 text-xs"
                  disabled={primaryPending}
                  onClick={() => void handleStartListening()}
                >
                  <Ear size={12} aria-hidden="true" />
                  {message(partialRecord ? "listenResume" : "listenStart")}
                </Button>
              </section>
            ) : audioAction.kind === "unsupported" ? (
              <section className="empty-state">
                {!hasUsableSubtitles && <p>{message("emptyTitle")}</p>}
                <p>
                  {message(
                    audioAction.reason === "drm"
                      ? "mediaUnsupportedDrm"
                      : "mediaUnsupportedLive",
                  )}
                </p>
              </section>
            ) : generatedRecords.length === 0 && sortedItems.length === 0 ? (
              <section className="empty-state">
                <p>{message("emptyTitle")}</p>
                <p>{message("emptyBody")}</p>
              </section>
            ) : null}
            {generationFailed && !isGenerating && !needsSttConsent && (
              <p className="failure-note" role="alert">
                <CircleAlert size={13} aria-hidden="true" />
                <span>
                  {describeFailure(
                    localizedError(
                      new Error(
                        jobErrorMessageKey(
                          panelState?.generationStatus.errorKey ?? "sttFailed",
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
            onChangeView={(next) => void handleChangeView(next)}
            hasTranslation={Boolean(translatedTrack)}
            sourceLanguage={sourceLanguage}
            detectedSourceLanguage={detectedSourceLanguage}
            targetLanguage={targetLanguage}
            onChangeSourceLanguage={(lang) =>
              void handleChangeLanguages(lang, targetLanguage, false)
            }
            onChangeTargetLanguage={(lang) =>
              void handleChangeLanguages(sourceLanguage, lang, true)
            }
            translating={isTranslating}
            canTranslate={Boolean(
              sourceTrack &&
                editorText.trim() &&
                !loading &&
                !hasCueTimingErrors,
            )}
            onTranslate={() => void handleStartTranslation(false)}
            onCancelTranslate={() => void handleCancelJob()}
            canCopy={Boolean(displayText)}
            onCopy={() => void copy()}
            canExport={canExport}
            canExportTimed={canExportTimed}
            onExport={exportView}
            hasTimedCues={Boolean(cueSession)}
            editorMode={editorMode}
            onToggleEditorMode={() =>
              setEditorMode((prev) => (prev === "cues" ? "text" : "cues"))
            }
            isEdited={isEdited}
            onRevertEdits={handleRevertAll}
            players={players}
            selectedPlayerId={playerId}
            onSelectPlayer={(id) => void handleSelectPlayer(id)}
          />

          {isTranslating && (
            <div className="progress-block" role="status">
              <div className="progress-meta">
                <span className="truncate">
                  {panelState?.translationStatus.progressText ||
                    activeJob?.progressText ||
                    message("translatingSubtitles")}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 shrink-0 px-2 text-xs"
                  onClick={() => void handleCancelJob()}
                >
                  {message("cancelAi")}
                </Button>
              </div>
              <div
                className="progress-track"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={activeTrProgress?.percent ?? undefined}
              >
                <div
                  className={`progress-fill ${activeTrProgress?.percent === null || activeTrProgress?.percent === undefined ? "indeterminate" : ""}`}
                  style={
                    activeTrProgress?.percent !== null &&
                    activeTrProgress?.percent !== undefined
                      ? { width: `${activeTrProgress.percent}%` }
                      : undefined
                  }
                />
              </div>
            </div>
          )}

          {!isTranslating &&
            !needsTranslationConsent &&
            translationErrorKey &&
            translationErrorKey !== "translationRouteSameLanguage" && (
              <div className="progress-meta" role="status">
                <span className="truncate">
                  {message(translationErrorKey) || message("translationFailed")}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 shrink-0 px-2 text-xs"
                  onClick={() => void handleStartTranslation(false)}
                >
                  {message("retry")}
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
                applyCueSession(updateCueField(cueSession, cueId, field, value))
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
          <Separator />
          <SubtitleToolbar
            view={memoView}
            onChangeView={setMemoView}
            hasTranslation={Boolean(memoTranslatedText)}
            sourceLanguage={memoSourceLanguage}
            detectedSourceLanguage={memoDetectedLanguage}
            targetLanguage={targetLanguage}
            onChangeSourceLanguage={(lang) =>
              void handleChangeMemoSourceLanguage(lang)
            }
            onChangeTargetLanguage={(lang) =>
              void handleChangeMemoTargetLanguage(lang)
            }
            translating={memoTranslating}
            canTranslate={Boolean(memo.trim())}
            onTranslate={() => void handleTranslateMemo(false)}
            onCancelTranslate={invalidateMemoTranslation}
            canCopy={Boolean(memoDisplayText)}
            onCopy={() => void copyMemo()}
            canExport={Boolean(memoDisplayText.trim())}
            canExportTimed={false}
            onExport={exportMemo}
            hasTimedCues={false}
            editorMode="text"
            onToggleEditorMode={() => undefined}
            isEdited={false}
            onRevertEdits={() => undefined}
            players={players}
            selectedPlayerId={playerId}
            onSelectPlayer={(id) => void handleSelectPlayer(id)}
          />

          {memoTranslating && (
            <div className="progress-block" role="status">
              <div className="progress-meta">
                <span className="truncate">
                  {message("translatingSubtitles")}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 shrink-0 px-2 text-xs"
                  onClick={invalidateMemoTranslation}
                >
                  {message("cancelAi")}
                </Button>
              </div>
              <div className="progress-track" role="progressbar">
                <div className="progress-fill indeterminate" />
              </div>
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
                  onClick={() => void handleTranslateMemo(true)}
                >
                  {message("translationDownloadAndRun")}
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  aria-label={message("cancelAi")}
                  onClick={() => setMemoNeedsConsent(false)}
                >
                  <X size={13} aria-hidden="true" />
                </Button>
              </div>
            </div>
          )}

          <SubtitlePreview
            text={memoDisplayText}
            readOnly={memoView !== "original"}
            loading={false}
            maxLength={MAX_MEMO_LENGTH}
            placeholder={
              memoView === "translated" && !memoTranslatedText
                ? message("translationEmptyHint")
                : message("editorPlaceholder")
            }
            onChange={changeMemo}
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
                  new Intl.NumberFormat().format(sortedItems.length),
                )
              : ""}
          </span>
          <span>
            {!loading
              ? message(
                  "characterCount",
                  new Intl.NumberFormat().format(
                    countCodePoints(
                      hasActiveSubtitle ? displayText : memoDisplayText,
                    ),
                  ),
                )
              : ""}
          </span>
        </footer>
      )}

      {storedModelBytes > 0 && !isGenerating && (
        <div className="popup-footer">
          <span>
            {message(
              "modelStored",
              `${Math.max(1, Math.round(storedModelBytes / (1024 * 1024)))} MB`,
            )}
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 shrink-0 px-2 text-xs"
            onClick={() => void handleDeleteModel()}
          >
            {message("modelDelete")}
          </Button>
        </div>
      )}

      <Toaster position="bottom-center" closeButton={false} duration={2400} />
    </main>
  );
}
