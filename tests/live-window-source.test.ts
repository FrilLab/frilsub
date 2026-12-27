import { describe, expect, it } from "vitest";
import { createLiveWindowSource } from "../lib/audio/live-window-source";
import { NO_END } from "../lib/audio/windowed-decoder";
import type { PlaybackAnchor } from "../lib/video/playback-clock";

const RATE = 16_000;
const anchor = (over: Partial<PlaybackAnchor> = {}): PlaybackAnchor => ({
  epoch: 0,
  at: 0,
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

function makeSource(durationMs = 60_000) {
  const states: string[] = [];
  const ends: string[] = [];
  const source = createLiveWindowSource(
    {
      id: "tab",
      sourceType: "detected-resource",
      name: "tab",
      format: "unknown",
      kind: "tab-audio",
      timelineOffsetMs: 0,
      durationMs,
    },
    {
      onState: (state) => states.push(state),
      onBroadcastEnd: (reason) => ends.push(reason),
    },
  );
  /** Feeds 100 ms blocks from one wall-clock moment to another. */
  const play = (
    fromAt: number,
    toAt: number,
    level: (at: number) => number = () => 0.2,
  ) => {
    for (let at = fromAt; at < toAt; at += 100) {
      source.pushBlock(new Float32Array(RATE / 10).fill(level(at)), at);
    }
  };
  const spans = async () => {
    const found: [number, number][] = [];
    for (;;) {
      const index = await source.live.next();
      if (index === null) return found;
      const window = await source.decodeWindow(index);
      found.push([window.sourceStartMs, window.sourceEndMs]);
      source.live.settle(index, true);
    }
  };
  return { source, play, spans, states, ends };
}

describe("sound of a broadcast read ahead", () => {
  const sound = (ms: number, level = 0.2) =>
    new Float32Array((ms / 1000) * RATE).fill(level);

  it("goes on with what was heard, and needs no second hearing", async () => {
    const { source, play, spans } = makeSource(NO_END);
    source.setAnchor(anchor({ durationMs: null, live: true }));
    play(0, 3_000);
    // Begins in the middle of what was heard already.
    expect(source.pushAhead(sound(8_000), 1_000)).toBe(true);
    play(3_000, 6_000);
    source.finish();
    const found = await spans();
    expect(found[0]?.[0]).toBe(0);
    expect(found.at(-1)?.[1]).toBe(9_000);
    for (const [i, [start]] of found.entries()) {
      if (i > 0) expect(start).toBe(found[i - 1]?.[1]);
    }
  });

  it("collects longer pieces while there is time, and hurries when there is not", async () => {
    const { source, play } = makeSource(NO_END);
    source.setAnchor(
      // Muted, so that only what was read counts.
      anchor({ durationMs: null, live: true, volume: 0 }),
    );
    source.pushAhead(sound(6_000), 10_000);
    let taken: number | null = null;
    void source.live.next().then((index) => {
      taken = index;
    });
    const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
    play(0, 4_000);
    await settled();
    expect(taken).toBeNull();
    play(4_000, 7_000);
    await settled();
    expect(taken).not.toBeNull();
    const window = await source.decodeWindow(taken ?? -1);
    expect(window.sourceStartMs).toBe(10_000);
  });

  it("recognizes nothing twice when the player overtakes the stream", async () => {
    const { source, play, spans } = makeSource(NO_END);
    source.setAnchor(anchor({ durationMs: null, live: true }));
    play(0, 1_000);
    source.pushAhead(sound(2_000), 0);
    play(1_000, 4_000);
    source.pushAhead(sound(4_000), 2_000);
    // Two short gaps, as between segments, must not move what follows.
    source.pushAhead(sound(3_000), 6_200);
    source.pushAhead(sound(3_000), 9_400);
    source.finish();
    const found = await spans();
    expect(found[0]?.[0]).toBe(0);
    for (const [i, [start]] of found.entries()) {
      if (i > 0) expect(start).toBeCloseTo(found[i - 1]?.[1] ?? 0, 0);
    }
    expect(found.at(-1)?.[1]).toBeCloseTo(12_400, 0);
  });

  it("hears the tab again after the end of what was read", async () => {
    const { source, play, spans } = makeSource(NO_END);
    source.setAnchor(anchor({ durationMs: null, live: true }));
    play(0, 1_000);
    source.pushAhead(sound(5_000), 1_000);
    source.endAhead();
    play(1_000, 10_000);
    source.finish();
    const found = (await spans()).sort((a, b) => a[0] - b[0]);
    expect(found[0]?.[0]).toBe(0);
    expect(found.at(-1)?.[1]).toBeGreaterThan(9_500);
  });

  it("does not keep more than a minute for a viewer who pauses", () => {
    const { source, play } = makeSource(NO_END);
    source.setAnchor(anchor({ durationMs: null, live: true }));
    play(0, 1_000);
    expect(source.pushAhead(sound(5_000), 50_000)).toBe(true);
    expect(source.pushAhead(sound(10_000), 55_000)).toBe(false);
  });
});

describe("listening to a playing tab", () => {
  it("leaves out what is heard while another player gives protected sound", async () => {
    const { source, play, spans, states } = makeSource();
    source.setAnchor(anchor());
    play(0, 5_000);
    source.setAnchor(
      anchor({ at: 5_000, timeMs: 5_000, protectedSound: true }),
    );
    play(5_000, 10_000);
    source.setAnchor(anchor({ at: 10_000, timeMs: 10_000 }));
    play(10_000, 15_000);
    source.finish();
    for (const [start, end] of await spans()) {
      expect(end <= 5_000 || start >= 10_000).toBe(true);
    }
    expect(states).toEqual(["listening", "waiting", "listening", "ended"]);
  });

  it("cuts at a pause in speech instead of through a word", async () => {
    const { source, play } = makeSource();
    source.setAnchor(anchor());
    play(0, 9_000, (at) => (at >= 6_000 && at < 6_600 ? 0 : 0.2));
    const index = await source.live.next();
    const window = await source.decodeWindow(index ?? -1);
    expect(window.sourceStartMs).toBe(0);
    expect(window.sourceEndMs).toBeGreaterThanOrEqual(6_000);
    expect(window.sourceEndMs).toBeLessThanOrEqual(6_600);
  });

  it("keeps media time across a pause and a seek", async () => {
    const { source, play, spans } = makeSource();
    source.setAnchor(anchor());
    source.setAnchor(anchor({ at: 3_000, timeMs: 3_000, playing: false }));
    source.setAnchor(anchor({ at: 8_000, timeMs: 3_000 }));
    source.setAnchor(anchor({ at: 10_000, timeMs: 40_000 }));
    play(0, 12_000);
    source.finish();
    // 5 s of pause never reach recognition, and 5-40 s is not claimed.
    expect(await spans()).toEqual([
      [0, 3_000],
      [3_000, 5_000],
      [40_000, 42_000],
    ]);
    expect(source.live.isComplete()).toBe(false);
  });

  it("recognizes what plays now before what was heard before a seek", async () => {
    const { source, play, spans } = makeSource();
    source.setAnchor(anchor());
    source.setAnchor(anchor({ at: 3_000, timeMs: 40_000, epoch: 1 }));
    play(0, 6_000);
    source.finish();
    expect(await spans()).toEqual([
      [40_000, 43_000],
      [0, 3_000],
    ]);
  });

  it("drops the oldest sound when recognition cannot keep up", async () => {
    const { source, play, spans } = makeSource();
    source.setAnchor(anchor());
    play(0, 9_000);
    const first = await source.live.next();
    // One piece is being recognized while 40 more seconds play.
    play(9_000, 49_000);
    expect(source.live.coveredMs()).toBe(0);
    source.live.settle(first ?? -1, true);
    source.finish();
    const late = await spans();
    expect(late.at(0)?.[0]).toBeGreaterThanOrEqual(32_000);
    expect(late.at(-1)?.[1]).toBe(49_000);
    expect(source.live.coveredMs()).toBeLessThan(24_000);
    expect(source.live.isComplete()).toBe(false);
  });

  it("does not count a piece that could not be recognized", async () => {
    const { source, play } = makeSource(4_000);
    source.setAnchor(anchor({ durationMs: 4_000 }));
    play(0, 4_000);
    source.finish();
    source.live.settle((await source.live.next()) ?? -1, false);
    expect(source.live.coveredMs()).toBe(0);
    expect(source.live.isComplete()).toBe(false);
  });

  it("maps sped-up playback to media time", async () => {
    const { source, play } = makeSource();
    source.setAnchor(anchor({ rate: 2, timeMs: 10_000 }));
    play(0, 4_000);
    source.finish();
    const window = await source.decodeWindow((await source.live.next()) ?? -1);
    expect([window.sourceStartMs, window.sourceEndMs]).toEqual([
      10_000, 18_000,
    ]);
    expect(window.durationMs).toBe(4_000);
  });

  it("ignores adverts and parts that were already recognized", async () => {
    const { source, play, spans } = makeSource();
    source.cover([[2_000, 4_000]]);
    source.setAnchor(anchor());
    source.setAnchor(anchor({ at: 6_000, timeMs: 0, durationMs: 15_000 }));
    source.setAnchor(anchor({ at: 9_000, timeMs: 6_000 }));
    play(0, 10_000);
    source.finish();
    expect(await spans()).toEqual([
      [0, 2_000],
      [4_000, 6_000],
      [6_000, 7_000],
    ]);
    expect(source.live.coveredMs()).toBe(7_000);
  });

  it("undoes the player's volume and reports a muted player", async () => {
    const { source, play, states } = makeSource();
    source.setAnchor(anchor({ volume: 0.1 }));
    play(0, 2_000, () => 0.02);
    source.setAnchor(anchor({ at: 2_000, timeMs: 2_000, volume: 0 }));
    play(2_000, 4_000, () => 0);
    source.finish();
    const window = await source.decodeWindow((await source.live.next()) ?? -1);
    expect(window.samples[100]).toBeCloseTo(0.2);
    expect(window.sourceEndMs).toBe(2_000);
    expect(await source.live.next()).toBeNull();
    expect(states).toEqual(["listening", "muted", "ended"]);
  });

  it("waits for more speech on every language probe without using it up", async () => {
    const { source, play } = makeSource();
    source.setAnchor(anchor());
    const first = source.readProbeSamples();
    play(0, 6_000);
    expect((await first).length).toBeGreaterThanOrEqual(3 * RATE);
    let done = false;
    const second = source.readProbeSamples().then((probe) => {
      done = true;
      return probe;
    });
    await Promise.resolve();
    expect(done).toBe(false);
    play(6_000, 12_000);
    expect((await second).length).toBeGreaterThanOrEqual(10 * RATE);
    const window = await source.decodeWindow((await source.live.next()) ?? -1);
    expect(window.sourceStartMs).toBe(0);
  });

  it("identifies the language from sound, not from the silence before it", async () => {
    const { source, play } = makeSource();
    source.setAnchor(anchor());
    let ready = false;
    const probe = source.readProbeSamples().then((samples) => {
      ready = true;
      return samples;
    });
    play(0, 4_000, () => 0.0005);
    play(4_000, 6_000);
    await Promise.resolve();
    // Six seconds have played, but only two of them carry sound.
    expect(ready).toBe(false);
    play(6_000, 10_000);
    const samples = await probe;
    expect(samples.length).toBe(3 * RATE);
    expect(samples.every((value) => value === Math.fround(0.2))).toBe(true);
  });

  it("is complete only when nearly all of the video was heard", async () => {
    const { source, play, spans } = makeSource(10_000);
    source.setAnchor(anchor({ durationMs: 10_000 }));
    play(0, 10_000);
    source.finish();
    await spans();
    expect(source.live.isComplete()).toBe(true);
  });

  it("ends a looping video once all of it was heard", async () => {
    const { source, play, spans, states } = makeSource(19_000);
    source.setAnchor(anchor({ durationMs: 19_000, timeMs: 4_000 }));
    source.setAnchor(anchor({ at: 15_000, durationMs: 19_000 }));
    source.setAnchor(anchor({ at: 34_000, durationMs: 19_000 }));
    play(0, 40_000);
    // Never told that the video ended, yet no further audio is awaited.
    const heard = await spans();
    expect(heard.at(0)?.[0]).toBe(4_000);
    expect(source.live.coveredMs()).toBeGreaterThanOrEqual(18_500);
    expect(states.at(-1)).toBe("ended");
  });

  it("answers language detection when a short video loops", async () => {
    const { source, play, spans, states } = makeSource(4_000);
    for (let at = 0; at < 20_000; at += 4_000) {
      source.setAnchor(anchor({ at, durationMs: 4_000 }));
    }
    const probe = source.readProbeSamples();
    play(0, 20_000);
    // Shorter than the ten seconds a second probe asks for, but all there is.
    expect((await probe).length).toBeGreaterThanOrEqual(3 * RATE);
    expect((await source.readProbeSamples()).length).toBeGreaterThan(3 * RATE);
    expect(await spans()).toHaveLength(1);
    expect(states.at(-1)).toBe("ended");
  });

  it("keeps waiting while a paused video still has unheard parts", () => {
    const { source, play, states } = makeSource();
    source.setAnchor(anchor());
    source.setAnchor(anchor({ at: 9_000, timeMs: 9_000, playing: false }));
    play(0, 10_000);
    source.finishIfOver(600_000);
    expect(states.at(-1)).toBe("waiting");
  });

  it.each([
    ["the player ended", { timeMs: 60_000, playing: false, ended: true }, 500],
    [
      "it stopped just short of the end",
      { timeMs: 59_700, playing: false },
      1_000,
    ],
    ["the page stopped reporting", { timeMs: 30_000 }, 10_000],
    ["its source was removed", { playing: false, durationMs: null }, 10_001],
    [
      "a page that hides it out of focus does not bring it back",
      { playing: false, durationMs: null, away: true },
      30_001,
    ],
  ])("finishes when %s", (_case, over, afterMs) => {
    const { source, states } = makeSource();
    source.setAnchor(anchor());
    source.setAnchor(anchor({ at: 1_000, ...over }));
    source.finishIfOver(1_000 + afterMs - 100);
    expect(states.at(-1)).not.toBe("ended");
    source.finishIfOver(1_000 + afterMs);
    expect(states.at(-1)).toBe("ended");
  });

  it("finishes at once when another video follows one heard in full", () => {
    const { source, play, states } = makeSource(19_000);
    source.setAnchor(anchor({ durationMs: 19_000 }));
    play(0, 18_000);
    expect(source.heardToEnd()).toBe(true);
    source.setAnchor(anchor({ at: 18_500, durationMs: 12_000 }));
    source.finishIfOver(18_600);
    expect(states.at(-1)).toBe("ended");
    // Late reports and audio of the next video change nothing.
    source.setAnchor(anchor({ at: 19_000, durationMs: 19_000 }));
    play(19_000, 30_000);
    expect(states.filter((state) => state === "ended")).toHaveLength(1);
  });

  describe("a broadcast", () => {
    const live = (over: Partial<PlaybackAnchor> = {}) =>
      anchor({ live: true, durationMs: null, load: 0, ...over });

    it("is heard until it ends, and then nothing is missing", async () => {
      const { source, play, spans, states } = makeSource(NO_END);
      source.setAnchor(live({ timeMs: 500_000 }));
      play(0, 10_000);
      source.setAnchor(
        live({
          at: 10_000,
          timeMs: 510_000,
          live: false,
          durationMs: 510_000,
          playing: false,
          ended: true,
        }),
      );
      source.finishIfOver(11_000);
      expect(states.at(-1)).toBe("ended");
      const heard = await spans();
      expect(heard.at(0)?.[0]).toBe(500_000);
      expect(heard.at(-1)?.[1]).toBe(510_000);
      expect(source.live.isComplete()).toBe(true);
    });

    it("waits while it is paused and does not take that for the end", () => {
      const { source, states } = makeSource(NO_END);
      source.setAnchor(live());
      source.setAnchor(live({ at: 5_000, timeMs: 5_000, playing: false }));
      source.finishIfOver(600_000);
      expect(states.at(-1)).toBe("waiting");
    });

    it("does not cut speech when the player changes its speed a little", async () => {
      const { source, play, spans } = makeSource(NO_END);
      source.setAnchor(live());
      source.setAnchor(live({ at: 2_000, timeMs: 2_000, rate: 1.03 }));
      source.setAnchor(live({ at: 4_000, timeMs: 4_060 }));
      play(0, 6_000);
      source.finish();
      expect(await spans()).toHaveLength(1);
    });

    it("goes on when the page loads its broadcast again as the popup closes", async () => {
      const { source, play, spans, ends } = makeSource(NO_END);
      source.setAnchor(live({ timeMs: 100_000 }));
      play(0, 1_000);
      source.setAnchor(
        live({ at: 1_000, timeMs: 0, playing: false, load: 1, epoch: 1 }),
      );
      source.setAnchor(live({ at: 2_000, timeMs: 7_000, load: 1, epoch: 1 }));
      play(1_000, 8_000);
      expect(ends).toEqual([]);
      // Later, it could be any broadcast.
      source.setAnchor(live({ at: 8_000, timeMs: 0, load: 2, epoch: 2 }));
      expect(ends).toEqual(["reloaded"]);
      // What was heard before the first reload is on another clock.
      expect(await spans()).toEqual([[7_000, 13_000]]);
    });

    it("ends when the player loads a broadcast again, also at the same place", async () => {
      const { source, play, spans, states, ends } = makeSource(NO_END);
      source.setAnchor(live({ timeMs: 100_000 }));
      play(0, 5_000);
      source.setAnchor(
        live({ at: 5_000, live: false, playing: false, away: true }),
      );
      source.finishIfOver(30_000);
      expect(states.at(-1)).toBe("waiting");
      play(29_500, 30_100);
      source.setAnchor(live({ at: 30_000, timeMs: 125_000, load: 1 }));
      expect(states.at(-1)).toBe("ended");
      expect(ends).toEqual(["reloaded"]);
      expect((await spans()).at(-1)?.[1]).toBe(105_000);
    });

    it("never hears an advert, not even one at the same place", async () => {
      const { source, play, spans } = makeSource(NO_END);
      source.setAnchor(live());
      source.setAnchor(
        live({ at: 500, live: false, durationMs: 15_000, load: 1 }),
      );
      play(0, 10_000);
      source.finish();
      expect(await spans()).toEqual([[0, 500]]);
    });

    it("sits through an advert, also before it begins", async () => {
      const { source, play, spans } = makeSource(NO_END);
      const advert = { live: false, durationMs: 15_000 };
      source.setAnchor(live({ ...advert }));
      source.setAnchor(live({ at: 3_000, timeMs: 900_000, load: 1 }));
      source.setAnchor(live({ at: 8_000, ...advert, load: 2 }));
      play(0, 12_000);
      source.finish();
      expect(await spans()).toEqual([[900_000, 905_000]]);
    });

    it.each([
      [0.5, 2],
      [1, 2],
      [2, 1],
    ])(
      "at speed %d, stops after %d hours of sound, recognized or not",
      (rate, hours) => {
        const { source, ends } = makeSource(NO_END);
        source.setAnchor(live({ rate }));
        const second = new Float32Array(RATE).fill(0.2);
        const limit = hours * 3_600;
        for (let at = 0; at < limit - 1; at += 1) {
          source.pushBlock(second, at * 1_000);
        }
        expect(ends).toEqual([]);
        source.pushBlock(second, (limit - 1) * 1_000);
        source.pushBlock(second, limit * 1_000);
        expect(ends).toEqual(["limit"]);
      },
    );
  });
});
