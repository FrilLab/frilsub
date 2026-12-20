import type { AudioResourceSummary } from "../../types/audio";
import type {
  SubtitleCandidateStatus,
  SubtitleEntry,
  SubtitleTrackParseResult,
} from "../../types/subtitle";
import { canListenToPlayer } from "../audio/tab-audio";
import type { MediaAvailabilityState } from "./media-association";
import type { VideoPlayer } from "./players";

/** Where a subtitle job stopped, shown to the user next to the error. */
export type FailureStage =
  | "player"
  | "acquisition"
  | "permission"
  | "model"
  | "decoding"
  | "recognition"
  | "translation";

export const FAILURE_STAGES: readonly FailureStage[] = [
  "player",
  "acquisition",
  "permission",
  "model",
  "decoding",
  "recognition",
  "translation",
];

export function isFailureStage(value: unknown): value is FailureStage {
  return (FAILURE_STAGES as readonly unknown[]).includes(value);
}

const STAGE_BY_ERROR: Readonly<Record<string, FailureStage>> = {
  playerUnavailable: "player",
  permissionDenied: "permission",
  permissionUnavailable: "permission",
  audioUnavailable: "acquisition",
  audioUnsupportedStream: "acquisition",
  audioTooLarge: "acquisition",
  audioTooLong: "acquisition",
  timeout: "acquisition",
  http403: "acquisition",
  http404: "acquisition",
  http429: "acquisition",
  http500: "acquisition",
  listenFailed: "acquisition",
  listenNeedsClick: "acquisition",
  listenOtherVideo: "acquisition",
  mediaNotAudio: "acquisition",
  mediaUnsupportedDrm: "acquisition",
  mediaUnsupportedLive: "acquisition",
  mediaUnsupportedSegmented: "acquisition",
  audioUnsupportedCodec: "decoding",
  audioDecoderUnavailable: "decoding",
  audioEmpty: "decoding",
  sttUnavailable: "model",
  sttIntegrityFailed: "model",
  sttFailed: "recognition",
  sttNoSpeech: "recognition",
  sttLanguageRequired: "recognition",
  audioTrackChoiceNeeded: "recognition",
  languageUndetermined: "recognition",
  translationFailed: "translation",
  translationRouteUnavailable: "translation",
  translationRouteSameLanguage: "translation",
  translationUnsupportedBrowser: "translation",
};

/** The stage an error key belongs to, or the stage the job had reached. */
export function failureStageFor(
  errorKey: string | undefined,
  reached?: FailureStage,
): FailureStage | undefined {
  if (reached === "model" && errorKey === "sttFailed") return "model";
  return (errorKey ? STAGE_BY_ERROR[errorKey] : undefined) ?? reached;
}

/**
 * Message key for a failed subtitle job. Server errors from reading the media
 * file get media wording; the shared keys name the subtitle server.
 */
export function jobErrorMessageKey(errorKey: string): string {
  return /^http\d{3}$/.test(errorKey) || errorKey === "timeout"
    ? "mediaServerRefused"
    : errorKey;
}

/** Stage of the generation that last failed in this tab, if it failed. */
export function lastFailureStageOf(
  state:
    | {
        readonly generationStatus: {
          readonly state: string;
          readonly errorKey?: string;
          readonly failedStage?: FailureStage;
        };
      }
    | null
    | undefined,
): FailureStage | undefined {
  if (state?.generationStatus.state !== "error") return undefined;
  return failureStageFor(
    state.generationStatus.errorKey,
    state.generationStatus.failedStage,
  );
}

/** A failure that listening to the tab can get around. */
export function isAcquisitionFailure(stage: FailureStage | undefined): boolean {
  return stage === "acquisition" || stage === "decoding";
}

/**
 * What fetched subtitle content turned out to be. Thumbnail sprites are
 * reported separately so they can be dropped as before.
 */
export function statusForParsedSubtitle(
  result: SubtitleTrackParseResult,
): SubtitleCandidateStatus | "thumbnail" {
  if (result.kind === "thumbnail") return "thumbnail";
  if (result.kind === "unreadable") return "empty";
  const cues = result.track.timing === "timed" ? result.track.cues : [];
  if (cues.length > 0 && cues.every((cue) => isStructuredData(cue.text))) {
    return "metadata";
  }
  return result.text.trim() ? "valid" : "empty";
}

/**
 * Cue text that is a JSON object or array. Bracketed captions such as
 * "[Music]" are not JSON, so they stay captions.
 */
function isStructuredData(text: string): boolean {
  const trimmed = text.trim();
  if (!/^[[{]/.test(trimmed)) return false;
  try {
    const value: unknown = JSON.parse(trimmed);
    return typeof value === "object" && value !== null;
  } catch {
    return false;
  }
}

/** Captions FrilSub has read, or that the player already holds in memory. */
export function isUsableSubtitle(entry: SubtitleEntry): boolean {
  if (entry.sourceKind === "native-track") return Boolean(entry.nativeTrack);
  return entry.status === "valid";
}

/** Candidates nobody has shown to be something other than captions. */
export function mayBeCaptions(entry: SubtitleEntry): boolean {
  return entry.status === undefined || isUsableSubtitle(entry);
}

export type AudioAction =
  /** Read the media directly. `resource` is absent until the page is inspected. */
  | { readonly kind: "generate"; readonly resource?: AudioResourceSummary }
  /** Several media files may belong to the player; the user picks one. */
  | {
      readonly kind: "select";
      readonly candidates: readonly AudioResourceSummary[];
      /** None of them has to be right, so listening stays possible. */
      readonly canListen: boolean;
    }
  /** Hear the tab, after its own consent and start button. */
  | { readonly kind: "listen" }
  | { readonly kind: "unsupported"; readonly reason: "drm" | "live" }
  | { readonly kind: "none" };

/**
 * Names a player's current media, for remembering that a search for its source
 * found no certain answer.
 */
export function playerSourceKey(player: VideoPlayer): string {
  return player.srcHash ?? player.id;
}

function foundUnsupportedIn(
  state: Parameters<typeof lastFailureStageOf>[0],
): "drm" | "live" | undefined {
  if (state?.generationStatus.state !== "error") return undefined;
  if (state.generationStatus.errorKey === "mediaUnsupportedDrm") return "drm";
  if (state.generationStatus.errorKey === "mediaUnsupportedLive") return "live";
  return undefined;
}

/** The parts of the tab's state that decide about the audio action. */
export function audioActionHistory(
  state:
    | (Parameters<typeof lastFailureStageOf>[0] & {
        readonly unmatchedSource?: string;
      })
    | null
    | undefined,
) {
  return {
    lastFailureStage: lastFailureStageOf(state),
    foundUnsupported: foundUnsupportedIn(state),
    unmatchedSource: state?.unmatchedSource,
  };
}

/**
 * The one audio action for a player, shared by the popup, the panel and the
 * background: read the media when possible, otherwise offer to listen.
 * Subtitle candidates never take part; they are a separate choice.
 */
export function resolveAudioAction(params: {
  readonly mediaAvailability: MediaAvailabilityState;
  readonly selectedPlayer: VideoPlayer | null | undefined;
  /** Stage of the last failed attempt for this player, if any. */
  readonly lastFailureStage?: FailureStage | undefined;
  /** The last attempt found that the media is encrypted or live. */
  readonly foundUnsupported?: "drm" | "live" | undefined;
  /** `playerSourceKey` of media whose source could not be told with certainty. */
  readonly unmatchedSource?: string | undefined;
}): AudioAction {
  const { mediaAvailability: avail, selectedPlayer } = params;
  if (avail.kind === "unsupported_drm" || selectedPlayer?.drmProtected) {
    return { kind: "unsupported", reason: "drm" };
  }
  if (avail.kind === "unsupported_live" || selectedPlayer?.isLive) {
    return { kind: "unsupported", reason: "live" };
  }
  if (params.foundUnsupported) {
    // Such media is not listened to either. Another file can be chosen.
    return avail.kind === "ambiguous" && avail.candidates.length > 1
      ? { kind: "select", candidates: avail.candidates, canListen: false }
      : { kind: "unsupported", reason: params.foundUnsupported };
  }
  const listenable = canListenToPlayer(selectedPlayer);
  if (listenable && isAcquisitionFailure(params.lastFailureStage)) {
    return { kind: "listen" };
  }
  if (avail.kind === "accessible") {
    return { kind: "generate", resource: avail.resource };
  }
  // The page alone does not tell: look for the source once, when asked to.
  if (
    selectedPlayer?.srcKind === "blob" &&
    (avail.kind === "ambiguous" || avail.kind === "unresolved") &&
    params.unmatchedSource !== playerSourceKey(selectedPlayer)
  ) {
    return { kind: "generate" };
  }
  if (avail.kind === "ambiguous") {
    return {
      kind: "select",
      candidates: avail.candidates,
      canListen: listenable,
    };
  }
  if (listenable) return { kind: "listen" };
  // No player found yet (not inspected, or still loading): the action looks again.
  if (!selectedPlayer) return { kind: "generate" };
  return { kind: "none" };
}

/**
 * What the panel says when it has no subtitles, and whether its button may
 * look for them. The panel cannot start listening (that needs the popup's
 * consent), so it points there. Unchecked files still let it look for captions.
 */
export function panelHintForAudioAction(
  action: AudioAction,
  options: { readonly hasOriginal: boolean; readonly hasCandidates: boolean },
): {
  readonly hintKind: "can_generate" | "unsupported_stream" | "no_subtitles";
  readonly canGenerateAudio: boolean;
} {
  if (action.kind === "generate" || action.kind === "select") {
    return { hintKind: "can_generate", canGenerateAudio: !options.hasOriginal };
  }
  return {
    hintKind: action.kind === "listen" ? "unsupported_stream" : "no_subtitles",
    canGenerateAudio: !options.hasOriginal && options.hasCandidates,
  };
}
