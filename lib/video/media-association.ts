import type { AudioResourceSummary } from "../../types/audio";
import { isAudioResourceScopedToPlayer } from "../audio/validation";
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
  /** A broadcast has no file to read, only its sound while it plays. */
  | { readonly kind: "live" }
  | { readonly kind: "unsupported_segmented" }
  /** A `blob:` player nothing is known about: a file, or an unseen stream. */
  | { readonly kind: "unresolved" }
  | { readonly kind: "no_media" };

/** Less than this is a sound effect, not the speech of a video. */
const MIN_CANDIDATE_BYTES = 64 * 1024;

/** Files named alike, such as "seg-1.mp4" and so on, are parts of a stream. */
const MIN_SERIES_PARTS = 4;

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
 * - Never auto-associates arbitrary audio resources to a `blob:` player,
 *   DRM-protected player, or live video player.
 */
export function assessTabMediaAvailability(params: {
  readonly audioResources: readonly AudioResourceSummary[];
  readonly selectedPlayer?: VideoPlayer | null;
  /** All players of the page, so that the media of another one is left out. */
  readonly players?: readonly VideoPlayer[];
  readonly documentId?: string | null;
  readonly documentRevision?: number | undefined;
}): MediaAvailabilityState {
  const { audioResources: rawAudioResources, selectedPlayer } = params;

  if (selectedPlayer?.drmProtected) {
    return { kind: "unsupported_drm" };
  }
  if (selectedPlayer?.isLive) {
    return { kind: "live" };
  }

  // Filter out resources belonging to a different frame, document, or stale revision.
  const audioResources = rawAudioResources.filter(
    (resource) =>
      isAudioResourceScopedToPlayer(resource, selectedPlayer, {
        ...(params.documentId !== undefined
          ? { documentId: params.documentId }
          : {}),
        ...(params.documentRevision !== undefined
          ? { documentRevision: params.documentRevision }
          : {}),
      }).ok,
  );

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

  // Exact full-URL identity match (`srcHash`) against the selected player. For a
  // `blob:` address such a resource exists only once the page has read its file.
  if (selectedPlayer?.srcHash) {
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

  // A `blob:` address does not say which detected media is behind it, so these
  // stay candidates. Media that belongs to another player is not one of them.
  if (selectedPlayer?.srcKind === "blob") {
    const othersMedia = new Set(
      (params.players ?? []).flatMap((player) =>
        player.id !== selectedPlayer.id && player.srcHash
          ? [player.srcHash]
          : [],
      ),
    );
    const seriesOf = (resource: AudioResourceSummary) =>
      resource.name.replace(/\d+/g, "#");
    const seriesSize = new Map<string, number>();
    for (const resource of directAccessible) {
      const series = seriesOf(resource);
      seriesSize.set(series, (seriesSize.get(series) ?? 0) + 1);
    }
    const files = directAccessible.filter(
      (resource) =>
        !othersMedia.has(resource.urlHash ?? "") &&
        (seriesSize.get(seriesOf(resource)) ?? 0) < MIN_SERIES_PARTS &&
        (resource.contentLength ?? MIN_CANDIDATE_BYTES) >= MIN_CANDIDATE_BYTES,
    );
    if (vodManifests.length > 0 || files.length > 0) {
      return { kind: "ambiguous", candidates: [...vodManifests, ...files] };
    }
    return { kind: hasSegmented ? "unsupported_segmented" : "unresolved" };
  }

  // Unmatched accessible audio resources require explicit user selection rather
  // than guessing that an arbitrary resource belongs to the selected video.
  if (directAccessible.length > 0 || vodManifests.length > 0) {
    return { kind: "ambiguous", candidates: accessible };
  }

  if (hasSegmented) {
    return { kind: "unsupported_segmented" };
  }

  return { kind: "no_media" };
}
