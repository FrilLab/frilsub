import type { AudioResourceSummary } from "../../types/audio";
import type { SubtitleEntry } from "../../types/subtitle";
import { tabAudioId } from "../audio/tab-audio";
import { isAudioDurationCompatible } from "../audio/validation";
import { NO_END } from "../audio/windowed-decoder";
import type { GeneratedTranscriptRecord } from "../stt/history";
import {
  assessSubtitleOwnership,
  type SubtitleOwnershipContext,
} from "../subtitles/validation";
import { mayBeCaptions } from "./audio-action";
import {
  assessTabMediaAvailability,
  type MediaAvailabilityState,
} from "./media-association";
import type { VideoPlayer } from "./players";

export type PrimaryMediaStrategy =
  | "existing_subtitles"
  | "direct_audio"
  | "vod_hls_audio"
  | "vod_dash_audio"
  | "ambiguous_audio"
  | "unsupported_drm"
  | "live"
  | "unsupported_segmented"
  | "unresolved"
  | "no_media";

export interface TabMediaCapability {
  readonly primaryStrategy: PrimaryMediaStrategy;
  /** True when existing captions or cached generated transcripts exist; avoids unnecessary STT. */
  readonly prioritizeSubtitles: boolean;
  readonly subtitleCount: number;
  readonly generatedCount: number;
  readonly hasAuthorizedIframePlayer: boolean;
  readonly playerCount: number;
  readonly mediaAvailability: MediaAvailabilityState;
}

export interface FilterSubtitlesOptions
  extends Omit<SubtitleOwnershipContext, "selectedPlayer"> {
  /**
   * When true, keeps only subtitles with verified ownership to `selectedPlayer`
   * (native TextTrack, `<track>`, verified manifest rendition, or corroborated
   * media identity). Used for automatic selection so unrelated files are never
   * auto-selected.
   */
  readonly requireOwnership?: boolean;
  readonly playerCount?: number;
}

/**
 * Filters subtitle entries for `selectedPlayer` using player identity, media
 * identity, frame identity, document identity, revision, and ownership rules.
 */
export function filterSubtitlesForPlayer(
  subtitles: readonly SubtitleEntry[],
  selectedPlayer?: VideoPlayer | null,
  options: FilterSubtitlesOptions = {},
): SubtitleEntry[] {
  if (!selectedPlayer) return [...subtitles];
  const strictOwnership =
    options.requireOwnership === true || (options.playerCount ?? 0) > 1;
  return subtitles.filter((entry) => {
    const assessment = assessSubtitleOwnership(entry, {
      ...options,
      selectedPlayer,
    });
    if (strictOwnership) return assessment.owned;
    return assessment.eligibleForListing;
  });
}

/**
 * Keeps only generated transcripts whose media identity, frame, document, and
 * duration remain compatible with `selectedPlayer`, so another video's
 * generated transcript (from an SPA navigation, reused `<video>` element,
 * replaced `blob:` URL, or multi-video page) can never attach to this player.
 */
export function filterGeneratedTranscriptsForPlayer(
  records: readonly GeneratedTranscriptRecord[],
  selectedPlayer: VideoPlayer | null | undefined,
  audioResources: readonly AudioResourceSummary[],
  playerCount: number,
  context: {
    readonly documentId?: string | null;
    readonly documentRevision?: number | undefined;
  } = {},
): GeneratedTranscriptRecord[] {
  if (records.length === 0) return [];
  if (!selectedPlayer) return [...records];

  const audioIdOf = (record: GeneratedTranscriptRecord) =>
    record.cacheIdentity?.sourceAudioId ??
    record.recognizedTrack.generated?.sourceAudioId;
  // Heard while this very player was playing.
  const heardId = tabAudioId(selectedPlayer.id);
  const playerFrame = selectedPlayer.frameId ?? 0;
  const expectedDocId =
    context.documentId ||
    (selectedPlayer.id.includes(":")
      ? selectedPlayer.id.slice(0, selectedPlayer.id.indexOf(":"))
      : undefined);
  const playerDurationMs =
    selectedPlayer.duration !== null &&
    Number.isFinite(selectedPlayer.duration) &&
    selectedPlayer.duration > 0
      ? selectedPlayer.duration * 1000
      : null;

  const isRecordCompatible = (record: GeneratedTranscriptRecord): boolean => {
    const id = record.cacheIdentity;
    if (id) {
      if (id.frameId !== undefined && id.frameId !== playerFrame) return false;
      if (id.documentId && expectedDocId && id.documentId !== expectedDocId) {
        return false;
      }
      if (
        id.documentRevision !== undefined &&
        context.documentRevision !== undefined &&
        id.documentRevision !== context.documentRevision
      ) {
        return false;
      }
      if (
        playerDurationMs !== null &&
        Number.isFinite(id.durationMs) &&
        id.durationMs > 0 &&
        id.durationMs !== NO_END
      ) {
        if (
          !isAudioDurationCompatible({
            mediaDurationMs: id.durationMs,
            playerDurationMs,
            timelineOffsetMs: id.timelineOffsetMs,
          }).compatible
        ) {
          return false;
        }
      }
      if (
        id.playerMediaKey &&
        selectedPlayer.srcHash &&
        id.playerMediaKey !== selectedPlayer.srcHash
      ) {
        return false;
      }
    }
    return true;
  };

  const compatible = records.filter(isRecordCompatible);
  if (compatible.length === 0) return [];

  if (selectedPlayer.srcKind === "direct" && selectedPlayer.srcHash) {
    const matchingAudioIds = new Set([
      heardId,
      ...audioResources
        .filter((resource) => resource.urlHash === selectedPlayer.srcHash)
        .map((resource) => resource.id),
    ]);
    return compatible.filter((record) => {
      const sourceId = audioIdOf(record) ?? "";
      if (matchingAudioIds.has(sourceId)) return true;
      return Boolean(
        record.cacheIdentity?.playerMediaKey &&
          record.cacheIdentity.playerMediaKey === selectedPlayer.srcHash,
      );
    });
  }

  // For `blob:` or non-direct players, require matching playerMediaKey (when
  // recorded) or matching tab-audio player ID / currently scoped audio resource.
  const scopedResourceIds = new Set(audioResources.map((r) => r.id));
  return compatible.filter((record) => {
    const id = record.cacheIdentity;
    const sourceId = audioIdOf(record) ?? "";
    if (id?.playerMediaKey && selectedPlayer.srcHash) {
      return id.playerMediaKey === selectedPlayer.srcHash;
    }
    if (sourceId === heardId) {
      // Without playerMediaKey, only trust heardId if the player didn't swap to
      // a different media key than recorded.
      return !id?.playerMediaKey;
    }
    if (playerCount > 1) return false;
    // Single-player fallback for legacy records without playerMediaKey: only
    // match if the record's audio resource is still present in this tab.
    if (sourceId.startsWith("tab-audio:")) return false;
    return scopedResourceIds.size === 0 || scopedResourceIds.has(sourceId);
  });
}

/**
 * Optional platform-specific fallback adapter interface.
 *
 * Platform adapters MUST only be consulted when standard HTML5 `<video>`,
 * `<track>`, native `TextTrack`, direct media, and standards-based HLS/DASH
 * discovery yield no usable subtitle or media source. They normalize discovered
 * entries into the exact same shared subtitle/audio models—never creating
 * separate transcription, translation, or overlay pipelines.
 */
export interface MediaDiscoveryAdapter {
  readonly id: string;
  matchesOrigin(origin: string): boolean;
  discoverFallback?(context: {
    readonly origin: string;
    readonly players: readonly VideoPlayer[];
    readonly existingSubtitles: readonly SubtitleEntry[];
    readonly existingAudio: readonly AudioResourceSummary[];
  }): {
    readonly additionalSubtitles?: readonly SubtitleEntry[];
    readonly additionalAudio?: readonly AudioResourceSummary[];
  } | null;
}

/**
 * Platform-agnostic shared media capability resolution layer.
 *
 * Priority order:
 * 1. Existing subtitle tracks (native TextTrack, `<track>`, VTT/SRT/TTML/JSON3,
 *    or cached generated transcripts) — always preferred to avoid unnecessary STT.
 * 2. Accessible direct recorded media or unencrypted on-demand HLS/DASH manifest.
 * 3. Ambiguous multi-candidate media requiring explicit user selection.
 * 4. Truthful unsupported classification (DRM, live, segmented/proprietary MSE, or none).
 */
export function resolveTabMediaCapability(params: {
  readonly origin?: string;
  readonly tabUrl?: string | null;
  readonly documentId?: string | null;
  readonly documentRevision?: number | undefined;
  readonly subtitles: readonly SubtitleEntry[];
  readonly generatedTranscripts?: readonly GeneratedTranscriptRecord[];
  readonly audioResources: readonly AudioResourceSummary[];
  readonly players?: readonly VideoPlayer[];
  readonly selectedPlayer?: VideoPlayer | null;
  readonly adapters?: readonly MediaDiscoveryAdapter[];
}): TabMediaCapability {
  const players = params.players ?? [];
  const subtitleFilterOpts: FilterSubtitlesOptions = {
    allPlayers: players,
    playerCount: players.length,
    ...(params.tabUrl !== undefined ? { tabUrl: params.tabUrl } : {}),
    ...(params.documentId !== undefined
      ? { documentId: params.documentId }
      : {}),
    ...(params.documentRevision !== undefined
      ? { documentRevision: params.documentRevision }
      : {}),
  };
  // Files shown to be something else (empty, chapters, unreachable) are not captions.
  let subtitles = filterSubtitlesForPlayer(
    params.subtitles.filter(mayBeCaptions),
    params.selectedPlayer,
    subtitleFilterOpts,
  );
  let audioResources = params.audioResources;
  const scopedGenerated = filterGeneratedTranscriptsForPlayer(
    params.generatedTranscripts ?? [],
    params.selectedPlayer,
    audioResources,
    players.length,
    {
      ...(params.documentId !== undefined
        ? { documentId: params.documentId }
        : {}),
      ...(params.documentRevision !== undefined
        ? { documentRevision: params.documentRevision }
        : {}),
    },
  );
  const generatedCount = scopedGenerated.length;

  // Only invoke optional platform adapters if standard discovery found neither
  // subtitles nor accessible audio resources.
  if (
    subtitles.length === 0 &&
    audioResources.every(
      (r) =>
        r.kind === "unsupported-stream" || r.unsupportedReason !== undefined,
    ) &&
    params.origin &&
    params.adapters?.length
  ) {
    for (const adapter of params.adapters) {
      if (!adapter.matchesOrigin(params.origin)) continue;
      const fallback = adapter.discoverFallback?.({
        origin: params.origin,
        players,
        existingSubtitles: subtitles,
        existingAudio: audioResources,
      });
      if (fallback?.additionalSubtitles?.length) {
        subtitles = filterSubtitlesForPlayer(
          [...subtitles, ...fallback.additionalSubtitles],
          params.selectedPlayer,
          subtitleFilterOpts,
        );
      }
      if (fallback?.additionalAudio?.length) {
        audioResources = [...audioResources, ...fallback.additionalAudio];
      }
      if (subtitles.length > 0) break;
    }
  }

  const mediaAvailability = assessTabMediaAvailability({
    audioResources,
    selectedPlayer: params.selectedPlayer ?? null,
    players,
    ...(params.documentId !== undefined
      ? { documentId: params.documentId }
      : {}),
    ...(params.documentRevision !== undefined
      ? { documentRevision: params.documentRevision }
      : {}),
  });

  const hasAuthorizedIframePlayer = players.some(
    (p) => typeof p.frameId === "number" && p.frameId > 0,
  );
  const prioritizeSubtitles = subtitles.length > 0 || generatedCount > 0;

  let primaryStrategy: PrimaryMediaStrategy;
  if (prioritizeSubtitles) {
    primaryStrategy = "existing_subtitles";
  } else if (mediaAvailability.kind === "accessible") {
    if (mediaAvailability.resource.kind === "hls-manifest") {
      primaryStrategy = "vod_hls_audio";
    } else if (mediaAvailability.resource.kind === "dash-manifest") {
      primaryStrategy = "vod_dash_audio";
    } else {
      primaryStrategy = "direct_audio";
    }
  } else if (mediaAvailability.kind === "ambiguous") {
    primaryStrategy = "ambiguous_audio";
  } else if (mediaAvailability.kind === "unsupported_drm") {
    primaryStrategy = "unsupported_drm";
  } else if (mediaAvailability.kind === "live") {
    primaryStrategy = "live";
  } else if (mediaAvailability.kind === "unresolved") {
    primaryStrategy = "unresolved";
  } else if (mediaAvailability.kind === "unsupported_segmented") {
    primaryStrategy = "unsupported_segmented";
  } else {
    primaryStrategy = "no_media";
  }

  return {
    primaryStrategy,
    prioritizeSubtitles,
    subtitleCount: subtitles.length,
    generatedCount,
    hasAuthorizedIframePlayer,
    playerCount: players.length,
    mediaAvailability,
  };
}
