import type {
  AudioChunkWindow,
  ChunkingOptions,
  DecodedAudioBatchResult,
} from "./types";

/** Hard memory/size guardrails for local batch audio spike processing. */
export const MAX_AUDIO_INPUT_BYTES = 50 * 1024 * 1024; // 50 MiB
export const MAX_AUDIO_DURATION_MS = 30 * 60 * 1000; // 30 minutes
export const DEFAULT_TARGET_SAMPLE_RATE = 16_000;

export const DEFAULT_CHUNKING_OPTIONS: Required<ChunkingOptions> = {
  targetChunkMs: 15_000,
  maxChunkMs: 20_000,
  minChunkMs: 2_500,
  overlapMs: 500,
  silenceThresholdRms: 0.008,
  minSilenceMs: 400,
  frameMs: 50,
};

export interface WavHeaderInfo {
  audioFormat: number;
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  dataOffset: number;
  dataByteLength: number;
  durationMs: number;
}

/**
 * Encodes mono float32 PCM samples [-1, 1] into a 16-bit PCM RIFF/WAVE buffer.
 * Useful for passing decoded chunk buffers into APIs that accept WAV Blobs
 * and for in-browser synthetic fixture generation without external assets.
 */
export function encodeWavPcm16(
  samples: Float32Array,
  sampleRate = DEFAULT_TARGET_SAMPLE_RATE,
): ArrayBuffer {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new RangeError("sampleRate must be a positive finite number");
  }
  const numSamples = samples.length;
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk length
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i += 1) {
    const sample = samples[i] ?? 0;
    const clamped = Math.max(-1, Math.min(1, sample));
    view.setInt16(
      offset,
      clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767),
      true,
    );
    offset += 2;
  }
  return buffer;
}

export function parseWavHeader(buffer: ArrayBuffer): WavHeaderInfo {
  if (buffer.byteLength < 44) {
    throw new Error("WAV buffer is too small");
  }
  const view = new DataView(buffer);
  const riff = readAscii(view, 0, 4);
  const wave = readAscii(view, 8, 4);
  if (riff !== "RIFF" || wave !== "WAVE") {
    throw new Error("Input is not a RIFF/WAVE file");
  }

  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataByteLength = 0;

  let offset = 12;
  while (offset + 8 <= buffer.byteLength) {
    const id = readAscii(view, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const bodyStart = offset + 8;
    if (bodyStart + size > buffer.byteLength) {
      throw new Error(`Truncated WAV chunk: ${id}`);
    }
    if (id === "fmt ") {
      if (size < 16) throw new Error("Invalid WAV fmt chunk");
      audioFormat = view.getUint16(bodyStart, true);
      channels = view.getUint16(bodyStart + 2, true);
      sampleRate = view.getUint32(bodyStart + 4, true);
      bitsPerSample = view.getUint16(bodyStart + 14, true);
    } else if (id === "data") {
      dataOffset = bodyStart;
      dataByteLength = size;
      break;
    }
    offset = bodyStart + size + (size % 2);
  }

  if (
    dataOffset < 0 ||
    sampleRate <= 0 ||
    channels <= 0 ||
    bitsPerSample <= 0
  ) {
    throw new Error("WAV header is missing fmt or data chunk");
  }

  const bytesPerFrame = channels * (bitsPerSample / 8);
  const totalFrames = bytesPerFrame > 0 ? dataByteLength / bytesPerFrame : 0;
  const durationMs = Math.round((totalFrames / sampleRate) * 1000);

  return {
    audioFormat,
    channels,
    sampleRate,
    bitsPerSample,
    dataOffset,
    dataByteLength,
    durationMs,
  };
}

/**
 * Decodes a 16-bit PCM WAV directly into mono Float32Array without Web Audio.
 * Used for deterministic unit tests and fallback WAV inspection.
 */
export function decodePcm16WavToMono(buffer: ArrayBuffer): {
  samples: Float32Array;
  sampleRate: number;
  channels: number;
} {
  const header = parseWavHeader(buffer);
  if (header.audioFormat !== 1 || header.bitsPerSample !== 16) {
    throw new Error(
      `Unsupported WAV PCM format (format=${header.audioFormat}, bits=${header.bitsPerSample})`,
    );
  }
  const view = new DataView(buffer, header.dataOffset, header.dataByteLength);
  const frameCount = Math.floor(header.dataByteLength / (header.channels * 2));
  const mono = new Float32Array(frameCount);
  for (let frame = 0; frame < frameCount; frame += 1) {
    let sum = 0;
    for (let ch = 0; ch < header.channels; ch += 1) {
      const byteOffset = (frame * header.channels + ch) * 2;
      sum += view.getInt16(byteOffset, true) / 32768;
    }
    mono[frame] = sum / header.channels;
  }
  return {
    samples: mono,
    sampleRate: header.sampleRate,
    channels: header.channels,
  };
}

/**
 * Generates an in-memory synthetic tone-burst WAV fixture (no network, no files)
 * useful for quick browser decode/chunk/silence smoke checks.
 */
export function createSyntheticToneFixture(options: {
  durationSec: number;
  sampleRate?: number;
  segments: Array<{
    startSec: number;
    endSec: number;
    frequencyHz?: number;
    amplitude?: number;
  }>;
}): { samples: Float32Array; wavBuffer: ArrayBuffer; sampleRate: number } {
  const sampleRate = options.sampleRate ?? DEFAULT_TARGET_SAMPLE_RATE;
  const totalSamples = Math.max(
    1,
    Math.round(options.durationSec * sampleRate),
  );
  const samples = new Float32Array(totalSamples);

  for (const seg of options.segments) {
    const startIdx = Math.max(0, Math.round(seg.startSec * sampleRate));
    const endIdx = Math.min(totalSamples, Math.round(seg.endSec * sampleRate));
    const freq = seg.frequencyHz ?? 440;
    const amp = seg.amplitude ?? 0.25;
    for (let i = startIdx; i < endIdx; i += 1) {
      const t = i / sampleRate;
      samples[i] = amp * Math.sin(2 * Math.PI * freq * t);
    }
  }

  return {
    samples,
    wavBuffer: encodeWavPcm16(samples, sampleRate),
    sampleRate,
  };
}

export function computeRms(
  samples: Float32Array,
  startIndex = 0,
  endIndex = samples.length,
): number {
  const start = Math.max(0, Math.min(samples.length, startIndex));
  const end = Math.max(start, Math.min(samples.length, endIndex));
  const count = end - start;
  if (count === 0) return 0;
  let sumSquares = 0;
  for (let i = start; i < end; i += 1) {
    const v = samples[i] ?? 0;
    sumSquares += v * v;
  }
  return Math.sqrt(sumSquares / count);
}

/**
 * Computes the fraction of frames whose RMS energy falls below the silence threshold.
 */
export function computeSilenceRatio(
  samples: Float32Array,
  sampleRate: number,
  silenceThresholdRms = DEFAULT_CHUNKING_OPTIONS.silenceThresholdRms,
  frameMs = DEFAULT_CHUNKING_OPTIONS.frameMs,
): number {
  if (samples.length === 0 || sampleRate <= 0) return 1;
  const frameSamples = Math.max(1, Math.round((frameMs / 1000) * sampleRate));
  const frameCount = Math.ceil(samples.length / frameSamples);
  let silentFrames = 0;
  for (let f = 0; f < frameCount; f += 1) {
    const start = f * frameSamples;
    const end = Math.min(samples.length, start + frameSamples);
    if (computeRms(samples, start, end) < silenceThresholdRms) {
      silentFrames += 1;
    }
  }
  return silentFrames / frameCount;
}

/**
 * Deterministic batch audio segmenter that:
 * 1. Detects contiguous silence vs spoken regions using short-frame RMS energy.
 * 2. Keeps pure silence regions separated and explicitly marked (`isSilence: true`).
 * 3. Splits long spoken regions near `targetChunkMs`, preferring local low-energy
 *    valleys and applying `overlapMs` only on forced mid-speech splits.
 * 4. Preserves exact source-timeline millisecond offsets derived from sample indices.
 */
export function segmentAudioBuffer(
  samples: Float32Array,
  sampleRate: number,
  options: ChunkingOptions = {},
): AudioChunkWindow[] {
  if (samples.length === 0 || sampleRate <= 0) return [];

  const cfg: Required<ChunkingOptions> = {
    ...DEFAULT_CHUNKING_OPTIONS,
    ...options,
  };

  const frameSamples = Math.max(
    1,
    Math.round((cfg.frameMs / 1000) * sampleRate),
  );
  const frameCount = Math.ceil(samples.length / frameSamples);
  const frameRms = new Float32Array(frameCount);
  const frameIsSilent = new Uint8Array(frameCount);

  for (let f = 0; f < frameCount; f += 1) {
    const start = f * frameSamples;
    const end = Math.min(samples.length, start + frameSamples);
    const rms = computeRms(samples, start, end);
    frameRms[f] = rms;
    frameIsSilent[f] = rms < cfg.silenceThresholdRms ? 1 : 0;
  }

  // Identify contiguous silence runs >= minSilenceMs
  const minSilenceFrames = Math.max(
    1,
    Math.ceil(cfg.minSilenceMs / cfg.frameMs),
  );
  const rawRegions: Array<{
    startSample: number;
    endSample: number;
    isSilence: boolean;
  }> = [];

  let frame = 0;
  while (frame < frameCount) {
    if (frameIsSilent[frame] === 1) {
      const runStart = frame;
      while (frame < frameCount && frameIsSilent[frame] === 1) {
        frame += 1;
      }
      const runLen = frame - runStart;
      const startSample = runStart * frameSamples;
      const endSample = Math.min(samples.length, frame * frameSamples);
      // Even a short, entirely silent clip must not be sent as speech.
      if (runLen >= minSilenceFrames || runLen === frameCount) {
        rawRegions.push({ startSample, endSample, isSilence: true });
      } else {
        // Short pause within speech: merge with neighboring speech
        appendOrMergeSpeech(rawRegions, startSample, endSample);
      }
    } else {
      const runStart = frame;
      while (frame < frameCount && frameIsSilent[frame] === 0) {
        frame += 1;
      }
      const startSample = runStart * frameSamples;
      const endSample = Math.min(samples.length, frame * frameSamples);
      appendOrMergeSpeech(rawRegions, startSample, endSample);
    }
  }

  const targetSamples = Math.max(
    frameSamples,
    Math.round((cfg.targetChunkMs / 1000) * sampleRate),
  );
  const maxSamples = Math.max(
    targetSamples,
    Math.round((cfg.maxChunkMs / 1000) * sampleRate),
  );
  const minSamples = Math.max(
    frameSamples,
    Math.round((cfg.minChunkMs / 1000) * sampleRate),
  );
  const overlapSamples = Math.max(
    0,
    Math.round((cfg.overlapMs / 1000) * sampleRate),
  );

  const chunks: AudioChunkWindow[] = [];

  for (const region of rawRegions) {
    if (region.isSilence) {
      // Keep silence bounded too: the user may opt to send it to the model.
      for (
        let cursor = region.startSample;
        cursor < region.endSample;
        cursor += maxSamples
      ) {
        pushChunk(
          chunks,
          samples,
          sampleRate,
          cursor,
          Math.min(cursor + maxSamples, region.endSample),
          true,
        );
      }
      continue;
    }

    let cursor = region.startSample;
    while (cursor < region.endSample) {
      const remaining = region.endSample - cursor;
      if (remaining <= maxSamples) {
        pushChunk(chunks, samples, sampleRate, cursor, region.endSample, false);
        break;
      }

      // Search for lowest-energy frame in [cursor + minSamples, cursor + maxSamples]
      // biased around cursor + targetSamples.
      const searchStartSample = Math.min(
        region.endSample,
        cursor + Math.max(minSamples, Math.round(targetSamples * 0.75)),
      );
      const searchEndSample = Math.min(region.endSample, cursor + maxSamples);
      const startFrame = Math.floor(searchStartSample / frameSamples);
      const endFrame = Math.min(
        frameCount - 1,
        Math.floor(searchEndSample / frameSamples),
      );

      let bestFrame = Math.min(
        endFrame,
        Math.floor((cursor + targetSamples) / frameSamples),
      );
      let bestRms = Number.POSITIVE_INFINITY;
      for (let f = startFrame; f <= endFrame; f += 1) {
        const energy = frameRms[f] ?? Number.POSITIVE_INFINITY;
        if (energy < bestRms) {
          bestRms = energy;
          bestFrame = f;
        }
      }

      const splitSample = Math.min(
        region.endSample,
        cursor + maxSamples,
        Math.max(cursor + minSamples, (bestFrame + 1) * frameSamples),
      );
      pushChunk(chunks, samples, sampleRate, cursor, splitSample, false);

      // Apply overlap only when forced to split active speech mid-utterance
      const nextCursor =
        bestRms < cfg.silenceThresholdRms
          ? splitSample
          : Math.max(cursor + frameSamples, splitSample - overlapSamples);

      if (nextCursor >= region.endSample || nextCursor <= cursor) {
        break;
      }
      cursor = nextCursor;
    }
  }

  return chunks;
}

function appendOrMergeSpeech(
  regions: Array<{
    startSample: number;
    endSample: number;
    isSilence: boolean;
  }>,
  startSample: number,
  endSample: number,
): void {
  const prev = regions[regions.length - 1];
  if (prev && !prev.isSilence && prev.endSample === startSample) {
    prev.endSample = endSample;
  } else {
    regions.push({ startSample, endSample, isSilence: false });
  }
}

function pushChunk(
  chunks: AudioChunkWindow[],
  samples: Float32Array,
  sampleRate: number,
  startSample: number,
  endSample: number,
  isSilence: boolean,
): void {
  const slice = samples.slice(startSample, endSample);
  const sourceStartMs = Math.round((startSample / sampleRate) * 1000);
  const sourceEndMs = Math.round((endSample / sampleRate) * 1000);
  chunks.push({
    index: chunks.length,
    sourceStartMs,
    sourceEndMs,
    durationMs: Math.max(0, sourceEndMs - sourceStartMs),
    sampleRate,
    frameCount: slice.length,
    rms: computeRms(slice),
    isSilence,
    samples: slice,
  });
}

export interface BrowserDecodeAdapter {
  decodeAudioData(buffer: ArrayBuffer): Promise<AudioBufferLike>;
  resampleToMono(
    decoded: AudioBufferLike,
    targetSampleRate: number,
  ): Promise<Float32Array>;
}

export interface AudioBufferLike {
  readonly sampleRate: number;
  readonly length: number;
  readonly duration: number;
  readonly numberOfChannels: number;
  getChannelData(channel: number): Float32Array;
}

/**
 * Default browser-native OfflineAudioContext decoder + mono resampler.
 * Performs strictly offline batch decoding with ZERO real-time playback or
 * audio hardware output.
 */
export function createOfflineAudioDecodeAdapter(): BrowserDecodeAdapter {
  return {
    async decodeAudioData(buffer: ArrayBuffer): Promise<AudioBufferLike> {
      if (typeof OfflineAudioContext === "undefined") {
        throw new Error("OfflineAudioContext is not available in this runtime");
      }
      // Minimal 1-sample OfflineAudioContext is sufficient for decodeAudioData()
      // and avoids opening any live audio output hardware device.
      const decoderCtx = new OfflineAudioContext(
        1,
        1,
        DEFAULT_TARGET_SAMPLE_RATE,
      );
      // Clone because decodeAudioData detaches the passed ArrayBuffer.
      return decoderCtx.decodeAudioData(buffer.slice(0));
    },

    async resampleToMono(
      decoded: AudioBufferLike,
      targetSampleRate: number,
    ): Promise<Float32Array> {
      if (
        decoded.sampleRate === targetSampleRate &&
        decoded.numberOfChannels === 1
      ) {
        return new Float32Array(decoded.getChannelData(0));
      }
      if (typeof OfflineAudioContext === "undefined") {
        throw new Error("OfflineAudioContext is not available for resampling");
      }
      const targetFrames = Math.max(
        1,
        Math.ceil(decoded.duration * targetSampleRate),
      );
      const offline = new OfflineAudioContext(
        1,
        targetFrames,
        targetSampleRate,
      );
      const source = offline.createBufferSource();
      source.buffer = decoded as unknown as AudioBuffer;
      source.connect(offline.destination);
      source.start(0);
      const rendered = await offline.startRendering();
      return new Float32Array(rendered.getChannelData(0));
    },
  };
}

/**
 * Decodes an authorized audio ArrayBuffer (WAV/MP3/etc.), resamples to mono
 * 16 kHz offline without playback, and segments into bounded timed chunks.
 */
export async function decodeAndSegmentAudio(
  inputBuffer: ArrayBuffer,
  options: {
    targetSampleRate?: number;
    chunking?: ChunkingOptions;
    adapter?: BrowserDecodeAdapter;
    now?: () => number;
    onStage?: (stage: "decode" | "resample" | "segment") => void;
  } = {},
): Promise<DecodedAudioBatchResult> {
  if (inputBuffer.byteLength === 0) {
    throw new Error("Audio input buffer is empty");
  }
  if (inputBuffer.byteLength > MAX_AUDIO_INPUT_BYTES) {
    throw new Error(
      `Audio input exceeds ${Math.round(MAX_AUDIO_INPUT_BYTES / (1024 * 1024))} MiB spike limit`,
    );
  }

  const targetSampleRate =
    options.targetSampleRate ?? DEFAULT_TARGET_SAMPLE_RATE;
  const adapter = options.adapter ?? createOfflineAudioDecodeAdapter();
  const now = options.now ?? (() => performance.now());

  options.onStage?.("decode");
  const decodeStart = now();
  const decoded = await adapter.decodeAudioData(inputBuffer);
  const decodeElapsedMs = Math.max(0, now() - decodeStart);

  const durationMs = Math.round(decoded.duration * 1000);
  if (!Number.isFinite(durationMs) || durationMs <= 0 || decoded.length <= 0) {
    throw new Error("Decoded audio contains no usable samples");
  }
  if (durationMs > MAX_AUDIO_DURATION_MS) {
    throw new Error(
      `Decoded audio duration (${durationMs} ms) exceeds ${MAX_AUDIO_DURATION_MS} ms spike limit`,
    );
  }

  options.onStage?.("resample");
  const resampleStart = now();
  const monoSamples = await adapter.resampleToMono(decoded, targetSampleRate);
  const resampleElapsedMs = Math.max(0, now() - resampleStart);
  if (monoSamples.length === 0) {
    throw new Error("Mono resampling produced no samples");
  }

  options.onStage?.("segment");
  const chunkStart = now();
  const chunks = segmentAudioBuffer(
    monoSamples,
    targetSampleRate,
    options.chunking,
  );
  const chunkingElapsedMs = Math.max(0, now() - chunkStart);

  const overallRms = computeRms(monoSamples);
  const silenceRatio = computeSilenceRatio(
    monoSamples,
    targetSampleRate,
    options.chunking?.silenceThresholdRms,
    options.chunking?.frameMs,
  );

  return {
    summary: {
      decodedSampleRate: decoded.sampleRate,
      originalChannels: decoded.numberOfChannels,
      targetSampleRate,
      durationMs,
      frameCount: monoSamples.length,
      decodeElapsedMs,
      resampleElapsedMs,
      chunkingElapsedMs,
      overallRms,
      silenceRatio,
      byteLength: inputBuffer.byteLength,
    },
    chunks,
    monoSamples,
  };
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

function readAscii(view: DataView, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
}
