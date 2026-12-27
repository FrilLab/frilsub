import {
  type ExtensionMessage,
  PANEL_CLOCK_EVENTS,
  type PanelClockMessage,
  type PanelRuntimeMessage,
  type RunnerRuntimeMessage,
} from "../types/subtitle";
import { MAX_PAGE_BLOB_READ_BYTES } from "./audio/page-blob";

export function isExtensionMessage(value: unknown): value is ExtensionMessage {
  if (!value || typeof value !== "object") return false;
  const message = value as Record<string, unknown>;
  if (!Number.isSafeInteger(message.tabId) || (message.tabId as number) < 0)
    return false;
  switch (message.type) {
    case "GET_STATE":
      return true;
    case "STOP_DETECTION":
      return true;
    case "REGISTER_DISCOVERED_PAGE_MEDIA":
      return (
        validRevision(message.revision) &&
        typeof message.documentId === "string" &&
        message.documentId.length <= 128 &&
        isOptionalBoolean(message.focused) &&
        Array.isArray(message.players) &&
        Array.isArray(message.trackElements) &&
        Array.isArray(message.nativeTracks) &&
        Array.isArray(message.directVideoMedia) &&
        Array.isArray(message.resources)
      );
    case "SELECT_SUBTITLE_SOURCE":
      return (
        validRevision(message.revision) &&
        (message.sourceKind === "detected" ||
          message.sourceKind === "generated" ||
          message.sourceKind === "native") &&
        validId(message.sourceId) &&
        typeof message.filename === "string" &&
        message.filename.length > 0 &&
        message.filename.length <= 256 &&
        isTrackObject(message.recognizedTrack) &&
        (message.editedTrack === undefined ||
          message.editedTrack === null ||
          isTrackObject(message.editedTrack))
      );
    case "CLEAR_SUBTITLE_SELECTION":
      return validRevision(message.revision);
    case "UPDATE_SUBTITLE_EDIT":
      return (
        validRevision(message.revision) &&
        validId(message.sourceId) &&
        (message.editedTrack === null || isTrackObject(message.editedTrack))
      );
    case "SET_TAB_LANGUAGES":
      return (
        validRevision(message.revision) &&
        typeof message.sourceLanguage === "string" &&
        message.sourceLanguage.length <= 32 &&
        typeof message.targetLanguage === "string" &&
        message.targetLanguage.length > 0 &&
        message.targetLanguage.length <= 32 &&
        isOptionalBoolean(message.targetManual)
      );
    case "SET_TAB_VIEW":
      return (
        validRevision(message.revision) &&
        (message.view === "original" || message.view === "translated")
      );
    case "SELECT_TAB_PLAYER":
      return (
        validRevision(message.revision) &&
        (message.playerId === null ||
          (typeof message.playerId === "string" &&
            message.playerId.length <= 128))
      );
    case "SET_PANEL_VISIBILITY":
      return (
        validRevision(message.revision) && typeof message.open === "boolean"
      );
    case "START_TAB_GENERATION":
      return (
        validRevision(message.revision) &&
        validId(message.resourceId) &&
        typeof message.sourceLanguage === "string" &&
        message.sourceLanguage.length <= 32 &&
        typeof message.targetLanguage === "string" &&
        message.targetLanguage.length > 0 &&
        message.targetLanguage.length <= 32 &&
        typeof message.withTranslation === "boolean"
      );
    case "START_TAB_PRIMARY_ACTION":
      return (
        validRevision(message.revision) &&
        isOptionalBoolean(message.preferAudio) &&
        isOptionalBoolean(message.allowSttModelDownload) &&
        isOptionalBoolean(message.allowTranslationDownload)
      );
    case "RECOVER_TAB_RELOAD":
      return (
        validRevision(message.revision) && isOptionalBoolean(message.manual)
      );
    case "START_TAB_LISTENING":
      return (
        validRevision(message.revision) &&
        (message.streamId === undefined || validId(message.streamId)) &&
        isOptionalBoolean(message.allowSttModelDownload)
      );
    case "START_TAB_TRANSLATION":
      return (
        validRevision(message.revision) &&
        isOptionalBoolean(message.allowTranslationDownload) &&
        isOptionalBoolean(message.focusRunnerForConsent) &&
        isOptionalBoolean(message.preserveView)
      );
    case "REQUEST_TAB_EXPORT":
      return (
        validRevision(message.revision) &&
        (message.format === "txt" ||
          message.format === "srt" ||
          message.format === "vtt") &&
        (message.view === "original" || message.view === "translated") &&
        isOptionalBoolean(message.allowSttModelDownload) &&
        isOptionalBoolean(message.allowTranslationDownload)
      );
    case "CLEAR_EXPORT_INTENT":
      return (
        (message.revision === undefined || validRevision(message.revision)) &&
        (message.intentId === undefined || validId(message.intentId))
      );
    case "CONFIRM_STT_CONSENT":
      return validId(message.jobId);
    case "CANCEL_TAB_JOB":
      return (
        (message.revision === undefined || validRevision(message.revision)) &&
        (message.jobId === undefined || validId(message.jobId))
      );
    case "BEGIN_ACTIVATION":
      return (
        typeof message.origin === "string" &&
        message.origin.length <= 2048 &&
        validId(message.id)
      );
    case "FINISH_ACTIVATION":
    case "CANCEL_ACTIVATION":
      return validId(message.id);
    case "GET_CONTENT":
    case "AUTHORIZE_AUDIO_FETCH":
      return validId(message.id);
    case "SAVE_GENERATED_TRANSCRIPT":
      return (
        validRevision(message.revision) &&
        typeof message.filename === "string" &&
        message.filename.length > 0 &&
        message.filename.length <= 256 &&
        isTrackObject(message.track) &&
        (message.cacheIdentity === undefined ||
          isCacheIdentityObject(message.cacheIdentity))
      );
    case "UPDATE_GENERATED_EDIT":
      return (
        validRevision(message.revision) &&
        validId(message.id) &&
        (message.editedTrack === null || isTrackObject(message.editedTrack))
      );
    case "SAVE_GENERATED_TRANSLATION":
      return (
        validRevision(message.revision) &&
        validId(message.id) &&
        isCachedTranslationObject(message.entry)
      );
    case "REMOVE_GENERATED_TRANSCRIPT":
      return validRevision(message.revision) && validId(message.id);
    case "CLEAR_GENERATED_TRANSCRIPTS":
      return validRevision(message.revision);
    default:
      return false;
  }
}

function isOptionalBoolean(value: unknown): boolean {
  return value === undefined || typeof value === "boolean";
}

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128;
}

/** Tab IDs and revisions are both non-negative safe integers. */
function validRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isTrackObject(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const track = value as Record<string, unknown>;
  return (
    typeof track.id === "string" &&
    track.id.length > 0 &&
    track.id.length <= 256 &&
    typeof track.plainText === "string" &&
    (track.timing === "timed" || track.timing === "untimed")
  );
}

function isCacheIdentityObject(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const id = value as Record<string, unknown>;
  return (
    (id.sourceType === "detected-resource" || id.sourceType === "local-file") &&
    typeof id.sourceAudioId === "string" &&
    id.sourceAudioId.length > 0 &&
    id.sourceAudioId.length <= 256 &&
    typeof id.audioFingerprint === "string" &&
    id.audioFingerprint.length > 0 &&
    id.audioFingerprint.length <= 128 &&
    typeof id.durationMs === "number" &&
    Number.isFinite(id.durationMs) &&
    id.durationMs > 0 &&
    typeof id.timelineOffsetMs === "number" &&
    Number.isFinite(id.timelineOffsetMs) &&
    id.timelineOffsetMs >= 0 &&
    typeof id.modelRevision === "string" &&
    id.modelRevision.length > 0 &&
    id.modelRevision.length <= 128 &&
    typeof id.requestedLanguage === "string" &&
    id.requestedLanguage.length > 0 &&
    id.requestedLanguage.length <= 32 &&
    typeof id.outputLanguage === "string" &&
    id.outputLanguage.length > 0 &&
    id.outputLanguage.length <= 32
  );
}

function isCachedTranslationObject(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.sourceTrackRevision === "string" &&
    entry.sourceTrackRevision.length > 0 &&
    entry.sourceTrackRevision.length <= 128 &&
    typeof entry.sourceLanguage === "string" &&
    entry.sourceLanguage.length > 0 &&
    entry.sourceLanguage.length <= 32 &&
    typeof entry.targetLanguage === "string" &&
    entry.targetLanguage.length > 0 &&
    entry.targetLanguage.length <= 32 &&
    (entry.routeKind === "direct" || entry.routeKind === "pivot-en") &&
    (entry.status === "complete" || entry.status === "partial") &&
    Array.isArray(entry.failedIds) &&
    isTrackObject(entry.translatedTrack) &&
    (entry.intermediateEnglishTrack === undefined ||
      isTrackObject(entry.intermediateEnglishTrack))
  );
}

export function isPanelRuntimeMessage(
  value: unknown,
): value is PanelRuntimeMessage {
  if (!value || typeof value !== "object") return false;
  const message = value as Record<string, unknown>;
  if (message.panel !== undefined) {
    const panel = message.panel as Record<string, unknown> | null;
    if (
      !validRevision(panel?.revision) ||
      !validRevision(panel?.closedEpoch) ||
      !validRevision(panel?.handover)
    ) {
      return false;
    }
  }
  switch (message.type) {
    case "PANEL_SET_VIEW":
      return message.view === "original" || message.view === "translated";
    case "PANEL_SET_LANGUAGES":
      return (
        typeof message.sourceLanguage === "string" &&
        message.sourceLanguage.length <= 32 &&
        typeof message.targetLanguage === "string" &&
        message.targetLanguage.length > 0 &&
        message.targetLanguage.length <= 32
      );
    case "PANEL_SELECT_PLAYER":
      return (
        typeof message.playerId === "string" && message.playerId.length <= 128
      );
    case "PANEL_REQUEST_TRANSLATE":
      return (
        (message.resourceId === undefined || validId(message.resourceId)) &&
        isOptionalBoolean(message.resume)
      );
    case "PANEL_SELECT_SOURCE":
      return (
        (message.kind === "subtitle" || message.kind === "generated") &&
        validId(message.id)
      );
    case "PANEL_DOWNLOAD_MODEL":
    case "PANEL_OPEN_POPUP":
    case "PANEL_CANCEL_JOB":
    case "PANEL_CLOSED_BY_USER":
    case "PANEL_VIDEO_REPLACED":
    case "PAGE_VIDEO_MAY_BE_BACK":
      return true;
    case "PANEL_WATCH_PLAYER":
      return validId(message.playerId);
    case "PANEL_PLAYER_FULLSCREEN":
      return (
        typeof message.active === "boolean" &&
        validRevision(message.handover) &&
        (message.fullscreenIndex === undefined ||
          validRevision(message.fullscreenIndex))
      );
    case "PANEL_SET_POSITION": {
      const pos = message.position as Record<string, unknown> | undefined;
      return (
        typeof pos === "object" &&
        pos !== null &&
        typeof pos.xRatio === "number" &&
        Number.isFinite(pos.xRatio) &&
        typeof pos.yRatio === "number" &&
        Number.isFinite(pos.yRatio) &&
        (pos.width === undefined ||
          (typeof pos.width === "number" && Number.isFinite(pos.width))) &&
        (pos.height === undefined ||
          (typeof pos.height === "number" && Number.isFinite(pos.height))) &&
        (pos.fontSize === undefined ||
          (typeof pos.fontSize === "number" &&
            Number.isFinite(pos.fontSize))) &&
        (pos.fontSizeOffset === undefined ||
          (typeof pos.fontSizeOffset === "number" &&
            Number.isFinite(pos.fontSizeOffset)))
      );
    }
    default:
      return false;
  }
}

const isTime = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

export function isPanelClockMessage(
  value: unknown,
): value is PanelClockMessage {
  if (!value || typeof value !== "object") return false;
  const message = value as Record<string, unknown>;
  const clock = message.clock as Record<string, unknown> | null;
  return (
    message.type === "PANEL_CLOCK" &&
    validId(message.playerId) &&
    (message.event === "check" ||
      (PANEL_CLOCK_EVENTS as readonly unknown[]).includes(message.event)) &&
    typeof clock === "object" &&
    clock !== null &&
    (clock.at === undefined || isTime(clock.at)) &&
    isTime(clock.timeMs) &&
    (clock.durationMs === null || isTime(clock.durationMs)) &&
    isTime(clock.rate) &&
    (clock.rate as number) <= 16 &&
    validRevision(clock.source) &&
    ["live", "paused", "ended", "advancing", "connected"].every(
      (key) => typeof clock[key] === "boolean",
    )
  );
}

export function isRunnerRuntimeMessage(
  value: unknown,
): value is RunnerRuntimeMessage {
  if (!value || typeof value !== "object") return false;
  const message = value as Record<string, unknown>;
  if (message.type === "RUNNER_READY" || message.type === "RUNNER_IDLE_CLOSE") {
    return true;
  }
  if (message.type === "RUNNER_CHECK_ACCESS") {
    return typeof message.origin === "string" && message.origin.length <= 2048;
  }
  if (message.type === "RUNNER_DETECT_LANGUAGE") {
    return typeof message.sample === "string" && message.sample.length <= 8192;
  }
  if (message.type === "RUNNER_GET_STREAM_ID") {
    return validRevision(message.tabId) && validId(message.jobId);
  }
  if (message.type === "RUNNER_READ_PAGE_BLOB") {
    return (
      validRevision(message.tabId) &&
      validId(message.jobId) &&
      validRevision(message.start) &&
      validRevision(message.end) &&
      Number(message.end) > Number(message.start) &&
      Number(message.end) - Number(message.start) <= MAX_PAGE_BLOB_READ_BYTES
    );
  }
  if (message.type === "RUNNER_REPORT_PLAYBACK") {
    return (
      validRevision(message.tabId) &&
      validRevision(message.frameId) &&
      validId(message.playerId) &&
      validId(message.jobId) &&
      typeof message.active === "boolean"
    );
  }
  if (message.type === "RUNNER_CONSENT_ANSWERED") {
    return validRevision(message.tabId);
  }
  if (
    message.type === "RUNNER_FIND_STREAMS" ||
    message.type === "RUNNER_CHECK_PROTECTION"
  ) {
    return (
      validRevision(message.tabId) &&
      validRevision(message.tabRevision) &&
      validId(message.jobId)
    );
  }
  if (message.type === "RUNNER_RESOLVE_TARGET_LANGUAGE") {
    return (
      typeof message.tabId === "number" &&
      Number.isSafeInteger(message.tabId) &&
      message.tabId >= 0 &&
      validRevision(message.tabRevision) &&
      validId(message.jobId) &&
      typeof message.sourceLanguage === "string" &&
      message.sourceLanguage.length > 0 &&
      message.sourceLanguage.length <= 32
    );
  }
  if (message.type === "RUNNER_JOB_UPDATE") {
    return (
      typeof message.tabId === "number" &&
      Number.isSafeInteger(message.tabId) &&
      message.tabId >= 0 &&
      validRevision(message.tabRevision) &&
      validId(message.jobId) &&
      typeof message.status === "string" &&
      [
        "extracting",
        "downloading_stt",
        "generating",
        "detecting_language",
        "downloading_translation",
        "translating",
        "needs_stt_consent",
        "needs_translation_consent",
        "completed",
        "cancelled",
        "error",
      ].includes(message.status)
    );
  }
  return false;
}
