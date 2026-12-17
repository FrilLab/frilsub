import {
  formatTranslationLanguageLabel,
  TRANSLATION_CATALOG_LANGUAGES,
} from "../ai/languages";
import {
  buildOverlayCues,
  type FloatingPanelLabels,
  type FloatingPanelLanguageOption,
  type FloatingPanelPayload,
  overlayTrackLabel,
  type PanelEmptyHintKind,
} from "./overlay";
import type { FloatingPanelPosition, TabPanelState } from "./panel-state";
import { filterMeaningfulVideoPlayers } from "./players";

function i18n(key: string, fallback: string): string {
  try {
    const val = chrome?.i18n?.getMessage?.(key);
    return val || fallback;
  } catch {
    return fallback;
  }
}

export function buildFloatingPanelLabels(): FloatingPanelLabels {
  return {
    dragHandle: i18n("panelDragHandle", "Move subtitle panel"),
    resizeHandle: i18n("panelResizeHandle", "Resize subtitle panel"),
    originalTab: i18n("viewOriginal", "Original"),
    translationTab: i18n("viewTranslated", "Translation"),
    languageSettings: i18n("languageSettings", "Language settings"),
    translate: i18n("translateSubtitles", "Translate"),
    generateAndTranslate: i18n(
      "generateAndTranslateSubtitles",
      "Generate & translate",
    ),
    translating: i18n("translatingSubtitles", "Translating…"),
    cancelJob: i18n("cancelAi", "Cancel"),
    close: i18n("closePanel", "Close subtitle panel"),
    sourceLanguage: i18n("sourceLanguage", "Source"),
    targetLanguage: i18n("targetLanguage", "Target"),
    autoLanguage: i18n("languageAuto", "Auto"),
    fontSize: i18n("fontSize", "Text size"),
    decreaseFontSize: i18n("decreaseFontSize", "Decrease text size"),
    increaseFontSize: i18n("increaseFontSize", "Increase text size"),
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
      "No captions detected; this stream is unsupported for generation.",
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
      "Confirm local model download in the FrilSub tab.",
    ),
    untimedSubtitlesHint: i18n(
      "panelUntimedHint",
      "Timestamps are unavailable for synchronized playback.",
    ),
    generatingSubtitles: i18n("generatingSubtitles", "Generating subtitles…"),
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

export function buildFloatingPanelPayload(
  state: TabPanelState,
  position: FloatingPanelPosition,
  emptyHintKind: PanelEmptyHintKind = "no_subtitles",
  options?: {
    readonly canGenerateAudio?: boolean;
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

  const errorKey =
    state.activeJob?.status === "error"
      ? state.activeJob.errorKey
      : state.translationStatus.state === "error"
        ? state.translationStatus.errorKey
        : state.generationStatus.state === "error"
          ? state.generationStatus.errorKey
          : undefined;
  const errorMessage = errorKey ? i18n(errorKey, errorKey) : undefined;

  return {
    origin: state.pageOrigin,
    frameId,
    frameOrigin,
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
    view: state.view,
    originalCues,
    translatedCues,
    hasOriginalTrack,
    hasOriginalTiming: originalCues.length > 0,
    hasTranslatedTrack: Boolean(state.translatedTrack),
    canGenerateAudio,
    primaryActionKind,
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
    position,
    labels: buildFloatingPanelLabels(),
  };
}
