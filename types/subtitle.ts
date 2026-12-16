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

export interface SubtitleEntry {
  id: string;
  url: string;
  name: string;
  format: SubtitleFormat;
  contentType: string;
  detectedAt: number;
  pageOrigin?: string;
  excluded?: true;
}

export interface CachedTranslationPayload {
  readonly sourceTrackRevision: string;
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly routeKind: "direct" | "pivot-en";
  readonly status: "complete" | "partial";
  readonly coveredThroughMs: number;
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
      coveredThroughMs?: number;
      completedChunkIndices?: readonly number[];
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
      type: "SYNC_TAB_PANEL_STATE";
      tabId: number;
      revision: number;
      state: Record<string, unknown>;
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

export type PanelRuntimeMessage =
  | { type: "PANEL_SET_VIEW"; view: "original" | "translated" }
  | {
      type: "PANEL_SET_LANGUAGES";
      sourceLanguage: string;
      targetLanguage: string;
    }
  | { type: "PANEL_SELECT_PLAYER"; playerId: string }
  | { type: "PANEL_REQUEST_TRANSLATE" }
  | { type: "PANEL_CLOSED_BY_USER" }
  | { type: "PANEL_VIDEO_REPLACED" }
  | {
      type: "PANEL_SET_POSITION";
      position: { xRatio: number; yRatio: number };
    };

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
  | "detected"
  | "manual"
  | "translated"
  | "generated";

export type SubtitleTimingProvenance =
  | "source"
  | "accurate"
  | "approximate"
  | "unavailable";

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
