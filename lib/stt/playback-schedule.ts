import {
  mergeRanges,
  type TimeRange,
  type WindowDescriptor,
} from "../audio/windowed-decoder";

/**
 * Recognizing a window costs about a second, plus a little for every second of
 * speech in it. Without subtitles at the playhead a short one shows them soon;
 * the next must outlast its own recognition; then long ones save work. Below
 * five seconds Whisper Base gets words wrong (docs/RELEASE_2.0.md).
 */
const URGENT_WINDOW_MS = 6_000;
const NEAR_WINDOW_MS = 12_000;
const WINDOW_MS = 25_000;
/** Less than this between the playhead and unprocessed sound is near. */
const NEAR_MS = 10_000;
/** A shorter rest joins the window before it. Whisper hears 30 s at most. */
const MIN_WINDOW_MS = 3_000;
/** Begins this much early, so a word at the playhead is heard whole. */
const LEAD_MS = 1_000;
/** Speech this close to the playhead is over before it could be shown. */
const PASSING_MS = 500;
const EDGE_TOLERANCE_MS = 50;

export type WindowOutcome = "recognized" | "failed";

export interface PlannedWindow {
  /** Narrowed once it is known which part of the window is kept. */
  range: TimeRange;
  /** Set when the media only comes in fixed windows. */
  readonly index?: number;
  /** An edge inside unprocessed sound, which may move to a quiet point. */
  readonly looseStart: boolean;
  readonly looseEnd: boolean;
}

const within = ([start, end]: TimeRange, ranges: readonly TimeRange[]) =>
  ranges.some(
    (range) =>
      start >= range[0] - EDGE_TOLERANCE_MS &&
      end <= range[1] + EDGE_TOLERANCE_MS,
  );

/** The parts of `[0, durationMs]` that no range covers. */
export function missingRanges(
  durationMs: number,
  ranges: readonly TimeRange[],
): TimeRange[] {
  const gaps: TimeRange[] = [];
  let at = 0;
  for (const [start, end] of mergeRanges(ranges)) {
    if (start - at > EDGE_TOLERANCE_MS) gaps.push([at, start]);
    at = Math.max(at, end);
  }
  if (durationMs - at > EDGE_TOLERANCE_MS) gaps.push([at, durationMs]);
  return gaps;
}

/**
 * Decides which media time to recognize next: what the viewer is about to
 * hear, then what follows, then what was left out before. All bookkeeping is
 * in media time, so a seek never repeats or skips anything.
 */
export class PlaybackSchedule {
  private done: TimeRange[];
  private failed: TimeRange[] = [];
  private readonly busy = new Set<PlannedWindow>();

  constructor(
    private readonly durationMs: number,
    done: readonly TimeRange[] = [],
    private readonly fixed: readonly WindowDescriptor[] | null = null,
  ) {
    this.done = mergeRanges(done);
  }

  /** Reserves the next window, or returns null when nothing is left. */
  next(playheadMs: number): PlannedWindow | null {
    const at = playheadMs < this.durationMs ? Math.max(0, playheadMs) : 0;
    const planned = this.fixed ? this.nextFixed(at) : this.nextFree(at);
    if (planned) this.busy.add(planned);
    return planned;
  }

  private nextFixed(at: number): PlannedWindow | null {
    const taken = [...this.busy].map(({ index }) => index);
    const open = (this.fixed ?? []).filter((window) => {
      const range: TimeRange = [window.sourceStartMs, window.sourceEndMs];
      return (
        !taken.includes(window.index) &&
        !within(range, this.done) &&
        !within(range, this.failed)
      );
    });
    const window = open.find(({ sourceEndMs }) => sourceEndMs > at) ?? open[0];
    return window
      ? {
          index: window.index,
          range: [window.sourceStartMs, window.sourceEndMs],
          looseStart: false,
          looseEnd: false,
        }
      : null;
  }

  private nextFree(at: number): PlannedWindow | null {
    const gaps = missingRanges(this.durationMs, [
      ...this.done,
      ...this.failed,
      ...[...this.busy].map(({ range }) => range),
    ]);
    const gap = gaps.find(([, end]) => end > at + PASSING_MS) ?? gaps[0];
    if (!gap) return null;
    let start = gap[0];
    // Leave no scrap before the playhead that needs a window of its own.
    if (at < gap[1] && at - LEAD_MS - start >= MIN_WINDOW_MS) {
      start = at - LEAD_MS;
    }
    const aheadMs = gap[1] > at ? gap[0] - at : Number.POSITIVE_INFINITY;
    const wanted =
      start +
      (aheadMs <= 0
        ? URGENT_WINDOW_MS
        : aheadMs < NEAR_MS
          ? NEAR_WINDOW_MS
          : WINDOW_MS);
    const end = gap[1] - wanted <= MIN_WINDOW_MS ? gap[1] : wanted;
    return {
      range: [start, end],
      looseStart: start > gap[0],
      looseEnd: end < gap[1],
    };
  }

  /** Puts a reserved window back, because the viewer is elsewhere now. */
  release(planned: PlannedWindow): void {
    this.busy.delete(planned);
  }

  settle(planned: PlannedWindow, outcome: WindowOutcome): void {
    this.busy.delete(planned);
    if (outcome === "recognized") {
      this.done = mergeRanges([...this.done, planned.range]);
    } else {
      this.failed = mergeRanges([...this.failed, planned.range]);
    }
  }

  /** Whether a reserved window still serves a viewer at `playheadMs`. */
  stillWanted(planned: PlannedWindow, playheadMs: number): boolean {
    this.busy.delete(planned);
    const now = this.next(playheadMs);
    if (now) this.busy.delete(now);
    this.busy.add(planned);
    if (!now) return true;
    const ahead = now.range[0] - planned.range[0];
    return this.fixed
      ? now.index === planned.index
      : ahead >= 0 && ahead <= MIN_WINDOW_MS;
  }

  /** Whether a viewer at `playheadMs` waits for subtitles from elsewhere. */
  needsOther(planned: PlannedWindow, playheadMs: number): boolean {
    const isAt = ([start, end]: TimeRange) =>
      start <= playheadMs + PASSING_MS && end > playheadMs + PASSING_MS;
    return (
      playheadMs < this.durationMs &&
      !isAt(planned.range) &&
      !this.done.some(isAt) &&
      !this.failed.some(isAt)
    );
  }

  completedRanges(): readonly TimeRange[] {
    return this.done;
  }

  coveredMs(): number {
    return this.done.reduce((sum, [start, end]) => sum + end - start, 0);
  }

  isComplete(): boolean {
    return missingRanges(this.durationMs, this.done).length === 0;
  }

  /** Media time that is ready from `playheadMs` on without a gap. */
  readyAheadMs(playheadMs: number): number {
    const range = this.done.find(
      ([start, end]) =>
        start <= playheadMs + EDGE_TOLERANCE_MS && end > playheadMs,
    );
    return range ? range[1] - playheadMs : 0;
  }
}
