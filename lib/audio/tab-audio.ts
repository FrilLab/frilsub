import type { AudioEntry } from "../../types/audio";
import { DEFAULT_TARGET_SAMPLE_RATE } from "../stt-poc/audio";
import {
  isPlaybackAnchorMessage,
  type PlaybackAnchor,
} from "../video/playback-clock";
import type { VideoPlayer } from "../video/players";
import {
  type BroadcastEnd,
  createLiveWindowSource,
  isBroadcast,
  type LiveAudioState,
  type LiveWindowSource,
} from "./live-window-source";
import { NO_END } from "./windowed-decoder";

export const TAB_AUDIO_PERMISSION: chrome.permissions.Permissions = {
  permissions: ["tabCapture"],
};
const FIRST_ANCHOR_TIMEOUT_MS = 5_000;
/** Media that plays without an end for longer than this is a live stream. */
const MAX_LOADING_MS = 5_000;
/** An opening advert is short; a longer video that changes was the video. */
const MAX_OPENING_ADVERT_MS = 60_000;
/** What a broadcast can gain in length while its page hides it. */
const MAX_GROWN_MS = 120_000;
const END_CHECK_MS = 500;

export const tabAudioId = (playerId: string) => `tab-audio:${playerId}`;

/** Protected video is refused however its sound is read. */
export function canListenToPlayer(
  player: VideoPlayer | null | undefined,
): boolean {
  return Boolean(player && !player.drmProtected);
}

export function createTabAudioEntry(
  player: VideoPlayer,
  pageOrigin: string,
): AudioEntry {
  return {
    id: tabAudioId(player.id),
    url: pageOrigin,
    name: new URL(pageOrigin).hostname,
    format: "unknown",
    kind: "tab-audio",
    contentType: "",
    contentLength: null,
    timelineOffsetMs: 0,
    detectedAt: Date.now(),
    pageOrigin,
  };
}

/** What to tell the user when Chrome does not give a tab's sound. */
export function listenErrorKey(error: unknown): string {
  return error instanceof Error &&
    /not been invoked|listenNeedsClick/i.test(error.message)
    ? "listenNeedsClick"
    : "listenFailed";
}

/**
 * Asks Chrome for the sound of one tab. The ID works once, for a few seconds,
 * and only for the process that asked, unless it names the tab that will use it.
 */
export async function requestTabStreamId(
  targetTabId: number,
  consumerTabId?: number,
): Promise<string> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await new Promise<string>((resolve, reject) => {
        // The callback form: Chrome before 116 returns no promise here.
        chrome.tabCapture.getMediaStreamId(
          {
            targetTabId,
            ...(consumerTabId !== undefined ? { consumerTabId } : {}),
          },
          (streamId) => {
            const reason = chrome.runtime.lastError?.message;
            if (reason || !streamId) reject(new Error(reason));
            else resolve(streamId);
          },
        );
      });
    } catch (error) {
      // An earlier capture of this tab can take a moment to end.
      const busy =
        error instanceof Error && /active stream/i.test(error.message);
      if (!busy || attempt >= 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
}

async function openTabStream(
  getStreamId: () => Promise<string>,
): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: "tab",
          chromeMediaSourceId: await getStreamId(),
        },
      } as unknown as MediaTrackConstraints,
      video: false,
    });
  } catch (error) {
    throw new Error(listenErrorKey(error));
  }
}

/**
 * Listens to one tab while its selected player plays. The sound is passed on to
 * the user, because Chrome mutes a captured tab, and is otherwise only held in
 * memory until recognized. Everything stops when the source is released.
 */
export async function openTabAudioSource(params: {
  readonly tabId: number;
  readonly frameId: number;
  readonly playerId: string;
  readonly jobId: string;
  readonly name: string;
  readonly pageOrigin?: string;
  /** Identifies the player's media, as another video can have its length. */
  readonly mediaKey: string;
  /**
   * Length seen earlier, for a page that empties its player for now. `NO_END`
   * for a broadcast.
   */
  readonly knownDurationMs?: number;
  readonly signal: AbortSignal;
  readonly onState: (state: LiveAudioState) => void;
  /**
   * A longer video took over before this one was heard in full, as after an
   * advert. Listening has stopped: that video needs its own start.
   */
  readonly onOtherVideo: () => void;
  /** The video has no end after all, so its length says nothing any more. */
  readonly onEndless: () => void;
  readonly onBroadcastEnd: (reason: BroadcastEnd) => void;
  readonly getStreamId: () => Promise<string>;
  /** Has the page report the player's clock, or stop. False without a player. */
  readonly reportPlayback: (active: boolean) => Promise<boolean>;
}): Promise<{ source: LiveWindowSource; fingerprint: string }> {
  const { tabId, jobId, playerId, signal } = params;
  const closers: (() => void)[] = [];
  const release = () => {
    for (const close of closers.splice(0)) close();
  };
  try {
    let onAnchor: (anchor: PlaybackAnchor) => void = () => undefined;
    let emptied = false;
    let liveSince: number | undefined;
    const first = new Promise<PlaybackAnchor>((resolve, reject) => {
      const early: PlaybackAnchor[] = [];
      onAnchor = (anchor) => {
        early.push(anchor);
        if (anchor.durationMs !== null || anchor.live || anchor.drm) {
          resolve(anchor);
        } else if (params.knownDurationMs !== undefined) {
          emptied = true;
          resolve({ ...anchor, durationMs: params.knownDurationMs });
        }
      };
      const timer = setTimeout(
        () => reject(new Error("audioUnavailable")),
        FIRST_ANCHOR_TIMEOUT_MS,
      );
      closers.push(() => clearTimeout(timer));
    });
    const listener = (
      message: unknown,
      sender: chrome.runtime.MessageSender,
    ) => {
      if (
        sender.tab?.id === tabId &&
        isPlaybackAnchorMessage(message) &&
        message.jobId === jobId
      ) {
        onAnchor(message.anchor);
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    closers.push(() => {
      chrome.runtime.onMessage.removeListener(listener);
      void params.reportPlayback(false).catch(() => undefined);
    });

    if (!(await params.reportPlayback(true))) {
      throw new Error("audioUnavailable");
    }
    const anchor = await first;
    if (anchor.drm) throw new Error("audioUnsupportedDrm");
    const durationMs = isBroadcast(anchor)
      ? NO_END
      : Math.round(anchor.durationMs ?? NO_END);
    let endless = durationMs === NO_END;

    const stream = await openTabStream(params.getStreamId);
    closers.push(() => {
      for (const track of stream.getTracks()) track.stop();
    });
    if (signal.aborted) throw new Error("audioCancelled");

    const speaker = new AudioContext();
    closers.push(() => void speaker.close().catch(() => undefined));
    speaker.createMediaStreamSource(stream).connect(speaker.destination);

    const context = new AudioContext({
      sampleRate: DEFAULT_TARGET_SAMPLE_RATE,
    });
    closers.push(() => void context.close().catch(() => undefined));
    await context.audioWorklet.addModule(
      chrome.runtime.getURL("/tab-audio-worklet.js"),
    );
    const tap = new AudioWorkletNode(context, "frilsub-tab-audio-tap", {
      numberOfOutputs: 0,
    });

    const source = createLiveWindowSource(
      {
        id: tabAudioId(playerId),
        sourceType: "detected-resource",
        name: params.name,
        format: "unknown",
        kind: "tab-audio",
        ...(params.pageOrigin ? { pageOrigin: params.pageOrigin } : {}),
        timelineOffsetMs: 0,
        durationMs,
      },
      {
        signal,
        onState: params.onState,
        onRelease: release,
        onBroadcastEnd: params.onBroadcastEnd,
      },
    );

    let load = anchor.load;
    const goOnWithoutEnd = (next: PlaybackAnchor) => {
      endless = true;
      source.becomeEndless(next);
      source.setAnchor(next);
      params.onEndless();
    };
    onAnchor = (next) => {
      if (endless) {
        if (next.drm) {
          source.finish();
          if (source.live.coveredMs() === 0) params.onOtherVideo();
          return;
        }
        source.setAnchor(next);
        return;
      }
      if (emptied) {
        // Nothing is heard until the page brings the chosen video back. While
        // it loads, its length can be unknown or look endless for a moment.
        if (next.live && next.playing) liveSince ??= next.at;
        const live = next.at - (liveSince ?? next.at) > MAX_LOADING_MS;
        if (next.durationMs === null && !next.drm && !live) return;
        const grownMs = (next.durationMs ?? 0) - durationMs;
        // Broadcasts get longer meanwhile and come back near their end. Another
        // video starts at its beginning.
        const grown = grownMs > 1_500 && grownMs <= MAX_GROWN_MS && !next.drm;
        if (grown && !next.playing) return;
        emptied = false;
        load = next.load;
        if (
          grown &&
          next.timeMs >= durationMs / 2 &&
          (next.durationMs ?? 0) - next.timeMs <= MAX_GROWN_MS
        ) {
          goOnWithoutEnd(next);
          return;
        }
        if (next.live || next.drm || Math.abs(grownMs) > 1_500) {
          source.finish();
          params.onOtherVideo();
          return;
        }
      }
      // The same media grows: a broadcast, shown with a length.
      if (
        next.load === load &&
        (next.live || (next.durationMs ?? 0) > durationMs + 1_500)
      ) {
        goOnWithoutEnd(next);
        return;
      }
      source.setAnchor(next);
      if ((next.durationMs ?? 0) <= durationMs + 1_500) return;
      // Capture ends here either way. Subtitles of a short clip that was not
      // heard in full are dropped, because it can have been an advert.
      const partOfClip =
        durationMs <= MAX_OPENING_ADVERT_MS && !source.heardToEnd();
      source.finish();
      if (partOfClip) params.onOtherVideo();
    };
    source.setAnchor(anchor);
    const endCheck = setInterval(
      () => source.finishIfOver(Date.now()),
      END_CHECK_MS,
    );
    closers.push(() => clearInterval(endCheck));

    // Map audio-clock time to wall-clock time by the least delayed message,
    // easing up slowly so a drifting audio clock is followed as well.
    let offset = Number.POSITIVE_INFINITY;
    tap.port.onmessage = (
      event: MessageEvent<{ samples: Float32Array; endTime: number }>,
    ) => {
      const { samples, endTime } = event.data;
      offset = Math.min(offset + 0.01, Date.now() - endTime * 1000);
      source.pushBlock(
        samples,
        offset +
          endTime * 1000 -
          (samples.length / DEFAULT_TARGET_SAMPLE_RATE) * 1000,
      );
    };
    closers.push(() => {
      tap.port.onmessage = null;
    });
    for (const track of stream.getAudioTracks()) {
      track.addEventListener("ended", () => source.finish());
    }
    context.createMediaStreamSource(stream).connect(tap);
    await Promise.all([context.resume(), speaker.resume()]);

    return {
      source,
      // Page-bound: these records are cleared when the tab navigates.
      // A broadcast is never the same again, so its job names it as well.
      fingerprint: [
        tabAudioId(playerId),
        params.mediaKey,
        endless ? jobId : durationMs,
      ].join(":"),
    };
  } catch (error) {
    release();
    throw error;
  }
}
