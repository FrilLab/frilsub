import { computeRms, DEFAULT_TARGET_SAMPLE_RATE } from "../stt-poc/audio";
import type { PlaybackAnchor } from "../video/playback-clock";
import {
  completedWindowRanges,
  type DecodedAudioWindow,
  type TimeRange,
  type WindowDescriptor,
  type WindowedAudioSource,
  type WindowedAudioSourceMeta,
} from "./windowed-decoder";

const RATE = DEFAULT_TARGET_SAMPLE_RATE;
/** Shortest piece worth recognizing while more audio keeps arriving. */
const MIN_PIECE_MS = 5_000;
/** Sound for the first guess at the language; later guesses wait for more. */
const FIRST_PROBE_MS = 3_000;
/** After this long, cut at the quietest point even without a real pause. */
const SOFT_PIECE_MS = 10_000;
const MAX_PIECE_MS = 25_000;
const MIN_LEFTOVER_MS = 400;
/** Blocks wait this long so a pause or seek reported late still applies. */
const SETTLE_MS = 400;
const JUMP_MS = 350;
const MAX_PENDING_MS = 5 * 60_000;
const SILENCE_RMS = 0.004;
const QUIET_FRAME_MS = 200;
/** Another length this different means an advert or another video is showing. */
const SAME_MEDIA_TOLERANCE_MS = 1_500;
/** The last captured blocks arrive shortly after the player has ended. */
const END_SETTLE_MS = 500;
/** Some players stop just short of the end without reporting it. */
const NEAR_END_MS = 500;
/** A playing page checks in every second; longer silence means it is gone. */
const LOST_PLAYER_MS = 10_000;
/** Longest advert to sit through before assuming another video took over. */
const MAX_OTHER_MEDIA_MS = 5 * 60_000;

interface Run {
  startMs: number;
  rate: number;
  samples: Float32Array;
  length: number;
}

export type LiveAudioState = "listening" | "waiting" | "muted" | "ended";

export interface LiveWindowSource extends WindowedAudioSource {
  readonly live: NonNullable<WindowedAudioSource["live"]>;
  setAnchor(anchor: PlaybackAnchor): void;
  /** Adds captured mono audio that started at wall-clock time `at`. */
  pushBlock(samples: Float32Array, at: number): void;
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

/** Finds the middle of the quietest short frame, and how quiet it is. */
function quietestPoint(
  samples: Float32Array,
  from: number,
  to: number,
): { at: number; rms: number } {
  const frame = toSamples(QUIET_FRAME_MS);
  let best = { at: to, rms: Number.POSITIVE_INFINITY };
  for (let start = from; start + frame <= to; start += frame >> 1) {
    const rms = computeRms(samples, start, start + frame);
    if (rms <= best.rms) best = { at: start + (frame >> 1), rms };
  }
  return best;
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
  } = {},
): LiveWindowSource {
  const windows: WindowDescriptor[] = [];
  const decoded = new Map<number, DecodedAudioWindow>();
  let covered: TimeRange[] = [];
  let anchors: PlaybackAnchor[] = [];
  let blocks: { samples: Float32Array; at: number }[] = [];
  const closed: Run[] = [];
  let run: Run | null = null;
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
    [...covered, ...closed.map(spanOf)].some(
      ([start, end]) => ms >= start && ms < end,
    ) ||
    (run !== null && ms >= run.startMs && ms < spanOf(run)[1] - JUMP_MS);

  /** Players report a pause just before, or instead of, the end. */
  const isAtEnd = (anchor: PlaybackAnchor) =>
    isThisMedia(anchor) &&
    !anchor.playing &&
    (anchor.ended || meta.durationMs - anchor.timeMs <= NEAR_END_MS);

  const isWhole = (ranges: readonly TimeRange[]) =>
    meta.durationMs -
      ranges.reduce((sum, [start, end]) => sum + end - start, 0) <=
    Math.max(3_000, meta.durationMs * 0.02);

  const closeRun = () => {
    if (run && toMs(run.length) >= MIN_LEFTOVER_MS) closed.push(run);
    run = null;
  };

  const append = (
    block: Float32Array,
    startMs: number,
    anchor: PlaybackAnchor,
  ) => {
    if (
      run &&
      (run.rate !== anchor.rate ||
        Math.abs(startMs - (run.startMs + toMs(run.length) * run.rate)) >
          JUMP_MS)
    ) {
      closeRun();
    }
    run ??= {
      startMs,
      rate: anchor.rate,
      samples: new Float32Array(toSamples(MAX_PIECE_MS)),
      length: 0,
    };
    if (run.length + block.length > run.samples.length) {
      const grown = new Float32Array(run.samples.length * 2);
      grown.set(run.samples.subarray(0, run.length));
      run.samples = grown;
    }
    // Undo the player's volume so a quiet setting does not read as silence.
    const gain = 1 / Math.max(0.02, anchor.volume);
    for (let i = 0; i < block.length; i += 1) {
      run.samples[run.length + i] = Math.max(
        -1,
        Math.min(1, (block[i] ?? 0) * gain),
      );
    }
    run.length += block.length;
  };

  const isThisMedia = (anchor: PlaybackAnchor) =>
    anchor.durationMs !== null &&
    Math.abs(anchor.durationMs - meta.durationMs) <= SAME_MEDIA_TOLERANCE_MS;

  const pendingMs = () =>
    toMs(closed.reduce((sum, item) => sum + item.length, run ? run.length : 0));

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
      if (anchor?.playing && startMs !== null && isThisMedia(anchor)) {
        replaying = isHeard(startMs);
      }
      if (
        !anchor ||
        startMs === null ||
        !anchor.playing ||
        anchor.volume === 0 ||
        !isThisMedia(anchor) ||
        replaying ||
        pendingMs() > MAX_PENDING_MS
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
    source.samples.copyWithin(0, length, source.length);
    source.samples.fill(0, source.length - length, source.length);
    source.length -= length;
    source.startMs += toMs(length) * source.rate;
    const descriptor = {
      index: windows.length,
      sourceStartMs,
      sourceEndMs,
      coreDurationMs: sourceEndMs - sourceStartMs,
      // Length of the audio itself; shorter than its media time when sped up.
      durationMs: toMs(length),
    };
    windows.push(descriptor);
    covered = completedWindowRanges([descriptor], [descriptor.index], covered);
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
    if (availableMs < MIN_PIECE_MS) return 0;
    const end = Math.min(source.length, toSamples(MAX_PIECE_MS));
    const quiet = quietestPoint(
      source.samples,
      toSamples(MIN_PIECE_MS - 1_000),
      end,
    );
    const pause = computeRms(source.samples, 0, end) * 0.25;
    return availableMs >= SOFT_PIECE_MS || quiet.rms <= pause ? quiet.at : 0;
  };

  const takeNext = (): DecodedAudioWindow | null => {
    const first = closed[0];
    if (first) {
      const window = takeFrom(first, nextCut(first, false));
      if (toMs(first.length) < MIN_LEFTOVER_MS) closed.shift();
      return window;
    }
    const cut = run ? nextCut(run, true) : 0;
    return run && cut > 0 ? takeFrom(run, cut) : null;
  };

  const source: LiveWindowSource = {
    meta: {
      ...meta,
      sampleRate: RATE,
      byteLength: 0,
      decodingStrategy: "pcm-subarray",
    },
    windows,
    live: {
      async next() {
        while (!options.signal?.aborted) {
          const window = takeNext();
          if (window) {
            decoded.set(window.index, window);
            return window.index;
          }
          if (finished) return null;
          await changed();
        }
        return null;
      },
      coveredMs: () =>
        covered.reduce((sum, [start, end]) => sum + end - start, 0),
      isComplete: () => isWhole(covered),
    },
    heardToEnd: () =>
      isWhole(
        completedWindowRanges(
          [],
          [],
          [...covered, ...[...closed, ...(run ? [run] : [])].map(spanOf)],
        ),
      ),
    finishIfOver(now) {
      const last = anchors.at(-1);
      if (finished || !last) return;
      const idleMs = now - last.at;
      const over = !isThisMedia(last)
        ? source.heardToEnd() ||
          now - (otherMediaSince ?? now) >
            (last.durationMs === null ? LOST_PLAYER_MS : MAX_OTHER_MEDIA_MS)
        : last.ended
          ? idleMs >= END_SETTLE_MS
          : last.playing
            ? idleMs >= LOST_PLAYER_MS
            : isAtEnd(last) && idleMs >= 2 * END_SETTLE_MS;
      if (over) source.finish();
    },
    setAnchor(anchor) {
      if (finished) return;
      otherMediaSince = isThisMedia(anchor)
        ? null
        : (otherMediaSince ?? anchor.at);
      anchors.push(anchor);
      if (anchors.length > 500) anchors = anchors.slice(-250);
      const next =
        anchor.volume === 0
          ? "muted"
          : anchor.playing && isThisMedia(anchor)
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
      // A looping video never ends; once all of it was heard, the job does,
      // even if language detection is still waiting for more sound.
      if (replaying && !run && source.heardToEnd()) source.finish();
    },
    cover(ranges) {
      covered = completedWindowRanges([], [], [...covered, ...ranges]);
    },
    finish() {
      if (finished) return;
      drain(Number.POSITIVE_INFINITY);
      closeRun();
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
        probes === 1 ? FIRST_PROBE_MS : Math.min(24_000, MIN_PIECE_MS * probes),
      );
      while (!options.signal?.aborted) {
        const parts = [...closed, ...(run ? [run] : [])].map((item) =>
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
      for (const item of [...closed, ...(run ? [run] : []), ...blocks]) {
        item.samples.fill(0);
      }
      closed.length = 0;
      blocks = [];
      run = null;
      finished = true;
      notify();
      options.onRelease?.();
    },
  };
  return source;
}
