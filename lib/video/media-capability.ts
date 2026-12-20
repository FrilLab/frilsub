import type { AudioResourceSummary } from "../../types/audio";
import type { SubtitleEntry } from "../../types/subtitle";
import { tabAudioId } from "../audio/tab-audio";
import type { GeneratedTranscriptRecord } from "../stt/history";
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
  | "unsupported_live"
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

/**
 * Excludes subtitle entries that are explicitly bound to a different video
 * player than `selectedPlayer`. Tab-level entries without a `playerId` remain
 * eligible.
 */
export function filterSubtitlesForPlayer(
  subtitles: readonly SubtitleEntry[],
  selectedPlayer?: VideoPlayer | null,
): SubtitleEntry[] {
  if (!selectedPlayer) return [...subtitles];
  return subtitles.filter(
    (entry) => !entry.playerId || entry.playerId === selectedPlayer.id,
  );
}

/**
 * Keeps only generated transcripts that belong to `selectedPlayer` (by matching
 * audio resource identity) so another video's generated transcript is never
 * attached to a different player on a multi-video page.
 */
export function filterGeneratedTranscriptsForPlayer(
  records: readonly GeneratedTranscriptRecord[],
  selectedPlayer: VideoPlayer | null | undefined,
  audioResources: readonly AudioResourceSummary[],
  playerCount: number,
): GeneratedTranscriptRecord[] {
  if (records.length === 0) return [];
  if (!selectedPlayer) return [...records];

  const audioIdOf = (record: GeneratedTranscriptRecord) =>
    record.cacheIdentity?.sourceAudioId ??
    record.recognizedTrack.generated?.sourceAudioId;
  // Heard while this very player was playing.
  const heardId = tabAudioId(selectedPlayer.id);

  if (selectedPlayer.srcKind === "direct" && selectedPlayer.srcHash) {
    const matchingAudioIds = new Set([
      heardId,
      ...audioResources
        .filter((resource) => resource.urlHash === selectedPlayer.srcHash)
        .map((resource) => resource.id),
    ]);
    return records.filter((record) =>
      matchingAudioIds.has(audioIdOf(record) ?? ""),
    );
  }

  // On multi-video pages without a verifiable direct-source match, do not
  // assume a generated transcript belongs to a different player.
  if (playerCount > 1) {
    return records.filter((record) => audioIdOf(record) === heardId);
  }
  return [...records];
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
  readonly subtitles: readonly SubtitleEntry[];
  readonly generatedTranscripts?: readonly GeneratedTranscriptRecord[];
  readonly audioResources: readonly AudioResourceSummary[];
  readonly players?: readonly VideoPlayer[];
  readonly selectedPlayer?: VideoPlayer | null;
  readonly adapters?: readonly MediaDiscoveryAdapter[];
}): TabMediaCapability {
  const players = params.players ?? [];
  // Files shown to be something else (empty, chapters, unreachable) are not captions.
  let subtitles = filterSubtitlesForPlayer(
    params.subtitles.filter(mayBeCaptions),
    params.selectedPlayer,
  );
  let audioResources = params.audioResources;
  const scopedGenerated = filterGeneratedTranscriptsForPlayer(
    params.generatedTranscripts ?? [],
    params.selectedPlayer,
    audioResources,
    players.length,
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
  } else if (mediaAvailability.kind === "unsupported_live") {
    primaryStrategy = "unsupported_live";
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
