import { Captions, Check, Download, Sparkles, X } from "lucide-react";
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
import {
  areSameTranslationLanguage,
  DEFAULT_TARGET_LANGUAGE,
  getSessionTargetLanguage,
  normalizeTranslationLanguageTag,
  saveSessionTargetLanguage,
} from "../../lib/ai/languages";
import { detectSubtitleLanguage } from "../../lib/ai/subtitle-language";
import {
  type TranslationJobResult,
  translateSubtitleTrack,
} from "../../lib/ai/translation-job";
import {
  resolveTranslationRoute,
  type TranslationRoutePlan,
} from "../../lib/ai/translation-route";
import {
  extractAudioFromBuffer,
  releaseExtractedAudio,
} from "../../lib/audio/extractor";
import { fetchAudioResource } from "../../lib/audio/fetcher";
import {
  editedTextExport,
  MAX_DRAFT_LENGTH,
  type SubtitleDraft,
} from "../../lib/editor";
import { getDefaultLocalSttEngine } from "../../lib/stt/engine";
import {
  computeAudioFingerprint,
  computeTrackContentRevision,
  findMatchingCachedTranslation,
  findMatchingGeneratedCache,
  type GeneratedCacheIdentity,
  type GeneratedTranscriptRecord,
} from "../../lib/stt/history";
import { WHISPER_AUTO_LANGUAGE } from "../../lib/stt/languages";
import {
  type ProgressiveJobSnapshot,
  runProgressiveSubtitleJob,
} from "../../lib/stt/progressive-pipeline";
import { WHISPER_BASE_Q8_REVISION } from "../../lib/stt/whisper-model";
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
import { assessTabMediaAvailability } from "../../lib/video/media-association";
import {
  getFloatingPanelStatus,
  isGeneratedSubtitleTrack,
  openOrUpdateFloatingPanel,
  stopVideoOverlay,
} from "../../lib/video/overlay";
import { buildFloatingPanelPayload } from "../../lib/video/panel-payload";
import {
  computeTabPanelStateSignature,
  createEmptyTabPanelState,
  findCachedTabTranslation,
  getFloatingPanelPosition,
  type PanelGenerationStatus,
  type PanelTranslationStatus,
  type SubtitleViewMode,
  type TabPanelState,
  upsertCachedTabTranslation,
} from "../../lib/video/panel-state";
import {
  findVideoPlayers,
  seekVideoPlayer,
  selectPreferredVideoPlayer,
  type VideoPlayer,
} from "../../lib/video/players";
import type {
  AudioEntry,
  AudioResourceSummary,
  ExtractedAudioSource,
} from "../../types/audio";
import type { LocalSttCapability } from "../../types/stt";
import type {
  CachedTranslationPayload,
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
      "http403",
      "http404",
      "http429",
      "http500",
    ].includes(key)
      ? key
      : "requestFailed",
  );
};

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(totalSec / 60);
  const seconds = totalSec % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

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

export default function App() {
  const [tabId, setTabId] = useState<number | null>(null);
  const [state, setState] = useState<DetectionState | null>(null);
  const [items, setItems] = useState<SubtitleEntry[]>([]);
  const [audioItems, setAudioItems] = useState<AudioResourceSummary[]>([]);
  const [generatedRecords, setGeneratedRecords] = useState<
    GeneratedTranscriptRecord[]
  >([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedGeneratedId, setSelectedGeneratedId] = useState<string | null>(
    null,
  );
  const [draft, setDraft] = useState<SubtitleDraft | null>(null);
  const [cueSession, setCueSession] = useState<CueEditorSession | null>(null);
  const [editorMode, setEditorMode] = useState<"text" | "cues">("text");
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [permissionPending, setPermissionPending] = useState(false);

  // Language & translation state (shared with floating panel)
  const [sourceLanguage, setSourceLanguage] = useState("");
  const [detectedSourceLanguage, setDetectedSourceLanguage] = useState("");
  const [targetLanguage, setTargetLanguage] = useState<string>(
    DEFAULT_TARGET_LANGUAGE,
  );
  const [view, setView] = useState<SubtitleViewMode>("original");
  const [translation, setTranslation] = useState<TranslationJobResult | null>(
    null,
  );
  const [translating, setTranslating] = useState(false);
  const [translationProgress, setTranslationProgress] = useState("");
  const [pendingTranslationConsent, setPendingTranslationConsent] = useState<{
    sourceLanguage: string;
    targetLanguage: string;
    plan: TranslationRoutePlan;
  } | null>(null);
  const [cachedTranslations, setCachedTranslations] = useState<
    Readonly<Record<string, CachedTranslationPayload>>
  >({});

  // Video & floating panel state (shared with floating panel)
  const [players, setPlayers] = useState<VideoPlayer[]>([]);
  const [playerId, setPlayerId] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelPending, setPanelPending] = useState(false);
  const [panelClosedEpoch, setPanelClosedEpoch] = useState(0);

  // Contextual media generation state (internal Whisper pipeline)
  const [selectedMediaId, setSelectedMediaId] = useState<string>("");
  const [generating, setGenerating] = useState(false);
  const [generationStatusText, setGenerationStatusText] = useState("");
  const [sttCapability, setSttCapability] = useState<LocalSttCapability | null>(
    null,
  );
  const [pendingSttModelConsent, setPendingSttModelConsent] =
    useState<AudioResourceSummary | null>(null);

  const selectionRequestId = useRef(0);
  const accessRevision = useRef(0);
  const tabRevisionRef = useRef(0);
  const selectedRef = useRef<string | null>(null);
  const selectedGeneratedIdRef = useRef<string | null>(null);
  const refreshRequestId = useRef(0);
  const hydratedPanelRef = useRef(false);
  const translationJob = useRef<AbortController | null>(null);
  const generationJob = useRef<AbortController | null>(null);
  const extractedAudioRef = useRef<ExtractedAudioSource | null>(null);
  const panelOpenRef = useRef(panelOpen);
  const panelClosedEpochRef = useRef(panelClosedEpoch);
  const sourceLanguageRef = useRef(sourceLanguage);
  const targetLanguageRef = useRef(targetLanguage);
  const lastSyncedPanelSignatureRef = useRef<string | null>(null);

  useEffect(() => {
    panelOpenRef.current = panelOpen;
  }, [panelOpen]);

  useEffect(() => {
    panelClosedEpochRef.current = panelClosedEpoch;
  }, [panelClosedEpoch]);

  useEffect(() => {
    sourceLanguageRef.current = sourceLanguage;
  }, [sourceLanguage]);

  useEffect(() => {
    targetLanguageRef.current = targetLanguage;
  }, [targetLanguage]);

  const active = !!(state?.enabled && state.allowed && state.granted);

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
  const generatedMeta =
    draft?.track?.generated ?? draft?.originalTrack?.generated;
  const isGenerated =
    isGeneratedSubtitleTrack(draft?.track) ||
    isGeneratedSubtitleTrack(draft?.originalTrack);

  const sourceTrack: SubtitleTrack | null = useMemo(() => {
    if (!draft) return null;
    if (
      draft.track &&
      draft.track.plainText === draft.text &&
      !hasCueTimingErrors
    ) {
      return draft.track;
    }
    return createUntimedSubtitleTrack({
      id: draft.id,
      text: draft.text,
      origin: isGenerated ? "generated" : "detected",
      ...(sourceLanguage || detectedSourceLanguage
        ? { language: sourceLanguage || detectedSourceLanguage }
        : {}),
      ...(generatedMeta
        ? {
            generated: {
              ...generatedMeta,
              timingProvenance: "unavailable",
            },
          }
        : {}),
    });
  }, [
    detectedSourceLanguage,
    draft,
    generatedMeta,
    hasCueTimingErrors,
    isGenerated,
    sourceLanguage,
  ]);

  const translatedTrack = translation?.track ?? null;
  const displayText =
    view === "translated" && translatedTrack
      ? translatedTrack.plainText
      : view === "translated"
        ? ""
        : editorText;

  const selectedPlayer = useMemo(
    () =>
      players.find((p) => p.id === playerId) ??
      selectPreferredVideoPlayer(players),
    [playerId, players],
  );

  const mediaAvailability = useMemo(
    () =>
      assessTabMediaAvailability({
        audioResources: audioItems,
        selectedPlayer,
      }),
    [audioItems, selectedPlayer],
  );

  // Sync canonical state to background & floating panel
  const syncSharedState = useCallback(
    (overrides?: Partial<TabPanelState>) => {
      if (tabId === null || !state?.origin) return;
      const tStatus: PanelTranslationStatus = translating
        ? {
            state: "translating",
            ...(translationProgress
              ? { progressText: translationProgress }
              : {}),
          }
        : translatedTrack
          ? { state: "ready" }
          : { state: "idle" };
      const gStatus: PanelGenerationStatus = generating
        ? {
            state: "generating",
            ...(generationStatusText
              ? { progressText: generationStatusText }
              : {}),
          }
        : { state: "idle" };
      const nextState: TabPanelState = {
        ...createEmptyTabPanelState(
          tabId,
          tabRevisionRef.current,
          state.origin,
          targetLanguage,
        ),
        selectedSourceKind: selectedGeneratedId
          ? "generated"
          : selected
            ? "detected"
            : null,
        selectedSourceId: selectedGeneratedId ?? selected,
        selectedFilename: draft?.filename ?? null,
        originalTrack: sourceTrack,
        translatedTrack,
        translationRouteKind: translation?.routeKind ?? null,
        translationFailedIds: translation?.failedIds ?? [],
        cachedTranslations,
        view,
        sourceLanguage,
        detectedSourceLanguage,
        targetLanguage,
        selectedPlayerId: playerId,
        players,
        panelOpen: panelOpenRef.current,
        panelClosedEpoch: panelClosedEpochRef.current,
        translationStatus: tStatus,
        generationStatus: gStatus,
        ...overrides,
      };
      const signature = computeTabPanelStateSignature(nextState);
      if (!overrides && lastSyncedPanelSignatureRef.current === signature) {
        return;
      }
      lastSyncedPanelSignatureRef.current = signature;
      void chrome.runtime
        .sendMessage({
          type: "SYNC_TAB_PANEL_STATE",
          tabId,
          revision: tabRevisionRef.current,
          state: nextState,
        })
        .catch(() => undefined);
    },
    [
      cachedTranslations,
      detectedSourceLanguage,
      draft?.filename,
      generating,
      generationStatusText,
      playerId,
      players,
      selected,
      selectedGeneratedId,
      sourceLanguage,
      sourceTrack,
      state?.origin,
      tabId,
      targetLanguage,
      translatedTrack,
      translating,
      translation?.failedIds,
      translation?.routeKind,
      translationProgress,
      view,
    ],
  );

  const resetTranslation = useCallback(() => {
    translationJob.current?.abort();
    translationJob.current = null;
    setTranslation(null);
    setTranslating(false);
    setTranslationProgress("");
    setPendingTranslationConsent(null);
    setView("original");
  }, []);

  const clearSelection = useCallback(() => {
    selectionRequestId.current += 1;
    selectedRef.current = null;
    selectedGeneratedIdRef.current = null;
    setSelected(null);
    setSelectedGeneratedId(null);
    setDraft(null);
    setCueSession(null);
    setEditorMode("text");
    resetTranslation();
    setDetectedSourceLanguage("");
    setLoading(false);
  }, [resetTranslation]);

  const clearPreview = useCallback(() => {
    accessRevision.current += 1;
    lastSyncedPanelSignatureRef.current = null;
    generationJob.current?.abort();
    generationJob.current = null;
    releaseExtractedAudio(extractedAudioRef.current);
    extractedAudioRef.current = null;
    setGenerating(false);
    setGenerationStatusText("");
    setPendingSttModelConsent(null);
    clearSelection();
    setItems([]);
    setAudioItems([]);
    setGeneratedRecords([]);
    setCachedTranslations({});
    setPlayers([]);
    setPlayerId(null);
    setPanelOpen(false);
    setBusyId(null);
  }, [clearSelection]);

  // Cleanup on popup unmount: abort in-flight local jobs and zero raw PCM buffers,
  // but NEVER close the floating subtitle panel when closing the popup!
  useEffect(
    () => () => {
      translationJob.current?.abort();
      generationJob.current?.abort();
      releaseExtractedAudio(extractedAudioRef.current);
      extractedAudioRef.current = null;
    },
    [],
  );

  // Load remembered target language preference
  useEffect(() => {
    let mounted = true;
    void getSessionTargetLanguage()
      .then((savedTarget) => {
        if (mounted) setTargetLanguage(savedTarget);
      })
      .catch(() => undefined);
    return () => {
      mounted = false;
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

  // Passively inspect Whisper local readiness only when accessible media exists
  useEffect(() => {
    if (
      items.length > 0 ||
      (mediaAvailability.kind !== "accessible" &&
        mediaAvailability.kind !== "ambiguous")
    ) {
      return;
    }
    let mounted = true;
    void getDefaultLocalSttEngine()
      .checkAvailability(sourceLanguage || WHISPER_AUTO_LANGUAGE)
      .then((cap) => {
        if (mounted) setSttCapability(cap);
      })
      .catch(() => undefined);
    return () => {
      mounted = false;
    };
  }, [items.length, mediaAvailability.kind, sourceLanguage]);

  // Apply external panel state updates (hydration on popup reopen & live sync from floating panel)
  const applyPanelStateSnapshot = useCallback(
    (panelState: TabPanelState, isInitialHydration: boolean) => {
      const incomingSignature = computeTabPanelStateSignature(panelState);
      if (
        !isInitialHydration &&
        lastSyncedPanelSignatureRef.current === incomingSignature
      ) {
        return;
      }
      lastSyncedPanelSignatureRef.current = incomingSignature;

      const nextTarget = panelState.targetLanguage || targetLanguageRef.current;
      const languagesChanged =
        !isInitialHydration &&
        (panelState.sourceLanguage !== sourceLanguageRef.current ||
          nextTarget !== targetLanguageRef.current);

      if (languagesChanged) {
        translationJob.current?.abort();
        translationJob.current = null;
        setTranslating(false);
        setTranslationProgress("");
        setPendingTranslationConsent(null);
      }

      panelOpenRef.current = panelState.panelOpen;
      panelClosedEpochRef.current = panelState.panelClosedEpoch;
      sourceLanguageRef.current = panelState.sourceLanguage;
      targetLanguageRef.current = nextTarget;

      setPanelOpen(panelState.panelOpen);
      setPanelClosedEpoch(panelState.panelClosedEpoch);
      if (panelState.players.length > 0) {
        setPlayers([...panelState.players]);
      }
      if (panelState.selectedPlayerId) {
        setPlayerId(panelState.selectedPlayerId);
      }
      setView(panelState.view);
      setSourceLanguage(panelState.sourceLanguage);
      setDetectedSourceLanguage(panelState.detectedSourceLanguage);
      if (panelState.targetLanguage) {
        setTargetLanguage(panelState.targetLanguage);
      }
      setCachedTranslations(panelState.cachedTranslations ?? {});

      if (panelState.translatedTrack) {
        setTranslation({
          track: panelState.translatedTrack,
          failedIds: [...panelState.translationFailedIds],
          cancelled: false,
          routeKind: panelState.translationRouteKind ?? "direct",
        });
      } else if (languagesChanged || !translating) {
        setTranslation(null);
      }

      if (
        isInitialHydration &&
        panelState.originalTrack &&
        panelState.selectedSourceId
      ) {
        const track = panelState.originalTrack;
        if (panelState.selectedSourceKind === "generated") {
          selectedGeneratedIdRef.current = panelState.selectedSourceId;
          setSelectedGeneratedId(panelState.selectedSourceId);
          selectedRef.current = null;
          setSelected(null);
        } else {
          selectedRef.current = panelState.selectedSourceId;
          setSelected(panelState.selectedSourceId);
          selectedGeneratedIdRef.current = null;
          setSelectedGeneratedId(null);
        }
        setDraft({
          id: panelState.selectedSourceId,
          text: track.plainText,
          originalText: track.plainText,
          filename: panelState.selectedFilename ?? "subtitle.vtt",
          track,
          originalTrack: track,
        });
        setCueSession(
          track.timing === "timed" ? createCueEditorSession(track) : null,
        );
      } else if (
        !isInitialHydration &&
        !panelState.originalTrack &&
        !generating
      ) {
        // Video was replaced inside the page while popup was open.
        if (selectedRef.current || selectedGeneratedIdRef.current) {
          clearSelection();
        }
      }
    },
    [clearSelection, generating, translating],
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

      tabRevisionRef.current = response.tabRevision ?? 0;
      setState(response);
      setItems(response.subtitles);
      setAudioItems(response.audioResources ?? []);
      setGeneratedRecords(response.generatedTranscripts ?? []);

      if (!response.enabled || !response.allowed || !response.granted) {
        if (selectedRef.current !== null) clearSelection();
      } else if (
        selectedRef.current &&
        !response.subtitles.some((item) => item.id === selectedRef.current)
      ) {
        clearSelection();
      }

      if (response.panelState) {
        const isFirst = !hydratedPanelRef.current;
        hydratedPanelRef.current = true;
        applyPanelStateSnapshot(response.panelState, isFirst);
      } else if (!hydratedPanelRef.current) {
        hydratedPanelRef.current = true;
        const liveStatus = await getFloatingPanelStatus(id);
        setPanelOpen(liveStatus.open);
        if (liveStatus.playerId) setPlayerId(liveStatus.playerId);
      }

      // Passively inspect video players ONLY if scripting permission was already granted.
      if (response.origin) {
        const hasScripting = await chrome.permissions
          .contains({ permissions: ["scripting"] })
          .catch(() => false);
        if (hasScripting && requestId === refreshRequestId.current) {
          const found = await findVideoPlayers(id, response.origin).catch(
            () => null,
          );
          if (found && requestId === refreshRequestId.current) {
            setPlayers(found);
            const preferred = selectPreferredVideoPlayer(found);
            setPlayerId((prev) =>
              prev && found.some((p) => p.id === prev)
                ? prev
                : (preferred?.id ?? null),
            );
          }
        }
      }
    },
    [applyPanelStateSnapshot, clearSelection],
  );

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
        clearPreview();
        update();
        return;
      }
      if (changes[`panelState:${tabId}`]) {
        const next = changes[`panelState:${tabId}`]?.newValue as
          | TabPanelState
          | undefined;
        if (next) {
          applyPanelStateSnapshot(next, false);
        } else {
          setPanelOpen(false);
        }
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
      hydratedPanelRef.current = false;
      clearPreview();
      update();
    };
    const onAdded = update;
    const onRemoved = () => {
      hydratedPanelRef.current = false;
      clearPreview();
      onAdded();
    };
    chrome.tabs.onUpdated.addListener(onNavigation);
    chrome.storage.onChanged.addListener(onChanged);
    chrome.permissions.onAdded.addListener(onAdded);
    chrome.permissions.onRemoved.addListener(onRemoved);
    return () => {
      chrome.tabs.onUpdated.removeListener(onNavigation);
      chrome.storage.onChanged.removeListener(onChanged);
      chrome.permissions.onAdded.removeListener(onAdded);
      chrome.permissions.onRemoved.removeListener(onRemoved);
    };
  }, [applyPanelStateSnapshot, clearPreview, refresh, tabId]);

  // Keep shared tab state + floating panel updated whenever canonical state changes
  useEffect(() => {
    if (!hydratedPanelRef.current || tabId === null || !state?.origin) return;
    syncSharedState();
  }, [syncSharedState, state?.origin, tabId]);

  const toggleDetection = async (enabled: boolean) => {
    if (tabId === null || !state) return;
    setPermissionPending(true);
    if (!enabled) clearPreview();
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
      } else {
        const response = (await chrome.runtime.sendMessage({
          type: "STOP_DETECTION",
          tabId,
        })) as Reply<DetectionState>;
        if (!response.ok) throw new Error("requestFailed");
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

  // Independent floating panel header toggle
  const toggleFloatingPanel = async () => {
    if (tabId === null || !state?.origin || panelPending) return;
    setPanelPending(true);
    try {
      if (panelOpen) {
        await stopVideoOverlay(tabId);
        const nextEpoch = panelClosedEpochRef.current + 1;
        panelOpenRef.current = false;
        panelClosedEpochRef.current = nextEpoch;
        setPanelOpen(false);
        setPanelClosedEpoch(nextEpoch);
        syncSharedState({ panelOpen: false, panelClosedEpoch: nextEpoch });
        return;
      }

      // Request optional scripting permission ONLY on explicit floating panel activation.
      const granted = await chrome.permissions.request({
        permissions: ["scripting"],
      });
      if (!granted) throw new Error("permissionDenied");

      const foundPlayers = await findVideoPlayers(tabId, state.origin);
      setPlayers(foundPlayers);
      const chosen =
        foundPlayers.find((p) => p.id === playerId) ??
        selectPreferredVideoPlayer(foundPlayers);
      const nextPlayerId = chosen?.id ?? null;
      setPlayerId(nextPlayerId);

      const position = await getFloatingPanelPosition();
      const nextEpoch = panelClosedEpochRef.current;
      const nextShared: TabPanelState = {
        ...createEmptyTabPanelState(
          tabId,
          tabRevisionRef.current,
          state.origin,
          targetLanguage,
        ),
        selectedSourceKind: selectedGeneratedId
          ? "generated"
          : selected
            ? "detected"
            : null,
        selectedSourceId: selectedGeneratedId ?? selected,
        selectedFilename: draft?.filename ?? null,
        originalTrack: sourceTrack,
        translatedTrack,
        translationRouteKind: translation?.routeKind ?? null,
        translationFailedIds: translation?.failedIds ?? [],
        cachedTranslations,
        view,
        sourceLanguage,
        detectedSourceLanguage,
        targetLanguage,
        selectedPlayerId: nextPlayerId,
        players: foundPlayers,
        panelOpen: true,
        panelClosedEpoch: nextEpoch,
        translationStatus: translating
          ? { state: "translating", progressText: translationProgress }
          : translatedTrack
            ? { state: "ready" }
            : { state: "idle" },
        generationStatus: generating
          ? { state: "generating", progressText: generationStatusText }
          : { state: "idle" },
      };

      const mounted = await openOrUpdateFloatingPanel(
        tabId,
        buildFloatingPanelPayload(nextShared, position),
      );
      if (!mounted) throw new Error("subtitleUnavailable");

      panelOpenRef.current = true;
      setPanelOpen(true);
      syncSharedState({
        panelOpen: true,
        panelClosedEpoch: nextEpoch,
        players: foundPlayers,
        selectedPlayerId: nextPlayerId,
      });
    } catch (error) {
      toast.error(localizedError(error));
    } finally {
      setPanelPending(false);
    }
  };

  const fetchEntry = async (
    entry: SubtitleEntry,
  ): Promise<SubtitlePreviewContent> => {
    const response = (await chrome.runtime.sendMessage({
      type: "GET_CONTENT",
      tabId,
      id: entry.id,
    })) as Reply<{ content: SubtitlePreviewContent }>;
    if (!response.ok) throw new Error(response.error ?? "requestFailed");
    return response.content;
  };

  const selectEntry = async (entry: SubtitleEntry) => {
    if (selectedRef.current === entry.id) {
      clearSelection();
      return;
    }
    const requestId = ++selectionRequestId.current;
    selectedRef.current = entry.id;
    selectedGeneratedIdRef.current = null;
    setSelected(entry.id);
    setSelectedGeneratedId(null);
    resetTranslation();
    setDetectedSourceLanguage("");
    setDraft(null);
    setCueSession(null);
    setEditorMode("text");
    setLoading(true);
    try {
      const fetched = await fetchEntry(entry);
      if (requestId !== selectionRequestId.current) return;
      const parsed = fetched.extractedText;
      if (parsed === null) {
        clearSelection();
        toast.error(message("parseUnavailable"));
        return;
      }
      const track = fetched.track;
      setDraft({
        id: entry.id,
        text: parsed,
        originalText: parsed,
        filename: fetched.filename,
        ...(track ? { track, originalTrack: track } : {}),
      });
      setCueSession(
        track?.timing === "timed" ? createCueEditorSession(track) : null,
      );
      const trackLang = track?.language
        ? (normalizeTranslationLanguageTag(track.language) ?? "")
        : "";
      setDetectedSourceLanguage(trackLang);

      // Reuse cached translation for this detected subtitle + target language if valid.
      if (track) {
        const cached = findCachedTabTranslation(
          { cachedTranslations },
          entry.id,
          track,
          targetLanguage,
          sourceLanguage || trackLang,
        );
        if (cached && cached.status === "complete") {
          setTranslation({
            track: cached.translatedTrack,
            failedIds: cached.failedIds,
            cancelled: false,
            routeKind: cached.routeKind,
          });
        }
      }
    } catch (error) {
      if (requestId === selectionRequestId.current) {
        clearSelection();
        toast.error(localizedError(error));
      }
    } finally {
      if (requestId === selectionRequestId.current) setLoading(false);
    }
  };

  const selectGeneratedRecord = (record: GeneratedTranscriptRecord) => {
    if (selectedGeneratedIdRef.current === record.id) {
      clearSelection();
      return;
    }
    selectionRequestId.current += 1;
    setLoading(false);
    selectedRef.current = null;
    setSelected(null);
    selectedGeneratedIdRef.current = record.id;
    setSelectedGeneratedId(record.id);
    resetTranslation();
    const activeTrack = record.editedTrack ?? record.recognizedTrack;
    setDraft({
      id: record.id,
      text: activeTrack.plainText,
      originalText: record.recognizedTrack.plainText,
      filename: record.filename,
      track: activeTrack,
      originalTrack: record.recognizedTrack,
    });
    setCueSession(
      buildCueSessionFromTracks(record.recognizedTrack, activeTrack),
    );
    setEditorMode("text");
    const recLang = record.recognizedTrack.language
      ? (normalizeTranslationLanguageTag(record.recognizedTrack.language) ?? "")
      : "";
    setDetectedSourceLanguage(recLang);

    const cached =
      findMatchingCachedTranslation(
        record,
        activeTrack,
        targetLanguage,
        sourceLanguage || recLang,
      ) ??
      findCachedTabTranslation(
        { cachedTranslations },
        record.id,
        activeTrack,
        targetLanguage,
        sourceLanguage || recLang,
      );
    if (cached && cached.status === "complete") {
      setTranslation({
        track: cached.translatedTrack,
        failedIds: cached.failedIds,
        cancelled: false,
        routeKind: cached.routeKind,
      });
    }
  };

  const changeText = (text: string) => {
    if (loading || generating || !draft) return;
    resetTranslation();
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
      if (tabId !== null && selectedGeneratedId === draft.id) {
        void (
          chrome.runtime.sendMessage({
            type: "UPDATE_GENERATED_EDIT",
            tabId,
            revision: tabRevisionRef.current,
            id: draft.id,
            editedTrack: null,
          }) as Promise<Reply<{ records: GeneratedTranscriptRecord[] }>>
        )
          .then((res) => {
            if (res.ok) setGeneratedRecords(res.records);
          })
          .catch(() => undefined);
      }
      return;
    }

    setCueSession(null);
    setEditorMode("text");
    const { track: _dropped, ...rest } = draft;
    setDraft({ ...rest, text: nextText });
    if (tabId !== null && selectedGeneratedId === draft.id) {
      const baseMeta = draft.originalTrack?.generated;
      const editedUntimed = createUntimedSubtitleTrack({
        id: draft.id,
        text: nextText,
        origin: "generated",
        ...(draft.originalTrack?.language
          ? { language: draft.originalTrack.language }
          : {}),
        ...(baseMeta
          ? { generated: { ...baseMeta, timingProvenance: "unavailable" } }
          : {}),
      });
      void (
        chrome.runtime.sendMessage({
          type: "UPDATE_GENERATED_EDIT",
          tabId,
          revision: tabRevisionRef.current,
          id: draft.id,
          editedTrack: { ...editedUntimed, edited: true },
        }) as Promise<Reply<{ records: GeneratedTranscriptRecord[] }>>
      )
        .then((res) => {
          if (res.ok) setGeneratedRecords(res.records);
        })
        .catch(() => undefined);
    }
  };

  const applyCueSession = (nextSession: CueEditorSession) => {
    if (!draft) return;
    resetTranslation();
    setCueSession(nextSession);
    const built = buildEditedTimedTrack(nextSession);
    if (built.ok) {
      setDraft({ ...draft, text: built.track.plainText, track: built.track });
      if (tabId !== null && selectedGeneratedId === draft.id) {
        void (
          chrome.runtime.sendMessage({
            type: "UPDATE_GENERATED_EDIT",
            tabId,
            revision: tabRevisionRef.current,
            id: draft.id,
            editedTrack: built.edited ? built.track : null,
          }) as Promise<Reply<{ records: GeneratedTranscriptRecord[] }>>
        )
          .then((res) => {
            if (res.ok) setGeneratedRecords(res.records);
          })
          .catch(() => undefined);
      }
    } else {
      const nextText = nextSession.cues
        .map((cue) => cue.text.trim())
        .filter(Boolean)
        .join("\n");
      setDraft({ ...draft, text: nextText });
    }
  };

  const handleRevertAll = () => {
    if (!draft || loading || generating) return;
    resetTranslation();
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
    if (tabId !== null && selectedGeneratedId === draft.id) {
      void (
        chrome.runtime.sendMessage({
          type: "UPDATE_GENERATED_EDIT",
          tabId,
          revision: tabRevisionRef.current,
          id: draft.id,
          editedTrack: null,
        }) as Promise<Reply<{ records: GeneratedTranscriptRecord[] }>>
      )
        .then((res) => {
          if (res.ok) setGeneratedRecords(res.records);
        })
        .catch(() => undefined);
    }
  };

  // Language change handlers — changing target language NEVER reruns STT and reuses valid cache.
  const handleChangeSourceLanguage = (nextSource: string) => {
    setSourceLanguage(nextSource);
    setPendingTranslationConsent(null);
    resetTranslation();
  };

  const handleChangeTargetLanguage = (nextTarget: string) => {
    setTargetLanguage(nextTarget);
    setPendingTranslationConsent(null);
    void saveSessionTargetLanguage(nextTarget);

    const activeSourceId = selectedGeneratedId ?? selected;
    const effectiveSrc =
      sourceLanguage || detectedSourceLanguage || sourceTrack?.language || "";
    if (activeSourceId && sourceTrack) {
      let cached = findCachedTabTranslation(
        { cachedTranslations },
        activeSourceId,
        sourceTrack,
        nextTarget,
        effectiveSrc,
      );
      if (!cached && selectedGeneratedId) {
        const record = generatedRecords.find(
          (r) => r.id === selectedGeneratedId,
        );
        if (record) {
          cached = findMatchingCachedTranslation(
            record,
            sourceTrack,
            nextTarget,
            effectiveSrc,
          );
        }
      }
      if (cached && cached.status === "complete") {
        translationJob.current?.abort();
        translationJob.current = null;
        setTranslating(false);
        setTranslationProgress("");
        setTranslation({
          track: cached.translatedTrack,
          failedIds: cached.failedIds,
          cancelled: false,
          routeKind: cached.routeKind,
        });
        setView("translated");
        return;
      }
    }
    resetTranslation();
  };

  // Unified local translation workflow (auto-detects source if unknown, enforces download consent, reuses cache)
  const startTranslation = useCallback(
    async (options?: {
      allowDownload?: boolean;
      plan?: TranslationRoutePlan;
    }) => {
      if (!sourceTrack || !editorText.trim() || hasCueTimingErrors) return;
      const activeSourceId = selectedGeneratedId ?? selected;
      const requestedSourceSetting = sourceLanguage;
      const requestedTargetSetting = targetLanguage;

      translationJob.current?.abort();
      const controller = new AbortController();
      translationJob.current = controller;
      setTranslating(true);
      setTranslationProgress("");
      setPendingTranslationConsent(null);

      try {
        // 1. Determine source language automatically when Source is Auto ("").
        let resolvedSource =
          sourceLanguage ||
          detectedSourceLanguage ||
          sourceTrack.language ||
          "";
        if (!resolvedSource) {
          setTranslationProgress(message("detectingLanguage"));
          const detected = await detectSubtitleLanguage(editorText, {
            signal: controller.signal,
          });
          if (controller.signal.aborted) return;
          if (!detected) {
            toast.error(message("languageUndetermined"));
            return;
          }
          resolvedSource = detected;
          setDetectedSourceLanguage(detected);
        }

        if (areSameTranslationLanguage(resolvedSource, targetLanguage)) {
          toast.info(message("translationRouteSameLanguage"));
          return;
        }

        // 2. Reuse valid session cache before invoking Chrome Translator.
        if (activeSourceId) {
          let cached = findCachedTabTranslation(
            { cachedTranslations },
            activeSourceId,
            sourceTrack,
            targetLanguage,
            resolvedSource,
          );
          if (!cached && selectedGeneratedId) {
            const record = generatedRecords.find(
              (r) => r.id === selectedGeneratedId,
            );
            if (record) {
              cached = findMatchingCachedTranslation(
                record,
                sourceTrack,
                targetLanguage,
                resolvedSource,
              );
            }
          }
          if (cached && cached.status === "complete") {
            setTranslation({
              track: cached.translatedTrack,
              failedIds: cached.failedIds,
              cancelled: false,
              routeKind: cached.routeKind,
            });
            setView("translated");
            return;
          }
        }

        // 3. Resolve direct-first / English-pivot route and require explicit consent for model download.
        const plan =
          options?.plan ??
          (await resolveTranslationRoute({
            sourceLanguage: resolvedSource,
            targetLanguage,
          }));
        if (controller.signal.aborted) return;

        if (plan.kind !== "direct" && plan.kind !== "pivot-en") {
          toast.error(message("translationRouteUnavailable"));
          return;
        }

        if (plan.requiresDownload && !options?.allowDownload) {
          setPendingTranslationConsent({
            sourceLanguage: resolvedSource,
            targetLanguage,
            plan,
          });
          return;
        }

        // 4. Execute local translation.
        const result = await translateSubtitleTrack(
          sourceTrack,
          { sourceLanguage: resolvedSource, targetLanguage },
          {
            signal: controller.signal,
            routePlan: plan,
            allowDownload: Boolean(options?.allowDownload),
            onStateChange: (status) => {
              if (translationJob.current !== controller) return;
              if (status.state === "downloading") {
                const pct =
                  status.progress !== undefined
                    ? ` ${Math.round(status.progress * 100)}%`
                    : "";
                setTranslationProgress(
                  `${message("aiState_downloading")}${pct}`,
                );
              }
            },
            onProgress: (done, total) => {
              if (translationJob.current === controller) {
                setTranslationProgress(`${done}/${total}`);
              }
            },
          },
        );

        if (
          translationJob.current !== controller ||
          controller.signal.aborted ||
          sourceLanguageRef.current !== requestedSourceSetting ||
          targetLanguageRef.current !== requestedTargetSetting
        ) {
          return;
        }

        setTranslation(result);
        setView("translated");

        // Cache in tab session state (for both detected & generated tracks)
        if (activeSourceId) {
          const rev = computeTrackContentRevision(sourceTrack);
          const lastEndMs =
            result.track.timing === "timed"
              ? result.track.cues.reduce(
                  (max, cue) => Math.max(max, cue.endMs ?? cue.startMs),
                  0,
                )
              : 0;
          const entry: CachedTranslationPayload = {
            sourceTrackRevision: rev,
            sourceLanguage: result.track.sourceLanguage ?? resolvedSource,
            targetLanguage: result.track.language ?? targetLanguage,
            routeKind: result.routeKind,
            status:
              result.cancelled || result.failedIds.length > 0
                ? "partial"
                : "complete",
            coveredThroughMs: lastEndMs,
            failedIds: result.failedIds,
            translatedTrack: result.track,
            ...(result.intermediateEnglishTrack
              ? { intermediateEnglishTrack: result.intermediateEnglishTrack }
              : {}),
            updatedAt: Date.now(),
          };
          setCachedTranslations((prev) =>
            upsertCachedTabTranslation(
              prev,
              activeSourceId,
              sourceTrack,
              entry,
            ),
          );
          if (tabId !== null && selectedGeneratedId) {
            void (
              chrome.runtime.sendMessage({
                type: "SAVE_GENERATED_TRANSLATION",
                tabId,
                revision: tabRevisionRef.current,
                id: selectedGeneratedId,
                entry,
              }) as Promise<Reply<{ records: GeneratedTranscriptRecord[] }>>
            )
              .then((res) => {
                if (res.ok) setGeneratedRecords(res.records);
              })
              .catch(() => undefined);
          }
        }
        if (result.failedIds.length > 0) {
          toast.error(
            message("translationPartial", String(result.failedIds.length)),
          );
        }
      } catch {
        if (
          translationJob.current === controller &&
          !controller.signal.aborted
        ) {
          toast.error(message("translationFailed"));
        }
      } finally {
        if (translationJob.current === controller) {
          translationJob.current = null;
          setTranslating(false);
          setTranslationProgress("");
        }
      }
    },
    [
      cachedTranslations,
      detectedSourceLanguage,
      editorText,
      generatedRecords,
      hasCueTimingErrors,
      selected,
      selectedGeneratedId,
      sourceLanguage,
      sourceTrack,
      tabId,
      targetLanguage,
    ],
  );

  // Listen for floating panel translate triggers forwarded from background while popup is open
  useEffect(() => {
    if (tabId === null) return;
    const onRuntimeMessage = (
      msg: unknown,
      sender: chrome.runtime.MessageSender,
      sendResponse: (response: unknown) => void,
    ) => {
      if (sender.id !== chrome.runtime.id || typeof msg !== "object" || !msg) {
        return;
      }
      const typed = msg as { type?: string; tabId?: number };
      if (typed.type === "EXECUTE_PANEL_TRANSLATE" && typed.tabId === tabId) {
        if (sourceTrack && editorText.trim()) {
          void startTranslation();
          sendResponse({ ok: true });
          return true;
        }
        sendResponse({ ok: false });
      }
    };
    chrome.runtime.onMessage.addListener(onRuntimeMessage);
    return () => {
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    };
  }, [editorText, sourceTrack, startTranslation, tabId]);

  // Unified recorded-media subtitle generation (fetch + decode + progressive Whisper STT in one user action)
  const generateSubtitlesFromResource = async (
    resource: AudioResourceSummary,
    options?: { allowModelDownload?: boolean },
  ) => {
    if (tabId === null) return;
    const engine = getDefaultLocalSttEngine();
    const sttLang = sourceLanguage || WHISPER_AUTO_LANGUAGE;
    const cap = await engine.checkAvailability(sttLang);
    setSttCapability(cap);

    if (
      (cap.state === "downloadable" || cap.state === "failure") &&
      !options?.allowModelDownload
    ) {
      setPendingSttModelConsent(resource);
      return;
    }
    if (cap.state === "unsupported" || cap.state === "unavailable") {
      toast.error(message("sttUnavailable"));
      return;
    }

    setPendingSttModelConsent(null);
    generationJob.current?.abort();
    const controller = new AbortController();
    generationJob.current = controller;
    const revision = accessRevision.current;
    setGenerating(true);
    setGenerationStatusText(message("generatingSubtitles"));
    resetTranslation();

    try {
      // 1. Download Whisper model ONLY if explicitly consented.
      if (cap.state !== "ready" && engine.downloadModel) {
        const downloaded = await engine.downloadModel({
          signal: controller.signal,
          onStateChange: (nextCap) => {
            if (generationJob.current !== controller) return;
            setSttCapability(nextCap);
            if (nextCap.state === "downloading") {
              setGenerationStatusText(
                `${message("aiState_downloading")} ${Math.round((nextCap.progress ?? 0) * 100)}%`,
              );
            }
          },
        });
        if (controller.signal.aborted) return;
        setSttCapability(downloaded);
        if (downloaded.state !== "ready") {
          toast.error(
            downloaded.reasonCode === "model_integrity_failed"
              ? message("sttIntegrityFailed")
              : message("sttFailed"),
          );
          return;
        }
      }

      // 2. Authorize & fetch recorded media buffer locally.
      setGenerationStatusText(message("audioStage_fetching"));
      const auth = (await chrome.runtime.sendMessage({
        type: "AUTHORIZE_AUDIO_FETCH",
        tabId,
        id: resource.id,
      })) as Reply<{ resource: AudioEntry }>;
      if (!auth.ok) throw new Error(auth.error ?? "audioUnavailable");
      if (controller.signal.aborted || revision !== accessRevision.current) {
        return;
      }

      const fetched = await fetchAudioResource(
        auth.resource.url,
        controller.signal,
      );
      if (controller.signal.aborted || revision !== accessRevision.current) {
        return;
      }

      // 3. Offline audio decode + silence-aware segmentation.
      const extracted = await extractAudioFromBuffer(
        fetched.buffer,
        {
          id: auth.resource.id,
          sourceType: "detected-resource",
          name: auth.resource.name,
          format: auth.resource.format,
          kind: auth.resource.kind,
          ...(auth.resource.pageOrigin
            ? { pageOrigin: auth.resource.pageOrigin }
            : {}),
          timelineOffsetMs: auth.resource.timelineOffsetMs,
        },
        {
          signal: controller.signal,
          onStage: (stage) => {
            if (generationJob.current === controller) {
              setGenerationStatusText(message(`audioStage_${stage}`));
            }
          },
        },
      );
      if (controller.signal.aborted || revision !== accessRevision.current) {
        releaseExtractedAudio(extracted);
        return;
      }
      releaseExtractedAudio(extractedAudioRef.current);
      extractedAudioRef.current = extracted;

      // 4. Session cache reuse check (avoid redundant transcription).
      const fingerprint = computeAudioFingerprint(extracted);
      const cachedMatch = fingerprint
        ? findMatchingGeneratedCache(generatedRecords, {
            sourceType: extracted.sourceType,
            pageOrigin: extracted.pageOrigin,
            audioFingerprint: fingerprint,
            durationMs: extracted.durationMs,
            timelineOffsetMs: extracted.timelineOffsetMs,
            modelRevision: WHISPER_BASE_Q8_REVISION,
            requestedLanguage: sttLang,
          })
        : null;

      if (cachedMatch && cachedMatch.status !== "partial") {
        selectGeneratedRecord(cachedMatch);
        return;
      }

      // 5. Progressive transcription with live UI + floating panel cue updates.
      const generatedFilename = `${extracted.name}.vtt`;
      const resumePartial =
        cachedMatch?.status === "partial" &&
        cachedMatch.recognizedTrack.timing === "timed" &&
        Array.isArray(cachedMatch.completedChunkIndices) &&
        cachedMatch.completedChunkIndices.length > 0
          ? cachedMatch
          : null;

      const applySnap = (snap: ProgressiveJobSnapshot) => {
        if (generationJob.current !== controller) return;
        setGenerationStatusText(
          `${message("generatingSubtitles")} ${formatDuration(snap.generatedThroughMs)} / ${formatDuration(snap.totalDurationMs)}`,
        );
        if (!snap.originalTrack) return;
        selectedRef.current = null;
        setSelected(null);
        selectedGeneratedIdRef.current = snap.originalTrack.id;
        setSelectedGeneratedId(snap.originalTrack.id);
        setDraft({
          id: snap.originalTrack.id,
          text: snap.originalTrack.plainText,
          originalText: snap.originalTrack.plainText,
          filename: generatedFilename,
          track: snap.originalTrack,
          originalTrack: snap.originalTrack,
        });
        setCueSession(
          snap.originalTrack.timing === "timed"
            ? createCueEditorSession(snap.originalTrack)
            : null,
        );
        if (snap.outputLanguage) {
          setDetectedSourceLanguage(snap.outputLanguage);
        }
      };

      const result = await runProgressiveSubtitleJob(extracted, {
        mode: "generate-only",
        sourceLanguage: sttLang,
        ...(resumePartial && resumePartial.recognizedTrack.timing === "timed"
          ? {
              initialCues: resumePartial.recognizedTrack.cues,
              skipChunkIndices: new Set(resumePartial.completedChunkIndices),
            }
          : {}),
        signal: controller.signal,
        onSnapshot: applySnap,
      });

      if (generationJob.current !== controller) return;
      if (!result.ok) {
        if (result.status === "language_required") {
          toast.error(message("sttLanguageRequired"));
        } else if (result.status === "empty") {
          toast.error(message("sttNoSpeech"));
        } else if (result.status === "unavailable") {
          toast.error(message("sttUnavailable"));
        } else if (result.status !== "cancelled") {
          toast.error(message("sttFailed"));
        }
        return;
      }

      applySnap(result.snapshot);
      setDetectedSourceLanguage(result.outputLanguage);

      const cacheIdentity: GeneratedCacheIdentity | undefined = fingerprint
        ? {
            sourceType: extracted.sourceType,
            ...(extracted.pageOrigin
              ? { pageOrigin: extracted.pageOrigin }
              : {}),
            sourceAudioId: extracted.id,
            audioFingerprint: fingerprint,
            timelineOffsetMs: extracted.timelineOffsetMs,
            durationMs: extracted.durationMs,
            engineId: result.track.generated?.engineId ?? "whisper-base-q8",
            modelRevision: WHISPER_BASE_Q8_REVISION,
            requestedLanguage: result.requestedLanguage,
            outputLanguage: result.outputLanguage,
          }
        : undefined;
      const savedRes = (await chrome.runtime
        .sendMessage({
          type: "SAVE_GENERATED_TRANSCRIPT",
          tabId,
          revision: tabRevisionRef.current,
          track: result.track,
          filename: generatedFilename,
          ...(cacheIdentity ? { cacheIdentity } : {}),
          status: result.isPartial ? "partial" : "complete",
          coveredThroughMs: result.snapshot.generatedThroughMs,
          completedChunkIndices: result.completedChunkIndices,
          failedChunkIndices: result.failedSttChunkIndices,
        })
        .catch(() => ({ ok: false }))) as Reply<{
        records: GeneratedTranscriptRecord[];
      }>;
      if (savedRes.ok) setGeneratedRecords(savedRes.records);
      if (!result.cancelled) {
        toast.success(message("sttGenerated"));
      }
    } catch (error) {
      if (
        generationJob.current === controller &&
        !(error instanceof Error && error.message === "audioCancelled")
      ) {
        toast.error(localizedError(error));
      }
    } finally {
      releaseExtractedAudio(extractedAudioRef.current);
      extractedAudioRef.current = null;
      if (generationJob.current === controller) {
        generationJob.current = null;
        setGenerating(false);
        setGenerationStatusText("");
      }
    }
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

  const exportView = (format: SubtitleExportFormat) => {
    if (!sourceTrack || hasCueTimingErrors) return;
    if (
      view === "translated" &&
      (!translatedTrack || translation?.failedIds.length)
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
      await seekVideoPlayer(tabId, state.origin, playerId, startMs);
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
        (translatedTrack && (translation?.failedIds.length ?? 0) === 0)),
  );
  const hasActiveSubtitle = Boolean(draft || loading || generating);
  const effectiveAmbiguousResource =
    mediaAvailability.kind === "ambiguous"
      ? (mediaAvailability.candidates.find((c) => c.id === selectedMediaId) ??
        mediaAvailability.candidates[0] ??
        null)
      : null;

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
      ) : items.length > 0 ? (
        <SubtitleList
          items={items}
          selectedId={selected}
          busyId={busyId}
          onSelect={(entry) => void selectEntry(entry)}
          onDownload={(entry, mode) => void downloadEntry(entry, mode)}
        />
      ) : (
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
                      onClick={() => selectGeneratedRecord(record)}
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

          {generating ? (
            <div className="contextual-row" role="status">
              <div className="flex min-w-0 items-center gap-2 text-xs text-muted">
                <Spinner />
                <span className="truncate">
                  {generationStatusText || message("generatingSubtitles")}
                </span>
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => generationJob.current?.abort()}
              >
                {message("cancelAi")}
              </Button>
            </div>
          ) : pendingSttModelConsent ? (
            <div className="consent-banner" role="status">
              <p className="m-0 text-xs">
                {message(
                  "sttConsentPrompt",
                  sttCapability?.modelSizeBytes
                    ? `${Math.round(sttCapability.modelSizeBytes / (1024 * 1024))} MB`
                    : "76 MB",
                )}
              </p>
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  className="h-7 gap-1 px-2.5 text-xs"
                  onClick={() =>
                    void generateSubtitlesFromResource(pendingSttModelConsent, {
                      allowModelDownload: true,
                    })
                  }
                >
                  <Download size={12} aria-hidden="true" />
                  {message("downloadAndGenerate")}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  onClick={() => setPendingSttModelConsent(null)}
                >
                  {message("cancelAi")}
                </Button>
              </div>
            </div>
          ) : mediaAvailability.kind === "accessible" ? (
            <div className="contextual-row">
              <p className="m-0 text-xs text-muted">
                {message("mediaReadyToGenerate")}
              </p>
              <Button
                size="sm"
                className="h-7 shrink-0 gap-1.5 px-2.5 text-xs"
                onClick={() =>
                  void generateSubtitlesFromResource(mediaAvailability.resource)
                }
              >
                <Sparkles size={12} aria-hidden="true" />
                {message("generateSubtitles")}
              </Button>
            </div>
          ) : mediaAvailability.kind === "ambiguous" ? (
            <div className="contextual-stack">
              <p className="m-0 text-xs text-muted">
                {message("mediaSelectSource")}
              </p>
              <div className="flex items-center gap-1.5">
                <select
                  className="media-select"
                  aria-label={message("mediaSelectSource")}
                  value={effectiveAmbiguousResource?.id ?? ""}
                  onChange={(event) => setSelectedMediaId(event.target.value)}
                >
                  {mediaAvailability.candidates.map((cand) => (
                    <option key={cand.id} value={cand.id}>
                      {cand.name}
                    </option>
                  ))}
                </select>
                <Button
                  size="sm"
                  className="h-7 shrink-0 gap-1 px-2.5 text-xs"
                  disabled={!effectiveAmbiguousResource}
                  onClick={() => {
                    if (effectiveAmbiguousResource) {
                      void generateSubtitlesFromResource(
                        effectiveAmbiguousResource,
                      );
                    }
                  }}
                >
                  <Sparkles size={12} aria-hidden="true" />
                  {message("generateSubtitles")}
                </Button>
              </div>
            </div>
          ) : mediaAvailability.kind === "unsupported_segmented" ? (
            <section className="empty-state">
              <p>{message("emptyTitle")}</p>
              <p>{message("mediaUnsupportedSegmented")}</p>
            </section>
          ) : mediaAvailability.kind === "unsupported_drm" ? (
            <section className="empty-state">
              <p>{message("emptyTitle")}</p>
              <p>{message("mediaUnsupportedDrm")}</p>
            </section>
          ) : mediaAvailability.kind === "unsupported_live" ? (
            <section className="empty-state">
              <p>{message("emptyTitle")}</p>
              <p>{message("mediaUnsupportedLive")}</p>
            </section>
          ) : mediaAvailability.kind === "unsupported_oversized" ? (
            <section className="empty-state">
              <p>{message("emptyTitle")}</p>
              <p>{message("mediaUnsupportedOversized")}</p>
            </section>
          ) : generatedRecords.length === 0 ? (
            <section className="empty-state">
              <p>{message("emptyTitle")}</p>
              <p>{message("emptyBody")}</p>
            </section>
          ) : null}
        </section>
      )}

      {/* 3 & 4. Subtitle toolbar + content (ONLY when a subtitle source is active) */}
      {hasActiveSubtitle && (
        <>
          <Separator />
          <SubtitleToolbar
            view={view}
            onChangeView={setView}
            hasTranslation={Boolean(translatedTrack)}
            sourceLanguage={sourceLanguage}
            detectedSourceLanguage={detectedSourceLanguage}
            targetLanguage={targetLanguage}
            onChangeSourceLanguage={handleChangeSourceLanguage}
            onChangeTargetLanguage={handleChangeTargetLanguage}
            translating={translating}
            canTranslate={Boolean(
              sourceTrack &&
                editorText.trim() &&
                !loading &&
                !generating &&
                !hasCueTimingErrors,
            )}
            onTranslate={() => void startTranslation()}
            onCancelTranslate={() => {
              translationJob.current?.abort();
              setTranslating(false);
              setTranslationProgress("");
            }}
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
            onSelectPlayer={setPlayerId}
          />

          {pendingTranslationConsent && (
            <div className="consent-banner" role="status">
              <p className="m-0 text-xs">
                {message(
                  pendingTranslationConsent.plan.kind === "pivot-en"
                    ? "translationConsentPivotPrompt"
                    : "translationConsentPrompt",
                )}
              </p>
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  className="h-7 px-2.5 text-xs"
                  onClick={() =>
                    void startTranslation({
                      allowDownload: true,
                      plan: pendingTranslationConsent.plan,
                    })
                  }
                >
                  {message("translationDownloadAndRun")}
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  aria-label={message("cancelAi")}
                  onClick={() => setPendingTranslationConsent(null)}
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
              readOnly={generating}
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
              readOnly={view !== "original" || generating}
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
      )}

      {/* 5. Footer */}
      {(items.length > 0 || hasActiveSubtitle) && (
        <footer className="popup-footer">
          <span>
            {items.length > 0
              ? message(
                  "subtitleCount",
                  new Intl.NumberFormat().format(items.length),
                )
              : ""}
          </span>
          <span>
            {hasActiveSubtitle && !loading
              ? message(
                  "characterCount",
                  new Intl.NumberFormat().format(countCodePoints(displayText)),
                )
              : ""}
          </span>
        </footer>
      )}

      <Toaster position="bottom-center" closeButton={false} duration={2400} />
    </main>
  );
}
