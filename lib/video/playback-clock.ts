/** Where the player was at one wall-clock moment, reported by the page. */
export interface PlaybackAnchor {
  /** `Date.now()` in the page; the same clock as in extension pages. */
  readonly at: number;
  /** Grows with every seek and every replaced media, never with playback. */
  readonly epoch: number;
  /** Changes only when the player loads something else, or the same again. */
  readonly load?: number;
  readonly timeMs: number;
  readonly rate: number;
  readonly playing: boolean;
  readonly ended: boolean;
  /** Zero while muted. The captured level follows the player's own volume. */
  readonly volume: number;
  /** `null` for a live stream or before the length is known. */
  readonly durationMs: number | null;
  readonly live: boolean;
  readonly drm: boolean;
  /** Another player of the page gives protected sound, which is never used. */
  readonly protectedSound?: boolean;
  /** The page is not in focus, so it may hide its video for now. */
  readonly away?: boolean;
}

export interface PlaybackAnchorMessage {
  readonly type: "PLAYBACK_ANCHOR";
  readonly jobId: string;
  readonly playerId: string;
  readonly anchor: PlaybackAnchor;
}

export function isPlaybackAnchorMessage(
  value: unknown,
): value is PlaybackAnchorMessage {
  const message = value as PlaybackAnchorMessage | null;
  const anchor = message?.anchor;
  return (
    message?.type === "PLAYBACK_ANCHOR" &&
    typeof message.jobId === "string" &&
    typeof message.playerId === "string" &&
    typeof anchor === "object" &&
    anchor !== null &&
    [anchor.at, anchor.epoch, anchor.timeMs, anchor.rate, anchor.volume].every(
      (number) => Number.isFinite(number) && number >= 0,
    ) &&
    (anchor.durationMs === null || Number.isFinite(anchor.durationMs))
  );
}

/** Steady playback checks in every second; trust an older report no further. */
const MAX_EXTRAPOLATION_MS = 3_000;

/** Where the player is now, judging by its last report. */
export function playbackPositionMs(
  anchor: PlaybackAnchor,
  now: number,
): number {
  const sinceMs = Math.min(MAX_EXTRAPOLATION_MS, Math.max(0, now - anchor.at));
  return anchor.timeMs + (anchor.playing ? sinceMs * anchor.rate : 0);
}

/**
 * Reports playback changes of one discovered player to one job. Serialized by
 * Chrome, so it must stay self-contained. Only the job that a report belongs
 * to can stop it; a newer job simply takes over.
 */
export function reportPlaybackInDocument(
  playerId: string,
  jobId: string,
  active: boolean,
): boolean {
  const scope = globalThis as typeof globalThis & {
    __frilsubPlayers?: {
      elements: Map<string, WeakRef<HTMLMediaElement>>;
    };
    __frilsubPlaybackReport?: { jobId: string; stop: () => void };
  };
  const earlier = scope.__frilsubPlaybackReport;
  if (active || earlier?.jobId === jobId) {
    earlier?.stop();
    delete scope.__frilsubPlaybackReport;
  }
  if (!active) return true;
  const media = scope.__frilsubPlayers?.elements.get(playerId)?.deref();
  if (!media) return false;

  // Also greater than any epoch of an earlier report to the same job.
  let epoch = Date.now();
  // The tab's sound includes that of every other player.
  const hasProtectedSound = () =>
    [...(scope.__frilsubPlayers?.elements.values() ?? [])].some((known) => {
      const other = known.deref();
      return Boolean(
        other?.mediaKeys && !other.paused && !other.muted && other.volume > 0,
      );
    });
  let load = 0;
  let lastSentAt = 0;
  let delayed: ReturnType<typeof setTimeout> | undefined;
  const send = () => {
    clearTimeout(delayed);
    delayed = undefined;
    lastSentAt = Date.now();
    void chrome.runtime
      .sendMessage({
        type: "PLAYBACK_ANCHOR",
        jobId,
        playerId,
        anchor: {
          at: lastSentAt,
          epoch,
          load,
          timeMs: media.currentTime * 1000,
          rate: media.playbackRate,
          playing:
            !media.paused &&
            !media.ended &&
            !media.seeking &&
            media.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA,
          ended: media.ended,
          volume: media.muted ? 0 : media.volume,
          durationMs:
            Number.isFinite(media.duration) && media.duration > 0
              ? media.duration * 1000
              : null,
          live: media.duration === Number.POSITIVE_INFINITY,
          drm: Boolean(media.mediaKeys),
          ...(hasProtectedSound() ? { protectedSound: true } : {}),
          ...(document.hasFocus() ? {} : { away: true }),
        },
      })
      .catch(() => undefined);
  };
  // State changes are sent at once; steady playback only needs a check-in.
  const tick = () => {
    if (Date.now() - lastSentAt >= 1_000) send();
  };
  // Dragging the seek bar fires many of these; the last one always counts.
  const onJump = () => {
    epoch += 1;
    const waitMs = lastSentAt + 100 - Date.now();
    if (waitMs <= 0) send();
    else delayed ??= setTimeout(send, waitMs);
  };
  const onEmptied = () => {
    load += 1;
    onJump();
  };
  const events = [
    "play",
    "playing",
    "pause",
    "waiting",
    "seeked",
    "ratechange",
    "volumechange",
    "durationchange",
    "ended",
  ];
  for (const event of events) media.addEventListener(event, send);
  media.addEventListener("seeking", onJump);
  media.addEventListener("emptied", onEmptied);
  media.addEventListener("timeupdate", tick);
  // Media events do not bubble, but they can be caught on the way down.
  const onOther = (event: Event) => {
    if (event.target !== media) send();
  };
  const otherEvents = ["play", "volumechange"];
  for (const event of otherEvents) {
    document.addEventListener(event, onOther, { capture: true });
  }
  const stop = () => {
    clearTimeout(delayed);
    media.removeEventListener("seeking", onJump);
    media.removeEventListener("emptied", onEmptied);
    for (const event of events) media.removeEventListener(event, send);
    media.removeEventListener("timeupdate", tick);
    for (const event of otherEvents) {
      document.removeEventListener(event, onOther, { capture: true });
    }
  };
  scope.__frilsubPlaybackReport = { jobId, stop };
  send();
  return true;
}
