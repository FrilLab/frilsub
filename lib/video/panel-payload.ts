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
} from "./overlay";
import type { FloatingPanelPosition, TabPanelState } from "./panel-state";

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
    originalTab: i18n("viewOriginal", "Original"),
    translationTab: i18n("viewTranslated", "Translation"),
    languageSettings: i18n("languageSettings", "Language settings"),
    translate: i18n("translateSubtitles", "Translate"),
    translating: i18n("translatingSubtitles", "Translating…"),
    close: i18n("closePanel", "Close subtitle panel"),
    sourceLanguage: i18n("sourceLanguage", "Source"),
    targetLanguage: i18n("targetLanguage", "Target"),
    autoLanguage: i18n("languageAuto", "Auto"),
    videoPlayer: i18n("videoPlayer", "Video"),
    waitingSubtitles: i18n("panelWaitingSubtitles", "Waiting for subtitles…"),
    notTranslatedYet: i18n(
      "panelNotTranslatedYet",
      "Not translated yet. Click Translate.",
    ),
    openPopupToTranslate: i18n(
      "panelOpenPopupToTranslate",
      "Open FrilSub from the toolbar to translate locally.",
    ),
    untimedSubtitlesHint: i18n(
      "panelUntimedHint",
      "Timing is unavailable for synchronized playback.",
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
): FloatingPanelPayload {
  const originalCues = state.originalTrack
    ? (buildOverlayCues(state.originalTrack) ?? [])
    : [];
  const translatedCues = state.translatedTrack
    ? (buildOverlayCues(state.translatedTrack) ?? [])
    : [];
  const trackLabel = state.originalTrack
    ? overlayTrackLabel(
        state.view === "translated" && state.translatedTrack
          ? state.translatedTrack
          : state.originalTrack,
      )
    : "FrilSub";

  return {
    origin: state.pageOrigin,
    tabRevision: state.revision,
    panelClosedEpoch: state.panelClosedEpoch,
    playerId: state.selectedPlayerId,
    players: state.players.map((p) => ({
      id: p.id,
      width: p.width,
      height: p.height,
      duration: p.duration,
    })),
    view: state.view,
    originalCues,
    translatedCues,
    hasOriginalTrack: Boolean(state.originalTrack),
    hasOriginalTiming: originalCues.length > 0,
    hasTranslatedTrack: Boolean(state.translatedTrack),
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
    position,
    labels: buildFloatingPanelLabels(),
  };
}
