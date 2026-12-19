import {
  ADTS,
  AudioSampleSink,
  BufferSource,
  CustomSource,
  FLAC,
  Input,
  type InputAudioTrack,
  MATROSKA,
  MP3,
  MP4,
  MPEG_TS,
  OGG,
  PCM_AUDIO_CODECS,
  QTFF,
  WAVE,
  WEBM,
} from "mediabunny";
import {
  computeRms,
  DEFAULT_CHUNKING_OPTIONS,
  DEFAULT_TARGET_SAMPLE_RATE,
} from "../stt-poc/audio";
import type { AuthorizedByteReader } from "./range-reader";
import {
  buildWindowDescriptors,
  type DecodedAudioWindow,
  keepProbedWindows,
  layoutStartMs,
  MAX_WINDOWED_DURATION_MS,
  readSpokenProbeSamples,
  type WindowedAudioSource,
  type WindowedAudioSourceMeta,
} from "./windowed-decoder";

const DEMUX_CACHE_BYTES = 8 * 1024 * 1024;
const FINGERPRINT_SAMPLE_BYTES = 16 * 1024;

const FORMATS = [
  MP4,
  QTFF,
  WEBM,
  MATROSKA,
  MPEG_TS,
  MP3,
  ADTS,
  WAVE,
  OGG,
  FLAC,
];

/**
 * mediabunny waits for the WebCodecs `dequeue` event, which Chrome added in
 * version 106. Older Chrome has `AudioDecoder` without it and fails mid-decode.
 */
function webCodecsDecodesAudio(): boolean {
  return (
    typeof AudioDecoder === "function" &&
    typeof AudioDecoder.prototype.addEventListener === "function"
  );
}

async function openAudioTrack(input: Input): Promise<InputAudioTrack> {
  if (!(await input.canRead())) throw new Error("audioUnsupportedCodec");
  const track = await input.getPrimaryAudioTrack();
  if (!track) throw new Error("audioEmpty");
  const codec = await track.getCodec();
  const decodedHere = (PCM_AUDIO_CODECS as readonly unknown[]).includes(codec);
  if (!decodedHere && !webCodecsDecodesAudio())
    throw new Error("audioUnsupportedCodec");
  if (!(await track.canDecode())) throw new Error("audioUnsupportedCodec");
  return track;
}

/** Anti-aliased conversion of one bounded window to Whisper's sample rate. */
async function resampleWindow(
  mono: Float32Array<ArrayBuffer>,
  fromRate: number,
  toRate: number,
): Promise<Float32Array> {
  if (fromRate === toRate || mono.length === 0) return mono;
  const length = Math.max(1, Math.round((mono.length * toRate) / fromRate));
  const context = new OfflineAudioContext(1, length, toRate);
  const buffer = context.createBuffer(1, mono.length, fromRate);
  buffer.copyToChannel(mono, 0);
  mono.fill(0);
  const node = context.createBufferSource();
  node.buffer = buffer;
  node.connect(context.destination);
  node.start();
  return (await context.startRendering()).getChannelData(0);
}

/**
 * Decodes one time range to mono PCM. Samples are placed by their own
 * timestamps, so gaps in the track stay silent instead of shifting later cues.
 */
async function decodeRange(
  track: InputAudioTrack,
  startSec: number,
  endSec: number,
  targetRate: number,
  signal?: AbortSignal,
): Promise<Float32Array> {
  const sourceRate = await track.getSampleRate();
  const mono = new Float32Array(
    Math.max(0, Math.round((endSec - startSec) * sourceRate)),
  );
  let plane = new Float32Array(0);
  for await (const sample of new AudioSampleSink(track).samples(
    startSec,
    endSec,
  )) {
    try {
      if (signal?.aborted) throw new Error("audioCancelled");
      const offset = Math.round((sample.timestamp - startSec) * sourceRate);
      if (plane.length < sample.numberOfFrames) {
        plane = new Float32Array(sample.numberOfFrames);
      }
      for (let ch = 0; ch < sample.numberOfChannels; ch += 1) {
        sample.copyTo(plane, { planeIndex: ch, format: "f32-planar" });
        const from = Math.max(0, -offset);
        const to = Math.min(sample.numberOfFrames, mono.length - offset);
        for (let i = from; i < to; i += 1) {
          mono[offset + i] =
            (mono[offset + i] ?? 0) + (plane[i] ?? 0) / sample.numberOfChannels;
        }
      }
    } finally {
      sample.close();
    }
  }
  return resampleWindow(mono, sourceRate, targetRate);
}

/**
 * Decodes one complete HLS/DASH media segment (with its init segment, if any)
 * from its first audio sample. The caller places it on the playlist timeline.
 */
export async function decodeMediaSegment(
  bytes: Uint8Array<ArrayBuffer>,
  durationMs: number,
  targetRate = DEFAULT_TARGET_SAMPLE_RATE,
  signal?: AbortSignal,
): Promise<Float32Array> {
  const input = new Input({
    formats: FORMATS,
    source: new BufferSource(bytes),
  });
  try {
    const track = await openAudioTrack(input);
    const start = await track.getFirstTimestamp();
    return await decodeRange(
      track,
      start,
      start + durationMs / 1000,
      targetRate,
      signal,
    );
  } finally {
    input.dispose();
  }
}

async function fingerprintMedia(
  reader: AuthorizedByteReader,
  identity: readonly (string | number)[],
): Promise<string> {
  const starts = [0, 0.2, 0.4, 0.6, 0.8, 1].map((fraction) =>
    Math.floor(Math.max(0, reader.size - FINGERPRINT_SAMPLE_BYTES) * fraction),
  );
  const samples = await Promise.all(
    starts.map((start) =>
      reader.read(
        start,
        Math.min(reader.size, start + FINGERPRINT_SAMPLE_BYTES),
      ),
    ),
  );
  const label = new TextEncoder().encode(
    [...identity, reader.size, reader.validator].join("|"),
  );
  const digest = await crypto.subtle.digest(
    "SHA-256",
    await new Blob([
      label,
      ...(samples as Uint8Array<ArrayBuffer>[]),
    ]).arrayBuffer(),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Opens a recorded media file as bounded windows: the container index is parsed
 * first, then only the byte ranges needed for each requested window are read.
 */
export async function createDemuxedWindowedSource(
  reader: AuthorizedByteReader,
  meta: Omit<
    WindowedAudioSourceMeta,
    "durationMs" | "sampleRate" | "byteLength" | "decodingStrategy"
  >,
  options: {
    readonly signal?: AbortSignal;
    /** Media time the user is watching. */
    readonly playheadMs?: number;
  } = {},
): Promise<{ source: WindowedAudioSource; fingerprint: string }> {
  const input = new Input({
    formats: FORMATS,
    source: new CustomSource({
      getSize: () => reader.size,
      read: (start, end) => reader.read(start, end),
      maxCacheSize: DEMUX_CACHE_BYTES,
      prefetchProfile: "network",
      // A failed speculative read surfaces when that range is really needed.
      handleUnhandledError: () => undefined,
    }),
  });
  try {
    const track = await openAudioTrack(input);
    const durationSec =
      (await input.getDurationFromMetadata([track])) ??
      (await input.computeDuration([track]));
    const durationMs = Math.round(durationSec * 1000);
    if (!Number.isFinite(durationMs) || durationMs <= 0) {
      throw new Error("audioEmpty");
    }
    if (durationMs > MAX_WINDOWED_DURATION_MS) throw new Error("audioTooLong");

    const fingerprint = await fingerprintMedia(reader, [
      meta.pageOrigin ?? "",
      meta.timelineOffsetMs,
      (await track.getCodecParameterString()) ?? "",
      await track.getSampleRate(),
      durationMs,
    ]);

    const sampleRate = DEFAULT_TARGET_SAMPLE_RATE;
    const silence = DEFAULT_CHUNKING_OPTIONS.silenceThresholdRms;
    const windows = buildWindowDescriptors(
      durationMs,
      undefined,
      undefined,
      layoutStartMs(options.playheadMs, durationMs),
    );
    const decode = async (index: number): Promise<DecodedAudioWindow> => {
      const window = windows[index];
      if (!window) throw new RangeError(`Window index out of bounds: ${index}`);
      const samples = await decodeRange(
        track,
        window.sourceStartMs / 1000,
        window.sourceEndMs / 1000,
        sampleRate,
        options.signal,
      );
      const rms = computeRms(samples);
      return {
        ...window,
        samples,
        sampleRate,
        rms,
        isSilence: rms < silence,
        ownsSamples: true,
      };
    };
    const probed = keepProbedWindows(decode);
    const source: WindowedAudioSource = {
      meta: {
        ...meta,
        durationMs,
        sampleRate,
        byteLength: reader.size,
        decodingStrategy: "demuxed-windowed",
      },
      windows,
      decodeWindow: probed.decode,
      readProbeSamples(maxSeconds = 30, startMs = 0) {
        return readSpokenProbeSamples(
          windows,
          decode,
          probed.keep,
          sampleRate,
          Math.max(1, maxSeconds),
          silence,
          startMs,
        );
      },
      releaseWindow(window) {
        window.samples.fill(0);
      },
      releaseAll() {
        probed.clear();
        input.dispose();
        reader.release();
      },
    };
    return { source, fingerprint };
  } catch (error) {
    input.dispose();
    throw error;
  }
}
