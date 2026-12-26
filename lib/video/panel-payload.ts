import {
  formatTranslationLanguageLabel,
  TRANSLATION_CATALOG_LANGUAGES,
} from "../ai/languages";
import { uiMessage } from "../ui-locale";
import {
  type FailureStage,
  failureStageFor,
  jobErrorMessageKey,
} from "./audio-action";
import {
  buildOverlayCues,
  type FloatingPanelLabels,
  type FloatingPanelLanguageOption,
  type FloatingPanelPayload,
  overlayTrackLabel,
  type PanelEmptyHintKind,
  type PanelSource,
} from "./overlay";
import {
  type FloatingPanelPosition,
  isActiveJobRunning,
  isTranslationIncomplete,
  panelHostFrameId,
  shouldStopJobOnOverlayClose,
  type TabPanelState,
} from "./panel-state";
import {
  filterMeaningfulVideoPlayers,
  requiresManualPlayerSelection,
} from "./players";

function i18n(key: string, fallback: string, sub?: string): string {
  try {
    const val = uiMessage(key, sub);
    return val || fallback;
  } catch {
    return fallback;
  }
}

const STAGE_LABEL_KEYS: Readonly<Record<FailureStage, string>> = {
  player: "stage_player",
  acquisition: "stage_acquisition",
  permission: "stage_permission",
  model: "stage_model",
  decoding: "stage_decoding",
  recognition: "stage_recognition",
  translation: "stage_translation",
};

/** "Audio decoding failed. <reason>", so the user sees where it stopped. */
export function describeFailure(
  text: string,
  stage: FailureStage | undefined,
): string {
  if (!stage) return text;
  try {
    const stageLabel = uiMessage(STAGE_LABEL_KEYS[stage]);
    const full = stageLabel && uiMessage("failedAtStage", [stageLabel, text]);
    return full || text;
  } catch {
    return text;
  }
}

export function buildFloatingPanelLabels(
  closeStopsJob = false,
): FloatingPanelLabels {
  return {
    dragHandle: i18n("panelDragHandle", "Move subtitle panel"),
    resizeHandle: i18n("panelResizeHandle", "Resize subtitle panel"),
    originalTab: i18n("viewOriginal", "Original"),
    translationTab: i18n("viewTranslated", "Translation"),
    translate: i18n("translateSubtitles", "Translate"),
    generateAndTranslate: i18n(
      "generateAndTranslateSubtitles",
      "Generate & translate",
    ),
    translating: i18n("translatingSubtitles", "Translating…"),
    cancelJob: i18n("cancelAi", "Cancel"),
    // Closing also stops viewing-only work, so the button says when it will.
    close: closeStopsJob
      ? i18n("closePanelAndStop", "Close and stop processing")
      : i18n("closePanel", "Close subtitle panel"),
    sourceLanguage: i18n("sourceLanguage", "Source"),
    targetLanguage: i18n("targetLanguage", "Target"),
    autoLanguage: i18n("languageAuto", "Auto"),
    videoPlayer: i18n("videoPlayer", "Video"),
    hintDetectionOff: i18n(
      "panelHintDetectionOff",
      "Turn ON detection in FrilSub to find subtitles.",
    ),
    hintCanGenerate: i18n(
      "panelHintCanGenerate",
      "No captions detected. Click Translate to generate locally.",
    ),
    hintUnsupportedStream: i18n(
      "panelHintUnsupportedStream",
      "This player does not expose its audio. If it has captions, turn them off and on.",
    ),
    hintNoSubtitles: i18n(
      "panelHintNoSubtitles",
      "No subtitles detected yet. Play the video with captions enabled.",
    ),
    notTranslatedYet: i18n(
      "panelNotTranslatedYet",
      "Not translated yet. Click Translate.",
    ),
    consentNeededInTab: i18n(
      "panelConsentNeeded",
      "A local model download is needed. Open FrilSub from the toolbar to allow it.",
    ),
    untimedSubtitlesHint: i18n(
      "panelUntimedHint",
      "Timestamps are unavailable for synchronized playback.",
    ),
    generatingSubtitles: i18n("generatingSubtitles", "Generating subtitles…"),
    chooseSource: i18n("panelChooseSource", "Choose subtitles"),
    resume: i18n("resumeRemaining", "Generate the rest"),
    openPopup: i18n("panelOpenPopup", "Open FrilSub"),
    downloadSpeechModel: i18n("downloadAndGenerate", "Download & generate"),
  };
}

export function buildFloatingPanelLanguageOptions(
  extraCodes: readonly string[] = [],
): FloatingPanelLanguageOption[] {
  const seen = new Set<string>();
  const codes: string[] = [];
  for (const code of [...TRANSLATION_CATALOG_LANGUAGES, ...extraCodes]) {
    if (code && !seen.has(code)) {
      seen.add(code);
      codes.push(code);
    }
  }
  return codes.map((code) => ({
    code,
    label: formatTranslationLanguageLabel(code),
  }));
}

/**
 * The model download a job waits for. The panel can ask for the speech model.
 * Chrome allows a translation model, and a tab's sound, only from the popup.
 */
function pendingConsent(
  state: TabPanelState,
): FloatingPanelPayload["consent"] | undefined {
  const job = state.activeJob;
  const speech = state.generationStatus.state === "needs_consent";
  if (!speech && state.translationStatus.state !== "needs_consent") {
    return undefined;
  }
  if (!speech || job?.sourceId.startsWith("tab-audio:")) {
    return {
      kind: "popup",
      text: i18n(
        "panelConsentNeeded",
        "A local model download is needed. Open FrilSub from the toolbar to allow it.",
      ),
    };
  }
  const megabytes = Math.round(
    (job?.pendingModelSizeBytes ?? 76 * 1024 * 1024) / (1024 * 1024),
  );
  return {
    kind: "speech",
    text: i18n(
      "sttConsentPrompt",
      "Download the local speech model on this device to generate subtitles?",
      `${megabytes} MB`,
    ),
  };
}

export function buildFloatingPanelPayload(
  state: TabPanelState,
  position: FloatingPanelPosition,
  emptyHintKind: PanelEmptyHintKind = "no_subtitles",
  options?: {
    readonly canGenerateAudio?: boolean;
    readonly canResume?: boolean;
    readonly canOpenPopup?: boolean;
    readonly waitsForVideo?: boolean;
    readonly sources?: readonly PanelSource[];
  },
): FloatingPanelPayload {
  const selectedPlayer = state.players.find(
    (player) => player.id === state.selectedPlayerId,
  );
  const frameId = selectedPlayer?.frameId ?? 0;
  const frameOrigin = selectedPlayer?.frameOrigin ?? state.pageOrigin;
  const framePlayers = filterMeaningfulVideoPlayers(
    state.players.filter((player) => (player.frameId ?? 0) === frameId),
  );
  const effectiveOriginal =
    state.editedOriginalTrack ??
    state.originalTrack ??
    state.recognizedOriginalTrack;
  const hasOriginalTrack = Boolean(effectiveOriginal);
  const canGenerateAudio =
    options?.canGenerateAudio ??
    (!hasOriginalTrack && emptyHintKind === "can_generate");
  const primaryActionKind: "translate" | "generate" | "none" = hasOriginalTrack
    ? "translate"
    : canGenerateAudio
      ? "generate"
      : "none";
  const originalCues = effectiveOriginal
    ? (buildOverlayCues(effectiveOriginal) ?? [])
    : [];
  const translatedCues = state.translatedTrack
    ? (buildOverlayCues(state.translatedTrack) ?? [])
    : [];
  const trackLabel = effectiveOriginal
    ? overlayTrackLabel(
        state.view === "translated" && state.translatedTrack
          ? state.translatedTrack
          : effectiveOriginal,
      )
    : "FrilSub";

  const foundErrorKey =
    state.activeJob?.status === "error"
      ? state.activeJob.errorKey
      : state.translationStatus.state === "error"
        ? state.translationStatus.errorKey
        : state.generationStatus.state === "error"
          ? state.generationStatus.errorKey
          : undefined;
  // Subtitles already in the viewer's language need no translation.
  const errorKey =
    foundErrorKey === "translationRouteSameLanguage" &&
    hasOriginalTrack &&
    state.view === "original"
      ? undefined
      : foundErrorKey;
  const failedStage = errorKey
    ? failureStageFor(
        errorKey,
        state.activeJob?.status === "error"
          ? state.activeJob.failedStage
          : state.generationStatus.failedStage,
      )
    : undefined;
  const errorMessage = errorKey
    ? describeFailure(i18n(jobErrorMessageKey(errorKey), errorKey), failedStage)
    : undefined;

  const listening =
    isActiveJobRunning(state.activeJob) &&
    Boolean(state.activeJob?.sourceId.startsWith("tab-audio:"));

  const consent = pendingConsent(state);
  // Says why no more subtitles follow, and that a click goes on.
  const endNotice = state.generationStatus.noticeKey;
  const broadcastNotice = endNotice?.startsWith("listen")
    ? endNotice
    : undefined;

  return {
    origin: state.pageOrigin,
    frameId,
    frameOrigin,
    hostFrameId: panelHostFrameId(state),
    handover: state.panelHandover ?? 0,
    tabRevision: state.revision,
    panelClosedEpoch: state.panelClosedEpoch,
    playerId: state.selectedPlayerId,
    players: framePlayers.map((p) => ({
      id: p.id,
      width: p.width,
      height: p.height,
      duration: p.duration,
      frameId: p.frameId ?? 0,
      frameOrigin: p.frameOrigin ?? state.pageOrigin,
    })),
    showPlayerSelector: requiresManualPlayerSelection(framePlayers),
    view: state.view,
    viewChosen: Boolean(state.viewChosen),
    originalCues,
    translatedCues,
    hasOriginalTrack,
    hasOriginalTiming: originalCues.length > 0,
    hasTranslatedTrack: Boolean(state.translatedTrack),
    translationIncomplete: isTranslationIncomplete(state),
    sameLanguage: foundErrorKey === "translationRouteSameLanguage",
    canGenerateAudio,
    primaryActionKind,
    canResume: options?.canResume ?? false,
    canOpenPopup: options?.canOpenPopup ?? false,
    ...(broadcastNotice ? { listensAgain: true } : {}),
    sources: options?.sources ?? [],
    selectedSourceId: state.selectedSourceId,
    ...(consent ? { consent } : {}),
    emptyHintKind,
    trackLabel,
    sourceLanguage: state.sourceLanguage,
    detectedSourceLanguage: state.detectedSourceLanguage,
    targetLanguage: state.targetLanguage,
    languageOptions: buildFloatingPanelLanguageOptions([
      state.sourceLanguage,
      state.detectedSourceLanguage,
      state.targetLanguage,
    ]),
    translationStatus: state.translationStatus,
    generationStatus: state.generationStatus,
    ...(errorMessage ? { errorMessage } : {}),
    ...(state.generationStatus.state === "generating"
      ? { processedRanges: state.activeJob?.processedRanges ?? [] }
      : {}),
    ...(listening
      ? { listeningDurationMs: state.activeJob?.totalDurationMs ?? 0 }
      : {}),
    ...(listening && state.activeJob?.noticeKey
      ? { noticeMessage: i18n(state.activeJob.noticeKey, "") }
      : options?.waitsForVideo
        ? { noticeMessage: i18n("listenWaiting", "Play the video.") }
        : broadcastNotice
          ? { noticeMessage: i18n(broadcastNotice, "") }
          : {}),
    position,
    labels: buildFloatingPanelLabels(shouldStopJobOnOverlayClose(state)),
  };
}

/**
 * Whether the floating overlay exposes its contextual translation action button:
 * visible while busy (stop), when generating without captions, when translation
 * failed, when a partial/cancelled translation is incomplete, or when viewing
 * Translation with no translated cues yet. Hidden once fully translated.
 */
export function shouldShowOverlayTranslateAction(
  payload: Pick<
    FloatingPanelPayload,
    | "hasOriginalTrack"
    | "hasTranslatedTrack"
    | "translationIncomplete"
    | "sameLanguage"
    | "canGenerateAudio"
    | "view"
    | "generationStatus"
    | "translationStatus"
  >,
): boolean {
  const isBusy =
    payload.generationStatus.state === "extracting" ||
    payload.generationStatus.state === "downloading" ||
    payload.generationStatus.state === "generating" ||
    payload.translationStatus.state === "detecting" ||
    payload.translationStatus.state === "downloading" ||
    payload.translationStatus.state === "translating";
  if (isBusy) return true;
  if (!payload.hasOriginalTrack) return Boolean(payload.canGenerateAudio);
  if (
    payload.sameLanguage ||
    payload.translationStatus.state === "needs_consent"
  ) {
    return false;
  }
  return (
    payload.translationStatus.state === "error" ||
    Boolean(payload.translationIncomplete) ||
    (!payload.hasTranslatedTrack && payload.view === "translated")
  );
}
