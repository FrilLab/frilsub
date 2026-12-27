export type SubtitleFormat =
  | "srt"
  | "vtt"
  | "ttml"
  | "dfxp"
  | "ass"
  | "ssa"
  | "json"
  | "json3"
  | "srv1"
  | "srv2"
  | "srv3"
  | "smi"
  | "sami"
  | "sbv"
  | "itt"
  | "scc"
  | "mpsub"
  | "xml"
  | "unknown";

/**
 * What fetching (or the page's own `<track kind>`) showed about a detected
 * file. A detected URL alone is not proof of captions, so `undefined` means
 * unverified.
 */
export type SubtitleCandidateStatus =
  | "valid"
  | "chapters"
  | "metadata"
  | "empty"
  | "inaccessible"
  | "invalid"
  | "unrelated";

export type SubtitleLifecycleStage =
  "detected" | "validated" | "associated" | "ready";

export type SubtitleOwnershipEvidence =
  | "explicit_native"
  | "explicit_track_element"
  | "manifest_rendition"
  | "corroborated_media"
  | "unassociated";

export interface SubtitleEntry {
  id: string;
  url: string;
  name: string;
  format: SubtitleFormat;
  contentType: string;
  detectedAt: number;
  pageOrigin?: string;
  /** Optional video player / document association from page discovery. */
  playerId?: string;
  /** Verified player media hash at the time this track was associated. */
  playerMediaKey?: string;
  frameId?: number;
  documentId?: string;
  documentRevision?: number;
  /** Manifest URL when discovered as an HLS/DASH subtitle rendition. */
  manifestUrl?: string;
  language?: string;
  sourceKind?:
    | "network"
    | "track-element"
    | "performance"
    | "native-track"
    | "manifest-rendition";
  /** Present only for in-memory native HTMLVideoElement textTracks with no external URL. */
  nativeTrack?: SubtitleTrack;
  excluded?: true;
  status?: SubtitleCandidateStatus;
  /** Sanitized validation reason code (never URLs or subtitle text). */
  validationReason?: string;
}

export interface CachedTranslationPayload {
  readonly sourceTrackRevision: string;
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly routeKind: "direct" | "pivot-en";
  readonly status: "complete" | "partial";
  readonly failedIds: readonly string[];
  readonly translatedTrack: SubtitleTrack;
  readonly intermediateEnglishTrack?: SubtitleTrack;
  readonly updatedAt: number;
}

export interface GeneratedCacheIdentityPayload {
  readonly sourceType: "detected-resource" | "local-file";
  readonly pageOrigin?: string;
  readonly sourceAudioId: string;
  readonly audioFingerprint: string;
  readonly timelineOffsetMs: number;
  readonly durationMs: number;
  readonly engineId: string;
  readonly modelRevision: string;
  readonly requestedLanguage: string;
  readonly outputLanguage: string;
  readonly playerId?: string;
  readonly playerMediaKey?: string;
  readonly frameId?: number;
  readonly documentId?: string;
  readonly documentRevision?: number;
  readonly timingBasis?: SubtitleTimingBasis;
}

export type ExtensionMessage =
  | { type: "GET_STATE"; tabId: number }
  | { type: "GET_CONTENT"; tabId: number; id: string }
  | { type: "AUTHORIZE_AUDIO_FETCH"; tabId: number; id: string }
  | {
      type: "SAVE_GENERATED_TRANSCRIPT";
      tabId: number;
      revision: number;
      track: SubtitleTrack;
      filename: string;
      cacheIdentity?: GeneratedCacheIdentityPayload;
      status?: "complete" | "partial";
      completedRanges?: readonly (readonly [number, number])[];
      failedChunkIndices?: readonly number[];
    }
  | {
      type: "UPDATE_GENERATED_EDIT";
      tabId: number;
      revision: number;
      id: string;
      editedTrack: SubtitleTrack | null;
    }
  | {
      type: "SAVE_GENERATED_TRANSLATION";
      tabId: number;
      revision: number;
      id: string;
      entry: CachedTranslationPayload;
    }
  | {
      type: "REMOVE_GENERATED_TRANSCRIPT";
      tabId: number;
      revision: number;
      id: string;
    }
  | {
      type: "CLEAR_GENERATED_TRANSCRIPTS";
      tabId: number;
      revision: number;
    }
  | {
      type: "REGISTER_DISCOVERED_PAGE_MEDIA";
      tabId: number;
      revision: number;
      documentId: string;
      focused?: boolean;
      players: readonly Record<string, unknown>[];
      trackElements: readonly {
        playerId: string;
        playerMediaKey?: string;
        frameId?: number;
        src: string;
        label: string;
        srclang: string;
        isDefault: boolean;
        kind?: "chapters" | "metadata";
      }[];
      nativeTracks: readonly {
        id: string;
        playerId: string;
        playerMediaKey?: string;
        frameId?: number;
        documentId: string;
        label: string;
        language: string;
        cues: readonly { startMs: number; endMs: number; text: string }[];
      }[];
      directVideoMedia: readonly {
        playerId: string;
        frameId?: number;
        url: string;
      }[];
      resources: readonly {
        url: string;
        contentType?: string;
        frameId?: number;
        initiatorType?: string;
      }[];
    }
  | {
      type: "SELECT_SUBTITLE_SOURCE";
      tabId: number;
      revision: number;
      sourceKind: "detected" | "generated" | "native";
      sourceId: string;
      filename: string;
      recognizedTrack: SubtitleTrack;
      editedTrack?: SubtitleTrack | null;
      detectedSourceLanguage?: string;
      playerId?: string | null;
    }
  | {
      type: "CLEAR_SUBTITLE_SELECTION";
      tabId: number;
      revision: number;
    }
  | {
      type: "UPDATE_SUBTITLE_EDIT";
      tabId: number;
      revision: number;
      sourceId: string;
      editedTrack: SubtitleTrack | null;
    }
  | {
      type: "SET_TAB_LANGUAGES";
      tabId: number;
      revision: number;
      sourceLanguage: string;
      targetLanguage: string;
      targetManual?: boolean;
    }
  | {
      type: "SET_TAB_VIEW";
      tabId: number;
      revision: number;
      view: "original" | "translated";
    }
  /** Hears the tab, after a click on a button that says so. */
  | {
      type: "START_TAB_LISTENING";
      tabId: number;
      revision: number;
      /** From the click itself, where an offscreen document will listen. */
      streamId?: string;
      /** The button named the size of the speech model. */
      allowSttModelDownload?: boolean;
    }
  /** Consent to the speech model download for the job waiting on it. */
  | { type: "CONFIRM_STT_CONSENT"; tabId: number; jobId: string }
  | {
      type: "SELECT_TAB_PLAYER";
      tabId: number;
      revision: number;
      playerId: string | null;
      players?: readonly Record<string, unknown>[];
    }
  | {
      type: "SET_PANEL_VISIBILITY";
      tabId: number;
      revision: number;
      open: boolean;
      playerId?: string | null;
      players?: readonly Record<string, unknown>[];
    }
  | {
      type: "START_TAB_GENERATION";
      tabId: number;
      revision: number;
      resourceId: string;
      sourceLanguage: string;
      targetLanguage: string;
      withTranslation: boolean;
      allowSttModelDownload?: boolean;
      allowTranslationDownload?: boolean;
      priorityStartMs?: number;
      playerId?: string | null;
    }
  | {
      type: "START_TAB_PRIMARY_ACTION";
      tabId: number;
      revision: number;
      /** Skip subtitle files: the user asked for subtitles from the audio. */
      preferAudio?: boolean;
      /** The button named the size of the speech model. */
      allowSttModelDownload?: boolean;
      /** True when user activation in the popup already prepared/authorized translation download. */
      allowTranslationDownload?: boolean;
    }
  | {
      type: "RECOVER_TAB_RELOAD";
      tabId: number;
      revision: number;
      /** True when initiated by the user's explicit contextual reload click. */
      manual?: boolean;
    }
  | {
      type: "START_TAB_TRANSLATION";
      tabId: number;
      revision: number;
      allowTranslationDownload?: boolean;
      focusRunnerForConsent?: boolean;
      preserveView?: boolean;
    }
  | {
      type: "REQUEST_TAB_EXPORT";
      tabId: number;
      revision: number;
      format: SubtitleExportFormat;
      view: "original" | "translated";
      allowSttModelDownload?: boolean;
      allowTranslationDownload?: boolean;
    }
  | {
      type: "CLEAR_EXPORT_INTENT";
      tabId: number;
      revision?: number;
      intentId?: string;
    }
  | {
      type: "CANCEL_TAB_JOB";
      tabId: number;
      revision?: number;
      jobId?: string;
    }
  | { type: "STOP_DETECTION"; tabId: number }
  | {
      type: "BEGIN_ACTIVATION";
      tabId: number;
      origin: string;
      id: string;
    }
  | { type: "FINISH_ACTIVATION"; tabId: number; id: string }
  | { type: "CANCEL_ACTIVATION"; tabId: number; id: string };

/** Finished part of a generation job, returned when the user cancels it. */
export interface CancelledGeneration {
  recognizedTrack: SubtitleTrack;
  filename: string;
  cacheIdentity?: GeneratedCacheIdentityPayload;
  completedRanges: readonly (readonly [number, number])[];
  failedChunkIndices: readonly number[];
  continuesId?: string;
  translation?: CachedTranslationPayload;
}

/** Job text as a message key: an offscreen document cannot localize. */
export interface RunnerProgressText {
  readonly key?: string;
  readonly sub?: string;
  /** Numbers and names shown after the localized label. */
  readonly detail?: string;
}

/** The engine asks an open popup whether it is getting a translation model. */
export interface PopupTranslationPreparationRequest {
  readonly type: "POPUP_TRANSLATION_PREPARATION";
}

/**
 * The service worker asks an open popup for a tab's sound. Chrome ties the ID
 * to the process that asks, and only FrilSub's pages share the isolated one.
 */
export interface PopupStreamIdRequest {
  readonly type: "POPUP_GET_STREAM_ID";
  readonly tabId: number;
}

export type RunnerRuntimeMessage =
  | { type: "RUNNER_READY" }
  /** Whether the user lets FrilSub read from this origin. */
  | { type: "RUNNER_CHECK_ACCESS"; origin: string }
  /** Tells the language of subtitle text, on the device and without a model. */
  | { type: "RUNNER_DETECT_LANGUAGE"; sample: string }
  | { type: "RUNNER_GET_STREAM_ID"; tabId: number; jobId: string }
  /** A part of the file that the job's own player shows from the page. */
  | {
      type: "RUNNER_READ_PAGE_BLOB";
      tabId: number;
      jobId: string;
      start: number;
      end: number;
    }
  | {
      type: "RUNNER_REPORT_PLAYBACK";
      tabId: number;
      frameId: number;
      playerId: string;
      jobId: string;
      active: boolean;
    }
  | { type: "RUNNER_IDLE_CLOSE" }
  /** The user answered a consent card; return them to their video tab. */
  | { type: "RUNNER_CONSENT_ANSWERED"; tabId: number }
  /** Asks for the streams of the page that the job listens to. */
  | {
      type: "RUNNER_FIND_STREAMS";
      tabId: number;
      tabRevision: number;
      jobId: string;
    }
  /** Asks whether what the job listens to turned out to be protected. */
  | {
      type: "RUNNER_CHECK_PROTECTION";
      tabId: number;
      tabRevision: number;
      jobId: string;
    }
  | {
      type: "RUNNER_RESOLVE_TARGET_LANGUAGE";
      tabId: number;
      tabRevision: number;
      jobId: string;
      sourceLanguage: string;
    }
  | {
      type: "RUNNER_JOB_UPDATE";
      tabId: number;
      tabRevision: number;
      jobId: string;
      playerId?: string | null;
      status:
        | "extracting"
        | "downloading_stt"
        | "generating"
        | "detecting_language"
        | "downloading_translation"
        | "translating"
        | "needs_stt_consent"
        | "needs_translation_consent"
        | "completed"
        | "cancelled"
        | "error";
      progress?: RunnerProgressText;
      /** Share of the whole running job, translation included. */
      percent?: number | null;
      /** What the user must do for the job to go on; `null` clears it. */
      noticeKey?: string | null;
      completedDurationMs?: number;
      totalDurationMs?: number;
      completedUnits?: number;
      totalUnits?: number;
      failedUnits?: number;
      downloadPercent?: number;
      hasGaps?: boolean;
      detectedSourceLanguage?: string;
      filename?: string;
      recognizedTrack?: SubtitleTrack;
      translatedTrack?: SubtitleTrack | null;
      /** Incremental cue text deltas merged by background without re-sending the entire track. */
      translatedCueDeltas?: readonly { id: string; text: string }[];
      intermediateEnglishTrack?: SubtitleTrack | null;
      translationRouteKind?: "direct" | "pivot-en";
      translationFailedIds?: readonly string[];
      translationStage?:
        | "idle"
        | "preparing"
        | "download_required"
        | "downloading"
        | "processing"
        | "partially_completed"
        | "completed"
        | "cancelled"
        | "unsupported"
        | "failed"
        | "skipped_same_language";
      translationErrorKey?: string;
      cacheIdentity?: GeneratedCacheIdentityPayload;
      /** Recognized or silent media time, without the timeline offset. */
      completedRanges?: readonly (readonly [number, number])[];
      timelineOffsetMs?: number;
      failedChunkIndices?: readonly number[];
      continuesId?: string;
      isPartial?: boolean;
      /** Store what is finished now, so that little is lost if the job ends. */
      checkpoint?: boolean;
      pendingModelSizeBytes?: number;
      pendingRouteKind?: "direct" | "pivot-en";
      errorCode?: string;
      errorKey?: string;
      /** A `FailureStage`: where the job stopped. Checked by the background. */
      failedStage?: string;
    };

/** The state a panel shows, sent along with everything it asks for. */
export interface PanelIdentity {
  readonly revision: number;
  readonly closedEpoch: number;
  readonly handover: number;
}

export type PanelRuntimeMessage = { panel?: PanelIdentity } & PanelRequest;

type PanelRequest =
  | { type: "PANEL_SET_VIEW"; view: "original" | "translated" }
  | {
      type: "PANEL_SET_LANGUAGES";
      sourceLanguage: string;
      targetLanguage: string;
      targetManual?: boolean;
    }
  | { type: "PANEL_SELECT_PLAYER"; playerId: string }
  | {
      type: "PANEL_REQUEST_TRANSLATE";
      /** The media file the user chose, when FrilSub cannot tell. */
      resourceId?: string;
      /** Makes the missing part of unfinished subtitles. */
      resume?: boolean;
    }
  | { type: "PANEL_SELECT_SOURCE"; kind: "subtitle" | "generated"; id: string }
  | { type: "PANEL_DOWNLOAD_MODEL" }
  | { type: "PANEL_OPEN_POPUP" }
  | { type: "PANEL_CANCEL_JOB" }
  | { type: "PANEL_CLOSED_BY_USER" }
  | { type: "PANEL_VIDEO_REPLACED" }
  | { type: "PAGE_VIDEO_MAY_BE_BACK" }
  /** The panel on the page itself needs the clock of a player in a frame. */
  | { type: "PANEL_WATCH_PLAYER"; playerId: string }
  /** That player is fullscreen, so the panel must be shown in its frame. */
  | {
      type: "PANEL_PLAYER_FULLSCREEN";
      active: boolean;
      /** Number of this change; see `TabPanelState.panelHandover`. */
      handover: number;
      /** Place of the frame that fills the screen among the page's frames. */
      fullscreenIndex?: number;
    }
  | {
      type: "PANEL_SET_POSITION";
      position: {
        xRatio: number;
        yRatio: number;
        width?: number;
        height?: number;
        fontSize?: number;
        fontSizeOffset?: number;
      };
    };

/**
 * Where a player in a frame is, for the panel shown on the page itself. It
 * carries no address and no subtitle text.
 */
export interface PanelClock {
  /** `Date.now()` when it was read; the same clock in every page. */
  readonly at?: number;
  readonly timeMs: number;
  /** `null` while unknown; broadcasts are `live`. */
  readonly durationMs: number | null;
  readonly live: boolean;
  readonly paused: boolean;
  readonly ended: boolean;
  /** Time is moving: playing, not seeking and not waiting for data. */
  readonly advancing: boolean;
  readonly rate: number;
  /** Counts the media sources the player had; 0 while it has none. */
  readonly source: number;
  readonly connected: boolean;
}

export const PANEL_CLOCK_EVENTS = [
  "timeupdate",
  "seeking",
  "seeked",
  "play",
  "playing",
  "pause",
  "waiting",
  "ratechange",
  "durationchange",
  "loadedmetadata",
  "loadeddata",
  "loadstart",
  "emptied",
  "ended",
] as const;

export interface PanelClockMessage {
  readonly type: "PANEL_CLOCK";
  readonly playerId: string;
  /** The media event it reports, or "check" for a regular check. */
  readonly event: (typeof PANEL_CLOCK_EVENTS)[number] | "check";
  readonly clock: PanelClock;
}

export interface SubtitleContent {
  text: string;
  base64: string;
  contentType: string;
  filename: string;
}

// Only parsed text and original bytes leave the worker after validation.
export type SubtitlePreviewContent = Omit<SubtitleContent, "text"> & {
  extractedText: string | null;
  track?: SubtitleTrack;
};

export type SubtitleTrackOrigin =
  "detected" | "manual" | "translated" | "generated";

export type SubtitleTimingProvenance =
  "source" | "accurate" | "approximate" | "unavailable";

export type SubtitleTimingBasis = "media-time" | "local-file-time";

export interface GeneratedSubtitleMetadata {
  readonly engineId: string;
  readonly sourceAudioId: string;
  readonly sourceAudioName: string;
  readonly sourceType: "detected-resource" | "local-file";
  readonly timingProvenance: SubtitleTimingProvenance;
  readonly timingBasis: SubtitleTimingBasis;
  readonly timelineOffsetMs: number;
  readonly partialFailureCount: number;
  readonly generatedAt: number;
  /** How speech language was chosen: automatic acoustic detection or manual override. */
  readonly languageMode?: "auto" | "manual";
  /** Requested speech input setting (`"auto"` or an explicit language code). */
  readonly requestedLanguage?: string;
  /** Acoustically detected language when automatic detection ran. */
  readonly detectedLanguage?: string;
  /** Softmax probability from the model's acoustic language head, when supplied. */
  readonly detectedLanguageProbability?: number;
  /** True when detection probability was low, close to a runner-up, or mixed across chunks. */
  readonly languageUncertain?: boolean;
  /** Actual speech language passed to the STT decoder for the output transcript. */
  readonly outputLanguage?: string;
}

export type SubtitleDiagnosticCode =
  | "malformed_timestamp"
  | "missing_timestamp"
  | "missing_end_timestamp"
  | "reordered_cues"
  | "untimed_fallback";

export interface SubtitleDiagnostic {
  readonly code: SubtitleDiagnosticCode;
  readonly sourceIndex?: number;
  readonly message: string;
}

export interface SubtitleOriginalRef {
  readonly trackId: string;
  readonly format: SubtitleFormat;
  readonly filename?: string;
  readonly contentType?: string;
  readonly language?: string;
  /** Immutable base64 snapshot of the original response bytes. */
  readonly base64?: string;
}

export interface TimedSubtitleCue {
  /** Stable deterministic cue identifier within the track. */
  readonly id: string;
  /** 0-based position of the cue in original parsed source order. */
  readonly sourceIndex: number;
  /** Optional source cue label (for example a WebVTT cue ID or SRT index). */
  readonly sourceCueId?: string;
  /** Non-negative integer start timestamp in milliseconds. */
  readonly startMs: number;
  /** Non-negative integer end timestamp in milliseconds (>= startMs), or null if absent in source. */
  readonly endMs: number | null;
  /** Normalized plain dialogue text for this cue. */
  readonly text: string;
}

export interface SubtitleTrackBase {
  readonly id: string;
  readonly origin: SubtitleTrackOrigin;
  readonly edited?: true;
  readonly format: SubtitleFormat;
  readonly language?: string;
  readonly sourceLanguage?: string;
  readonly sourceTrackId?: string;
  readonly translationRoute?: "direct" | "pivot-en";
  readonly original?: SubtitleOriginalRef;
  readonly generated?: GeneratedSubtitleMetadata;
  readonly plainText: string;
  readonly diagnostics: readonly SubtitleDiagnostic[];
}

export interface TimedSubtitleTrack extends SubtitleTrackBase {
  readonly timing: "timed";
  readonly cues: readonly TimedSubtitleCue[];
}

export interface UntimedSubtitleTrack extends SubtitleTrackBase {
  readonly timing: "untimed";
}

export type SubtitleTrack = TimedSubtitleTrack | UntimedSubtitleTrack;

export type SubtitleTrackParseResult =
  | {
      readonly kind: "timed";
      readonly track: TimedSubtitleTrack;
      readonly text: string;
    }
  | {
      readonly kind: "untimed";
      readonly track: UntimedSubtitleTrack;
      readonly text: string;
    }
  | { readonly kind: "thumbnail"; readonly text: null }
  | { readonly kind: "unreadable"; readonly text: null };

export type SubtitleExportFormat = "txt" | "srt" | "vtt";

export type SubtitleSerializationErrorCode =
  | "untimed_track"
  | "empty_track"
  | "invalid_cue_timing"
  | "missing_end_timestamp"
  | "mismatched_bilingual_tracks";

export interface SubtitleSerializationOptions {
  readonly secondaryTrack?: SubtitleTrack;
  readonly bilingualSeparator?: string;
  readonly includeVttLanguageHeader?: boolean;
}

export type SubtitleSerializationResult =
  | {
      readonly ok: true;
      readonly format: SubtitleExportFormat;
      readonly content: string;
      readonly mimeType: string;
    }
  | {
      readonly ok: false;
      readonly format: SubtitleExportFormat;
      readonly error: SubtitleSerializationErrorCode;
      readonly message: string;
      readonly cueId?: string;
    };
