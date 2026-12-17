import type { AudioResourceSummary } from "../../types/audio";
import type { VideoPlayer } from "./players";

export type MediaAvailabilityState =
  | {
      readonly kind: "accessible";
      readonly resource: AudioResourceSummary;
      readonly matchConfidence: "exact_player";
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
 * associated with the current video player for subtitle generation.
 *
 * Strict P0 rules:
 * - Only returns `accessible` when the selected direct `<video>` player matches
 *   a single accessible authorized resource by exact full-URL identity (`srcHash`).
 * - Never matches solely by pathname when query parameters may identify
 *   different media resources.
 * - Never treats a single unverified audio resource as proof it belongs to the
 *   selected video (returns `ambiguous` so the user must explicitly choose).
 * - Never auto-associates arbitrary audio resources to an MSE `blob:` player,
 *   DRM-protected player, or live video player.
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
  const vodManifests = accessible.filter(
    (resource) =>
      resource.kind === "hls-manifest" || resource.kind === "dash-manifest",
  );
  const directAccessible = accessible.filter(
    (resource) => resource.kind === "standalone" || resource.kind === "muxed",
  );
  const hasSegmented = audioResources.some(
    (resource) =>
      resource.kind === "unsupported-stream" ||
      resource.unsupportedReason === "segmented_stream",
  );
  const hasOversized = audioResources.some(
    (resource) => resource.unsupportedReason === "oversized",
  );

  // For an MSE `blob:` player, NEVER bind unrelated direct audio files, but
  // allow explicitly detected unencrypted VOD HLS/DASH manifests (verified at
  // fetch time for encryption/live boundaries).
  if (selectedPlayer?.srcKind === "mse-blob") {
    if (vodManifests.length === 1 && vodManifests[0]) {
      return {
        kind: "accessible",
        resource: vodManifests[0],
        matchConfidence: "exact_player",
      };
    }
    if (vodManifests.length > 1) {
      return { kind: "ambiguous", candidates: vodManifests };
    }
    return { kind: "unsupported_segmented" };
  }

  // Exact full-URL identity match (`srcHash`) against the selected direct video player.
  if (selectedPlayer?.srcKind === "direct" && selectedPlayer.srcHash) {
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
    const segmentedExact = audioResources.some(
      (resource) =>
        resource.urlHash === selectedPlayer.srcHash &&
        (resource.kind === "unsupported-stream" ||
          resource.unsupportedReason === "segmented_stream"),
    );
    if (segmentedExact) {
      return { kind: "unsupported_segmented" };
    }
  }

  // Unmatched accessible audio resources require explicit user selection rather
  // than guessing that an arbitrary resource belongs to the selected video.
  if (directAccessible.length > 0 || vodManifests.length > 0) {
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
