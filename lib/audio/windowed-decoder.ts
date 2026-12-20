import type {
  AudioContainerFormat,
  AudioResourceKind,
  ExtractedAudioSource,
} from "../../types/audio";
import { computeRms, DEFAULT_CHUNKING_OPTIONS } from "../stt-poc/audio";

/**
 * Windowed decoding never holds the full recording. This bound keeps a complete
 * transcript within the per-track session storage limit.
 */
export const MAX_WINDOWED_DURATION_MS = 2 * 60 * 60 * 1000;

/** Stands for the length of media that goes on without a known end. */
export const NO_END = 0;

export interface WindowDescriptor {
  readonly index: number;
  readonly sourceStartMs: number;
  readonly sourceEndMs: number;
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
  /** `NO_END` for a broadcast. */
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
    /** Tells whether a window was recognized; until then it does not count. */
    settle(index: number, recognized: boolean): void;
    completedRanges(): readonly TimeRange[];
    coveredMs(): number;
    isComplete(): boolean;
  };
  /** Windows so far. Readable media gets them one by one, see `planWindow`. */
  readonly windows: readonly WindowDescriptor[];
  /** Adds a window for exactly this stretch of media time. */
  planWindow?(startMs: number, endMs: number): WindowDescriptor;
  /** `signal` gives up this one read, as after a seek. */
  decodeWindow(
    index: number,
    signal?: AbortSignal,
  ): Promise<DecodedAudioWindow>;
  /** Collects speech for language detection, searching from `startMs` onward. */
  readProbeSamples(
    maxSeconds?: number,
    startMs?: number,
  ): Promise<Float32Array>;
  releaseWindow(win: DecodedAudioWindow): void;
  releaseAll(): void;
}

const PROBE_STEP_MS = 25_000;

/**
 * Collects up to `maxSeconds` of sound for language detection. Searches all of
 * the recording, from `startMs` on and then from its beginning, because a long
 * introduction or silence must not hide the spoken language.
 */
export async function readSpokenProbeSamples(
  readRange: (startMs: number, endMs: number) => Promise<Float32Array>,
  durationMs: number,
  sampleRate: number,
  maxSeconds: number,
  silenceThresholdRms: number,
  startMs = 0,
): Promise<Float32Array> {
  const probe = new Float32Array(Math.max(1, sampleRate * maxSeconds));
  let written = 0;
  const from = startMs < durationMs ? Math.max(0, startMs) : 0;
  const steps: TimeRange[] = [];
  for (const [first, last] of [
    [from, durationMs],
    [0, from],
  ] as const) {
    for (let at = first; at < last; at += PROBE_STEP_MS) {
      steps.push([at, Math.min(last, at + PROBE_STEP_MS)]);
    }
  }
  const slice = Math.round(sampleRate * 0.5);
  for (const [stepStart, stepEnd] of steps) {
    if (written >= probe.length) break;
    const samples = await readRange(stepStart, stepEnd);
    for (let at = 0; at < samples.length && written < probe.length; ) {
      const part = samples.subarray(at, at + slice);
      at += slice;
      if (computeRms(part) < silenceThresholdRms) continue;
      const kept = part.subarray(0, probe.length - written);
      probe.set(kept, written);
      written += kept.length;
    }
    samples.fill(0);
  }
  // Empty when nothing was heard.
  return probe.subarray(0, written);
}

/** Window bookkeeping of media that can be read at any position. */
export function createWindowPlanner(durationMs: number) {
  const windows: WindowDescriptor[] = [];
  return {
    windows,
    planWindow(startMs: number, endMs: number): WindowDescriptor {
      const sourceStartMs = Math.max(0, Math.round(startMs));
      const sourceEndMs = Math.min(durationMs, Math.round(endMs));
      const lengthMs = Math.max(0, sourceEndMs - sourceStartMs);
      const window = {
        index: windows.length,
        sourceStartMs,
        sourceEndMs,
        durationMs: lengthMs,
      };
      windows.push(window);
      return window;
    },
  };
}

const WINDOW_EDGE_TOLERANCE_MS = 50;

/** A span of media time in milliseconds. */
export type TimeRange = readonly [startMs: number, endMs: number];

/** Sorts media time spans and joins those that touch. */
export function mergeRanges(ranges: readonly TimeRange[]): TimeRange[] {
  const merged: [number, number][] = [];
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && start <= last[1] + WINDOW_EDGE_TOLERANCE_MS) {
      last[1] = Math.max(last[1], end);
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

const QUIET_FRAME_MS = 200;

/** Finds the middle of the quietest short frame, and how quiet it is. */
export function quietestPoint(
  samples: Float32Array,
  from: number,
  to: number,
  sampleRate: number,
): { at: number; rms: number } {
  const frame = Math.round((QUIET_FRAME_MS / 1000) * sampleRate);
  let best = { at: to, rms: Number.POSITIVE_INFINITY };
  for (let start = from; start + frame <= to; start += frame >> 1) {
    const rms = computeRms(samples, start, start + frame);
    if (rms <= best.rms) best = { at: start + (frame >> 1), rms };
  }
  return best;
}

/**
 * Wraps an already decoded 16 kHz mono `ExtractedAudioSource` with zero-copy
 * `Float32Array.subarray()` window views so progressive STT never duplicates
 * the full PCM buffer across chunk copies.
 */
export function createPcmWindowedAudioSource(
  extracted: ExtractedAudioSource,
): WindowedAudioSource {
  const { silenceThresholdRms } = DEFAULT_CHUNKING_OPTIONS;
  const { windows, planWindow } = createWindowPlanner(extracted.durationMs);
  const sampleRate = extracted.sampleRate;
  const samplesOf = (startMs: number, endMs: number) =>
    extracted.samples.subarray(
      Math.floor((startMs / 1000) * sampleRate),
      Math.ceil((endMs / 1000) * sampleRate),
    );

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
    planWindow,
    async decodeWindow(index: number): Promise<DecodedAudioWindow> {
      const desc = windows[index];
      if (!desc) {
        throw new RangeError(`Window index out of bounds: ${index}`);
      }
      // Zero-copy view into the existing mono PCM buffer.
      const samples = samplesOf(desc.sourceStartMs, desc.sourceEndMs);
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
        // A copy, because the probe clears what it has read.
        async (from, to) => samplesOf(from, to).slice(),
        extracted.durationMs,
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
