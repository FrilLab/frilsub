import type {
  SubtitleCandidateStatus,
  SubtitleEntry,
  SubtitleLifecycleStage,
  SubtitleOwnershipEvidence,
  SubtitleTrack,
  SubtitleTrackParseResult,
} from "../../types/subtitle";
import type { VideoPlayer } from "../video/players";

/**
 * Sanitized subtitle validation reasons. Never include URLs, tokens, or
 * subtitle cue contents.
 */
export type SubtitleValidationReason =
  | "ok"
  | "thumbnail"
  | "chapters"
  | "metadata"
  | "empty"
  | "html_payload"
  | "json_payload"
  | "invalid_format"
  | "invalid_timestamps"
  | "timeline_incompatible"
  | "inaccessible"
  | "different_player"
  | "media_identity_changed"
  | "different_frame"
  | "different_document"
  | "stale_revision"
  | "belongs_to_other_player"
  | "unverified_ownership";

export interface SubtitleContentValidation {
  readonly valid: boolean;
  readonly status: SubtitleCandidateStatus | "thumbnail";
  readonly reason: SubtitleValidationReason;
  readonly timelineCompatible: boolean;
}

export interface SubtitleOwnershipContext {
  readonly selectedPlayer: VideoPlayer | null | undefined;
  readonly allPlayers?: readonly VideoPlayer[];
  readonly tabUrl?: string | null;
  readonly documentId?: string | null;
  readonly documentRevision?: number | undefined;
  readonly verifiedManifestUrls?: ReadonlySet<string>;
  readonly otherPlayerTrackUrls?: ReadonlySet<string>;
}

export interface SubtitleOwnershipResult {
  readonly owned: boolean;
  readonly eligibleForListing: boolean;
  readonly evidence: SubtitleOwnershipEvidence;
  readonly reason: SubtitleValidationReason;
}

export interface SubtitleEvaluation {
  readonly stage: SubtitleLifecycleStage;
  readonly ownership: SubtitleOwnershipResult;
  readonly content: SubtitleContentValidation | null;
  readonly readyForAutoSelect: boolean;
  readonly reason: SubtitleValidationReason;
}

/**
 * Cue text that is a JSON object or array. Bracketed captions such as
 * "[Music]" are not JSON, so they stay captions.
 */
export function isStructuredJsonCue(text: string): boolean {
  const trimmed = text.trim();
  if (!/^[[{]/.test(trimmed)) return false;
  try {
    const value: unknown = JSON.parse(trimmed);
    return typeof value === "object" && value !== null;
  } catch {
    return false;
  }
}

/** Detects an HTML error page or markup document served in place of captions. */
export function isHtmlPayload(raw: string): boolean {
  const sample = raw
    .replace(/^\uFEFF/, "")
    .trimStart()
    .slice(0, 512);
  return /^<(?:!doctype\s+html|html|head|body|script|title|meta|svg)\b/i.test(
    sample,
  );
}

/** Detects WebVTT header `Kind: chapters|metadata|descriptions`. */
export function detectVttHeaderNonCaptionKind(
  raw: string,
): "chapters" | "metadata" | null {
  const text = raw
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .trimStart();
  if (!/^WEBVTT(?:[ \t].*)?(?:\n|$)/.test(text)) return null;
  const header = text.split(/\n[ \t]*\n+/, 1)[0] ?? "";
  for (const line of header.split("\n").slice(1)) {
    const match = /^Kind:[ \t]*(\S+)/i.exec(line.trim());
    if (!match?.[1]) continue;
    const kind = match[1].toLowerCase();
    if (kind === "chapters") return "chapters";
    if (kind === "metadata" || kind === "descriptions") return "metadata";
  }
  return null;
}

function isThumbnailCueText(cue: string): boolean {
  if (/\s|[<>]/.test(cue)) return false;
  const hash = cue.indexOf("#");
  if (hash < 0) return false;
  const path = cue.slice(0, hash).split("?", 1)[0] ?? "";
  if (!/\.(?:jpe?g|png|webp|avif|gif)$/i.test(path)) return false;
  const fragment = /^#xywh=(?:pixel:|percent:)?\d+,\d+,(\d+),(\d+)$/i.exec(
    cue.slice(hash),
  );
  return !!fragment && Number(fragment[1]) > 0 && Number(fragment[2]) > 0;
}

/**
 * Checks whether a timed subtitle track's cues are compatible with the
 * selected player's actual duration.
 *
 * Partial captions and legitimate silence (leading, middle, or trailing) are
 * always supported: the final cue is NEVER required to match video duration.
 * Duration alone never establishes ownership; this check only rejects tracks
 * whose timeline clearly exceeds or falls outside the selected video.
 */
export function isSubtitleTimelineCompatible(
  track: SubtitleTrack,
  playerDurationMs: number | null | undefined,
): { readonly compatible: boolean; readonly reason: SubtitleValidationReason } {
  if (
    track.timing !== "timed" ||
    track.cues.length === 0 ||
    playerDurationMs === null ||
    playerDurationMs === undefined ||
    !Number.isFinite(playerDurationMs) ||
    playerDurationMs <= 0
  ) {
    return { compatible: true, reason: "ok" };
  }

  let minStartMs = Number.POSITIVE_INFINITY;
  let maxStartMs = 0;
  let cuesStartingPastEnd = 0;
  const startBoundaryTolMs = Math.max(
    5_000,
    Math.round(playerDurationMs * 0.05),
  );
  const overshootTolMs = Math.max(10_000, Math.round(playerDurationMs * 0.15));
  const extremeOvershootTolMs = Math.max(
    30_000,
    Math.round(playerDurationMs * 0.5),
  );

  for (const cue of track.cues) {
    if (cue.startMs < minStartMs) minStartMs = cue.startMs;
    if (cue.startMs > maxStartMs) maxStartMs = cue.startMs;
    if (cue.startMs > playerDurationMs + startBoundaryTolMs) {
      cuesStartingPastEnd += 1;
    }
  }

  // Every cue starts after the video already finished.
  if (minStartMs > playerDurationMs + startBoundaryTolMs) {
    return { compatible: false, reason: "timeline_incompatible" };
  }

  // A significant share of cues (or an extreme cue tail) extends far past the video.
  if (
    maxStartMs > playerDurationMs + overshootTolMs &&
    (cuesStartingPastEnd / track.cues.length >= 0.2 ||
      maxStartMs > playerDurationMs + extremeOvershootTolMs)
  ) {
    return { compatible: false, reason: "timeline_incompatible" };
  }

  return { compatible: true, reason: "ok" };
}

/** Validates cue timestamps on a timed track. */
export function hasValidTimedCues(track: SubtitleTrack): boolean {
  if (track.timing !== "timed") return track.plainText.trim().length > 0;
  if (track.cues.length === 0) return false;
  let validCount = 0;
  for (const cue of track.cues) {
    if (
      !Number.isSafeInteger(cue.startMs) ||
      cue.startMs < 0 ||
      (cue.endMs !== null &&
        (!Number.isSafeInteger(cue.endMs) || cue.endMs < cue.startMs))
    ) {
      return false;
    }
    if (cue.text.trim()) validCount += 1;
  }
  return validCount > 0;
}

/**
 * Validates parsed subtitle content (format, non-empty dialogue, non-HTML,
 * non-JSON metadata, non-thumbnail, valid timestamps, and optional timeline
 * compatibility against the selected video's duration).
 */
export function validateParsedSubtitleContent(
  result: SubtitleTrackParseResult,
  options: {
    readonly rawText?: string;
    readonly playerDurationMs?: number | null | undefined;
  } = {},
): SubtitleContentValidation {
  if (options.rawText) {
    if (isHtmlPayload(options.rawText)) {
      return {
        valid: false,
        status: "invalid",
        reason: "html_payload",
        timelineCompatible: false,
      };
    }
    const vttNonCaption = detectVttHeaderNonCaptionKind(options.rawText);
    if (vttNonCaption) {
      return {
        valid: false,
        status: vttNonCaption,
        reason: vttNonCaption,
        timelineCompatible: false,
      };
    }
  }

  if (result.kind === "thumbnail") {
    return {
      valid: false,
      status: "thumbnail",
      reason: "thumbnail",
      timelineCompatible: false,
    };
  }

  if (result.kind === "unreadable") {
    if (options.rawText) {
      const trimmed = options.rawText.replace(/^\uFEFF/, "").trim();
      if (/^[[{]/.test(trimmed)) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          if (typeof parsed === "object" && parsed !== null) {
            return {
              valid: false,
              status: "metadata",
              reason: "json_payload",
              timelineCompatible: false,
            };
          }
        } catch {
          // Not valid JSON; treat as empty/unreadable below.
        }
      }
    }
    return {
      valid: false,
      status: "empty",
      reason: "empty",
      timelineCompatible: false,
    };
  }

  const { track } = result;
  if (typeof result.text !== "string" || !result.text.trim()) {
    return {
      valid: false,
      status: "empty",
      reason: "empty",
      timelineCompatible: false,
    };
  }

  if (track.timing === "timed") {
    if (!hasValidTimedCues(track)) {
      return {
        valid: false,
        status: "invalid",
        reason: "invalid_timestamps",
        timelineCompatible: false,
      };
    }
    if (track.cues.every((cue) => isThumbnailCueText(cue.text))) {
      return {
        valid: false,
        status: "thumbnail",
        reason: "thumbnail",
        timelineCompatible: false,
      };
    }
    if (track.cues.every((cue) => isStructuredJsonCue(cue.text))) {
      return {
        valid: false,
        status: "metadata",
        reason: "metadata",
        timelineCompatible: false,
      };
    }
  } else if (isStructuredJsonCue(track.plainText)) {
    return {
      valid: false,
      status: "metadata",
      reason: "metadata",
      timelineCompatible: false,
    };
  }

  const timeline = isSubtitleTimelineCompatible(
    track,
    options.playerDurationMs,
  );
  if (!timeline.compatible) {
    return {
      valid: false,
      status: "unrelated",
      reason: timeline.reason,
      timelineCompatible: false,
    };
  }

  return {
    valid: true,
    status: "valid",
    reason: "ok",
    timelineCompatible: true,
  };
}

/** Validates an in-memory native TextTrack using the exact same rules. */
export function validateNativeSubtitleTrack(
  track: SubtitleTrack | undefined,
  playerDurationMs?: number | null,
): SubtitleContentValidation {
  if (!track) {
    return {
      valid: false,
      status: "empty",
      reason: "empty",
      timelineCompatible: false,
    };
  }
  const syntheticResult: SubtitleTrackParseResult =
    track.timing === "timed"
      ? { kind: "timed", track, text: track.plainText }
      : { kind: "untimed", track, text: track.plainText };
  return validateParsedSubtitleContent(syntheticResult, { playerDurationMs });
}

function playerDocumentId(player: VideoPlayer): string | undefined {
  const colon = player.id.indexOf(":");
  return colon > 0 ? player.id.slice(0, colon) : undefined;
}

function extractYouTubeVideoId(
  urlString: string | null | undefined,
): string | null {
  if (!urlString) return null;
  try {
    const url = new URL(urlString);
    if (
      !/(?:^|\.)(?:youtube\.com|youtube-nocookie\.com|youtu\.be)$/i.test(
        url.hostname,
      )
    ) {
      return null;
    }
    if (url.hostname.toLowerCase().endsWith("youtu.be")) {
      const id = url.pathname.split("/").filter(Boolean)[0];
      return id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : null;
    }
    const v = url.searchParams.get("v");
    if (v && /^[A-Za-z0-9_-]{6,20}$/.test(v)) return v;
    const match = /^\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{6,20})/.exec(
      url.pathname,
    );
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * Checks whether a subtitle URL shares the exact media filename stem (not
 * directory alone!) with the player's direct canonical media URL, e.g.
 * `/videos/lecture-01.mp4` <-> `/videos/lecture-01.vtt` or `lecture-01.en.vtt`.
 */
function matchesPlayerMediaStem(
  subtitleUrl: string,
  playerCanonicalPath: string | undefined,
): boolean {
  if (!playerCanonicalPath) return false;
  try {
    const sub = new URL(subtitleUrl);
    const media = new URL(playerCanonicalPath);
    if (sub.origin !== media.origin) return false;
    const subDir = sub.pathname.slice(0, sub.pathname.lastIndexOf("/") + 1);
    const mediaDir = media.pathname.slice(
      0,
      media.pathname.lastIndexOf("/") + 1,
    );
    if (subDir !== mediaDir) return false;
    const mediaFile = media.pathname.slice(mediaDir.length);
    const subFile = sub.pathname.slice(subDir.length);
    const mediaStem = mediaFile.replace(/\.[^.]+$/, "").toLowerCase();
    const subStem = subFile.replace(/\.[^.]+$/, "").toLowerCase();
    if (mediaStem.length < 3) return false;
    if (subStem === mediaStem) return true;
    // Allow language/track suffix separated by `.`, `-`, or `_` (e.g. `clip.en`, `clip_ko-KR`).
    if (subStem.startsWith(mediaStem)) {
      const rest = subStem.slice(mediaStem.length);
      return /^[._-][a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i.test(rest);
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Evaluates whether a detected subtitle candidate belongs to `selectedPlayer`.
 *
 * Distinguishes:
 * - Hard rejections (another player, changed media identity, different frame,
 *   different document, stale revision, rejected status).
 * - Verified ownership (`explicit_native`, `explicit_track_element`,
 *   `manifest_rendition`, `corroborated_media`) eligible for automatic selection.
 * - Unassociated candidates (`unassociated`) that remain visible for manual
 *   inspection/download but are NOT automatically selected as if owned by the
 *   selected player.
 */
export function assessSubtitleOwnership(
  entry: SubtitleEntry,
  context: SubtitleOwnershipContext,
): SubtitleOwnershipResult {
  const { selectedPlayer } = context;

  if (entry.status && entry.status !== "valid") {
    return {
      owned: false,
      eligibleForListing: false,
      evidence: "unassociated",
      reason:
        entry.status === "chapters"
          ? "chapters"
          : entry.status === "metadata"
            ? "metadata"
            : entry.status === "empty"
              ? "empty"
              : entry.status === "inaccessible"
                ? "inaccessible"
                : entry.status === "unrelated"
                  ? "timeline_incompatible"
                  : "invalid_format",
    };
  }

  if (!selectedPlayer) {
    return {
      owned: false,
      eligibleForListing: true,
      evidence: "unassociated",
      reason: "unverified_ownership",
    };
  }

  // 1. Frame identity check.
  const playerFrame = selectedPlayer.frameId ?? 0;
  if (entry.frameId !== undefined && entry.frameId !== playerFrame) {
    return {
      owned: false,
      eligibleForListing: false,
      evidence: "unassociated",
      reason: "different_frame",
    };
  }

  // 2. Document identity & revision check.
  const expectedDocId =
    context.documentId || playerDocumentId(selectedPlayer) || undefined;
  if (entry.documentId && expectedDocId && entry.documentId !== expectedDocId) {
    return {
      owned: false,
      eligibleForListing: false,
      evidence: "unassociated",
      reason: "different_document",
    };
  }
  if (
    entry.documentRevision !== undefined &&
    context.documentRevision !== undefined &&
    entry.documentRevision !== context.documentRevision
  ) {
    return {
      owned: false,
      eligibleForListing: false,
      evidence: "unassociated",
      reason: "stale_revision",
    };
  }

  // 3. Explicit player identity & media identity check.
  if (entry.playerId) {
    if (entry.playerId !== selectedPlayer.id) {
      return {
        owned: false,
        eligibleForListing: false,
        evidence: "unassociated",
        reason: "different_player",
      };
    }
    if (
      entry.playerMediaKey &&
      selectedPlayer.srcHash &&
      entry.playerMediaKey !== selectedPlayer.srcHash
    ) {
      return {
        owned: false,
        eligibleForListing: false,
        evidence: "unassociated",
        reason: "media_identity_changed",
      };
    }
    if (entry.sourceKind === "native-track") {
      return {
        owned: true,
        eligibleForListing: true,
        evidence: "explicit_native",
        reason: "ok",
      };
    }
    if (entry.sourceKind === "track-element") {
      return {
        owned: true,
        eligibleForListing: true,
        evidence: "explicit_track_element",
        reason: "ok",
      };
    }
    return {
      owned: true,
      eligibleForListing: true,
      evidence: "explicit_track_element",
      reason: "ok",
    };
  }

  // 4. Reject URLs known to belong to another player's `<track>`.
  if (context.otherPlayerTrackUrls?.has(entry.url)) {
    return {
      owned: false,
      eligibleForListing: false,
      evidence: "unassociated",
      reason: "belongs_to_other_player",
    };
  }

  // 5. Manifest subtitle rendition linked to the selected player's verified manifest.
  if (
    entry.sourceKind === "manifest-rendition" &&
    entry.manifestUrl &&
    context.verifiedManifestUrls?.has(entry.manifestUrl)
  ) {
    return {
      owned: true,
      eligibleForListing: true,
      evidence: "manifest_rendition",
      reason: "ok",
    };
  }

  // 6. Corroborated media/player identity (YouTube video ID or exact media stem).
  const ytPageId = extractYouTubeVideoId(
    context.tabUrl ?? selectedPlayer.frameOrigin,
  );
  if (ytPageId) {
    try {
      const subUrl = new URL(entry.url);
      if (
        /(?:^|\.)youtube\.com$/i.test(subUrl.hostname) &&
        subUrl.pathname.toLowerCase() === "/api/timedtext" &&
        subUrl.searchParams.get("v") === ytPageId
      ) {
        return {
          owned: true,
          eligibleForListing: true,
          evidence: "corroborated_media",
          reason: "ok",
        };
      }
    } catch {
      // Ignore malformed URL.
    }
  }

  if (
    selectedPlayer.srcKind === "direct" &&
    matchesPlayerMediaStem(entry.url, selectedPlayer.srcCanonicalPath)
  ) {
    return {
      owned: true,
      eligibleForListing: true,
      evidence: "corroborated_media",
      reason: "ok",
    };
  }

  // Unassociated entry: do NOT auto-select without ownership evidence.
  return {
    owned: false,
    eligibleForListing: true,
    evidence: "unassociated",
    reason: "unverified_ownership",
  };
}

/**
 * Combines detection, content validation, ownership association, and display
 * readiness into one explicit evaluation.
 */
export function evaluateSubtitleCandidate(
  entry: SubtitleEntry,
  contentValidation: SubtitleContentValidation | null,
  context: SubtitleOwnershipContext,
): SubtitleEvaluation {
  const ownership = assessSubtitleOwnership(entry, context);

  if (!contentValidation) {
    return {
      stage: "detected",
      ownership,
      content: null,
      readyForAutoSelect: false,
      reason: ownership.owned ? "ok" : ownership.reason,
    };
  }

  if (!contentValidation.valid) {
    return {
      stage: "detected",
      ownership,
      content: contentValidation,
      readyForAutoSelect: false,
      reason: contentValidation.reason,
    };
  }

  if (!ownership.owned) {
    return {
      stage: "validated",
      ownership,
      content: contentValidation,
      readyForAutoSelect: false,
      reason: ownership.reason,
    };
  }

  if (!contentValidation.timelineCompatible) {
    return {
      stage: "associated",
      ownership,
      content: contentValidation,
      readyForAutoSelect: false,
      reason: "timeline_incompatible",
    };
  }

  return {
    stage: "ready",
    ownership,
    content: contentValidation,
    readyForAutoSelect: true,
    reason: "ok",
  };
}
