import { diagnose } from "../diagnostics";
import { computeRms, DEFAULT_TARGET_SAMPLE_RATE } from "../stt-poc/audio";
import type { PlaybackAnchor } from "../video/playback-clock";
import {
  type DecodedAudioWindow,
  MAX_WINDOWED_DURATION_MS,
  mergeRanges,
  NO_END,
  quietestPoint,
  type TimeRange,
  type WindowDescriptor,
  type WindowedAudioSource,
  type WindowedAudioSourceMeta,
} from "./windowed-decoder";

const RATE = DEFAULT_TARGET_SAMPLE_RATE;
/**
 * Shortest piece to recognize while more audio keeps arriving. Shorter ones get
 * clearly more words wrong (docs/RELEASE_2.0.md). Recognizing a piece costs
 * about the same at any length, so a slow computer gets longer ones.
 */
const MIN_PIECE_MS = 4_000;
const MAX_MIN_PIECE_MS = 10_000;
/** Sound for the first guess at the language; later guesses wait for more. */
const FIRST_PROBE_MS = 3_000;
const NEXT_PROBE_MS = 5_000;
/** After this long, cut at the quietest point even without a real pause. */
const SOFT_PIECE_MS = 8_000;
const MAX_PIECE_MS = 15_000;
/**
 * Sound waiting to be recognized. Beyond this the subtitles would be too late,
 * so the oldest is dropped and stays open for another hearing.
 */
const MAX_PENDING_MS = 15_000;
/** The language is not known yet, and telling it may need this much. */
const MAX_PROBE_PENDING_MS = 30_000;
/** Drops at least this much at once, not a block at a time. */
const DROP_STEP_MS = 2_000;
const MIN_LEFTOVER_MS = 400;
/**
 * Sound read ahead is collected for as long as its subtitles are still ready
 * in time, because longer pieces get fewer words wrong. This much is left for
 * the way to the page and for a slower recognition.
 */
const AHEAD_MARGIN_MS = 2_500;
/** Once time is short, wait no longer than this for a real pause. */
const HURRIED_PIECE_MS = 5_000;
/** While the viewer pauses, a broadcast goes on without being kept. */
const MAX_AHEAD_MS = 60_000;
/** Blocks wait this long so a pause or seek reported late still applies. */
const SETTLE_MS = 250;
const JUMP_MS = 350;
/** Heard and read sound meet within half a block. */
const SEAM_MS = 50;
/**
 * About -64 dB: nothing at all. Quiet recordings and players that turn down the
 * sound themselves are well below normal speech; noise is told apart later.
 */
const SILENCE_RMS = 0.0006;
const QUIET_FRAME_MS = 200;
/** Another length this different means an advert or another video is showing. */
const SAME_MEDIA_TOLERANCE_MS = 1_500;
/** The last captured blocks arrive shortly after the player has ended. */
const END_SETTLE_MS = 500;
/** Some players stop just short of the end without reporting it. */
const NEAR_END_MS = 500;
/** A playing page checks in every second; longer silence means it is gone. */
const LOST_PLAYER_MS = 10_000;
/** How long a page may take its video away while the viewer is elsewhere. */
const AWAY_PLAYER_MS = 30_000;
/** Longest advert to sit through before assuming another video took over. */
const MAX_OTHER_MEDIA_MS = 5 * 60_000;
/**
 * The popup closes right after the start, and a page that let go of its
 * broadcast when it lost the focus then loads it again.
 */
const START_RELOAD_MS = 5_000;
/** Players of broadcasts change their speed this little to stay in step. */
const SAME_RATE = 0.06;

interface Run {
  /** Counts the viewer's jumps, so speech around a seek is never mixed. */
  readonly epoch: number;
  startMs: number;
  rate: number;
  samples: Float32Array;
  length: number;
}

export type LiveAudioState = "listening" | "waiting" | "muted" | "ended";

/** Why listening to a broadcast ended before the broadcast did. */
export type BroadcastEnd = "reloaded" | "limit";

export interface LiveWindowSource extends WindowedAudioSource {
  readonly live: NonNullable<WindowedAudioSource["live"]>;
  setAnchor(anchor: PlaybackAnchor): void;
  /** The player's media turned out to go on and on: it is a broadcast. */
  becomeEndless(anchor: PlaybackAnchor): void;
  /** Adds captured mono audio that started at wall-clock time `at`. */
  pushBlock(samples: Float32Array, at: number): void;
  /**
   * Adds sound of the same broadcast that was read before it plays. What is
   * known already is left out. Until the player gets there, the tab's sound of
   * this time is not needed. False if this is too far ahead to be kept.
   */
  pushAhead(samples: Float32Array, startMs: number): boolean;
  /** No more sound comes ahead; the tab is heard again from its end on. */
  endAhead(): void;
  /** Skips media time that an earlier run already recognized. */
  cover(ranges: readonly TimeRange[]): void;
  /** Whether (nearly) all of this media was heard, recognized or not. */
  heardToEnd(): boolean;
  /** Finishes once the media has no more sound to give. Call it regularly. */
  finishIfOver(now: number): void;
  /**
   * No more audio will come. Capture is released at once; what was already
   * heard is still handed out.
   */
  finish(): void;
}

const toMs = (samples: number) => (samples / RATE) * 1000;
const toSamples = (ms: number) => Math.round((ms / 1000) * RATE);
const FRAME = toSamples(QUIET_FRAME_MS);

/** Appends the frames that carry sound, up to `limit` samples. */
function soundFrames(
  parts: readonly Float32Array[],
  limit: number,
): Float32Array {
  const kept: Float32Array[] = [];
  let total = 0;
  for (const part of parts) {
    for (let start = 0; start < part.length && total < limit; start += FRAME) {
      const frame = part.subarray(start, Math.min(part.length, start + FRAME));
      if (computeRms(frame) < SILENCE_RMS) continue;
      const take = frame.subarray(0, limit - total);
      kept.push(take);
      total += take.length;
    }
  }
  const joined = new Float32Array(total);
  let offset = 0;
  for (const frame of kept) {
    joined.set(frame, offset);
    offset += frame.length;
  }
  return joined;
}

/**
 * Endless, or longer than FrilSub handles as a whole. Players show many
 * broadcasts with the length of what can be rewound.
 */
export function isBroadcast(anchor: PlaybackAnchor): boolean {
  return anchor.live || (anchor.durationMs ?? 0) > MAX_WINDOWED_DURATION_MS;
}

/**
 * Turns audio that arrives while a video plays into windows of media time.
 * Pauses, seeks, adverts and parts already heard never reach recognition.
 */
export function createLiveWindowSource(
  meta: Omit<
    WindowedAudioSourceMeta,
    "sampleRate" | "byteLength" | "decodingStrategy"
  >,
  options: {
    readonly signal?: AbortSignal;
    readonly onState?: (state: LiveAudioState) => void;
    readonly onRelease?: () => void;
    readonly onBroadcastEnd?: (reason: BroadcastEnd) => void;
    /** Sound of the chosen player at normal speed, with its media time. */
    readonly onHeard?: (samples: Float32Array, startMs: number) => void;
    /** The player's clock started again, so earlier times mean nothing. */
    readonly onForget?: () => void;
  } = {},
): LiveWindowSource {
  let durationMs = meta.durationMs;
  const isEndless = () => durationMs === NO_END;
  /** The loading of the player that is heard. Tells a broadcast, not its length. */
  let load: number | null | undefined = null;
  /** The chosen broadcast has played. */
  let played = false;
  let startedAt: number | null = null;
  /** Sound heard, recognized or not. Faster playback counts as media time. */
  let heardMs = 0;
  const windows: WindowDescriptor[] = [];
  const decoded = new Map<number, DecodedAudioWindow>();
  /** Media time that was recognized, not merely heard. */
  let covered: TimeRange[] = [];
  const inRecognition = new Map<number, TimeRange>();
  let minPieceMs = MIN_PIECE_MS;
  let handedOutAt = 0;
  let tookMs = MIN_PIECE_MS / 2;
  /** Where the player was at the latest block. */
  let playedMs = 0;
  /** Recognition has begun, so the language is known. */
  let probing = true;
  let anchors: PlaybackAnchor[] = [];
  let blocks: { samples: Float32Array; at: number }[] = [];
  let closed: Run[] = [];
  let run: Run | null = null;
  /** Sound read ahead. It goes on where the heard sound ended. */
  let ahead: Run | null = null;
  /** Up to here the tab need not be heard. */
  let aheadRange: TimeRange | null = null;
  let finished = false;
  let state: LiveAudioState = "waiting";
  let probes = 0;
  /** Playback reached a part that was heard before, as a looping video does. */
  let replaying = false;
  let otherMediaSince: number | null = null;
  let wake: (() => void) | null = null;

  const notify = () => {
    const waiting = wake;
    wake = null;
    waiting?.();
  };
  const changed = () =>
    new Promise<void>((resolve) => {
      wake = resolve;
    });
  options.signal?.addEventListener("abort", notify, { once: true });

  const spanOf = (item: Run): TimeRange => [
    item.startMs,
    item.startMs + toMs(item.length) * item.rate,
  ];
  /** Heard before: recognized, or still waiting to be. */
  const isHeard = (ms: number) =>
    [...covered, ...inRecognition.values(), ...closed.map(spanOf)].some(
      ([start, end]) => ms >= start && ms < end,
    ) ||
    (run !== null && ms >= run.startMs && ms < spanOf(run)[1] - JUMP_MS);

  /** Where the sound known from this moment on ends. */
  const heardUntil = (ms: number): number => {
    const known = [
      ...covered,
      ...inRecognition.values(),
      ...pending().map(spanOf),
    ].sort((a, b) => a[0] - b[0]);
    let until = ms;
    for (const [start, end] of known) {
      if (start <= until + JUMP_MS && end > until) until = end;
    }
    return until;
  };

  /** Players report a pause just before, or instead of, the end. */
  const isAtEnd = (anchor: PlaybackAnchor) =>
    isThisMedia(anchor) &&
    !anchor.playing &&
    (anchor.ended ||
      (!isEndless() && durationMs - anchor.timeMs <= NEAR_END_MS));

  const isWhole = (ranges: readonly TimeRange[]) =>
    !isEndless() &&
    durationMs - ranges.reduce((sum, [start, end]) => sum + end - start, 0) <=
      Math.max(3_000, durationMs * 0.02);

  const closeRun = () => {
    if (run && toMs(run.length) >= MIN_LEFTOVER_MS) closed.push(run);
    run = null;
  };

  const extend = (target: Run, block: Float32Array, gain: number) => {
    const length = target.length + block.length;
    if (length > target.samples.length) {
      const grown = new Float32Array(
        Math.max(length, target.samples.length * 2),
      );
      grown.set(target.samples.subarray(0, target.length));
      target.samples = grown;
    }
    for (let i = 0; i < block.length; i += 1) {
      target.samples[target.length + i] = Math.max(
        -1,
        Math.min(1, (block[i] ?? 0) * gain),
      );
    }
    target.length = length;
  };

  /**
   * Adds sound at its own time: what is there already is left out, and a short
   * gap stays silent, so that differences cannot add up.
   */
  const extendTo = (target: Run, samples: Float32Array, startMs: number) => {
    const missing = toSamples(startMs - spanOf(target)[1]);
    if (missing > 0) extend(target, new Float32Array(missing), 1);
    extend(target, samples.subarray(Math.max(0, -missing)), 1);
  };

  const append = (
    block: Float32Array,
    startMs: number,
    anchor: PlaybackAnchor,
  ) => {
    if (
      run &&
      (run.epoch !== anchor.epoch ||
        Math.abs(run.rate - anchor.rate) > SAME_RATE ||
        Math.abs(startMs - (run.startMs + toMs(run.length) * run.rate)) >
          JUMP_MS)
    ) {
      closeRun();
    }
    run ??= {
      epoch: anchor.epoch,
      startMs,
      rate: anchor.rate,
      samples: new Float32Array(toSamples(MAX_PIECE_MS)),
      length: 0,
    };
    // Undo the player's volume so a quiet setting does not read as silence.
    extend(run, block, 1 / Math.max(0.02, anchor.volume));
    dropExcess();
  };

  const hasMedia = (anchor: PlaybackAnchor) =>
    anchor.live || anchor.durationMs !== null;

  const isThisMedia = (anchor: PlaybackAnchor) =>
    isEndless()
      ? load !== null && anchor.load === load && hasMedia(anchor)
      : anchor.durationMs !== null &&
        Math.abs(anchor.durationMs - durationMs) <= SAME_MEDIA_TOLERANCE_MS;

  /** Its times mean nothing on the clock of the broadcast loaded now. */
  const forgetHeard = () => {
    drain(Number.POSITIVE_INFINITY);
    for (const item of pending()) item.samples.fill(0);
    closed = [];
    run = null;
    ahead = null;
    aheadRange = null;
    covered = [];
    options.onForget?.();
  };

  /**
   * Whether the player loaded another broadcast, or the chosen one again. The
   * two cannot be told apart, not even by their clocks, so neither is followed.
   * Before anything was heard, the first broadcast is the chosen one, and so is
   * the one that is there once the start has settled.
   */
  const isReplaced = (anchor: PlaybackAnchor): boolean => {
    if (isBroadcast(anchor) && anchor.load !== load) {
      if (played) {
        if (anchor.at - (startedAt ?? anchor.at) > START_RELOAD_MS) return true;
        forgetHeard();
      }
      load = anchor.load;
    }
    played ||= anchor.playing && isThisMedia(anchor);
    return false;
  };

  /** Pending sound, most useful first: what plays now, then earlier places. */
  const pending = (): Run[] =>
    [...closed, ...(run ? [run] : []), ...(ahead ? [ahead] : [])].sort(
      (a, b) => b.epoch - a.epoch,
    );

  const removeFront = (source: Run, length: number) => {
    source.samples.copyWithin(0, length, source.length);
    source.samples.fill(0, source.length - length, source.length);
    source.length -= length;
    source.startMs += toMs(length) * source.rate;
  };

  const dropExcess = () => {
    const limit = toSamples(probing ? MAX_PROBE_PENDING_MS : MAX_PENDING_MS);
    while (true) {
      // What was read ahead is early, not late.
      const waiting = pending().filter((item) => item !== ahead);
      const excess =
        waiting.reduce((sum, item) => sum + item.length, 0) - limit;
      if (excess <= 0) return;
      const oldestEpoch = waiting.at(-1)?.epoch;
      const oldest = waiting.find((item) => item.epoch === oldestEpoch);
      if (!oldest) return;
      const dropped = Math.min(
        oldest.length,
        Math.max(excess, toSamples(DROP_STEP_MS)),
      );
      diagnose("audio-dropped", () => ({
        fromMs: Math.round(oldest.startMs),
        audioMs: Math.round(toMs(dropped)),
      }));
      removeFront(oldest, dropped);
      if (oldest.length === 0) {
        closed = closed.filter((item) => item !== oldest);
        if (run === oldest) run = null;
      }
    }
  };

  const drain = (untilAt: number) => {
    while (blocks[0] && blocks[0].at <= untilAt) {
      const block = blocks.shift();
      if (!block) break;
      while (anchors[1] && anchors[1].at <= block.at) anchors.shift();
      const anchor = anchors[0];
      const startMs =
        anchor && anchor.at <= block.at
          ? anchor.timeMs + (block.at - anchor.at) * anchor.rate
          : null;
      const isPlaying =
        anchor?.playing && startMs !== null && isThisMedia(anchor);
      if (anchor && startMs !== null && isThisMedia(anchor)) {
        playedMs = anchor.playing ? startMs : anchor.timeMs;
      }
      if (isPlaying && anchor.volume > 0) {
        if (!anchor.protectedSound && Math.abs(anchor.rate - 1) < 0.001) {
          const gain = 1 / Math.max(0.02, anchor.volume);
          options.onHeard?.(
            block.samples.map((sample) => sample * gain),
            startMs,
          );
        }
      }
      if (
        isPlaying &&
        aheadRange &&
        startMs >= aheadRange[0] - SEAM_MS &&
        startMs < aheadRange[1]
      ) {
        if (anchor.volume > 0) heardMs += toMs(block.samples.length);
        continue;
      }
      if (isPlaying) {
        replaying = isHeard(startMs);
        if (anchor.volume > 0) {
          heardMs += toMs(block.samples.length) * Math.max(1, anchor.rate);
        }
      }
      if (
        !anchor ||
        startMs === null ||
        !anchor.playing ||
        anchor.volume === 0 ||
        anchor.protectedSound ||
        !isThisMedia(anchor) ||
        replaying
      ) {
        closeRun();
        continue;
      }
      append(block.samples, startMs, anchor);
    }
    notify();
  };

  const takeFrom = (source: Run, length: number): DecodedAudioWindow => {
    const samples = source.samples.slice(0, length);
    const sourceStartMs = Math.round(source.startMs);
    const sourceEndMs = Math.round(source.startMs + toMs(length) * source.rate);
    removeFront(source, length);
    const descriptor = {
      index: windows.length,
      sourceStartMs,
      sourceEndMs,
      // Length of the audio itself; shorter than its media time when sped up.
      durationMs: toMs(length),
    };
    windows.push(descriptor);
    inRecognition.set(descriptor.index, [sourceStartMs, sourceEndMs]);
    const rms = computeRms(samples);
    return {
      ...descriptor,
      samples,
      sampleRate: RATE,
      rms,
      isSilence: rms < SILENCE_RMS,
      ownsSamples: true,
    };
  };

  /** Length of the next piece to recognize, or 0 to wait for more audio. */
  const nextCut = (source: Run, open: boolean): number => {
    const availableMs = toMs(source.length);
    if (!open && availableMs <= MAX_PIECE_MS) return source.length;
    if (availableMs < minPieceMs) return 0;
    const isAhead = source === ahead;
    if (isAhead && availableMs < MAX_PIECE_MS) {
      const spareMs = source.startMs - playedMs - tookMs - AHEAD_MARGIN_MS;
      if (spareMs > 0) return 0;
    }
    const end = Math.min(source.length, toSamples(MAX_PIECE_MS));
    const quiet = quietestPoint(
      source.samples,
      toSamples(minPieceMs - 1_000),
      end,
      RATE,
    );
    const pause = computeRms(source.samples, 0, end) * 0.25;
    const softMs = isAhead ? HURRIED_PIECE_MS : SOFT_PIECE_MS;
    const overdue =
      availableMs >= Math.max(softMs, (isAhead ? 1.25 : 1.5) * minPieceMs);
    return overdue || quiet.rms <= pause ? quiet.at : 0;
  };

  const takeNext = (): DecodedAudioWindow | null => {
    for (const item of pending()) {
      const cutAt = nextCut(item, item === run || item === ahead);
      if (cutAt === 0) continue;
      const window = takeFrom(item, cutAt);
      if (
        item !== run &&
        item !== ahead &&
        toMs(item.length) < MIN_LEFTOVER_MS
      ) {
        item.samples.fill(0);
        closed = closed.filter((other) => other !== item);
      }
      return window;
    }
    return null;
  };

  const source: LiveWindowSource = {
    meta: {
      ...meta,
      get durationMs() {
        return durationMs;
      },
      sampleRate: RATE,
      byteLength: 0,
      decodingStrategy: "pcm-subarray",
    },
    windows,
    live: {
      async next() {
        probing = false;
        while (!options.signal?.aborted) {
          const window = takeNext();
          if (window) {
            decoded.set(window.index, window);
            handedOutAt = performance.now();
            return window.index;
          }
          if (finished) return null;
          await changed();
        }
        return null;
      },
      settle(index, recognized) {
        const range = inRecognition.get(index);
        if (!range) return;
        inRecognition.delete(index);
        if (recognized) covered = mergeRanges([...covered, range]);
        tookMs = performance.now() - handedOutAt;
        minPieceMs = Math.min(
          MAX_MIN_PIECE_MS,
          Math.max(MIN_PIECE_MS, 2 * tookMs),
        );
      },
      completedRanges: () => covered,
      coveredMs: () =>
        covered.reduce((sum, [start, end]) => sum + end - start, 0),
      // Nothing is missing from a broadcast: there is no whole to compare with.
      isComplete: () => isEndless() || isWhole(covered),
    },
    heardToEnd: () =>
      isWhole(
        mergeRanges([
          ...covered,
          ...inRecognition.values(),
          ...pending().map(spanOf),
        ]),
      ),
    finishIfOver(now) {
      const last = anchors.at(-1);
      if (finished || !last) return;
      const idleMs = now - last.at;
      const over = !isThisMedia(last)
        ? source.heardToEnd() ||
          now - (otherMediaSince ?? now) >
            (hasMedia(last)
              ? MAX_OTHER_MEDIA_MS
              : last.away
                ? AWAY_PLAYER_MS
                : LOST_PLAYER_MS)
        : last.ended
          ? idleMs >= END_SETTLE_MS
          : last.playing
            ? idleMs >= LOST_PLAYER_MS
            : isAtEnd(last) && idleMs >= 2 * END_SETTLE_MS;
      if (over) source.finish();
    },
    becomeEndless(anchor) {
      durationMs = NO_END;
      load = anchor.load;
      played = true;
    },
    setAnchor(anchor) {
      if (finished) return;
      startedAt ??= anchor.at;
      const replaced = isEndless() && isReplaced(anchor);
      otherMediaSince = isThisMedia(anchor)
        ? null
        : (otherMediaSince ?? anchor.at);
      anchors.push(anchor);
      if (anchors.length > 500) anchors = anchors.slice(-250);
      if (replaced) {
        source.finish();
        options.onBroadcastEnd?.("reloaded");
        return;
      }
      const next =
        anchor.volume === 0 && !aheadRange
          ? "muted"
          : anchor.playing && !anchor.protectedSound && isThisMedia(anchor)
            ? "listening"
            : "waiting";
      if (next !== state && !(next === "waiting" && isAtEnd(anchor))) {
        state = next;
        options.onState?.(next);
      }
    },
    pushBlock(samples, at) {
      if (finished) return;
      blocks.push({ samples, at });
      drain(at - SETTLE_MS);
      if (isEndless() && heardMs >= MAX_WINDOWED_DURATION_MS) {
        source.finish();
        options.onBroadcastEnd?.("limit");
        return;
      }
      // A looping video never ends; once all of it was heard, the job does,
      // even if language detection is still waiting for more sound.
      if (replaying && !run && source.heardToEnd()) source.finish();
    },
    pushAhead(samples, startMs) {
      if (finished) return false;
      const last = anchors.at(-1);
      const playheadMs = last?.timeMs ?? startMs;
      const endMs = startMs + toMs(samples.length);
      if (endMs > playheadMs + MAX_AHEAD_MS) return false;
      if (aheadRange && startMs > aheadRange[1] + JUMP_MS) source.endAhead();
      if (run && ahead && aheadRange && spanOf(run)[1] > aheadRange[1]) {
        // The player was faster than the stream, so the tab was heard again.
        if (
          Math.abs(run.startMs - aheadRange[1]) <= JUMP_MS &&
          Math.abs(run.rate - 1) <= SAME_RATE
        ) {
          extendTo(ahead, run.samples.subarray(0, run.length), run.startMs);
          aheadRange = [aheadRange[0], spanOf(ahead)[1]];
          run.samples.fill(0);
          run = null;
        } else {
          source.endAhead();
        }
      }
      if (!ahead || !aheadRange) {
        const fromMs = heardUntil(startMs);
        if (
          run &&
          Math.abs(run.rate - 1) <= SAME_RATE &&
          Math.abs(spanOf(run)[1] - fromMs) <= SEAM_MS
        ) {
          // Goes on with the sentence that is being heard.
          ahead = run;
          run = null;
        } else {
          ahead = {
            epoch: last?.epoch ?? 0,
            startMs: fromMs,
            rate: 1,
            samples: new Float32Array(toSamples(MAX_PIECE_MS)),
            length: 0,
          };
        }
        aheadRange = [startMs, fromMs];
      }
      extendTo(ahead, samples, startMs);
      aheadRange = [aheadRange[0], Math.max(aheadRange[1], endMs)];
      // A computer that cannot keep up leaves out what is long over.
      const lateMs = playheadMs - MAX_PENDING_MS - ahead.startMs;
      if (lateMs > DROP_STEP_MS) {
        removeFront(ahead, Math.min(ahead.length, toSamples(lateMs)));
      }
      notify();
      return true;
    },
    endAhead() {
      if (ahead && toMs(ahead.length) >= MIN_LEFTOVER_MS) closed.push(ahead);
      ahead = null;
      // The time that was read stays known through what was recognized of it.
      aheadRange = null;
      notify();
    },
    cover(ranges) {
      covered = mergeRanges([...covered, ...ranges]);
    },
    finish() {
      if (finished) return;
      drain(Number.POSITIVE_INFINITY);
      closeRun();
      source.endAhead();
      finished = true;
      options.onRelease?.();
      options.onState?.("ended");
      notify();
    },
    async decodeWindow(index) {
      const window = decoded.get(index);
      if (!window) throw new RangeError(`Window is not available: ${index}`);
      decoded.delete(index);
      return window;
    },
    /**
     * Each call waits for more sound than the last, without consuming it.
     * Silent frames are left out: on silence the model guesses a language.
     */
    async readProbeSamples() {
      probes += 1;
      const wanted = toSamples(
        probes === 1
          ? FIRST_PROBE_MS
          : Math.min(24_000, NEXT_PROBE_MS * probes),
      );
      while (!options.signal?.aborted) {
        const parts = pending().map((item) =>
          item.samples.subarray(0, item.length),
        );
        const probe = soundFrames(parts, wanted);
        if (finished || probe.length >= wanted) return probe;
        probe.fill(0);
        await changed();
      }
      return new Float32Array(0);
    },
    releaseWindow(window) {
      window.samples.fill(0);
    },
    releaseAll() {
      for (const item of [...pending(), ...blocks]) item.samples.fill(0);
      closed = [];
      blocks = [];
      run = null;
      ahead = null;
      aheadRange = null;
      finished = true;
      notify();
      options.onRelease?.();
    },
  };
  return source;
}
