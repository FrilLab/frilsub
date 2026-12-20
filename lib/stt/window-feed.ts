import {
  type DecodedAudioWindow,
  quietestPoint,
  type TimeRange,
  type WindowedAudioSource,
} from "../audio/windowed-decoder";
import { diagnose } from "../diagnostics";
import {
  type PlannedWindow,
  PlaybackSchedule,
  type WindowOutcome,
} from "./playback-schedule";

/** A loose edge moves by at most this much to reach a pause in speech. */
const CUT_SEARCH_MS = 4_000;
const START_SEARCH_MS = 1_000;

interface PendingRead {
  readonly planned: PlannedWindow;
  readonly controller: AbortController;
  readonly window: Promise<DecodedAudioWindow>;
}

/** One piece of audio to recognize, or the reason it could not be read. */
export type FedWindow =
  | { readonly window: DecodedAudioWindow; readonly index: number }
  | { readonly error: unknown; readonly index: number };

export interface WindowFeed {
  next(): Promise<FedWindow | null>;
  /** Starts reading the window after the current one. */
  readAhead(): void;
  /** `null` puts the current window back, as if it had not been read. */
  settle(outcome: WindowOutcome | null): void;
  /**
   * The viewer jumped: gives up a read that no longer helps. True if the
   * current window also keeps the viewer waiting.
   */
  reconsider(): boolean;
  completedRanges(): readonly TimeRange[];
  coveredMs(): number;
  isComplete(): boolean;
  readyAheadMs(playheadMs: number): number;
  release(): Promise<void>;
}

/** Moves loose edges into pauses, so that no word is cut in two. */
function cutAtPauses(
  window: DecodedAudioWindow,
  planned: PlannedWindow,
): DecodedAudioWindow {
  const { samples, sampleRate } = window;
  const toSamples = (ms: number) => Math.round((ms / 1000) * sampleRate);
  const search = Math.min(toSamples(CUT_SEARCH_MS), samples.length >> 2);
  const from = planned.looseStart
    ? quietestPoint(
        samples,
        0,
        Math.min(toSamples(START_SEARCH_MS), samples.length >> 2),
        sampleRate,
      ).at
    : 0;
  const to = planned.looseEnd
    ? quietestPoint(
        samples,
        samples.length - search,
        samples.length,
        sampleRate,
      ).at
    : samples.length;
  if (from === 0 && to === samples.length) return window;
  if (window.ownsSamples) {
    samples.fill(0, 0, from);
    samples.fill(0, to);
  }
  const toMs = (count: number) => Math.round((count / sampleRate) * 1000);
  const sourceStartMs = window.sourceStartMs + toMs(from);
  const sourceEndMs = planned.looseEnd
    ? window.sourceStartMs + toMs(to)
    : window.sourceEndMs;
  return {
    ...window,
    samples: samples.subarray(from, to),
    sourceStartMs,
    sourceEndMs,
    durationMs: sourceEndMs - sourceStartMs,
  };
}

/** Feeds a source that is heard while it plays; it decides its own order. */
function createLiveFeed(source: WindowedAudioSource): WindowFeed {
  const live = source.live as NonNullable<WindowedAudioSource["live"]>;
  let current = -1;
  return {
    async next() {
      const index = await live.next();
      if (index === null) return null;
      current = index;
      return { index, window: await source.decodeWindow(index) };
    },
    readAhead: () => undefined,
    settle: (outcome) => live.settle(current, outcome === "recognized"),
    reconsider: () => false,
    completedRanges: () => live.completedRanges(),
    coveredMs: () => live.coveredMs(),
    isComplete: () => live.isComplete(),
    readyAheadMs: () => 0,
    release: async () => undefined,
  };
}

/**
 * Reads one window at a time, plus the one after it while the current one is
 * recognized. Positions are media time without the timeline offset.
 */
export function createWindowFeed(
  source: WindowedAudioSource,
  options: {
    readonly playheadMs: () => number;
    readonly completed?: readonly TimeRange[];
    readonly signal?: AbortSignal;
  },
): WindowFeed {
  if (source.live) return createLiveFeed(source);
  const planWindow = source.planWindow?.bind(source);
  const schedule = new PlaybackSchedule(
    source.meta.durationMs,
    options.completed,
    planWindow ? null : source.windows,
  );
  let pending: PendingRead | null = null;
  let current: PlannedWindow | null = null;
  let released = false;
  /** Settles once the last abandoned read has really stopped. */
  let retired: Promise<void> = Promise.resolve();

  const begin = (): PendingRead | null => {
    const planned = released ? null : schedule.next(options.playheadMs());
    if (!planned) return null;
    const index = planned.index ?? planWindow?.(...planned.range).index ?? 0;
    const controller = new AbortController();
    diagnose("window-requested", () => ({
      index,
      fromMs: planned.range[0],
      toMs: planned.range[1],
      playheadMs: options.playheadMs(),
      readyAheadMs: schedule.readyAheadMs(options.playheadMs()),
    }));
    const window = source
      .decodeWindow(index, controller.signal)
      .then((decoded) => {
        const cut = cutAtPauses(decoded, planned);
        // What was cut off is open again for the next window.
        planned.range = [cut.sourceStartMs, cut.sourceEndMs];
        return cut;
      });
    // A failure counts when, and only if, this window is needed.
    window.catch(() => undefined);
    return { planned, controller, window };
  };

  const abandon = (read: PendingRead): Promise<void> => {
    pending = null;
    read.controller.abort();
    retired = read.window
      .catch(() => null)
      .then((window) => {
        schedule.release(read.planned);
        if (window) source.releaseWindow(window);
      });
    return retired;
  };

  return {
    async next() {
      while (!options.signal?.aborted) {
        // Never two reads at once: an abandoned one stops first.
        await retired;
        pending ??= begin();
        const read = pending;
        if (!read) return null;
        const outcome = await read.window.catch((error: unknown) => ({
          error,
        }));
        if (read.controller.signal.aborted) continue;
        pending = null;
        current = read.planned;
        return "error" in outcome
          ? { index: current.index ?? -1, error: outcome.error }
          : { index: outcome.index, window: outcome };
      }
      return null;
    },
    readAhead() {
      pending ??= begin();
    },
    settle(outcome) {
      if (current && outcome) schedule.settle(current, outcome);
      else if (current) schedule.release(current);
      current = null;
    },
    reconsider() {
      const playheadMs = options.playheadMs();
      if (pending && !schedule.stillWanted(pending.planned, playheadMs)) {
        void abandon(pending).then(() => {
          if (current) pending ??= begin();
        });
      }
      return current !== null && schedule.needsOther(current, playheadMs);
    },
    completedRanges: () => schedule.completedRanges(),
    coveredMs: () => schedule.coveredMs(),
    isComplete: () => schedule.isComplete(),
    readyAheadMs: (playheadMs) => schedule.readyAheadMs(playheadMs),
    async release() {
      released = true;
      if (pending) await abandon(pending);
      await retired;
    },
  };
}
