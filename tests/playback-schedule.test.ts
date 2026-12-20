import { describe, expect, it, vi } from "vitest";
import {
  createPcmWindowedAudioSource,
  createWindowPlanner,
  type WindowedAudioSource,
} from "../lib/audio/windowed-decoder";
import { PlaybackSchedule } from "../lib/stt/playback-schedule";
import { createWindowFeed } from "../lib/stt/window-feed";

const MINUTE = 60_000;

describe("what to recognize next", () => {
  const take = (schedule: PlaybackSchedule, playheadMs: number) => {
    const planned = schedule.next(playheadMs);
    if (planned) schedule.settle(planned, "recognized");
    return planned?.range ?? null;
  };

  it("starts short at the playhead, grows, then fills what was left", () => {
    const schedule = new PlaybackSchedule(2 * MINUTE);
    expect(take(schedule, 60_000)).toEqual([59_000, 65_000]);
    expect(take(schedule, 61_000)).toEqual([65_000, 77_000]);
    expect(take(schedule, 62_000)).toEqual([77_000, 102_000]);
    expect(take(schedule, 63_000)).toEqual([102_000, 120_000]);
    expect(schedule.isComplete()).toBe(false);
    expect(take(schedule, 64_000)).toEqual([0, 25_000]);
    expect(take(schedule, 65_000)).toEqual([25_000, 50_000]);
    expect(take(schedule, 66_000)).toEqual([50_000, 59_000]);
    expect(take(schedule, 67_000)).toBeNull();
    expect(schedule.isComplete()).toBe(true);
    expect(schedule.coveredMs()).toBe(2 * MINUTE);
  });

  it("follows every jump and never repeats finished time", () => {
    const schedule = new PlaybackSchedule(5 * MINUTE);
    take(schedule, 0);
    take(schedule, 200_000);
    expect(take(schedule, 100_000)).toEqual([99_000, 105_000]);
    // Back to finished time: what follows it is next.
    expect(schedule.readyAheadMs(2_000)).toBe(4_000);
    expect(take(schedule, 2_000)).toEqual([6_000, 18_000]);
    expect(schedule.coveredMs()).toBe(3 * 6_000 + 12_000);
  });

  it("leaves no scraps that need a window of their own", () => {
    const schedule = new PlaybackSchedule(20_000);
    expect(take(schedule, 3_000)).toEqual([0, 6_000]);
    expect(take(schedule, 3_000)).toEqual([6_000, 20_000]);
    expect(take(new PlaybackSchedule(8_500), 0)).toEqual([0, 8_500]);
  });

  it("knows when the viewer waits for another place", () => {
    const schedule = new PlaybackSchedule(5 * MINUTE, [[0, 30_000]]);
    const current = schedule.next(30_000);
    if (!current) throw new Error("expected a window");
    expect(schedule.needsOther(current, 31_000)).toBe(false);
    expect(schedule.needsOther(current, 10_000)).toBe(false);
    expect(schedule.needsOther(current, 200_000)).toBe(true);
  });

  it("resumes only missing time and does not retry a failure", () => {
    const schedule = new PlaybackSchedule(40_000, [
      [0, 10_000],
      [20_000, 40_000],
    ]);
    const planned = schedule.next(0);
    expect(planned?.range).toEqual([10_000, 20_000]);
    if (planned) schedule.settle(planned, "failed");
    expect(schedule.next(0)).toBeNull();
    expect(schedule.isComplete()).toBe(false);
    expect(schedule.coveredMs()).toBe(30_000);
  });

  it("puts a window that was given up back", () => {
    const schedule = new PlaybackSchedule(MINUTE);
    const planned = schedule.next(0);
    if (!planned) throw new Error("expected a window");
    expect(schedule.next(0)?.range[0]).toBe(6_000);
    schedule.release(planned);
    expect(schedule.next(0)?.range).toEqual([0, 6_000]);
  });
});

describe("reading windows", () => {
  const RATE = 16_000;

  it("cuts at a pause and loses nothing between windows", async () => {
    const samples = new Float32Array(60 * RATE).fill(0.3);
    samples.fill(0, 5.2 * RATE, 5.5 * RATE);
    const source = createPcmWindowedAudioSource({
      id: "a",
      sourceType: "local-file",
      name: "a.wav",
      format: "wav",
      kind: "local-file",
      timelineOffsetMs: 0,
      samples,
      sampleRate: RATE,
      originalChannels: 1,
      durationMs: 60_000,
      byteLength: 1,
      intervals: [],
      speechIntervalCount: 0,
      silenceIntervalCount: 0,
      silenceRatio: 0,
    });
    const feed = createWindowFeed(source, { playheadMs: () => 0 });
    const spans: [number, number][] = [];
    for (let fed = await feed.next(); fed; fed = await feed.next()) {
      if (!("window" in fed)) throw fed.error;
      const { sourceStartMs, sourceEndMs } = fed.window;
      expect(fed.window.samples.length / RATE).toBeCloseTo(
        (sourceEndMs - sourceStartMs) / 1000,
        2,
      );
      spans.push([sourceStartMs, sourceEndMs]);
      feed.settle("recognized");
    }
    expect(spans[0]?.[1]).toBeGreaterThan(5_200);
    expect(spans[0]?.[1]).toBeLessThan(5_500);
    for (const [i, [start]] of spans.entries()) {
      expect(start).toBe(spans[i - 1]?.[1] ?? 0);
    }
    expect(spans.at(-1)?.[1]).toBe(60_000);
    expect(feed.isComplete()).toBe(true);
  });

  /** Reads stay open until they are given up or `finish` is called. */
  function slowSource() {
    const { windows, planWindow } = createWindowPlanner(10 * MINUTE);
    const reads: { startMs: number; aborted: boolean; finish: () => void }[] =
      [];
    let active = 0;
    let mostActive = 0;
    const source = {
      meta: { durationMs: 10 * MINUTE, sampleRate: RATE, timelineOffsetMs: 0 },
      windows,
      planWindow,
      decodeWindow: (index: number, signal?: AbortSignal) =>
        new Promise((resolve, reject) => {
          const window = windows[index];
          if (!window) throw new RangeError("window");
          active += 1;
          mostActive = Math.max(mostActive, active);
          const read = {
            startMs: window.sourceStartMs,
            aborted: false,
            finish: () => {
              active -= 1;
              resolve({
                ...window,
                samples: new Float32Array((window.durationMs / 1000) * RATE),
                sampleRate: RATE,
                rms: 0,
                isSilence: false,
                ownsSamples: true,
              });
            },
          };
          reads.push(read);
          signal?.addEventListener("abort", () => {
            active -= 1;
            read.aborted = true;
            reject(new Error("audioCancelled"));
          });
        }),
      releaseWindow: vi.fn(),
    } as unknown as WindowedAudioSource;
    return { source, reads, mostActive: () => mostActive };
  }
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("ten quick seeks leave one read, at the newest position", async () => {
    const { source, reads, mostActive } = slowSource();
    let playheadMs = 0;
    const feed = createWindowFeed(source, { playheadMs: () => playheadMs });
    const first = feed.next();
    await settled();
    for (let seek = 1; seek <= 10; seek += 1) {
      playheadMs = seek * 50_000;
      feed.reconsider();
    }
    await settled();
    const open = reads.filter(({ aborted }) => !aborted);
    expect(open.map(({ startMs }) => startMs)).toEqual([499_000]);
    expect(reads.length).toBeLessThanOrEqual(2);
    expect(mostActive()).toBe(1);
    open[0]?.finish();
    const fed = await first;
    expect(fed && "window" in fed && fed.window.sourceStartMs).toBeGreaterThan(
      498_999,
    );
  });

  it("replaces the window read ahead when the viewer jumps", async () => {
    const { source, reads } = slowSource();
    let playheadMs = 0;
    const feed = createWindowFeed(source, { playheadMs: () => playheadMs });
    const first = feed.next();
    await settled();
    reads[0]?.finish();
    await first;
    feed.readAhead();
    playheadMs = 300_000;
    feed.reconsider();
    await settled();
    expect(reads.map(({ aborted }) => aborted)).toEqual([false, true, false]);
    expect(reads[2]?.startMs).toBe(299_000);
    // Ordinary playback does not disturb it.
    playheadMs = 301_500;
    feed.reconsider();
    await settled();
    expect(reads).toHaveLength(3);
    await feed.release();
    expect(reads[2]?.aborted).toBe(true);
  });
});
