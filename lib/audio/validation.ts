import type {
  AudioContainerFormat,
  AudioResourceSummary,
} from "../../types/audio";
import type { VideoPlayer } from "../video/players";

/** Explicit acquisition and validation stages for an audio source. */
export type AudioAcquisitionStage =
  | "observed"
  | "authorized"
  | "readable"
  | "valid_media"
  | "has_audio_track"
  | "associated"
  | "timeline_compatible"
  | "decoded";

/** Sanitized validation reasons (never URLs, tokens, or media content). */
export type AudioValidationReason =
  | "ok"
  | "unauthorized"
  | "unreadable"
  | "non_media_payload"
  | "drm_protected"
  | "live_stream"
  | "no_audio_track"
  | "unsupported_codec"
  | "duration_mismatch"
  | "wrong_frame"
  | "wrong_document"
  | "stale_revision"
  | "unassociated_source"
  | "ambiguous_sources"
  | "audio_too_long"
  | "audio_too_large"
  | "track_choice_needed"
  | "decode_failed";

export interface AudioSourceValidationSummary {
  readonly valid: boolean;
  readonly highestStage: AudioAcquisitionStage;
  readonly reason: AudioValidationReason;
  readonly durationMs?: number;
  readonly timelineOffsetMs?: number;
  readonly firstTimestampMs?: number;
  readonly audioTrackCount?: number;
  readonly codec?: string | null;
  readonly selectedLanguage?: string;
}

/**
 * Computes format-aware duration tolerance starting from the existing
 * `1_500 + duration * 0.005` baseline while accounting for VBR/packetized
 * header estimation and HLS/DASH segment boundary rounding.
 */
export function audioDurationToleranceMs(
  playerDurationMs: number,
  format?: AudioContainerFormat,
): number {
  const safeDuration = Math.max(0, playerDurationMs);
  if (
    format === "mp3" ||
    format === "aac" ||
    format === "ogg" ||
    format === "opus" ||
    format === "unknown"
  ) {
    return 2_500 + safeDuration * 0.015;
  }
  if (format === "m3u8" || format === "mpd") {
    return 2_000 + safeDuration * 0.01;
  }
  return 1_500 + safeDuration * 0.005;
}

/**
 * Validates that a probed audio source's actual duration is compatible with
 * the selected player's duration, accounting for media fragment offsets and
 * non-zero container start timestamps (edit lists / priming samples).
 *
 * Duration compatibility is a sanity filter — never proof of ownership.
 */
export function isAudioDurationCompatible(params: {
  readonly mediaDurationMs: number;
  readonly playerDurationMs: number | null | undefined;
  readonly timelineOffsetMs?: number | undefined;
  readonly firstTimestampMs?: number | undefined;
  readonly format?: AudioContainerFormat | undefined;
}): { readonly compatible: boolean; readonly reason: AudioValidationReason } {
  const { mediaDurationMs, playerDurationMs } = params;
  if (!Number.isFinite(mediaDurationMs) || mediaDurationMs <= 0) {
    return { compatible: false, reason: "no_audio_track" };
  }
  if (
    playerDurationMs === null ||
    playerDurationMs === undefined ||
    !Number.isFinite(playerDurationMs) ||
    playerDurationMs <= 0
  ) {
    return { compatible: true, reason: "ok" };
  }

  const tol = audioDurationToleranceMs(playerDurationMs, params.format);
  if (Math.abs(mediaDurationMs - playerDurationMs) <= tol) {
    return { compatible: true, reason: "ok" };
  }

  const offset = params.timelineOffsetMs ?? 0;
  if (
    offset > 0 &&
    offset < mediaDurationMs &&
    Math.abs(mediaDurationMs - offset - playerDurationMs) <= tol
  ) {
    return { compatible: true, reason: "ok" };
  }

  const firstTs = params.firstTimestampMs ?? 0;
  if (
    firstTs > 0 &&
    firstTs < mediaDurationMs &&
    Math.abs(mediaDurationMs - firstTs - playerDurationMs) <= tol
  ) {
    return { compatible: true, reason: "ok" };
  }

  return { compatible: false, reason: "duration_mismatch" };
}

/**
 * Checks whether an observed audio resource matches the selected player's
 * frame, document, and revision boundaries. Never infers ownership from
 * duration or URL directory alone.
 */
export function isAudioResourceScopedToPlayer(
  resource: Pick<
    AudioResourceSummary,
    "frameId" | "documentId" | "documentRevision"
  >,
  selectedPlayer: VideoPlayer | null | undefined,
  context: {
    readonly documentId?: string | null;
    readonly documentRevision?: number | undefined;
  } = {},
): { readonly ok: boolean; readonly reason: AudioValidationReason } {
  if (
    resource.documentRevision !== undefined &&
    context.documentRevision !== undefined &&
    resource.documentRevision !== context.documentRevision
  ) {
    return { ok: false, reason: "stale_revision" };
  }
  const expectedDocId =
    context.documentId ||
    (selectedPlayer?.id.includes(":")
      ? selectedPlayer.id.slice(0, selectedPlayer.id.indexOf(":"))
      : undefined);
  if (
    resource.documentId &&
    expectedDocId &&
    resource.documentId !== expectedDocId
  ) {
    return { ok: false, reason: "wrong_document" };
  }
  if (selectedPlayer && resource.frameId !== undefined) {
    const playerFrame = selectedPlayer.frameId ?? 0;
    if (resource.frameId !== playerFrame) {
      return { ok: false, reason: "wrong_frame" };
    }
  }
  return { ok: true, reason: "ok" };
}
