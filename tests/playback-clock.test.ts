import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isPlaybackAnchorMessage,
  type PlaybackAnchorMessage,
  playbackPositionMs,
  reportPlaybackInDocument,
} from "../lib/video/playback-clock";

const sent: PlaybackAnchorMessage[] = [];
let media: HTMLMediaElement;
let focused = true;

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  sent.length = 0;
  focused = true;
  vi.stubGlobal(
    "document",
    Object.assign(new EventTarget(), { hasFocus: () => focused }),
  );
  vi.stubGlobal("HTMLMediaElement", { HAVE_FUTURE_DATA: 3 });
  vi.stubGlobal("chrome", {
    runtime: {
      sendMessage: async (message: PlaybackAnchorMessage) => {
        sent.push(message);
      },
    },
  });
  media = Object.assign(new EventTarget(), {
    currentTime: 0,
    playbackRate: 1,
    paused: false,
    ended: false,
    seeking: false,
    readyState: 4,
    muted: false,
    volume: 1,
    duration: 600,
  }) as unknown as HTMLMediaElement;
  vi.stubGlobal("__frilsubPlayers", {
    elements: new Map([["p", { deref: () => media }]]),
  });
});
afterEach(() => {
  reportPlaybackInDocument("p", "new", false);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const seek = (to: number) => {
  media.currentTime = to;
  media.dispatchEvent(new Event("seeking"));
};

describe("reports of the player's position", () => {
  it("thins out a dragged seek bar but always sends where it ended", () => {
    expect(reportPlaybackInDocument("p", "job", true)).toBe(true);
    for (let to = 1; to <= 40; to += 1) {
      vi.advanceTimersByTime(10);
      seek(to);
    }
    vi.advanceTimersByTime(200);
    // 400 ms of dragging, at most one report in 100 ms.
    expect(sent.length).toBeLessThanOrEqual(6);
    expect(sent.at(-1)?.anchor.timeMs).toBe(40_000);
    expect(sent.every(isPlaybackAnchorMessage)).toBe(true);
    const epochs = sent.map(({ anchor }) => anchor.epoch);
    expect(epochs).toEqual([...epochs].sort((a, b) => a - b));
    expect(new Set(epochs).size).toBe(epochs.length);
  });

  it("keeps the newer job's reports when an older job stops late", () => {
    reportPlaybackInDocument("p", "old", true);
    vi.advanceTimersByTime(1_000);
    reportPlaybackInDocument("p", "new", true);
    reportPlaybackInDocument("p", "old", false);
    seek(30);
    expect(sent.at(-1)).toMatchObject({ jobId: "new", playerId: "p" });
    const [first, last] = [sent[0], sent.at(-1)];
    expect(last?.anchor.epoch).toBeGreaterThan(first?.anchor.epoch ?? 0);
    const count = sent.length;
    reportPlaybackInDocument("p", "new", false);
    seek(50);
    expect(sent).toHaveLength(count);
  });

  it("tells when the page is not in focus", () => {
    reportPlaybackInDocument("p", "job", true);
    expect(sent.at(-1)?.anchor.away).toBeUndefined();
    focused = false;
    media.dispatchEvent(new Event("pause"));
    expect(sent.at(-1)?.anchor.away).toBe(true);
  });

  it("tells when another player gives protected sound", () => {
    const other = { mediaKeys: {}, paused: false, muted: true, volume: 1 };
    vi.stubGlobal("__frilsubPlayers", {
      elements: new Map<string, unknown>([
        ["p", { deref: () => media }],
        ["other", { deref: () => other }],
        ["gone", { deref: () => undefined }],
      ]),
    });
    reportPlaybackInDocument("p", "job", true);
    expect(sent.at(-1)?.anchor.protectedSound).toBeUndefined();
    other.muted = false;
    document.dispatchEvent(new Event("volumechange"));
    expect(sent.at(-1)?.anchor).toMatchObject({
      protectedSound: true,
      drm: false,
    });
    other.paused = true;
    vi.advanceTimersByTime(1_000);
    media.dispatchEvent(new Event("timeupdate"));
    expect(sent.at(-1)?.anchor.protectedSound).toBeUndefined();
    const count = sent.length;
    reportPlaybackInDocument("p", "job", false);
    document.dispatchEvent(new Event("play"));
    expect(sent).toHaveLength(count);
  });

  it("follows playback between reports, but not for long", () => {
    reportPlaybackInDocument("p", "job", true);
    const anchor = sent[0]?.anchor;
    if (!anchor) throw new Error("expected a report");
    const faster = { ...anchor, timeMs: 10_000, rate: 2 };
    expect(playbackPositionMs(faster, faster.at + 1_000)).toBe(12_000);
    expect(playbackPositionMs(faster, faster.at + 60_000)).toBe(16_000);
    expect(
      playbackPositionMs({ ...faster, playing: false }, faster.at + 1_000),
    ).toBe(10_000);
  });
});
