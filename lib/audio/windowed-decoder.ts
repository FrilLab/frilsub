import type {
  AudioContainerFormat,
  AudioResourceKind,
  ExtractedAudioSource,
} from "../../types/audio";
import { computeRms, DEFAULT_CHUNKING_OPTIONS } from "../stt-poc/audio";

/** Configurable internal defaults for bounded progressive window decoding. */
export const DEFAULT_WINDOW_DURATION_MS = 25_000;
/** The first window where the user watches is short, so its cues come sooner. */
export const FIRST_WINDOW_DURATION_MS = 8_000;
/** Nearer to the beginning than this, the layout just starts at zero. */
const MIN_LAYOUT_START_MS = 5_000;
export const DEFAULT_LOOKAHEAD_MS = 90_000;
export const DEFAULT_MAX_PENDING_WINDOWS = 2;
export const DEFAULT_WINDOW_OVERLAP_MS = 500;
/**
 * Windowed decoding never holds the full recording. This bound keeps a complete
 * transcript within the per-track session storage limit.
 */
export const MAX_WINDOWED_DURATION_MS = 2 * 60 * 60 * 1000;

export interface WindowDescriptor {
  readonly index: number;
  readonly sourceStartMs: number;
  readonly sourceEndMs: number;
  /** Non-overlapping core duration attributed to this window for truthful progress accounting. */
  readonly coreDurationMs: number;
  readonly durationMs: number;
}

export interface DecodedAudioWindow extends WindowDescriptor {
  readonly samples: Float32Array;
  readonly sampleRate: number;
  readonly isSilence: boolean;
  readonly rms: number;
  /** True when `samples` is a freshly allocated slice safe to zero immediately on release. */
  readonly ownsSamples: boolean;
}

export interface WindowedAudioSourceMeta {
  readonly id: string;
  readonly sourceType: "detected-resource" | "local-file";
  readonly name: string;
  readonly format: AudioContainerFormat;
  readonly kind: AudioResourceKind | "local-file";
  readonly pageOrigin?: string;
  readonly timelineOffsetMs: number;
  readonly durationMs: number;
  readonly sampleRate: number;
  readonly byteLength: number;
  readonly decodingStrategy: "pcm-subarray" | "demuxed-windowed";
}

export interface WindowedAudioSource {
  readonly meta: WindowedAudioSourceMeta;
  /** Present when windows appear while the media plays, in playing order. */
  readonly live?: {
    /** Resolves with the next window's index, or null once no more will come. */
    next(): Promise<number | null>;
    coveredMs(): number;
    isComplete(): boolean;
  };
  readonly windows: readonly WindowDescriptor[];
  decodeWindow(index: number): Promise<DecodedAudioWindow>;
  /** Collects speech for language detection, searching from `startMs` onward. */
  readProbeSamples(
    maxSeconds?: number,
    startMs?: number,
  ): Promise<Float32Array>;
  releaseWindow(win: DecodedAudioWindow): void;
  releaseAll(): void;
}

export async function readSpokenProbeSamples(
  windows: readonly WindowDescriptor[],
  decodeWindow: (index: number) => Promise<DecodedAudioWindow>,
  releaseWindow: (window: DecodedAudioWindow) => void,
  sampleRate: number,
  maxSeconds: number,
  silenceThresholdRms: number,
  startMs = 0,
): Promise<Float32Array> {
  const maxSamples = Math.max(1, Math.round(sampleRate * maxSeconds));
  const probe = new Float32Array(maxSamples);
  let written = 0;

  // Search the full recording in bounded windows. Long introductions or
  // leading silence must not hide the spoken language from acoustic detection.
  const first = Math.max(
    0,
    windows.findIndex((window) => window.sourceEndMs > startMs),
  );
  for (const descriptor of [
    ...windows.slice(first),
    ...windows.slice(0, first),
  ]) {
    if (written >= maxSamples) break;
    const window = await decodeWindow(descriptor.index);
    try {
      if (window.isSilence) continue;
      const sliceSamples = Math.max(1, Math.round(sampleRate * 0.5));
      for (
        let offset = 0;
        offset < window.samples.length && written < maxSamples;
        offset += sliceSamples
      ) {
        const slice = window.samples.subarray(
          offset,
          Math.min(window.samples.length, offset + sliceSamples),
        );
        if (computeRms(slice) < silenceThresholdRms) continue;
        const count = Math.min(slice.length, maxSamples - written);
        probe.set(slice.subarray(0, count), written);
        written += count;
      }
    } finally {
      releaseWindow(window);
    }
  }

  // The backing allocation is capped at the requested duration; only sampled
  // speech is exposed to the detector. An empty view means no spoken windows.
  return probe.subarray(0, written);
}

/** Hands windows decoded for language detection on to recognition. */
export function keepProbedWindows(
  decode: (index: number) => Promise<DecodedAudioWindow>,
  limit = 2,
) {
  const kept = new Map<number, DecodedAudioWindow>();
  return {
    async decode(index: number): Promise<DecodedAudioWindow> {
      const window = kept.get(index);
      kept.delete(index);
      return window ?? decode(index);
    },
    keep(window: DecodedAudioWindow): void {
      if (kept.size < limit) kept.set(window.index, window);
      else window.samples.fill(0);
    },
    clear(): void {
      for (const window of kept.values()) window.samples.fill(0);
      kept.clear();
    },
  };
}

/**
 * End of the window that begins at `startMs`, for a layout in which a short
 * window begins at `firstMs` and no window crosses that point.
 */
export function windowEndMs(
  startMs: number,
  firstMs: number | undefined,
  durationMs: number,
  windowDurationMs = DEFAULT_WINDOW_DURATION_MS,
): number {
  const limit =
    firstMs !== undefined && startMs < firstMs ? firstMs : durationMs;
  const length =
    // Each window costs about a second on its own, so what fits into one
    // normal window is not split.
    startMs === firstMs && durationMs - startMs > windowDurationMs
      ? Math.min(FIRST_WINDOW_DURATION_MS, windowDurationMs)
      : windowDurationMs;
  return Math.min(limit, startMs + length);
}

/** Where the short first window begins; without a playhead there is none. */
export function layoutStartMs(
  playheadMs: number | undefined,
  durationMs: number,
): number | undefined {
  if (playheadMs === undefined) return undefined;
  return playheadMs >= MIN_LAYOUT_START_MS &&
    playheadMs < durationMs - MIN_LAYOUT_START_MS
    ? Math.round(playheadMs)
    : 0;
}

export interface WindowSchedulingOptions {
  readonly windowDurationMs?: number;
  readonly overlapMs?: number;
  readonly lookaheadMs?: number;
  readonly maxPendingWindows?: number;
  readonly targetSampleRate?: number;
  readonly silenceThresholdRms?: number;
}

const WINDOW_EDGE_TOLERANCE_MS = 50;

/** A span of media time in milliseconds. */
export type TimeRange = readonly [startMs: number, endMs: number];

/** Merges finished windows into media time spans that outlive their indices. */
export function completedWindowRanges(
  windows: readonly WindowDescriptor[],
  completed: readonly number[],
  earlier: readonly TimeRange[] = [],
): TimeRange[] {
  const done = new Set(completed);
  const spans = [
    ...earlier,
    ...windows
      .filter((window) => done.has(window.index))
      .map((window): TimeRange => [window.sourceStartMs, window.sourceEndMs]),
  ].sort((a, b) => a[0] - b[0]);
  const ranges: [number, number][] = [];
  for (const [start, end] of spans) {
    const last = ranges.at(-1);
    if (last && start <= last[1] + WINDOW_EDGE_TOLERANCE_MS) {
      last[1] = Math.max(last[1], end);
    } else {
      ranges.push([start, end]);
    }
  }
  return ranges;
}

/** Windows whose whole span was already recognized, whatever their layout. */
export function windowsWithinRanges(
  windows: readonly WindowDescriptor[],
  ranges: readonly TimeRange[],
): WindowDescriptor[] {
  return windows.filter((window) =>
    ranges.some(
      ([start, end]) =>
        window.sourceStartMs >= start - WINDOW_EDGE_TOLERANCE_MS &&
        window.sourceEndMs <= end + WINDOW_EDGE_TOLERANCE_MS,
    ),
  );
}

export function buildWindowDescriptors(
  durationMs: number,
  windowDurationMs = DEFAULT_WINDOW_DURATION_MS,
  overlapMs = DEFAULT_WINDOW_OVERLAP_MS,
  /** Begins with a short window here. Left out, every window is equal. */
  firstMs?: number,
): WindowDescriptor[] {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return [];
  const stepMs = Math.max(5_000, Math.round(windowDurationMs));
  const safeOverlapMs = Math.min(
    Math.floor(stepMs / 4),
    Math.max(0, Math.round(overlapMs)),
  );
  const windows: WindowDescriptor[] = [];
  let cursor = 0;
  let index = 0;
  while (cursor < durationMs) {
    const coreEnd = windowEndMs(cursor, firstMs, durationMs, stepMs);
    const sourceStartMs = index === 0 ? 0 : Math.max(0, cursor - safeOverlapMs);
    const sourceEndMs = coreEnd;
    const coreDurationMs = Math.max(0, coreEnd - cursor);
    windows.push({
      index,
      sourceStartMs,
      sourceEndMs,
      coreDurationMs,
      durationMs: Math.max(0, sourceEndMs - sourceStartMs),
    });
    if (coreEnd >= durationMs) break;
    cursor = coreEnd;
    index += 1;
  }
  return windows;
}

/**
 * Wraps an already decoded 16 kHz mono `ExtractedAudioSource` with zero-copy
 * `Float32Array.subarray()` window views so progressive STT never duplicates
 * the full PCM buffer across chunk copies.
 */
export function createPcmWindowedAudioSource(
  extracted: ExtractedAudioSource,
  options: WindowSchedulingOptions = {},
): WindowedAudioSource {
  const silenceThresholdRms =
    options.silenceThresholdRms ?? DEFAULT_CHUNKING_OPTIONS.silenceThresholdRms;
  const windows = buildWindowDescriptors(
    extracted.durationMs,
    options.windowDurationMs ?? DEFAULT_WINDOW_DURATION_MS,
    options.overlapMs ?? DEFAULT_WINDOW_OVERLAP_MS,
  );
  const sampleRate = extracted.sampleRate;

  return {
    meta: {
      id: extracted.id,
      sourceType: extracted.sourceType,
      name: extracted.name,
      format: extracted.format,
      kind: extracted.kind,
      ...(extracted.pageOrigin ? { pageOrigin: extracted.pageOrigin } : {}),
      timelineOffsetMs: extracted.timelineOffsetMs,
      durationMs: extracted.durationMs,
      sampleRate,
      byteLength: extracted.byteLength,
      decodingStrategy: "pcm-subarray",
    },
    windows,
    async decodeWindow(index: number): Promise<DecodedAudioWindow> {
      const desc = windows[index];
      if (!desc) {
        throw new RangeError(`Window index out of bounds: ${index}`);
      }
      const startIdx = Math.max(
        0,
        Math.min(
          extracted.samples.length,
          Math.floor((desc.sourceStartMs / 1000) * sampleRate),
        ),
      );
      const endIdx = Math.max(
        startIdx,
        Math.min(
          extracted.samples.length,
          Math.ceil((desc.sourceEndMs / 1000) * sampleRate),
        ),
      );
      // Zero-copy view into the existing mono PCM buffer.
      const samples = extracted.samples.subarray(startIdx, endIdx);
      const rms = computeRms(samples);
      return {
        ...desc,
        samples,
        sampleRate,
        rms,
        isSilence: rms < silenceThresholdRms,
        ownsSamples: false,
      };
    },
    async readProbeSamples(
      maxSeconds = 30,
      startMs = 0,
    ): Promise<Float32Array> {
      return readSpokenProbeSamples(
        windows,
        (index) => this.decodeWindow(index),
        (window) => this.releaseWindow(window),
        sampleRate,
        Math.max(1, maxSeconds),
        silenceThresholdRms,
        startMs,
      );
    },
    releaseWindow(_win: DecodedAudioWindow): void {
      // Subarray view shares the backing buffer, which is zeroed in releaseAll().
    },
    releaseAll(): void {
      try {
        extracted.samples.fill(0);
      } catch {
        // Ignore detached buffer.
      }
    },
  };
}

/**
 * Seek-aware playback-priority window scheduler.
 *
 * Prioritizes windows within `[playheadMs, playheadMs + lookaheadMs]`, tracks
 * completed/in-flight/failed windows to avoid duplicate work across seeks,
 * enforces a bounded pending window queue, and computes genuine completed
 * coverage (never inflated by high-water timestamps).
 */
export class WindowedPlaybackScheduler {
  readonly windows: readonly WindowDescriptor[];
  readonly timelineOffsetMs: number;
  readonly lookaheadMs: number;
  readonly maxPendingWindows: number;
  readonly totalDurationMs: number;

  private readonly completed = new Set<number>();
  private readonly failed = new Set<number>();
  private readonly inFlight = new Set<number>();
  private playheadMs: number;

  constructor(params: {
    readonly windows: readonly WindowDescriptor[];
    readonly timelineOffsetMs?: number;
    readonly initialPlayheadMs?: number;
    readonly lookaheadMs?: number;
    readonly maxPendingWindows?: number;
    readonly skipIndices?: ReadonlySet<number>;
  }) {
    this.windows = params.windows;
    this.timelineOffsetMs = params.timelineOffsetMs ?? 0;
    this.lookaheadMs = Math.max(
      10_000,
      params.lookaheadMs ?? DEFAULT_LOOKAHEAD_MS,
    );
    this.maxPendingWindows = Math.max(
      1,
      Math.min(4, params.maxPendingWindows ?? DEFAULT_MAX_PENDING_WINDOWS),
    );
    this.playheadMs = Math.max(0, params.initialPlayheadMs ?? 0);
    this.totalDurationMs = params.windows.reduce(
      (sum, w) => sum + w.coreDurationMs,
      0,
    );
    if (params.skipIndices) {
      for (const idx of params.skipIndices) {
        if (idx >= 0 && idx < this.windows.length) {
          this.completed.add(idx);
        }
      }
    }
  }

  notifySeek(absoluteTimeMs: number): void {
    if (Number.isFinite(absoluteTimeMs) && absoluteTimeMs >= 0) {
      this.playheadMs = absoluteTimeMs;
    }
  }

  canScheduleMore(): boolean {
    return this.inFlight.size < this.maxPendingWindows;
  }

  nextWindowIndex(livePlayheadMs?: number): number | null {
    if (
      typeof livePlayheadMs === "number" &&
      Number.isFinite(livePlayheadMs) &&
      livePlayheadMs >= 0
    ) {
      this.playheadMs = livePlayheadMs;
    }
    const relPlayhead = Math.max(0, this.playheadMs - this.timelineOffsetMs);
    const lookaheadEnd = relPlayhead + this.lookaheadMs;

    const isPending = (idx: number) =>
      !this.completed.has(idx) &&
      !this.failed.has(idx) &&
      !this.inFlight.has(idx);

    // 1. Highest priority: unprocessed windows overlapping [relPlayhead, lookaheadEnd].
    for (const w of this.windows) {
      if (!isPending(w.index)) continue;
      if (w.sourceEndMs > relPlayhead && w.sourceStartMs < lookaheadEnd) {
        return w.index;
      }
    }

    // 2. Next priority: unprocessed windows after lookaheadEnd.
    for (const w of this.windows) {
      if (!isPending(w.index)) continue;
      if (w.sourceStartMs >= lookaheadEnd) {
        return w.index;
      }
    }

    // 3. Finally: wrap around to earlier uncovered windows before relPlayhead.
    for (const w of this.windows) {
      if (isPending(w.index)) return w.index;
    }

    return null;
  }

  markInFlight(index: number): void {
    this.inFlight.add(index);
  }

  markCompleted(index: number): void {
    this.inFlight.delete(index);
    this.failed.delete(index);
    this.completed.add(index);
  }

  markFailed(index: number): void {
    this.inFlight.delete(index);
    this.failed.add(index);
  }

  get completedDurationMs(): number {
    let sum = 0;
    for (const idx of this.completed) {
      const w = this.windows[idx];
      if (w) sum += w.coreDurationMs;
    }
    return Math.min(this.totalDurationMs, sum);
  }

  get completedCount(): number {
    return this.completed.size;
  }

  get failedCount(): number {
    return this.failed.size;
  }

  get hasGaps(): boolean {
    return this.completed.size < this.windows.length || this.failed.size > 0;
  }

  get completedIndices(): number[] {
    return [...this.completed].sort((a, b) => a - b);
  }

  get failedIndices(): number[] {
    return [...this.failed].sort((a, b) => a - b);
  }
}
