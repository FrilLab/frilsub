import { afterEach, describe, expect, it, vi } from "vitest";
import { createLiveWindowSource } from "../lib/audio/live-window-source";
import {
  canListenToPlayer,
  createAudioClock,
  createTabAudioEntry,
  openTabAudioSource,
  requestTabStreamId,
  tabAudioId,
} from "../lib/audio/tab-audio";
import { NO_END } from "../lib/audio/windowed-decoder";
import { runProgressiveWindowedSubtitleJob } from "../lib/stt/progressive-pipeline";
import { filterGeneratedTranscriptsForPlayer } from "../lib/video/media-capability";
import type { PlaybackAnchor } from "../lib/video/playback-clock";
import type { VideoPlayer } from "../lib/video/players";
import type { LocalSttEngine } from "../types/stt";
import manifestConfig from "../wxt.config";

const player = (over: Partial<VideoPlayer> = {}): VideoPlayer => ({
  id: "p1",
  duration: 60,
  width: 640,
  height: 360,
  paused: false,
  srcKind: "blob",
  ...over,
});

const anchor = (over: Partial<PlaybackAnchor> = {}): PlaybackAnchor => ({
  epoch: 0,
  load: 0,
  at: Date.now(),
  timeMs: 0,
  rate: 1,
  playing: true,
  ended: false,
  volume: 1,
  durationMs: 60_000,
  live: false,
  drm: false,
  ...over,
});

/** Simulates Chrome: the page reports one anchor, then capture is requested. */
function stubTab(
  first: PlaybackAnchor,
  options: { readonly captureError?: string } = {},
) {
  const emit = (next: PlaybackAnchor) => {
    for (const listener of [...listeners]) {
      listener(
        { type: "PLAYBACK_ANCHOR", jobId: "job", playerId: "p", anchor: next },
        { tab: { id: 7 } },
      );
    }
  };
  const listeners = new Set<(message: unknown, sender: unknown) => void>();
  const track = { stop: vi.fn(), addEventListener: vi.fn() };
  const contexts: { close: ReturnType<typeof vi.fn> }[] = [];
  const reports: boolean[] = [];
  const runtime: Record<string, unknown> = {
    onMessage: {
      addListener: (fn: never) => listeners.add(fn),
      removeListener: (fn: never) => listeners.delete(fn),
    },
    getURL: (path: string) => path,
  };
  const getStreamId = vi.fn(async () => {
    if (options.captureError) throw new Error(options.captureError);
    return "stream";
  });
  // Like an offscreen document, where Chrome offers only `runtime`.
  vi.stubGlobal("chrome", { runtime });
  const reportPlayback = async (active: boolean) => {
    reports.push(active);
    if (active) emit(first);
    return true;
  };
  const getUserMedia = vi.fn(async (_constraints: unknown) => ({
    getTracks: () => [track],
    getAudioTracks: () => [track],
  }));
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  const node = () => ({ connect: vi.fn(), port: { onmessage: null } });
  vi.stubGlobal(
    "AudioContext",
    class {
      destination = {};
      audioWorklet = { addModule: async () => undefined };
      close = vi.fn(async () => undefined);
      resume = async () => undefined;
      createMediaStreamSource = node;
      constructor() {
        contexts.push(this);
      }
    },
  );
  vi.stubGlobal(
    "AudioWorkletNode",
    class {
      port = { onmessage: null };
    },
  );
  const otherVideo = vi.fn();
  const endless = vi.fn();
  const broadcastEnd = vi.fn();
  const open = (knownDurationMs?: number) =>
    openTabAudioSource({
      ...(knownDurationMs === undefined ? {} : { knownDurationMs }),
      tabId: 7,
      frameId: 0,
      playerId: "p1",
      mediaKey: "media",
      jobId: "job",
      name: "site.test",
      signal: new AbortController().signal,
      onState: () => undefined,
      onOtherVideo: otherVideo,
      onEndless: endless,
      onBroadcastEnd: broadcastEnd,
      getStreamId,
      reportPlayback,
    });
  return {
    open,
    emit,
    otherVideo,
    endless,
    broadcastEnd,
    getStreamId,
    getUserMedia,
    track,
    contexts,
    reports,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("listening to the selected tab", () => {
  it("asks for tab audio only as an optional permission", () => {
    const manifest = manifestConfig.manifest as {
      permissions: string[];
      optional_permissions: string[];
    };
    expect(manifest.optional_permissions).toContain("tabCapture");
    const all = [...manifest.permissions, ...manifest.optional_permissions];
    expect(manifest.permissions).not.toContain("tabCapture");
    for (const name of ["audioCapture", "desktopCapture", "tabs"]) {
      expect(all).not.toContain(name);
    }
  });

  it("listens to broadcasts, but never to protected video", () => {
    expect(canListenToPlayer(player())).toBe(true);
    expect(canListenToPlayer(player({ isLive: true }))).toBe(true);
    expect(canListenToPlayer(player({ duration: 5 * 3_600 }))).toBe(true);
    expect(canListenToPlayer(player({ drmProtected: true }))).toBe(false);
    expect(
      canListenToPlayer(player({ isLive: true, drmProtected: true })),
    ).toBe(false);
    expect(canListenToPlayer(null)).toBe(false);
  });

  it("finds the time again after the sound device stood still", () => {
    const clock = createAudioClock();
    for (let i = 0; i < 100; i += 1) clock.offsetFor(i * 100 + 20, i * 100);
    // A late message does not move the clock.
    expect(clock.offsetFor(10_400, 10_000)).toBe(20);
    // The device paused for five seconds, and the audio clock with it.
    let offset = 0;
    for (let i = 0; i < 40; i += 1) {
      offset = clock.offsetFor(15_120 + i * 100, 10_100 + i * 100);
    }
    expect(offset).toBe(5_020);
  });

  it("keeps the page address out of the job", () => {
    const entry = createTabAudioEntry(player(), "https://site.test");
    expect(entry.url).toBe("https://site.test");
    expect(entry.kind).toBe("tab-audio");
  });

  it.each([
    ["protected", anchor({ drm: true }), "audioUnsupportedDrm"],
    [
      "protected live",
      anchor({ drm: true, live: true, durationMs: null }),
      "audioUnsupportedDrm",
    ],
  ])(
    "refuses %s video before any sound is captured",
    async (_n, first, key) => {
      const tab = stubTab(first);
      await expect(tab.open()).rejects.toThrow(key);
      expect(tab.getStreamId).not.toHaveBeenCalled();
      expect(tab.getUserMedia).not.toHaveBeenCalled();
      expect(tab.reports).toEqual([true, false]);
    },
  );

  describe("when the page empties its player while the popup is open", () => {
    const empty = anchor({ playing: false, durationMs: null });
    const openEmptied = async () => {
      const whole = anchor().durationMs ?? 0;
      const tab = stubTab(empty);
      const { source } = await tab.open(whole);
      return { tab, source, whole };
    };

    it("waits for the same video, also while it loads", async () => {
      const { tab, source, whole } = await openEmptied();
      expect(source.meta.durationMs).toBe(whole);
      tab.emit(empty);
      const endless = anchor({ live: true, durationMs: null });
      tab.emit({ ...endless, playing: false });
      tab.emit(endless);
      tab.emit({ ...endless, at: endless.at + 2_000 });
      tab.emit(anchor({ durationMs: whole }));
      expect(tab.otherVideo).not.toHaveBeenCalled();
      expect(tab.track.stop).not.toHaveBeenCalled();
    });

    it.each([
      ["a shorter video", anchor({ durationMs: 20_000 })],
      ["a protected video", anchor({ drm: true })],
    ])("stops if %s comes back instead", async (_name, other) => {
      const { tab } = await openEmptied();
      tab.emit(other);
      expect(tab.otherVideo).toHaveBeenCalledOnce();
      expect(tab.track.stop).toHaveBeenCalled();
    });

    it("stops if what comes back goes on without an end", async () => {
      const { tab } = await openEmptied();
      const live = anchor({ live: true, durationMs: null });
      tab.emit(live);
      expect(tab.otherVideo).not.toHaveBeenCalled();
      tab.emit({ ...live, at: live.at + 6_000 });
      expect(tab.otherVideo).toHaveBeenCalledOnce();
      expect(tab.track.stop).toHaveBeenCalled();
    });
  });

  describe("broadcasts", () => {
    const live = (over: Partial<PlaybackAnchor> = {}) =>
      anchor({ live: true, durationMs: null, timeMs: 30_000, ...over });

    it.each([
      ["without a length", live()],
      [
        "with the length of what can be rewound",
        anchor({ durationMs: 5 * 3_600_000, timeMs: 5 * 3_600_000 }),
      ],
    ])("has no end %s, and is never found again", async (_name, first) => {
      const one = await stubTab(first).open();
      expect(one.source.meta.durationMs).toBe(NO_END);
      expect(one.fingerprint).toContain("job");
    });

    it("goes on when the same media grows", async () => {
      const tab = stubTab(anchor({ timeMs: 55_000 }));
      const { source } = await tab.open();
      tab.emit(anchor({ durationMs: 66_000, timeMs: 61_000 }));
      tab.emit(anchor({ durationMs: 72_000, timeMs: 67_000 }));
      expect(tab.endless).toHaveBeenCalledOnce();
      expect(source.meta.durationMs).toBe(NO_END);
      expect(tab.track.stop).not.toHaveBeenCalled();
      expect(tab.otherVideo).not.toHaveBeenCalled();
    });

    it("waits for a broadcast that the page took away", async () => {
      const tab = stubTab(anchor({ playing: false, durationMs: null }));
      const { source } = await tab.open(NO_END);
      tab.emit(anchor({ durationMs: 15_000 }));
      tab.emit(live({ load: 1 }));
      expect(source.meta.durationMs).toBe(NO_END);
      expect(tab.track.stop).not.toHaveBeenCalled();
    });

    it("knows one shown with a length by its place near the end", async () => {
      const gone = anchor({ playing: false, durationMs: null });
      const back = { load: 1, durationMs: 70_000 };
      const same = stubTab(gone);
      await same.open(60_000);
      same.emit(anchor({ ...back, timeMs: 0, playing: false }));
      same.emit(anchor({ ...back, timeMs: 66_000 }));
      expect(same.endless).toHaveBeenCalledOnce();
      const long = 900_000;
      const other = stubTab(gone);
      await other.open(long - 10_000);
      other.emit(anchor({ load: 1, durationMs: long }));
      expect(other.otherVideo).toHaveBeenCalledOnce();
      // A short advert, and then a video that is not much longer.
      const advert = stubTab(gone);
      await advert.open(20_000);
      advert.emit(anchor({ load: 1, durationMs: 100_000 }));
      expect(advert.otherVideo).toHaveBeenCalledOnce();
      expect(advert.endless).not.toHaveBeenCalled();
    });

    it("stops when it turns out to be protected", async () => {
      const tab = stubTab(live());
      await tab.open();
      tab.emit(live({ drm: true }));
      expect(tab.track.stop).toHaveBeenCalled();
    });
  });

  it("captures only the chosen tab and stops everything on release", async () => {
    const tab = stubTab(anchor());
    const { source } = await tab.open();
    expect(tab.getUserMedia).toHaveBeenCalledWith({
      audio: {
        mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: "stream" },
      },
      video: false,
    });
    source.releaseAll();
    expect(tab.track.stop).toHaveBeenCalled();
    expect(tab.contexts).toHaveLength(2);
    for (const context of tab.contexts) {
      expect(context.close).toHaveBeenCalled();
    }
    expect(tab.reports.at(-1)).toBe(false);
  });

  it("stops, and does not follow, when another video takes over", async () => {
    const clip = stubTab(anchor({ durationMs: 15_000 }));
    await clip.open();
    clip.emit(anchor({ durationMs: 600_000, load: 1 }));
    expect(clip.track.stop).toHaveBeenCalled();
    expect(clip.reports.at(-1)).toBe(false);
    expect(clip.otherVideo).toHaveBeenCalledTimes(1);
    expect(clip.getStreamId).toHaveBeenCalledTimes(1);

    // A video that was long enough to be the real one keeps its subtitles.
    const video = stubTab(anchor({ durationMs: 120_000 }));
    await video.open();
    video.emit(anchor({ durationMs: 600_000, load: 1 }));
    expect(video.track.stop).toHaveBeenCalled();
    expect(video.otherVideo).not.toHaveBeenCalled();
  });

  it("asks Chrome for one tab's sound, for one page where it must be named", async () => {
    const getMediaStreamId = vi.fn(
      (_options: unknown, callback: (id: string) => void) => callback("id"),
    );
    vi.stubGlobal("chrome", { runtime: {}, tabCapture: { getMediaStreamId } });
    await expect(requestTabStreamId(7)).resolves.toBe("id");
    await requestTabStreamId(7, 99);
    expect(getMediaStreamId.mock.calls.map(([options]) => options)).toEqual([
      { targetTabId: 7 },
      { targetTabId: 7, consumerTabId: 99 },
    ]);
  });

  it("waits for an earlier capture of the tab to end", async () => {
    const runtime: { lastError?: { message: string } } = {};
    let busy = 2;
    const getMediaStreamId = vi.fn(
      (_options: unknown, callback: (id: string) => void) => {
        busy -= 1;
        if (busy >= 0) {
          runtime.lastError = {
            message: "Cannot capture a tab with an active stream.",
          };
        }
        callback(busy >= 0 ? "" : "id");
        delete runtime.lastError;
      },
    );
    vi.stubGlobal("chrome", { runtime, tabCapture: { getMediaStreamId } });
    await expect(requestTabStreamId(7)).resolves.toBe("id");
    expect(getMediaStreamId).toHaveBeenCalledTimes(3);
  });

  it("explains that the toolbar icon is needed and falls back to nothing", async () => {
    const tab = stubTab(anchor(), {
      captureError:
        "Extension has not been invoked for the current page (see activeTab permission).",
    });
    await expect(tab.open()).rejects.toThrow("listenNeedsClick");
    expect(tab.getUserMedia).not.toHaveBeenCalled();
  });

  it("shows heard subtitles only for the player that was heard", () => {
    const record = (id: string, sourceAudioId: string) =>
      ({ id, cacheIdentity: { sourceAudioId } }) as never;
    const records = [
      record("mine", tabAudioId("p1")),
      record("other", tabAudioId("p2")),
    ];
    for (const srcKind of ["blob", "direct"] as const) {
      const selected = player({ srcKind, srcHash: "h" });
      expect(
        filterGeneratedTranscriptsForPlayer(records, selected, [], 2).map(
          (r) => r.id,
        ),
      ).toEqual(["mine"]);
    }
  });

  it("turns heard speech into media-time cues and stays unfinished", async () => {
    const source = createLiveWindowSource({
      id: "tab",
      sourceType: "detected-resource",
      name: "tab",
      format: "unknown",
      kind: "tab-audio",
      timelineOffsetMs: 0,
      durationMs: 60_000,
    });
    // Played at double speed from 20 s: 6 s of sound is 12 s of video.
    source.setAnchor(anchor({ at: 0, timeMs: 20_000, rate: 2 }));
    for (let at = 0; at < 6_000; at += 100) {
      source.pushBlock(new Float32Array(1600).fill(0.2), at);
    }
    source.finish();
    const engine: LocalSttEngine = {
      id: "whisper-base-q8",
      checkAvailability: async () => ({
        engineId: "whisper-base-q8",
        state: "ready",
        timingProvenance: "accurate",
      }),
      prepare: async () => ({
        ok: true,
        session: {
          engineId: "whisper-base-q8:webgpu",
          timingProvenance: "accurate",
          transcribeChunk: async () => ({
            timingProvenance: "accurate",
            segments: [
              { startOffsetMs: 1_000, endOffsetMs: 3_000, text: "Hello there" },
            ],
          }),
          destroy: () => undefined,
        },
      }),
    };
    const result = await runProgressiveWindowedSubtitleJob(source, {
      mode: "generate-only",
      sourceLanguage: "en",
      targetLanguage: "ko",
      engine,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.track.timing).toBe("timed");
    if (result.track.timing !== "timed") return;
    expect(result.track.cues[0]).toMatchObject({
      startMs: 22_000,
      endMs: 26_000,
    });
    expect(result.isPartial).toBe(true);
    expect(result.snapshot.completedAudioDurationMs).toBe(12_000);
  });
});
