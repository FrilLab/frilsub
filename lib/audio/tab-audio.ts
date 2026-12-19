import type { AudioEntry } from "../../types/audio";
import { DEFAULT_TARGET_SAMPLE_RATE } from "../stt-poc/audio";
import {
  isPlaybackAnchorMessage,
  type PlaybackAnchor,
  reportPlaybackInDocument,
} from "../video/playback-clock";
import type { VideoPlayer } from "../video/players";
import {
  createLiveWindowSource,
  type LiveAudioState,
  type LiveWindowSource,
} from "./live-window-source";
import { MAX_WINDOWED_DURATION_MS } from "./windowed-decoder";

export const TAB_AUDIO_PERMISSION: chrome.permissions.Permissions = {
  permissions: ["tabCapture"],
};
const FIRST_ANCHOR_TIMEOUT_MS = 5_000;
/** An opening advert is short; a longer video that changes was the video. */
const MAX_OPENING_ADVERT_MS = 60_000;
const END_CHECK_MS = 500;

export const tabAudioId = (playerId: string) => `tab-audio:${playerId}`;

/** Protected, live and overlong video is refused however its sound is read. */
export function canListenToPlayer(
  player: VideoPlayer | null | undefined,
): boolean {
  return Boolean(
    player &&
      !player.drmProtected &&
      !player.isLive &&
      (player.duration ?? 0) * 1000 <= MAX_WINDOWED_DURATION_MS,
  );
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

/** Uses the callback form: Chrome before 116 returns no promise here. */
function requestStreamId(
  targetTabId: number,
  consumerTabId: number | undefined,
): Promise<string> {
  return new Promise((resolve, reject) => {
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
}

async function openTabStream(tabId: number): Promise<MediaStream> {
  const consumer = await chrome.tabs.getCurrent();
  for (let attempt = 0; ; attempt += 1) {
    try {
      const streamId = await requestStreamId(tabId, consumer?.id);
      return await navigator.mediaDevices.getUserMedia({
        audio: {
          mandatory: {
            chromeMediaSource: "tab",
            chromeMediaSourceId: streamId,
          },
        } as unknown as MediaTrackConstraints,
        video: false,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : "";
      if (/not been invoked/i.test(reason)) throw new Error("listenNeedsClick");
      // An earlier capture of this tab can take a moment to end.
      if (attempt >= 4 || !/active stream/i.test(reason)) {
        throw new Error("listenFailed");
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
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
  readonly signal: AbortSignal;
  readonly onState: (state: LiveAudioState) => void;
  /** A longer video replaced the one listened to, as after an opening advert. */
  readonly onLongerMedia: () => void;
}): Promise<{ source: LiveWindowSource; fingerprint: string }> {
  const { tabId, jobId, playerId, signal } = params;
  const closers: (() => void)[] = [];
  const release = () => {
    for (const close of closers.splice(0)) close();
  };
  const report = (id: string | null) =>
    chrome.scripting.executeScript({
      target: { tabId, frameIds: [params.frameId] },
      func: reportPlaybackInDocument,
      args: [playerId, id],
    });

  try {
    let onAnchor: (anchor: PlaybackAnchor) => void = () => undefined;
    const first = new Promise<PlaybackAnchor>((resolve, reject) => {
      const early: PlaybackAnchor[] = [];
      onAnchor = (anchor) => {
        early.push(anchor);
        if (anchor.durationMs !== null || anchor.live || anchor.drm) {
          resolve(anchor);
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
      void report(null).catch(() => undefined);
    });

    const [injected] = await report(jobId);
    if (!injected?.result) throw new Error("audioUnavailable");
    const anchor = await first;
    if (anchor.drm) throw new Error("audioUnsupportedDrm");
    if (anchor.live || anchor.durationMs === null) {
      throw new Error("audioUnsupportedLive");
    }
    const durationMs = Math.round(anchor.durationMs);
    if (durationMs > MAX_WINDOWED_DURATION_MS) throw new Error("audioTooLong");

    const stream = await openTabStream(tabId);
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
      { signal, onState: params.onState, onRelease: release },
    );

    onAnchor = (next) => {
      source.setAnchor(next);
      if ((next.durationMs ?? 0) <= durationMs + 1_500) return;
      // Only a short clip that was not heard in full can have been an advert.
      // Anything else keeps its subtitles; the next video needs its own start.
      if (durationMs <= MAX_OPENING_ADVERT_MS && !source.heardToEnd()) {
        params.onLongerMedia();
      } else {
        source.finish();
      }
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
      fingerprint: `${tabAudioId(playerId)}:${durationMs}`.slice(0, 128),
    };
  } catch (error) {
    release();
    throw error;
  }
}
