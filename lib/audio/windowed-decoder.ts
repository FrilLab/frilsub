import type {
  AudioContainerFormat,
  AudioResourceKind,
  ExtractedAudioSource,
} from "../../types/audio";
import {
  computeRms,
  DEFAULT_CHUNKING_OPTIONS,
  DEFAULT_TARGET_SAMPLE_RATE,
  MAX_AUDIO_DURATION_MS,
  parseWavHeader,
  type WavHeaderInfo,
} from "../stt-poc/audio";

/** Configurable internal defaults for bounded progressive window decoding. */
export const DEFAULT_WINDOW_DURATION_MS = 25_000;
export const DEFAULT_LOOKAHEAD_MS = 90_000;
export const DEFAULT_MAX_PENDING_WINDOWS = 2;
export const DEFAULT_WINDOW_OVERLAP_MS = 500;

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
  readonly decodingStrategy: "wav-windowed" | "pcm-subarray";
}

export interface WindowedAudioSource {
  readonly meta: WindowedAudioSourceMeta;
  readonly windows: readonly WindowDescriptor[];
  decodeWindow(index: number): Promise<DecodedAudioWindow>;
  readProbeSamples(maxSeconds?: number): Promise<Float32Array>;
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
): Promise<Float32Array> {
  const maxSamples = Math.max(1, Math.round(sampleRate * maxSeconds));
  const probe = new Float32Array(maxSamples);
  let written = 0;

  // Search the full recording in bounded windows. Long introductions or
  // leading silence must not hide the spoken language from acoustic detection.
  for (const descriptor of windows) {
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

export interface WindowSchedulingOptions {
  readonly windowDurationMs?: number;
  readonly overlapMs?: number;
  readonly lookaheadMs?: number;
  readonly maxPendingWindows?: number;
  readonly targetSampleRate?: number;
  readonly silenceThresholdRms?: number;
}

export function buildWindowDescriptors(
  durationMs: number,
  windowDurationMs = DEFAULT_WINDOW_DURATION_MS,
  overlapMs = DEFAULT_WINDOW_OVERLAP_MS,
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
    const coreEnd = Math.min(durationMs, cursor + stepMs);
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

function resampleLinearMono(
  input: Float32Array,
  fromRate: number,
  toRate: number,
): Float32Array {
  if (fromRate === toRate || input.length === 0) return input;
  const outLen = Math.max(1, Math.round((input.length * toRate) / fromRate));
  const out = new Float32Array(outLen);
  const ratio = input.length / outLen;
  for (let i = 0; i < outLen; i += 1) {
    const pos = i * ratio;
    const lo = Math.floor(pos);
    const hi = Math.min(input.length - 1, lo + 1);
    const frac = pos - lo;
    const a = input[lo] ?? 0;
    const b = input[hi] ?? a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

/**
 * Checks whether an ArrayBuffer starts with a valid RIFF/WAVE PCM-16 header
 * eligible for true zero-full-PCM windowed decoding.
 */
export function tryParsePcm16WavHeader(
  buffer: ArrayBuffer,
): WavHeaderInfo | null {
  try {
    const header = parseWavHeader(buffer);
    if (header.audioFormat !== 1 || header.bitsPerSample !== 16) return null;
    if (header.durationMs <= 0 || header.durationMs > MAX_AUDIO_DURATION_MS) {
      return null;
    }
    return header;
  } catch {
    return null;
  }
}

/**
 * Creates a genuinely bounded RIFF/WAVE windowed audio source that decodes ONLY
 * the requested 20-30s byte slice on demand into 16 kHz mono PCM, avoiding
 * full-duration PCM allocation altogether.
 */
export function createWavWindowedAudioSource(
  buffer: ArrayBuffer,
  meta: Omit<
    WindowedAudioSourceMeta,
    "durationMs" | "sampleRate" | "byteLength" | "decodingStrategy"
  >,
  options: WindowSchedulingOptions = {},
): WindowedAudioSource | null {
  const header = tryParsePcm16WavHeader(buffer);
  if (!header) return null;

  const targetRate = options.targetSampleRate ?? DEFAULT_TARGET_SAMPLE_RATE;
  const silenceThresholdRms =
    options.silenceThresholdRms ?? DEFAULT_CHUNKING_OPTIONS.silenceThresholdRms;
  const windows = buildWindowDescriptors(
    header.durationMs,
    options.windowDurationMs ?? DEFAULT_WINDOW_DURATION_MS,
    options.overlapMs ?? DEFAULT_WINDOW_OVERLAP_MS,
  );
  const bytesPerFrame = header.channels * 2;
  const totalFrames = Math.floor(header.dataByteLength / bytesPerFrame);
  let released = false;

  const decodeSlice = (startMs: number, endMs: number): Float32Array => {
    if (released) return new Float32Array(0);
    const startFrame = Math.max(
      0,
      Math.min(totalFrames, Math.floor((startMs / 1000) * header.sampleRate)),
    );
    const endFrame = Math.max(
      startFrame,
      Math.min(totalFrames, Math.ceil((endMs / 1000) * header.sampleRate)),
    );
    const frameCount = endFrame - startFrame;
    if (frameCount <= 0) return new Float32Array(0);
    const view = new DataView(
      buffer,
      header.dataOffset + startFrame * bytesPerFrame,
      frameCount * bytesPerFrame,
    );
    const mono = new Float32Array(frameCount);
    for (let f = 0; f < frameCount; f += 1) {
      let sum = 0;
      for (let ch = 0; ch < header.channels; ch += 1) {
        sum += view.getInt16((f * header.channels + ch) * 2, true) / 32768;
      }
      mono[f] = sum / header.channels;
    }
    if (header.sampleRate === targetRate) return mono;
    const resampled = resampleLinearMono(mono, header.sampleRate, targetRate);
    mono.fill(0);
    return resampled;
  };

  return {
    meta: {
      ...meta,
      durationMs: header.durationMs,
      sampleRate: targetRate,
      byteLength: buffer.byteLength,
      decodingStrategy: "wav-windowed",
    },
    windows,
    async decodeWindow(index: number): Promise<DecodedAudioWindow> {
      const desc = windows[index];
      if (!desc) {
        throw new RangeError(`Window index out of bounds: ${index}`);
      }
      const samples = decodeSlice(desc.sourceStartMs, desc.sourceEndMs);
      const rms = computeRms(samples);
      return {
        ...desc,
        samples,
        sampleRate: targetRate,
        rms,
        isSilence: rms < silenceThresholdRms,
        ownsSamples: true,
      };
    },
    async readProbeSamples(maxSeconds = 30): Promise<Float32Array> {
      return readSpokenProbeSamples(
        windows,
        (index) => this.decodeWindow(index),
        (window) => this.releaseWindow(window),
        targetRate,
        Math.max(1, maxSeconds),
        silenceThresholdRms,
      );
    },
    releaseWindow(win: DecodedAudioWindow): void {
      if (!win.ownsSamples) return;
      try {
        win.samples.fill(0);
      } catch {
        // Ignore detached buffer.
      }
    },
    releaseAll(): void {
      released = true;
    },
  };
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
    async readProbeSamples(maxSeconds = 30): Promise<Float32Array> {
      return readSpokenProbeSamples(
        windows,
        (index) => this.decodeWindow(index),
        (window) => this.releaseWindow(window),
        sampleRate,
        Math.max(1, maxSeconds),
        silenceThresholdRms,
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
