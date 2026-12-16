import { Copy, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Toaster, toast } from "sonner";
import { AudioPanel } from "../../components/audio-panel";
import { CueEditor } from "../../components/cue-editor";
import { GeneratedList } from "../../components/generated-list";
import { SubtitleList } from "../../components/subtitle-list";
import { SubtitlePreview } from "../../components/subtitle-preview";
import { Button } from "../../components/ui/button";
import { Separator } from "../../components/ui/separator";
import { Switch } from "../../components/ui/switch";
import { CAPTURE_ACCESS } from "../../lib/activation";
import { normalizeLanguageTag } from "../../lib/ai/capability";
import {
  areSameTranslationLanguage,
  DEFAULT_TARGET_LANGUAGE,
  formatTranslationLanguageLabel,
  getSessionTargetLanguage,
  normalizeTranslationLanguageTag,
  saveSessionTargetLanguage,
  TRANSLATION_CATALOG_LANGUAGES,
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
import type { CapabilityStatus } from "../../lib/ai/types";
import {
  extractAudioFromBuffer,
  extractAudioFromFile,
  releaseExtractedAudio,
} from "../../lib/audio/extractor";
import { fetchAudioResource } from "../../lib/audio/fetcher";
import {
  editedTextExport,
  getSessionMemo,
  MAX_DRAFT_LENGTH,
  MAX_MEMO_LENGTH,
  type SubtitleDraft,
  saveSessionMemo,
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
import {
  formatWhisperLanguageLabel,
  WHISPER_AUTO_LANGUAGE,
} from "../../lib/stt/languages";
import {
  type ProgressiveJobMode,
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
import {
  buildOverlayCues,
  isGeneratedSubtitleTrack,
  overlayTrackLabel,
  startVideoOverlay,
  stopVideoOverlay,
} from "../../lib/video/overlay";
import {
  findVideoPlayers,
  seekVideoPlayer,
  type VideoPlayer,
} from "../../lib/video/players";
import type {
  AudioEntry,
  AudioExtractionStage,
  AudioResourceSummary,
  ExtractedAudioSource,
} from "../../types/audio";
import type {
  BatchTranscriptionProgress,
  LocalSttCapability,
  LocalSttLanguageDetectionResult,
} from "../../types/stt";
import type {
  SubtitleEntry,
  SubtitleExportFormat,
  SubtitlePreviewContent,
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

export default function App() {
  const [tabId, setTabId] = useState<number | null>(null);
  const [items, setItems] = useState<SubtitleEntry[]>([]);
  const [audioItems, setAudioItems] = useState<AudioResourceSummary[]>([]);
  const [generatedRecords, setGeneratedRecords] = useState<
    GeneratedTranscriptRecord[]
  >([]);
  const [selectedGeneratedId, setSelectedGeneratedId] = useState<string | null>(
    null,
  );
  const [extractedAudio, setExtractedAudio] =
    useState<ExtractedAudioSource | null>(null);
  const [extractingAudioId, setExtractingAudioId] = useState<string | null>(
    null,
  );
  const [audioStage, setAudioStage] = useState<AudioExtractionStage | null>(
    null,
  );
  const [sttLanguage, setSttLanguage] = useState<string>(WHISPER_AUTO_LANGUAGE);
  const [sttDetectedLanguage, setSttDetectedLanguage] =
    useState<LocalSttLanguageDetectionResult | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const [downloadingModel, setDownloadingModel] = useState(false);
  const [sttCapability, setSttCapability] = useState<LocalSttCapability | null>(
    null,
  );
  const [sttProgress, setSttProgress] =
    useState<BatchTranscriptionProgress | null>(null);
  const [progressiveSnapshot, setProgressiveSnapshot] =
    useState<ProgressiveJobSnapshot | null>(null);
  const [sttError, setSttError] = useState<string | null>(null);
  const isWorkspaceTab = useMemo(() => {
    const param = new URLSearchParams(window.location.search).get("tabId");
    return param !== null && /^\d+$/.test(param);
  }, []);
  const audioJob = useRef<AbortController | null>(null);
  const audioJobSourceRef = useRef<"detected-resource" | "local-file" | null>(
    null,
  );
  const sttJob = useRef<AbortController | null>(null);
  const extractedAudioRef = useRef<ExtractedAudioSource | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<SubtitleDraft | null>(null);
  const [cueSession, setCueSession] = useState<CueEditorSession | null>(null);
  const [editorMode, setEditorMode] = useState<"text" | "cues">("text");
  const [memo, setMemo] = useState("");
  const [memoReady, setMemoReady] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [state, setState] = useState<DetectionState | null>(null);
  const [permissionPending, setPermissionPending] = useState(false);
  const [sourceLanguage, setSourceLanguage] = useState("");
  const [languageStatus, setLanguageStatus] = useState<CapabilityStatus | null>(
    null,
  );
  const [detectingLanguage, setDetectingLanguage] = useState(false);
  const [players, setPlayers] = useState<VideoPlayer[]>([]);
  const [playerId, setPlayerId] = useState("");
  const [overlayActive, setOverlayActive] = useState(false);
  const [overlayPending, setOverlayPending] = useState(false);
  const [playerPending, setPlayerPending] = useState(false);
  const [playerSearched, setPlayerSearched] = useState(false);
  const [targetLanguage, setTargetLanguage] = useState<string>(
    DEFAULT_TARGET_LANGUAGE,
  );
  const [translationRoutePlan, setTranslationRoutePlan] =
    useState<TranslationRoutePlan | null>(null);
  const [view, setView] = useState<"original" | "translated" | "bilingual">(
    "original",
  );
  const [translation, setTranslation] = useState<TranslationJobResult | null>(
    null,
  );
  const [translating, setTranslating] = useState(false);
  const [translationStatus, setTranslationStatus] =
    useState<CapabilityStatus | null>(null);
  const [progress, setProgress] = useState("");
  const [translationReusedFromCache, setTranslationReusedFromCache] =
    useState(false);
  const translationJob = useRef<AbortController | null>(null);
  const resetTranslation = useCallback(() => {
    translationJob.current?.abort();
    translationJob.current = null;
    setTranslation(null);
    setTranslating(false);
    setTranslationStatus(null);
    setTranslationReusedFromCache(false);
    setProgress("");
    setView("original");
  }, []);
  const languageJob = useRef<AbortController | null>(null);
  const selectionRequestId = useRef(0);
  const accessRevision = useRef(0);
  const tabRevisionRef = useRef(0);
  const selectedRef = useRef<string | null>(null);
  const selectedGeneratedIdRef = useRef<string | null>(null);
  const selectedGeneratedSourceRef = useRef<
    "detected-resource" | "local-file" | null
  >(null);
  const refreshRequestId = useRef(0);

  const clearSelection = useCallback(() => {
    selectionRequestId.current += 1;
    selectedRef.current = null;
    selectedGeneratedIdRef.current = null;
    selectedGeneratedSourceRef.current = null;
    setSelected(null);
    setSelectedGeneratedId(null);
    setDraft(null);
    setCueSession(null);
    setEditorMode("text");
    resetTranslation();
    languageJob.current?.abort();
    setSourceLanguage("");
    setLanguageStatus(null);
    setDetectingLanguage(false);
    setLoading(false);
  }, [resetTranslation]);

  const clearExtractedAudio = useCallback((onlyDetected = false) => {
    // Cancel in-flight jobs independently of any previously completed result.
    if (!onlyDetected || audioJobSourceRef.current === "detected-resource") {
      audioJob.current?.abort();
      audioJob.current = null;
      audioJobSourceRef.current = null;
      setExtractingAudioId(null);
      setAudioStage(null);
    }
    const current = extractedAudioRef.current;
    if (onlyDetected && current?.sourceType === "local-file") return;
    if (!onlyDetected || current?.sourceType === "detected-resource") {
      sttJob.current?.abort();
      sttJob.current = null;
      setTranscribing(false);
      setDownloadingModel(false);
      setSttCapability(null);
      setSttProgress(null);
      setProgressiveSnapshot(null);
      setSttDetectedLanguage(null);
      setSttError(null);
    }
    if (current) {
      releaseExtractedAudio(current);
      extractedAudioRef.current = null;
      setExtractedAudio(null);
    }
  }, []);

  const clearWebCapturePreview = useCallback(() => {
    accessRevision.current += 1;
    if (
      selectedRef.current !== null ||
      selectedGeneratedSourceRef.current === "detected-resource"
    ) {
      clearSelection();
    }
    clearExtractedAudio(true);
    setItems([]);
    setAudioItems([]);
    setPlayers([]);
    setPlayerId("");
    setPlayerSearched(false);
    setOverlayActive(false);
    setBusyId(null);
  }, [clearExtractedAudio, clearSelection]);

  const clearPreview = useCallback(() => {
    accessRevision.current += 1;
    clearSelection();
    clearExtractedAudio(true);
    setItems([]);
    setAudioItems([]);
    setGeneratedRecords([]);
    setPlayers([]);
    setPlayerId("");
    setPlayerSearched(false);
    setOverlayActive(false);
    setBusyId(null);
  }, [clearExtractedAudio, clearSelection]);

  useEffect(() => {
    let mounted = true;
    void getSessionMemo()
      .then((text) => {
        if (mounted) setMemo(text);
      })
      .catch(() => {
        if (mounted) toast.error(message("memoLoadFailed"));
      })
      .finally(() => {
        if (mounted) setMemoReady(true);
      });
    void getSessionTargetLanguage()
      .then((savedTarget) => {
        if (mounted) setTargetLanguage(savedTarget);
      })
      .catch(() => undefined);
    return () => {
      mounted = false;
    };
  }, []);

  const changeText = (text: string) => {
    if (loading || transcribing) return;
    resetTranslation();
    languageJob.current?.abort();
    setDetectingLanguage(false);
    setLanguageStatus(null);
    setSourceLanguage("");
    if (draft) {
      const nextText = text.slice(0, MAX_DRAFT_LENGTH);
      // Restore the original timed track if the user undoes back to exact original text.
      if (
        draft.originalTrack &&
        draft.originalText !== undefined &&
        nextText === draft.originalText
      ) {
        setDraft({
          ...draft,
          text: nextText,
          track: draft.originalTrack,
        });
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
      // Editing plain text directly drops cue-level timing rather than inventing timestamps.
      setCueSession(null);
      const { track: _dropped, ...rest } = draft;
      setDraft({
        ...rest,
        text: nextText,
      });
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
            ? {
                generated: {
                  ...baseMeta,
                  timingProvenance: "unavailable",
                },
              }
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
      return;
    }
    if (!memoReady) return;
    const next = text.slice(0, MAX_MEMO_LENGTH);
    setMemo(next);
    // Send immediately so closing the popup cannot cancel a debounce timer.
    void saveSessionMemo(next).catch(() => {
      toast.error(message("memoSaveFailed"));
    });
  };

  const applyCueSession = (nextSession: CueEditorSession) => {
    if (!draft) return;
    resetTranslation();
    setCueSession(nextSession);
    const built = buildEditedTimedTrack(nextSession);
    if (built.ok) {
      setDraft({
        ...draft,
        text: built.track.plainText,
        track: built.track,
      });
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
      setDraft({
        ...draft,
        text: nextText,
      });
    }
  };

  const changeCueField = (
    cueId: string,
    field: "startText" | "endText" | "text",
    value: string,
  ) => {
    if (!cueSession || loading || transcribing) return;
    applyCueSession(updateCueField(cueSession, cueId, field, value));
  };

  const handleRevertCue = (cueId: string) => {
    if (!cueSession || loading || transcribing) return;
    applyCueSession(revertCue(cueSession, cueId));
  };

  const handleRevertAll = () => {
    if (!draft || loading || transcribing) return;
    resetTranslation();
    languageJob.current?.abort();
    setDetectingLanguage(false);
    setLanguageStatus(null);
    const originalTrack = draft.originalTrack;
    const restoredText = draft.originalText ?? draft.text;
    const { track: _previous, ...rest } = draft;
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
    setSourceLanguage(
      originalTrack?.language
        ? (normalizeTranslationLanguageTag(originalTrack.language) ?? "")
        : "",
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
  };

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
      const nextGenerated = response.generatedTranscripts ?? [];
      if (!response.enabled || !response.allowed || !response.granted) {
        clearWebCapturePreview();
      } else if (
        selectedRef.current &&
        !response.subtitles.some((item) => item.id === selectedRef.current)
      ) {
        clearSelection();
      }
      if (
        selectedGeneratedIdRef.current &&
        !nextGenerated.some(
          (record) => record.id === selectedGeneratedIdRef.current,
        )
      ) {
        clearSelection();
      }
      tabRevisionRef.current = response.tabRevision ?? 0;
      setState(response);
      setItems(response.subtitles);
      setAudioItems(response.audioResources ?? []);
      setGeneratedRecords(nextGenerated);
    },
    [clearSelection, clearWebCapturePreview],
  );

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

  useEffect(() => {
    if (!extractedAudio) return;
    let mounted = true;
    void getDefaultLocalSttEngine()
      .checkAvailability(sttLanguage)
      .then((capability) => {
        if (mounted) setSttCapability(capability);
      })
      .catch(() => undefined);
    return () => {
      mounted = false;
    };
  }, [extractedAudio, sttLanguage]);

  const targetLanguageRef = useRef(targetLanguage);
  useEffect(() => {
    targetLanguageRef.current = targetLanguage;
  }, [targetLanguage]);

  useEffect(() => {
    setTranslationRoutePlan(null);
    if (!sourceLanguage || !targetLanguage) {
      return;
    }
    let mounted = true;
    void resolveTranslationRoute({ sourceLanguage, targetLanguage })
      .then((plan) => {
        if (mounted) setTranslationRoutePlan(plan);
      })
      .catch(() => {
        if (mounted) setTranslationRoutePlan(null);
      });
    return () => {
      mounted = false;
    };
  }, [sourceLanguage, targetLanguage]);

  useEffect(() => {
    if (tabId === null) return;
    const update = () => void refresh(tabId).catch(() => undefined);
    update();
    const onChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) => {
      if (
        area === "session" &&
        (changes[`tab:${tabId}`] ||
          changes[`audioTab:${tabId}`] ||
          changes[`generatedTab:${tabId}`] ||
          changes.detectionSettings)
      ) {
        if (changes.detectionSettings) clearPreview();
        update();
      }
    };
    const onNavigation = (
      id: number,
      change: { status?: string; url?: string },
    ) => {
      if (id !== tabId || (change.status !== "loading" && !change.url)) return;
      clearPreview();
      update();
    };
    const onAdded = update;
    const onRemoved = () => {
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
  }, [clearPreview, refresh, tabId]);

  const toggleDetection = async (enabled: boolean) => {
    if (tabId === null || !state) return;
    setPermissionPending(true);
    if (!enabled) clearPreview();
    const id = crypto.randomUUID();
    try {
      if (enabled) {
        if (!state.origin) throw new Error("permissionUnavailable");
        // Send the intent before opening the native prompt. Do not await
        // before permissions.request: it needs the original click gesture.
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

  const fetchEntry = async (
    entry: SubtitleEntry,
  ): Promise<SubtitlePreviewContent> => {
    // Background checks both previously granted origins; no extra prompt here.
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
    selectedGeneratedSourceRef.current = null;
    setSelected(entry.id);
    setSelectedGeneratedId(null);
    resetTranslation();
    languageJob.current?.abort();
    setDetectingLanguage(false);
    setLanguageStatus(null);
    setSourceLanguage("");
    setDraft(null);
    setCueSession(null);
    setEditorMode("text");
    setLoading(true);
    try {
      const fetched = await fetchEntry(entry);
      if (requestId === selectionRequestId.current) {
        const parsed = fetched.extractedText;
        if (parsed === null) {
          clearSelection();
          toast.error(message("parseUnavailable"));
        } else {
          setDraft({
            id: entry.id,
            text: parsed,
            originalText: parsed,
            filename: fetched.filename,
            ...(fetched.track
              ? { track: fetched.track, originalTrack: fetched.track }
              : {}),
          });
          if (fetched.track?.timing === "timed") {
            setCueSession(createCueEditorSession(fetched.track));
          } else {
            setCueSession(null);
          }
          setSourceLanguage(
            fetched.track?.language
              ? (normalizeTranslationLanguageTag(fetched.track.language) ?? "")
              : "",
          );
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
      // Export the exact local editor snapshot without a second HTTP fetch.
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

  const editorText = draft?.text ?? memo;
  const cueValidation = useMemo(
    () => (cueSession ? validateCueEditorSession(cueSession) : null),
    [cueSession],
  );
  const hasCueTimingErrors = Boolean(cueValidation?.hasErrors);
  const droppedTimedEdits = Boolean(
    draft?.originalTrack?.timing === "timed" && !cueSession,
  );
  const isEdited = draft
    ? cueSession
      ? hasCueEdits(cueSession)
      : droppedTimedEdits ||
        (draft.originalText !== undefined && draft.text !== draft.originalText)
    : false;
  const generatedMeta =
    draft?.track?.generated ?? draft?.originalTrack?.generated;
  const isGenerated =
    isGeneratedSubtitleTrack(draft?.track) ||
    isGeneratedSubtitleTrack(draft?.originalTrack);
  const sourceTrack =
    draft?.track && draft.track.plainText === editorText && !hasCueTimingErrors
      ? draft.track
      : createUntimedSubtitleTrack({
          id: draft?.id ?? "manual-track",
          text: editorText,
          origin: isGenerated ? "generated" : "manual",
          language: sourceLanguage,
          ...(generatedMeta
            ? {
                generated: {
                  ...generatedMeta,
                  timingProvenance: "unavailable",
                },
              }
            : {}),
        });
  const translatedTrack = translation?.track;
  const bilingualText = translatedTrack
    ? sourceTrack.timing === "timed" && translatedTrack.timing === "timed"
      ? serializeSubtitleTrack(sourceTrack, "txt", {
          secondaryTrack: translatedTrack,
        })
      : {
          ok: true as const,
          content: `${sourceTrack.plainText}\n\n${translatedTrack.plainText}`,
        }
    : null;
  const displayText =
    view === "translated" && translatedTrack
      ? translatedTrack.plainText
      : view === "bilingual" && bilingualText?.ok
        ? bilingualText.content
        : editorText;
  const provenanceKey =
    view === "translated" && translatedTrack
      ? isGenerated
        ? "provenanceGeneratedTranslated"
        : "provenanceTranslated"
      : view === "bilingual" && translatedTrack
        ? isGenerated
          ? "provenanceGeneratedBilingual"
          : "provenanceBilingual"
        : !draft
          ? "provenanceManual"
          : isGenerated
            ? isEdited
              ? "provenanceGeneratedEdited"
              : "provenanceGenerated"
            : isEdited
              ? "provenanceEdited"
              : "provenanceOriginal";
  useEffect(
    () => () => {
      languageJob.current?.abort();
      translationJob.current?.abort();
      audioJob.current?.abort();
      sttJob.current?.abort();
      releaseExtractedAudio(extractedAudioRef.current);
      extractedAudioRef.current = null;
    },
    [],
  );
  const saveCachedTranslation = useCallback(
    (
      recordId: string,
      activeSource: typeof sourceTrack,
      result: TranslationJobResult,
      coveredThroughMs?: number,
    ) => {
      if (tabId === null) return;
      const revision = computeTrackContentRevision(activeSource);
      const lastEndMs =
        coveredThroughMs ??
        (result.track.timing === "timed"
          ? result.track.cues.reduce(
              (max, c) => Math.max(max, c.endMs ?? c.startMs),
              0,
            )
          : 0);
      void (
        chrome.runtime.sendMessage({
          type: "SAVE_GENERATED_TRANSLATION",
          tabId,
          revision: tabRevisionRef.current,
          id: recordId,
          entry: {
            sourceTrackRevision: revision,
            sourceLanguage:
              result.track.sourceLanguage ??
              activeSource.language ??
              sourceLanguage,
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
          },
        }) as Promise<Reply<{ records: GeneratedTranscriptRecord[] }>>
      )
        .then((res) => {
          if (res.ok) setGeneratedRecords(res.records);
        })
        .catch(() => undefined);
    },
    [sourceLanguage, tabId, targetLanguage],
  );

  const startTranslation = async (options?: {
    forceFresh?: boolean;
    overrideSource?: typeof sourceTrack;
    overrideSourceLang?: string;
    overrideTargetLang?: string;
    overrideRecordId?: string | null;
  }) => {
    const activeSource = options?.overrideSource ?? sourceTrack;
    const activeSrcLang = options?.overrideSourceLang ?? sourceLanguage;
    const activeTargetLang = options?.overrideTargetLang ?? targetLanguage;
    const activeRecordId =
      options?.overrideRecordId !== undefined
        ? options.overrideRecordId
        : selectedGeneratedId;

    if (!options?.forceFresh && activeRecordId) {
      const record = generatedRecords.find((r) => r.id === activeRecordId);
      if (record) {
        const cached = findMatchingCachedTranslation(
          record,
          activeSource,
          activeTargetLang,
          activeSrcLang,
        );
        if (cached && cached.status === "complete") {
          setTranslation({
            track: cached.translatedTrack,
            failedIds: cached.failedIds,
            cancelled: false,
            routeKind: cached.routeKind,
            ...(cached.intermediateEnglishTrack
              ? { intermediateEnglishTrack: cached.intermediateEnglishTrack }
              : {}),
          });
          setTranslationReusedFromCache(true);
          setView("translated");
          return;
        }
      }
    }

    resetTranslation();
    const controller = new AbortController();
    translationJob.current = controller;
    setTranslating(true);
    try {
      const normSrc = normalizeLanguageTag(activeSrcLang);
      const normTgt = normalizeLanguageTag(activeTargetLang);
      const validCachedRoute =
        !options?.overrideSourceLang &&
        !options?.overrideTargetLang &&
        translationRoutePlan &&
        normSrc &&
        normTgt &&
        translationRoutePlan.sourceLanguage === normSrc &&
        translationRoutePlan.targetLanguage === normTgt
          ? translationRoutePlan
          : undefined;
      const result = await translateSubtitleTrack(
        activeSource,
        { sourceLanguage: activeSrcLang, targetLanguage: activeTargetLang },
        {
          signal: controller.signal,
          ...(validCachedRoute ? { routePlan: validCachedRoute } : {}),
          onRouteResolved: (plan) => {
            if (translationJob.current === controller) {
              setTranslationRoutePlan(plan);
            }
          },
          onStateChange: (status) => {
            if (translationJob.current === controller)
              setTranslationStatus(status);
          },
          onProgress: (done, total) => {
            if (translationJob.current === controller)
              setProgress(`${done}/${total}`);
          },
        },
      );
      if (translationJob.current === controller && !controller.signal.aborted) {
        setTranslation(result);
        setTranslationReusedFromCache(false);
        setView("translated");
        if (activeRecordId) {
          saveCachedTranslation(activeRecordId, activeSource, result);
        }
        // Refresh route status now that any downloaded leg is cached locally.
        void resolveTranslationRoute({
          sourceLanguage: activeSrcLang,
          targetLanguage: activeTargetLang,
        })
          .then((plan) => setTranslationRoutePlan(plan))
          .catch(() => undefined);
      }
    } catch {
      if (translationJob.current === controller && !controller.signal.aborted)
        toast.error(message("translationFailed"));
    } finally {
      if (translationJob.current === controller) setTranslating(false);
    }
  };
  const detectLanguage = async () => {
    languageJob.current?.abort();
    const controller = new AbortController();
    languageJob.current = controller;
    setDetectingLanguage(true);
    setLanguageStatus(null);
    try {
      const language = await detectSubtitleLanguage(editorText, {
        signal: controller.signal,
        onStateChange: (status) => {
          if (!controller.signal.aborted) setLanguageStatus(status);
        },
      });
      if (!controller.signal.aborted) {
        if (language) {
          resetTranslation();
          setSourceLanguage(language);
        } else toast.error(message("languageUndetermined"));
      }
    } catch {
      if (!controller.signal.aborted)
        toast.error(message("languageUnavailable"));
    } finally {
      if (languageJob.current === controller && !controller.signal.aborted)
        setDetectingLanguage(false);
    }
  };
  const exportView = (format: SubtitleExportFormat) => {
    if (hasCueTimingErrors) return;
    if (translation && view !== "original" && translation.failedIds.length > 0)
      return;
    const track =
      view === "translated" && translatedTrack ? translatedTrack : sourceTrack;
    const secondary = view === "bilingual" ? translatedTrack : undefined;
    const result =
      secondary && track.timing === "untimed" && format === "txt"
        ? serializeSubtitleTrack(
            createUntimedSubtitleTrack({ text: displayText }),
            format,
          )
        : serializeSubtitleTrack(
            track,
            format,
            secondary ? { secondaryTrack: secondary } : undefined,
          );
    if (!result.ok) {
      toast.error(message("timingUnavailable"));
      return;
    }
    const exportTargetLang = translatedTrack?.language ?? targetLanguage;
    const exportSourceLang = translatedTrack?.sourceLanguage ?? sourceLanguage;
    downloadBlob(
      new Blob([result.content], { type: result.mimeType }),
      subtitleExportFilename(
        draft?.filename ?? "subtitle",
        format,
        isGenerated
          ? view === "original"
            ? isEdited
              ? "generated-edited"
              : "generated"
            : view === "translated"
              ? `generated-${exportTargetLang}`
              : `generated-${exportSourceLang}-${exportTargetLang}`
          : view === "original"
            ? isEdited
              ? "edited"
              : "original"
            : view === "translated"
              ? exportTargetLang
              : `${exportSourceLang}-${exportTargetLang}`,
      ),
    );
  };
  const canExportTimed =
    !hasCueTimingErrors &&
    sourceTrack.timing === "timed" &&
    sourceTrack.generated?.timingProvenance !== "unavailable" &&
    sourceTrack.cues.length > 0 &&
    sourceTrack.cues.every((cue) => cue.endMs !== null);
  const exportIsApproximate =
    canExportTimed && sourceTrack.generated?.timingProvenance === "approximate";
  const canExport =
    !loading &&
    !hasCueTimingErrors &&
    !!displayText.trim() &&
    (view === "original" ||
      (!!translation && translation.failedIds.length === 0));
  const copy = async () => {
    if (!displayText) return;
    try {
      await navigator.clipboard.writeText(displayText);
      toast.success(message("copySuccess"));
    } catch {
      toast.error(message("copyFailed"));
    }
  };

  const searchPlayers = async () => {
    if (!state?.origin || tabId === null) return;
    const revision = accessRevision.current;
    setPlayerPending(true);
    try {
      // Permission prompt must originate from this explicit overlay action.
      const granted = await chrome.permissions.request({
        permissions: ["scripting"],
      });
      if (!granted) throw new Error("permissionDenied");
      const found = await findVideoPlayers(tabId, state.origin);
      if (revision !== accessRevision.current) return;
      setPlayers(found);
      setPlayerId(found.find((player) => player.duration !== null)?.id ?? "");
      setPlayerSearched(true);
    } catch (error) {
      toast.error(localizedError(error));
    } finally {
      setPlayerPending(false);
    }
  };
  const active = !!(state?.enabled && state.allowed && state.granted);
  useEffect(() => {
    if (!active || tabId === null) return;
    let mounted = true;
    const refreshOverlay = () =>
      void chrome.tabs
        .sendMessage(tabId, { type: "GET_FRILSUB_OVERLAY" }, { frameId: 0 })
        .then((response) => {
          if (mounted) setOverlayActive(!!response?.playerId);
        })
        .catch(() => {
          if (mounted) setOverlayActive(false);
        });
    refreshOverlay();
    const timer = window.setInterval(refreshOverlay, 1000);
    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, [active, tabId]);
  const overlayTrack =
    view === "translated" && translatedTrack ? translatedTrack : sourceTrack;
  const overlaySecondary = view === "bilingual" ? translatedTrack : undefined;
  const overlayCues = hasCueTimingErrors
    ? null
    : buildOverlayCues(overlayTrack, overlaySecondary);
  const overlayLabel = overlayTrackLabel(overlayTrack, overlaySecondary);
  const overlayIsApproximate =
    overlayTrack.generated?.timingProvenance === "approximate";
  const handleSeekToCue = async (startMs: number) => {
    if (!active || tabId === null || !state?.origin || !playerId) return;
    try {
      await seekVideoPlayer(tabId, state.origin, playerId, startMs);
    } catch (error) {
      toast.error(localizedError(error));
    }
  };
  const overlaySourceIdentity =
    overlayTrack.generated?.sourceAudioId ?? overlayTrack.id;
  const overlaySourceIdentityRef = useRef<string>("");
  const overlayActiveRef = useRef(false);
  const viewRef = useRef(view);
  useEffect(() => {
    overlayActiveRef.current = overlayActive;
  }, [overlayActive]);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  const applyOverlay = async () => {
    if (
      tabId === null ||
      !state?.origin ||
      !playerId ||
      !overlayCues ||
      !canExport
    )
      return;
    setOverlayPending(true);
    try {
      if (
        !(await startVideoOverlay(
          tabId,
          state.origin,
          playerId,
          overlayCues,
          overlayLabel,
          overlaySourceIdentity,
        ))
      )
        throw new Error("subtitleUnavailable");
      overlaySourceIdentityRef.current = overlaySourceIdentity;
      setOverlayActive(true);
      toast.success(message("overlayStarted"));
    } catch (error) {
      toast.error(localizedError(error));
    } finally {
      setOverlayPending(false);
    }
  };
  const stopOverlay = async () => {
    if (tabId === null) return;
    await stopVideoOverlay(tabId);
    overlaySourceIdentityRef.current = "";
    setOverlayActive(false);
  };

  const cancelAudioExtraction = () => {
    audioJob.current?.abort();
    audioJob.current = null;
    audioJobSourceRef.current = null;
    setExtractingAudioId(null);
    setAudioStage(null);
  };

  const cancelTranscription = () => {
    sttJob.current?.abort();
    setDownloadingModel(false);
  };

  const downloadSttModel = async () => {
    const engine = getDefaultLocalSttEngine();
    if (!engine.downloadModel) return;
    sttJob.current?.abort();
    const controller = new AbortController();
    sttJob.current = controller;
    setDownloadingModel(true);
    setSttError(null);
    try {
      const result = await engine.downloadModel({
        signal: controller.signal,
        onStateChange: (capability) => {
          if (sttJob.current === controller) setSttCapability(capability);
        },
      });
      if (sttJob.current === controller && !controller.signal.aborted) {
        setSttCapability(result);
        if (result.state === "failure") {
          setSttError(
            result.reasonCode === "model_integrity_failed"
              ? message("sttIntegrityFailed")
              : message("sttFailed"),
          );
        }
      }
    } finally {
      if (sttJob.current === controller) {
        sttJob.current = null;
        setDownloadingModel(false);
      }
    }
  };

  const deleteSttModel = async () => {
    const engine = getDefaultLocalSttEngine();
    if (!engine.deleteModel) return;
    sttJob.current?.abort();
    sttJob.current = null;
    setTranscribing(false);
    setDownloadingModel(false);
    setSttError(null);
    await engine.deleteModel();
    const next = await engine.checkAvailability(sttLanguage);
    setSttCapability(next);
    toast.success(message("sttModelDeleted"));
  };

  const openWorkspaceTab = () => {
    if (tabId === null) return;
    const url = chrome.runtime.getURL(`popup.html?tabId=${tabId}`);
    void chrome.tabs.create({ url }).catch(() => undefined);
  };

  const handleChangeSttLanguage = (nextLanguage: string) => {
    // Cancel any in-flight STT job for the superseded speech language.
    if (transcribing && sttJob.current) {
      sttJob.current.abort();
      sttJob.current = null;
      setTranscribing(false);
      setSttProgress(null);
    }
    setSttLanguage(nextLanguage);
    setSttError(null);
  };

  const sttLanguageStale = useMemo(() => {
    if (!extractedAudio) return false;
    const meta = draft?.originalTrack?.generated;
    if (!meta || meta.sourceAudioId !== extractedAudio.id) return false;
    const actualOutput = meta.outputLanguage ?? draft?.originalTrack?.language;
    if (sttLanguage === WHISPER_AUTO_LANGUAGE) {
      return meta.languageMode === "manual";
    }
    return Boolean(actualOutput && sttLanguage !== actualOutput);
  }, [draft, extractedAudio, sttLanguage]);

  const extractedAudioFingerprint = useMemo(
    () => (extractedAudio ? computeAudioFingerprint(extractedAudio) : null),
    [extractedAudio],
  );

  const matchedCachedRecord = useMemo(() => {
    if (!extractedAudio || !extractedAudioFingerprint) return null;
    return findMatchingGeneratedCache(generatedRecords, {
      sourceType: extractedAudio.sourceType,
      pageOrigin: extractedAudio.pageOrigin,
      audioFingerprint: extractedAudioFingerprint,
      durationMs: extractedAudio.durationMs,
      timelineOffsetMs: extractedAudio.timelineOffsetMs,
      modelRevision: WHISPER_BASE_Q8_REVISION,
      requestedLanguage: sttLanguage,
    });
  }, [
    extractedAudio,
    extractedAudioFingerprint,
    generatedRecords,
    sttLanguage,
  ]);

  const cachedAudioStatus = useMemo(() => {
    if (!matchedCachedRecord) return null;
    return {
      kind: matchedCachedRecord.status === "partial" ? "partial" : "complete",
      coveredThroughMs:
        matchedCachedRecord.coveredThroughMs ?? extractedAudio?.durationMs ?? 0,
    } as const;
  }, [extractedAudio, matchedCachedRecord]);

  const runProgressiveFromExtractedAudio = async (
    mode: ProgressiveJobMode,
    forceFresh = false,
  ) => {
    const source = extractedAudioRef.current;
    if (!source) return;
    const fingerprint = computeAudioFingerprint(source);

    // Warm session cache reuse: avoid redoing STT for complete cached matches,
    // or resume only remaining chunks for partial matches.
    const cachedMatch =
      !forceFresh && fingerprint
        ? findMatchingGeneratedCache(generatedRecords, {
            sourceType: source.sourceType,
            pageOrigin: source.pageOrigin,
            audioFingerprint: fingerprint,
            durationMs: source.durationMs,
            timelineOffsetMs: source.timelineOffsetMs,
            modelRevision: WHISPER_BASE_Q8_REVISION,
            requestedLanguage: sttLanguage,
          })
        : null;

    if (cachedMatch && cachedMatch.status !== "partial") {
      const activeTrack =
        cachedMatch.editedTrack ?? cachedMatch.recognizedTrack;
      const resolvedSrcLang =
        normalizeTranslationLanguageTag(
          activeTrack.language ??
            cachedMatch.cacheIdentity?.outputLanguage ??
            "",
        ) ?? "";
      selectedRef.current = null;
      setSelected(null);
      selectedGeneratedIdRef.current = cachedMatch.id;
      selectedGeneratedSourceRef.current = source.sourceType;
      setSelectedGeneratedId(cachedMatch.id);
      setDraft({
        id: cachedMatch.id,
        text: activeTrack.plainText,
        originalText: cachedMatch.recognizedTrack.plainText,
        filename: cachedMatch.filename,
        track: activeTrack,
        originalTrack: cachedMatch.recognizedTrack,
      });
      if (
        cachedMatch.recognizedTrack.timing === "timed" &&
        activeTrack.timing === "timed"
      ) {
        let session = createCueEditorSession(cachedMatch.recognizedTrack);
        if (cachedMatch.editedTrack?.timing === "timed") {
          for (const cue of cachedMatch.editedTrack.cues) {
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
        setCueSession(session);
      } else {
        setCueSession(null);
        setEditorMode("text");
      }
      setSourceLanguage(resolvedSrcLang);
      if (mode === "generate-and-translate" && resolvedSrcLang) {
        const cachedTr = findMatchingCachedTranslation(
          cachedMatch,
          activeTrack,
          targetLanguage,
          resolvedSrcLang,
        );
        if (cachedTr && cachedTr.status === "complete") {
          setTranslation({
            track: cachedTr.translatedTrack,
            failedIds: cachedTr.failedIds,
            cancelled: false,
            routeKind: cachedTr.routeKind,
            ...(cachedTr.intermediateEnglishTrack
              ? { intermediateEnglishTrack: cachedTr.intermediateEnglishTrack }
              : {}),
          });
          setTranslationReusedFromCache(true);
          setView("translated");
          toast.success(message("cacheReusedNotice"));
          return;
        }
        // Reuse cached recognized transcript and translate only (0 ms STT).
        await startTranslation({
          overrideSource: activeTrack,
          overrideSourceLang: resolvedSrcLang,
          overrideTargetLang: targetLanguage,
          overrideRecordId: cachedMatch.id,
        });
        return;
      }
      resetTranslation();
      toast.success(message("cacheReusedNotice"));
      return;
    }

    sttJob.current?.abort();
    const controller = new AbortController();
    sttJob.current = controller;
    setTranscribing(true);
    setSttCapability(null);
    setSttProgress(null);
    setProgressiveSnapshot(null);
    setSttDetectedLanguage(null);
    setSttError(null);
    resetTranslation();
    let switchedToTranslatedView = false;
    const jobTargetLanguage = targetLanguage;
    const generatedFilename = `${source.name}.vtt`;
    const activeTabId = tabId;
    const activeOrigin = state?.origin ?? null;
    const activePlayerId = playerId;
    const jobRevision = accessRevision.current;
    const resumePartial =
      cachedMatch?.status === "partial" &&
      cachedMatch.recognizedTrack.timing === "timed" &&
      Array.isArray(cachedMatch.completedChunkIndices) &&
      cachedMatch.completedChunkIndices.length > 0
        ? cachedMatch
        : null;
    const cachedPartialTr = resumePartial
      ? findMatchingCachedTranslation(
          resumePartial,
          resumePartial.recognizedTrack,
          jobTargetLanguage,
          resumePartial.recognizedTrack.language,
        )
      : null;
    const initialTranslations =
      cachedPartialTr?.translatedTrack.timing === "timed"
        ? new Map(
            cachedPartialTr.translatedTrack.cues
              .filter((c) => c.text.trim().length > 0)
              .map((c) => [c.id, c.text]),
          )
        : undefined;

    const applySnapshotToUi = (snap: ProgressiveJobSnapshot) => {
      if (sttJob.current !== controller) return;
      setProgressiveSnapshot(snap);
      setSttProgress({
        completedChunks: snap.completedChunks,
        totalChunks: snap.totalChunks,
        spokenChunks: snap.spokenChunks,
        skippedSilenceChunks: snap.skippedSilenceChunks,
        failedChunks: snap.failedSttChunkIndices.length,
      });
      if (!snap.originalTrack) return;

      selectedRef.current = null;
      setSelected(null);
      selectedGeneratedIdRef.current = snap.originalTrack.id;
      selectedGeneratedSourceRef.current = source.sourceType;
      setSelectedGeneratedId(snap.originalTrack.id);
      setDraft({
        id: snap.originalTrack.id,
        text: snap.originalTrack.plainText,
        originalText: snap.originalTrack.plainText,
        filename: generatedFilename,
        track: snap.originalTrack,
        originalTrack: snap.originalTrack,
      });
      if (snap.originalTrack.timing === "timed") {
        setCueSession(createCueEditorSession(snap.originalTrack));
      } else {
        setCueSession(null);
        setEditorMode("text");
      }
      if (snap.outputLanguage) {
        setSourceLanguage(snap.outputLanguage);
      }

      const targetStillMatches =
        targetLanguageRef.current === jobTargetLanguage;
      if (snap.translatedTrack && snap.routeKind && targetStillMatches) {
        setTranslation({
          track: snap.translatedTrack,
          failedIds: snap.failedTranslationCueIds,
          cancelled: snap.phase === "cancelled",
          routeKind: snap.routeKind,
          ...(snap.intermediateEnglishTrack
            ? { intermediateEnglishTrack: snap.intermediateEnglishTrack }
            : {}),
        });
        if (!switchedToTranslatedView && snap.completedTranslatedCues > 0) {
          switchedToTranslatedView = true;
          setView("translated");
        }
      }

      // Incrementally push finalized timed cues to an already-started,
      // user-authorized overlay matching this exact tab/origin/player/source.
      if (
        overlayActiveRef.current &&
        activeTabId !== null &&
        activeOrigin &&
        activePlayerId &&
        jobRevision === accessRevision.current &&
        overlaySourceIdentityRef.current === source.id
      ) {
        const usableTranslated = targetStillMatches
          ? snap.translatedTrack
          : null;
        const currentView =
          switchedToTranslatedView && targetStillMatches
            ? viewRef.current
            : "original";
        const primary =
          currentView === "translated" && usableTranslated
            ? usableTranslated
            : snap.originalTrack;
        const secondary =
          currentView === "bilingual" && usableTranslated
            ? usableTranslated
            : undefined;
        const nextCues = buildOverlayCues(primary, secondary);
        if (nextCues && nextCues.length > 0) {
          void startVideoOverlay(
            activeTabId,
            activeOrigin,
            activePlayerId,
            nextCues,
            overlayTrackLabel(primary, secondary),
            source.id,
          ).catch(() => undefined);
        }
      }
    };

    try {
      const result = await runProgressiveSubtitleJob(source, {
        mode,
        sourceLanguage: sttLanguage,
        targetLanguage: jobTargetLanguage,
        ...(resumePartial && resumePartial.recognizedTrack.timing === "timed"
          ? {
              initialCues: resumePartial.recognizedTrack.cues,
              skipChunkIndices: new Set(resumePartial.completedChunkIndices),
              ...(initialTranslations ? { initialTranslations } : {}),
            }
          : {}),
        signal: controller.signal,
        onSttStateChange: (capability) => {
          if (sttJob.current === controller) {
            setSttCapability(capability);
            setDownloadingModel(capability.state === "downloading");
          }
        },
        onTranslationStateChange: (status) => {
          if (
            sttJob.current === controller &&
            targetLanguageRef.current === jobTargetLanguage
          ) {
            setTranslationStatus(status);
          }
        },
        onRouteResolved: (plan) => {
          if (
            sttJob.current === controller &&
            targetLanguageRef.current === jobTargetLanguage
          ) {
            setTranslationRoutePlan(plan);
          }
        },
        onLanguageDetected: (detection) => {
          if (sttJob.current === controller) setSttDetectedLanguage(detection);
        },
        onSnapshot: applySnapshotToUi,
      });

      if (sttJob.current !== controller) return;
      if (!result.ok) {
        if (result.capability) setSttCapability(result.capability);
        if (result.languageDetection) {
          setSttDetectedLanguage(result.languageDetection);
        }
        if (result.status === "language_required") {
          setSttError(message("sttLanguageRequired"));
        } else if (result.status === "unavailable") {
          setSttError(
            result.capability?.reasonCode === "engine_decision_pending"
              ? null
              : message("sttUnavailable"),
          );
        } else if (result.status === "empty") {
          setSttError(message("sttNoSpeech"));
        } else if (result.status === "failed") {
          setSttError(message("sttFailed"));
        }
        return;
      }

      if (result.languageDetection) {
        setSttDetectedLanguage(result.languageDetection);
      }
      applySnapshotToUi(result.snapshot);
      languageJob.current?.abort();
      setDetectingLanguage(false);
      setLanguageStatus(null);
      setSourceLanguage(result.outputLanguage);

      if (tabId !== null) {
        const cacheIdentity: GeneratedCacheIdentity | undefined = fingerprint
          ? {
              sourceType: source.sourceType,
              ...(source.pageOrigin ? { pageOrigin: source.pageOrigin } : {}),
              sourceAudioId: source.id,
              audioFingerprint: fingerprint,
              timelineOffsetMs: source.timelineOffsetMs,
              durationMs: source.durationMs,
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

        if (result.translatedTrack && result.routeKind) {
          saveCachedTranslation(
            result.track.id,
            result.track,
            {
              track: result.translatedTrack,
              failedIds: result.failedTranslationCueIds,
              cancelled: result.cancelled,
              routeKind: result.routeKind,
              ...(result.intermediateEnglishTrack
                ? { intermediateEnglishTrack: result.intermediateEnglishTrack }
                : {}),
            },
            result.snapshot.translatedThroughMs,
          );
        }
      }
      if (result.failedSttChunkIndices.length > 0) {
        setSttError(
          message(
            "sttPartialFailure",
            String(result.failedSttChunkIndices.length),
          ),
        );
      }
      if (!result.cancelled) {
        toast.success(
          message(
            result.translatedTrack ? "progressiveCompleted" : "sttGenerated",
          ),
        );
      }
    } catch {
      if (sttJob.current === controller && !controller.signal.aborted) {
        setSttError(message("sttFailed"));
      }
    } finally {
      if (sttJob.current === controller) {
        sttJob.current = null;
        setTranscribing(false);
        setDownloadingModel(false);
      }
    }
  };

  const selectGeneratedRecord = (record: GeneratedTranscriptRecord) => {
    if (selectedGeneratedId === record.id) {
      clearSelection();
      return;
    }
    selectionRequestId.current += 1;
    setLoading(false);
    selectedRef.current = null;
    setSelected(null);
    selectedGeneratedIdRef.current = record.id;
    selectedGeneratedSourceRef.current =
      record.recognizedTrack.generated?.sourceType ?? null;
    setSelectedGeneratedId(record.id);
    resetTranslation();
    languageJob.current?.abort();
    setDetectingLanguage(false);
    setLanguageStatus(null);
    const activeTrack = record.editedTrack ?? record.recognizedTrack;
    setDraft({
      id: record.id,
      text: activeTrack.plainText,
      originalText: record.recognizedTrack.plainText,
      filename: record.filename,
      track: activeTrack,
      originalTrack: record.recognizedTrack,
    });
    if (
      record.recognizedTrack.timing === "timed" &&
      activeTrack.timing === "timed"
    ) {
      let session = createCueEditorSession(record.recognizedTrack);
      if (record.editedTrack?.timing === "timed") {
        for (const cue of record.editedTrack.cues) {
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
      setCueSession(session);
    } else {
      setCueSession(null);
      setEditorMode("text");
    }
    const recordSrcLang = record.recognizedTrack.language
      ? (normalizeTranslationLanguageTag(record.recognizedTrack.language) ?? "")
      : "";
    setSourceLanguage(recordSrcLang);
    const cachedTarget = findMatchingCachedTranslation(
      record,
      activeTrack,
      targetLanguage,
      recordSrcLang,
    );
    if (cachedTarget) {
      setTranslation({
        track: cachedTarget.translatedTrack,
        failedIds: cachedTarget.failedIds,
        cancelled: false,
        routeKind: cachedTarget.routeKind,
        ...(cachedTarget.intermediateEnglishTrack
          ? { intermediateEnglishTrack: cachedTarget.intermediateEnglishTrack }
          : {}),
      });
      setTranslationReusedFromCache(true);
      setView("translated");
    }
  };

  const handleClearGeneratedRecords = () => {
    if (tabId === null) return;
    if (selectedGeneratedId !== null) clearSelection();
    void (
      chrome.runtime.sendMessage({
        type: "CLEAR_GENERATED_TRANSCRIPTS",
        tabId,
        revision: tabRevisionRef.current,
      }) as Promise<Reply<{ records: GeneratedTranscriptRecord[] }>>
    )
      .then((res) => {
        if (res.ok) {
          setGeneratedRecords([]);
          toast.success(message("sessionCacheCleared"));
        }
      })
      .catch(() => undefined);
  };

  const handleRemoveGeneratedRecord = (id: string) => {
    if (tabId === null) return;
    if (selectedGeneratedId === id) clearSelection();
    void (
      chrome.runtime.sendMessage({
        type: "REMOVE_GENERATED_TRANSCRIPT",
        tabId,
        revision: tabRevisionRef.current,
        id,
      }) as Promise<Reply<{ records: GeneratedTranscriptRecord[] }>>
    )
      .then((res) => {
        if (res.ok) setGeneratedRecords(res.records);
      })
      .catch(() => undefined);
  };

  const extractDetectedAudio = async (resource: AudioResourceSummary) => {
    if (tabId === null) return;
    audioJob.current?.abort();
    const controller = new AbortController();
    audioJob.current = controller;
    audioJobSourceRef.current = "detected-resource";
    const revision = accessRevision.current;
    setExtractingAudioId(resource.id);
    setAudioStage("fetching");
    try {
      const auth = (await chrome.runtime.sendMessage({
        type: "AUTHORIZE_AUDIO_FETCH",
        tabId,
        id: resource.id,
      })) as Reply<{ resource: AudioEntry }>;
      if (!auth.ok) throw new Error(auth.error ?? "audioUnavailable");
      if (controller.signal.aborted || revision !== accessRevision.current)
        throw new Error("audioCancelled");
      const fetched = await fetchAudioResource(
        auth.resource.url,
        controller.signal,
      );
      if (controller.signal.aborted || revision !== accessRevision.current)
        throw new Error("audioCancelled");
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
            if (audioJob.current === controller) setAudioStage(stage);
          },
        },
      );
      if (
        controller.signal.aborted ||
        revision !== accessRevision.current ||
        audioJob.current !== controller
      ) {
        releaseExtractedAudio(extracted);
        return;
      }
      releaseExtractedAudio(extractedAudioRef.current);
      extractedAudioRef.current = extracted;
      setExtractedAudio(extracted);
      setSttDetectedLanguage(null);
      setSttError(null);
      toast.success(message("audioExtracted"));
    } catch (error) {
      if (
        audioJob.current === controller &&
        !(error instanceof Error && error.message === "audioCancelled")
      ) {
        toast.error(localizedError(error));
      }
    } finally {
      if (audioJob.current === controller) {
        audioJob.current = null;
        audioJobSourceRef.current = null;
        setExtractingAudioId(null);
        setAudioStage(null);
      }
    }
  };

  const importLocalAudio = async (file: File) => {
    audioJob.current?.abort();
    const controller = new AbortController();
    audioJob.current = controller;
    audioJobSourceRef.current = "local-file";
    setExtractingAudioId("local-file");
    setAudioStage("decode");
    try {
      const extracted = await extractAudioFromFile(file, {
        signal: controller.signal,
        onStage: (stage) => {
          if (audioJob.current === controller) setAudioStage(stage);
        },
      });
      if (controller.signal.aborted || audioJob.current !== controller) {
        releaseExtractedAudio(extracted);
        return;
      }
      releaseExtractedAudio(extractedAudioRef.current);
      extractedAudioRef.current = extracted;
      setExtractedAudio(extracted);
      setSttDetectedLanguage(null);
      setSttError(null);
      toast.success(message("audioExtracted"));
    } catch (error) {
      if (
        audioJob.current === controller &&
        !(error instanceof Error && error.message === "audioCancelled")
      ) {
        toast.error(localizedError(error));
      }
    } finally {
      if (audioJob.current === controller) {
        audioJob.current = null;
        audioJobSourceRef.current = null;
        setExtractingAudioId(null);
        setAudioStage(null);
      }
    }
  };

  return (
    <main className="popup">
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
        <div className="flex items-center gap-2">
          <span>{message(active ? "detectionOn" : "detectionOff")}</span>
          <Switch
            aria-label={message("detectionToggle")}
            checked={active}
            disabled={permissionPending || !state?.origin}
            onCheckedChange={(enabled) => void toggleDetection(enabled)}
          />
        </div>
      </header>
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
      ) : items.length === 0 ? (
        <section className="empty-state">
          <p>{message("emptyTitle")}</p>
          <p>{message("emptyBody")}</p>
        </section>
      ) : (
        <>
          <span className="text-xs text-muted">
            {message(
              "subtitleCount",
              new Intl.NumberFormat().format(items.length),
            )}
          </span>
          <SubtitleList
            items={items}
            selectedId={selected}
            busyId={busyId}
            onSelect={(entry) => void selectEntry(entry)}
            onDownload={(entry, mode) => void downloadEntry(entry, mode)}
          />
        </>
      )}
      <Separator />
      <AudioPanel
        active={active}
        resources={audioItems}
        extracted={extractedAudio}
        extractingId={extractingAudioId}
        stage={audioStage}
        sttLanguage={sttLanguage}
        sttDetectedLanguage={sttDetectedLanguage}
        sttLanguageStale={sttLanguageStale}
        targetLanguage={targetLanguage}
        progressiveSnapshot={progressiveSnapshot}
        cachedStatus={cachedAudioStatus}
        transcribing={transcribing}
        downloadingModel={downloadingModel}
        sttCapability={sttCapability}
        sttProgress={sttProgress}
        sttError={sttError}
        isWorkspaceTab={isWorkspaceTab}
        onExtractResource={(resource) => void extractDetectedAudio(resource)}
        onImportFile={(file) => void importLocalAudio(file)}
        onCancel={cancelAudioExtraction}
        onClearExtracted={() => clearExtractedAudio(false)}
        onChangeSttLanguage={handleChangeSttLanguage}
        onDownloadModel={() => void downloadSttModel()}
        onDeleteModel={() => void deleteSttModel()}
        onGenerateSubtitles={() =>
          void runProgressiveFromExtractedAudio("generate-only", false)
        }
        onGenerateAndTranslate={() =>
          void runProgressiveFromExtractedAudio("generate-and-translate", false)
        }
        onForceRegenerate={() =>
          void runProgressiveFromExtractedAudio("generate-only", true)
        }
        onCancelTranscription={cancelTranscription}
        onOpenWorkspaceTab={openWorkspaceTab}
      />
      <GeneratedList
        records={generatedRecords}
        selectedId={selectedGeneratedId}
        onSelect={selectGeneratedRecord}
        onRemove={handleRemoveGeneratedRecord}
        onClearAll={handleClearGeneratedRecords}
      />
      <Separator />
      <div className="editor-toolbar">
        <span className="provenance-badge">{message(provenanceKey)}</span>
        <div className="flex items-center gap-1">
          {cueSession && view === "original" && (
            <>
              <Button
                variant={editorMode === "text" ? "default" : "ghost"}
                size="sm"
                className="h-6 px-2 text-xs"
                aria-pressed={editorMode === "text"}
                onClick={() => setEditorMode("text")}
              >
                {message("editorModeText")}
              </Button>
              <Button
                variant={editorMode === "cues" ? "default" : "ghost"}
                size="sm"
                className="h-6 px-2 text-xs"
                aria-pressed={editorMode === "cues"}
                onClick={() => setEditorMode("cues")}
              >
                {message("editorModeCues", String(cueSession.cues.length))}
              </Button>
            </>
          )}
          {editorMode === "cues" && cueSession && view === "original" && (
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6"
              aria-label={message("copy")}
              title={message("copy")}
              disabled={!displayText}
              onClick={() => void copy()}
            >
              <Copy size={13} aria-hidden="true" />
            </Button>
          )}
          {draft && isEdited && view === "original" && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 gap-1 px-2 text-xs"
              onClick={handleRevertAll}
            >
              <RotateCcw size={12} aria-hidden="true" />
              {message("revertEdits")}
            </Button>
          )}
        </div>
      </div>
      {sourceTrack.generated && (
        <p className="m-0 text-xs text-muted" role="status">
          {`${message(`timingProvenance_${sourceTrack.generated.timingProvenance}`)} · ${message(`timingBasis_${sourceTrack.generated.timingBasis.replace(/-/g, "_")}`)}${
            sourceTrack.generated.requestedLanguage
              ? ` · ${message(
                  "sttRequestedLanguage",
                  sourceTrack.generated.requestedLanguage ===
                    WHISPER_AUTO_LANGUAGE
                    ? message("sttLanguageAuto")
                    : formatWhisperLanguageLabel(
                        sourceTrack.generated.requestedLanguage,
                      ),
                )}`
              : ""
          }${
            sourceTrack.generated.outputLanguage
              ? ` · ${message(
                  "sttOutputLanguage",
                  formatWhisperLanguageLabel(
                    sourceTrack.generated.outputLanguage,
                  ),
                )}`
              : ""
          }`}
        </p>
      )}
      {droppedTimedEdits && view === "original" && (
        <p className="m-0 text-xs text-muted" role="status">
          {message("untimedTextEditNotice")}
        </p>
      )}
      {editorMode === "cues" &&
      cueSession &&
      cueValidation &&
      view === "original" ? (
        <CueEditor
          session={cueSession}
          validation={cueValidation}
          readOnly={transcribing}
          canSeek={Boolean(active && playerId)}
          onChangeField={changeCueField}
          onRevertCue={handleRevertCue}
          onSeek={(startMs) => void handleSeekToCue(startMs)}
        />
      ) : (
        <SubtitlePreview
          text={displayText}
          readOnly={view !== "original" || transcribing}
          loading={loading}
          disabled={!memoReady && !draft}
          maxLength={draft ? MAX_DRAFT_LENGTH : MAX_MEMO_LENGTH}
          onChange={changeText}
          onCopy={() => void copy()}
        />
      )}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <label className="flex items-center gap-1">
          {message("sourceLanguage")}
          <select
            className="rounded-md border border-border bg-background px-2 py-1"
            value={sourceLanguage}
            onChange={(event) => {
              resetTranslation();
              setTranslationRoutePlan(null);
              languageJob.current?.abort();
              setDetectingLanguage(false);
              setLanguageStatus(null);
              setSourceLanguage(event.target.value);
            }}
          >
            <option value="">{message("languageUnknown")}</option>
            {TRANSLATION_CATALOG_LANGUAGES.map((tag) => (
              <option key={tag} value={tag}>
                {formatTranslationLanguageLabel(tag)} ({tag})
              </option>
            ))}
            {sourceLanguage &&
              !TRANSLATION_CATALOG_LANGUAGES.includes(sourceLanguage) && (
                <option value={sourceLanguage}>
                  {formatTranslationLanguageLabel(sourceLanguage)} (
                  {sourceLanguage})
                </option>
              )}
          </select>
        </label>
        <Button
          size="sm"
          disabled={loading || !editorText.trim()}
          onClick={() => {
            if (detectingLanguage) {
              languageJob.current?.abort();
              setDetectingLanguage(false);
              setLanguageStatus(null);
            } else void detectLanguage();
          }}
        >
          {message(detectingLanguage ? "cancelAi" : "detectLanguage")}
        </Button>
        {languageStatus && (
          <span role="status">
            {message(`aiState_${languageStatus.state}`)}{" "}
            {languageStatus.progress !== undefined &&
              `${Math.round(languageStatus.progress * 100)}%`}
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <label className="flex items-center gap-1">
          {message("targetLanguage")}
          <select
            className="rounded-md border border-border bg-background px-2 py-1"
            value={targetLanguage}
            onChange={(event) => {
              const nextTarget = event.target.value;
              setTargetLanguage(nextTarget);
              setTranslationRoutePlan(null);
              void saveSessionTargetLanguage(nextTarget);
              // Switching target language never reruns STT, and reuses cached target if valid.
              if (selectedGeneratedId) {
                const record = generatedRecords.find(
                  (r) => r.id === selectedGeneratedId,
                );
                if (record) {
                  const cached = findMatchingCachedTranslation(
                    record,
                    sourceTrack,
                    nextTarget,
                    sourceLanguage,
                  );
                  if (cached) {
                    translationJob.current?.abort();
                    translationJob.current = null;
                    setTranslating(false);
                    setTranslation({
                      track: cached.translatedTrack,
                      failedIds: cached.failedIds,
                      cancelled: false,
                      routeKind: cached.routeKind,
                      ...(cached.intermediateEnglishTrack
                        ? {
                            intermediateEnglishTrack:
                              cached.intermediateEnglishTrack,
                          }
                        : {}),
                    });
                    setTranslationReusedFromCache(true);
                    setView("translated");
                    return;
                  }
                }
              }
              resetTranslation();
            }}
          >
            {TRANSLATION_CATALOG_LANGUAGES.map((tag) => (
              <option key={tag} value={tag}>
                {formatTranslationLanguageLabel(tag)} ({tag})
              </option>
            ))}
            {targetLanguage &&
              !TRANSLATION_CATALOG_LANGUAGES.includes(targetLanguage) && (
                <option value={targetLanguage}>
                  {formatTranslationLanguageLabel(targetLanguage)} (
                  {targetLanguage})
                </option>
              )}
          </select>
        </label>
        <Button
          size="sm"
          disabled={
            !translating &&
            (loading ||
              detectingLanguage ||
              hasCueTimingErrors ||
              !editorText.trim() ||
              !sourceLanguage ||
              areSameTranslationLanguage(sourceLanguage, targetLanguage) ||
              (translationRoutePlan !== null &&
                translationRoutePlan.kind !== "direct" &&
                translationRoutePlan.kind !== "pivot-en"))
          }
          onClick={() =>
            translating
              ? resetTranslation()
              : void startTranslation({
                  forceFresh: translationReusedFromCache,
                })
          }
        >
          {message(
            translating
              ? "cancelAi"
              : translationReusedFromCache
                ? "retranslateSubtitles"
                : translationRoutePlan?.requiresDownload
                  ? translationRoutePlan.kind === "pivot-en"
                    ? "translationDownloadPivotAndRun"
                    : "translationDownloadAndRun"
                  : "translateSubtitles",
          )}
        </Button>
        {translationReusedFromCache && !translating && (
          <span className="text-muted" role="status">
            {message("cacheTranslationReused")}
          </span>
        )}
        {translationStatus && (
          <span role="status">
            {message(`aiState_${translationStatus.state}`)}{" "}
            {translationStatus.progress !== undefined &&
              `${Math.round(translationStatus.progress * 100)}%`}{" "}
            {progress}
          </span>
        )}
        {translationRoutePlan && !translating && (
          <span className="text-muted" role="status">
            {translationRoutePlan.kind === "direct"
              ? message(
                  "translationRouteDirect",
                  `${translationRoutePlan.sourceLanguage} → ${translationRoutePlan.targetLanguage}`,
                )
              : translationRoutePlan.kind === "pivot-en"
                ? message(
                    "translationRoutePivotEn",
                    `${translationRoutePlan.sourceLanguage} → en → ${translationRoutePlan.targetLanguage}`,
                  )
                : translationRoutePlan.kind === "same-language"
                  ? message("translationRouteSameLanguage")
                  : message("translationRouteUnavailable")}
          </span>
        )}
        {translation && (
          <label className="flex items-center gap-1">
            {message("subtitleView")}
            <select
              className="rounded-md border border-border bg-background px-2 py-1"
              value={view}
              onChange={(event) => setView(event.target.value as typeof view)}
            >
              <option value="original">
                {message(isGenerated ? "viewGenerated" : "viewOriginal")}
              </option>
              <option value="translated">{message("viewTranslated")}</option>
              <option value="bilingual">{message("viewBilingual")}</option>
            </select>
          </label>
        )}
        {translation && translation.failedIds.length > 0 && (
          <p role="alert">
            {message(
              "translationPartial",
              String(translation.failedIds.length),
            )}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span>{message("exportView")}</span>
        {(["txt", "srt", "vtt"] as const).map((format) => (
          <Button
            key={format}
            variant="ghost"
            size="sm"
            disabled={!canExport || (format !== "txt" && !canExportTimed)}
            onClick={() => exportView(format)}
          >
            {format.toUpperCase()}
          </Button>
        ))}
        {exportIsApproximate && (
          <span className="text-muted">
            {message("exportApproximateNotice")}
          </span>
        )}
        {!canExportTimed && (
          <span className="text-muted">
            {message(isGenerated ? "exportUntimedUseTxt" : "timingUnavailable")}
          </span>
        )}
      </div>
      {active && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Button
            size="sm"
            disabled={playerPending}
            onClick={() => void searchPlayers()}
          >
            {message("findOverlayPlayer")}
          </Button>
          {playerSearched && players.length === 0 && (
            <span role="status">{message("noPlayer")}</span>
          )}
          {players.length > 0 && (
            <label className="flex items-center gap-1">
              {message("videoPlayer")}
              <select
                className="rounded-md border border-border bg-background px-2 py-1"
                value={playerId}
                onChange={(event) => setPlayerId(event.target.value)}
              >
                <option value="">{message("selectPlayer")}</option>
                {players.map((player, index) => (
                  <option
                    key={player.id}
                    value={player.id}
                    disabled={player.duration === null}
                  >
                    {index + 1}. {player.width}×{player.height} (
                    {player.duration === null
                      ? message("unsupportedPlayer")
                      : Math.round(player.duration) + "s"}
                    )
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {active && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Button
            size="sm"
            disabled={!playerId || !overlayCues || !canExport || overlayPending}
            onClick={() => void applyOverlay()}
          >
            {message(overlayActive ? "updateOverlay" : "startOverlay")}
          </Button>
          {overlayActive && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void stopOverlay()}
            >
              {message("stopOverlay")}
            </Button>
          )}
          {overlayActive && (
            <span role="status">{message("overlayStarted")}</span>
          )}
          {overlayCues && overlayIsApproximate && (
            <span className="text-muted">
              {message("overlayApproximateNotice")}
            </span>
          )}
          {!overlayCues && (
            <span className="text-muted">{message("timingUnavailable")}</span>
          )}
        </div>
      )}
      <div className="character-count">
        {message(
          "characterCount",
          new Intl.NumberFormat().format(countCodePoints(displayText)),
        )}
      </div>
      <Toaster position="bottom-center" closeButton={false} duration={2400} />
    </main>
  );
}
