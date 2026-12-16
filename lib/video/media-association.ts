import type { AudioResourceSummary } from "../../types/audio";
import type { VideoPlayer } from "./players";

export type MediaAvailabilityState =
  | {
      readonly kind: "accessible";
      readonly resource: AudioResourceSummary;
      readonly matchConfidence: "exact_player" | "single_resource";
    }
  | {
      readonly kind: "ambiguous";
      readonly candidates: readonly AudioResourceSummary[];
    }
  | { readonly kind: "unsupported_drm" }
  | { readonly kind: "unsupported_live" }
  | { readonly kind: "unsupported_segmented" }
  | { readonly kind: "unsupported_oversized" }
  | { readonly kind: "no_media" };

/**
 * Safely assesses whether an authorized recorded audio/media resource can be
 * associated with the current video page for subtitle generation.
 *
 * Strict rules:
 * - Never auto-associate an ambiguous resource when multiple accessible
 *   candidates exist and none uniquely matches the selected video player.
 * - Never auto-associate arbitrary audio resources to an MSE `blob:` player,
 *   DRM-protected player, or live video player.
 * - Distinguish detected video, accessible media, unsupported segmented
 *   streams (HLS/DASH/MSE), oversized media, DRM, live streams, and no media.
 */
export function assessTabMediaAvailability(params: {
  readonly audioResources: readonly AudioResourceSummary[];
  readonly selectedPlayer?: VideoPlayer | null;
}): MediaAvailabilityState {
  const { audioResources, selectedPlayer } = params;

  if (selectedPlayer?.drmProtected) {
    return { kind: "unsupported_drm" };
  }
  if (selectedPlayer?.isLive) {
    return { kind: "unsupported_live" };
  }

  const accessible = audioResources.filter(
    (resource) =>
      resource.kind !== "unsupported-stream" &&
      resource.unsupportedReason === undefined,
  );
  const hasSegmented = audioResources.some(
    (resource) =>
      resource.kind === "unsupported-stream" ||
      resource.unsupportedReason === "segmented_stream",
  );
  const hasOversized = audioResources.some(
    (resource) => resource.unsupportedReason === "oversized",
  );

  // If the selected player is a Media Source Extensions `blob:` stream (for
  // example YouTube/HLS/DASH MSE playback), never guess or bind unrelated
  // audio resources to it.
  if (selectedPlayer?.srcKind === "mse-blob") {
    return { kind: "unsupported_segmented" };
  }

  // Exact match against the selected direct video player.
  if (selectedPlayer?.srcKind === "direct") {
    if (selectedPlayer.srcHash) {
      const exactMatches = accessible.filter(
        (resource) => resource.urlHash === selectedPlayer.srcHash,
      );
      if (exactMatches.length === 1 && exactMatches[0]) {
        return {
          kind: "accessible",
          resource: exactMatches[0],
          matchConfidence: "exact_player",
        };
      }
      const oversizedExact = audioResources.some(
        (resource) =>
          resource.urlHash === selectedPlayer.srcHash &&
          resource.unsupportedReason === "oversized",
      );
      if (oversizedExact) {
        return { kind: "unsupported_oversized" };
      }
    }

    if (selectedPlayer.srcCanonicalPath) {
      const pathMatches = accessible.filter(
        (resource) =>
          resource.canonicalPath === selectedPlayer.srcCanonicalPath,
      );
      if (pathMatches.length === 1 && pathMatches[0]) {
        return {
          kind: "accessible",
          resource: pathMatches[0],
          matchConfidence: "exact_player",
        };
      }
    }
  }

  if (accessible.length === 1 && accessible[0]) {
    // Only associate automatically if there is no conflicting selected player
    // with a different direct URL.
    if (
      selectedPlayer?.srcKind === "direct" &&
      selectedPlayer.srcHash &&
      accessible[0].urlHash &&
      accessible[0].urlHash !== selectedPlayer.srcHash &&
      selectedPlayer.srcCanonicalPath !== accessible[0].canonicalPath
    ) {
      return { kind: "ambiguous", candidates: accessible };
    }
    return {
      kind: "accessible",
      resource: accessible[0],
      matchConfidence: "single_resource",
    };
  }

  if (accessible.length > 1) {
    return { kind: "ambiguous", candidates: accessible };
  }

  if (hasSegmented) {
    return { kind: "unsupported_segmented" };
  }

  if (hasOversized) {
    return { kind: "unsupported_oversized" };
  }

  return { kind: "no_media" };
}
