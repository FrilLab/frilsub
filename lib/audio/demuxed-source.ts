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
import { selectAudioRenditions } from "./audio-rendition";
import type { AuthorizedByteReader } from "./range-reader";
import {
  type AudioSourceValidationSummary,
  isAudioDurationCompatible,
} from "./validation";
import {
  createWindowPlanner,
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

async function openAudioTrack(
  input: Input,
  sourceLanguage = "",
): Promise<{
  readonly track: InputAudioTrack;
  readonly audioTrackCount: number;
  readonly codec: string | null;
}> {
  if (!(await input.canRead())) throw new Error("audioUnsupportedCodec");
  const allTracks = await input.getAudioTracks();
  if (allTracks.length === 0) throw new Error("audioEmpty");

  const decodable: Array<{
    readonly track: InputAudioTrack;
    readonly codec: string | null;
    readonly language: string;
    readonly isDefault: boolean;
    readonly isSupplementary: boolean;
    readonly observedAt: number;
  }> = [];
  for (const candidate of allTracks) {
    const codec = await candidate.getCodec();
    const decodedHere = (PCM_AUDIO_CODECS as readonly unknown[]).includes(
      codec,
    );
    if (!decodedHere && !webCodecsDecodesAudio()) continue;
    if (!(await candidate.canDecode())) continue;
    decodable.push({
      track: candidate,
      codec,
      language: candidate.languageCode ?? "",
      isDefault: Boolean(
        candidate.disposition?.default || candidate.disposition?.primary,
      ),
      isSupplementary: Boolean(
        candidate.disposition?.commentary ||
          candidate.disposition?.visuallyImpaired,
      ),
      observedAt: -1,
    });
  }
  if (decodable.length === 0) throw new Error("audioUnsupportedCodec");

  let chosen = decodable[0];
  if (decodable.length > 1) {
    try {
      const selected = selectAudioRenditions(decodable, sourceLanguage);
      chosen = selected[0] ?? chosen;
    } catch {
      // Multiple equally unmarked audio languages in one file: prefer the
      // container's primary track if decodable, otherwise require user choice.
      const primary = await input.getPrimaryAudioTrack();
      const primaryEntry = primary
        ? decodable.find((item) => item.track === primary)
        : undefined;
      if (primaryEntry) {
        chosen = primaryEntry;
      } else {
        throw new Error("audioTrackChoiceNeeded");
      }
    }
  }
  if (!chosen) throw new Error("audioUnsupportedCodec");
  return {
    track: chosen.track,
    audioTrackCount: allTracks.length,
    codec: chosen.codec,
  };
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
  isCancelled: () => boolean,
): Promise<Float32Array> {
  // HE-AAC is decoded at twice the rate its container states, so only the
  // samples themselves tell.
  let sourceRate = targetRate;
  let mono: Float32Array<ArrayBuffer> | null = null;
  const lengthAt = (rate: number) =>
    Math.max(0, Math.round((endSec - startSec) * rate));
  let plane = new Float32Array(0);
  for await (const sample of new AudioSampleSink(track).samples(
    startSec,
    endSec,
  )) {
    try {
      if (isCancelled()) throw new Error("audioCancelled");
      if (!mono) {
        sourceRate = sample.sampleRate;
        mono = new Float32Array(lengthAt(sourceRate));
      }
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
  return mono
    ? resampleWindow(mono, sourceRate, targetRate)
    : new Float32Array(lengthAt(targetRate));
}

/** Broadcasts come in pieces of a few seconds. */
const MAX_SEGMENT_SEC = 60;

/**
 * Decodes one complete HLS/DASH media segment (with its init segment, if any)
 * from its first audio sample. The caller places it on the playlist timeline.
 */
export async function decodeMediaSegment(
  bytes: Uint8Array<ArrayBuffer>,
  durationMs: number,
  targetRate = DEFAULT_TARGET_SAMPLE_RATE,
  signal?: AbortSignal,
  sourceLanguage = "",
): Promise<Float32Array> {
  const input = new Input({
    formats: FORMATS,
    source: new BufferSource(bytes),
  });
  try {
    const { track } = await openAudioTrack(input, sourceLanguage);
    const start = await track.getFirstTimestamp();
    return await decodeRange(
      track,
      start,
      start + durationMs / 1000,
      targetRate,
      () => signal?.aborted === true,
    );
  } finally {
    input.dispose();
  }
}

/**
 * All sound of one segment, with the time its container states. Players put a
 * broadcast together by these times, not by the lengths in its playlist.
 */
export async function decodeTimedSegment(
  bytes: Uint8Array<ArrayBuffer>,
  targetRate = DEFAULT_TARGET_SAMPLE_RATE,
  signal?: AbortSignal,
  sourceLanguage = "",
): Promise<{ samples: Float32Array; startMs: number }> {
  const input = new Input({
    formats: FORMATS,
    source: new BufferSource(bytes),
  });
  try {
    const { track } = await openAudioTrack(input, sourceLanguage);
    const start = await track.getFirstTimestamp();
    const end = await track.computeDuration();
    if (!(end > start) || end - start > MAX_SEGMENT_SEC) {
      throw new Error("audioUnsupportedStream");
    }
    const samples = await decodeRange(
      track,
      start,
      end,
      targetRate,
      () => signal?.aborted === true,
    );
    return { samples, startMs: start * 1000 };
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

/** A later start than this is no encoder delay or short lead-in of the picture. */
const LATE_START_MS = 1_500;

/**
 * A clip cut from a longer recording may keep its old timestamps. Players show
 * it from zero, and its stated length may or may not count what was cut off.
 * The player's own length decides; without one, only what cannot be otherwise.
 */
export async function timelineOf(
  computeEndSec: () => Promise<number>,
  statedMs: number,
  firstMs: number,
  playerMs: number | null | undefined,
): Promise<{ durationMs: number; shiftMs: number }> {
  const asStated = { durationMs: statedMs, shiftMs: 0 };
  if (firstMs <= LATE_START_MS) return asStated;
  const endMs = Math.round((await computeEndSec()) * 1000);
  if (!Number.isFinite(endMs) || endMs <= firstMs) return asStated;
  const cut = { durationMs: endMs - firstMs, shiftMs: firstMs };
  if (playerMs && Number.isFinite(playerMs)) {
    return Math.abs(cut.durationMs - playerMs) < Math.abs(endMs - playerMs)
      ? cut
      : { durationMs: Math.max(statedMs, endMs), shiftMs: 0 };
  }
  // The stated length ends before the sound itself does.
  return statedMs < endMs - LATE_START_MS ? cut : asStated;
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
    readonly sourceLanguage?: string;
    readonly expectedPlayerDurationMs?: number | null;
  } = {},
): Promise<{
  source: WindowedAudioSource;
  fingerprint: string;
  validation: AudioSourceValidationSummary;
}> {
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
    const { track, audioTrackCount, codec } = await openAudioTrack(
      input,
      options.sourceLanguage ?? "",
    );
    const durationSec =
      (await input.getDurationFromMetadata([track])) ??
      (await input.computeDuration([track]));
    const firstTsSec = await track.getFirstTimestamp().catch(() => 0);
    const { durationMs, shiftMs } = await timelineOf(
      () => input.computeDuration([track]),
      Math.round(durationSec * 1000),
      Number.isFinite(firstTsSec) ? Math.round(firstTsSec * 1000) : 0,
      options.expectedPlayerDurationMs,
    );
    if (!Number.isFinite(durationMs) || durationMs <= 0) {
      throw new Error("audioEmpty");
    }
    if (durationMs > MAX_WINDOWED_DURATION_MS) throw new Error("audioTooLong");

    const firstTimestampMs = Math.max(
      0,
      Math.round((Number.isFinite(firstTsSec) ? firstTsSec : 0) * 1000) -
        shiftMs,
    );

    if (
      options.expectedPlayerDurationMs !== undefined &&
      options.expectedPlayerDurationMs !== null &&
      Number.isFinite(options.expectedPlayerDurationMs) &&
      options.expectedPlayerDurationMs > 0
    ) {
      const durationCheck = isAudioDurationCompatible({
        mediaDurationMs: durationMs,
        playerDurationMs: options.expectedPlayerDurationMs,
        timelineOffsetMs: meta.timelineOffsetMs,
        firstTimestampMs,
        format: meta.format,
      });
      if (!durationCheck.compatible) {
        throw new Error("audioDurationMismatch");
      }
    }

    const fingerprint = await fingerprintMedia(reader, [
      meta.pageOrigin ?? "",
      meta.timelineOffsetMs,
      (await track.getCodecParameterString()) ?? "",
      await track.getSampleRate(),
      durationMs,
    ]);

    const validation: AudioSourceValidationSummary = {
      valid: true,
      highestStage: "timeline_compatible",
      reason: "ok",
      durationMs,
      timelineOffsetMs: meta.timelineOffsetMs,
      firstTimestampMs,
      audioTrackCount,
      codec,
      ...(track.languageCode ? { selectedLanguage: track.languageCode } : {}),
    };

    const sampleRate = DEFAULT_TARGET_SAMPLE_RATE;
    const silence = DEFAULT_CHUNKING_OPTIONS.silenceThresholdRms;
    const { windows, planWindow } = createWindowPlanner(durationMs);
    const read = (startMs: number, endMs: number, signal?: AbortSignal) =>
      decodeRange(
        track,
        (startMs + shiftMs) / 1000,
        (endMs + shiftMs) / 1000,
        sampleRate,
        () => options.signal?.aborted === true || signal?.aborted === true,
      );
    const source: WindowedAudioSource = {
      meta: {
        ...meta,
        durationMs,
        sampleRate,
        byteLength: reader.size,
        decodingStrategy: "demuxed-windowed",
      },
      windows,
      planWindow,
      async decodeWindow(index, signal) {
        const window = windows[index];
        if (!window) {
          throw new RangeError(`Window index out of bounds: ${index}`);
        }
        const samples = await read(
          window.sourceStartMs,
          window.sourceEndMs,
          signal,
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
      },
      readProbeSamples(maxSeconds = 30, startMs = 0) {
        return readSpokenProbeSamples(
          read,
          durationMs,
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
        input.dispose();
        reader.release();
      },
    };
    return { source, fingerprint, validation };
  } catch (error) {
    input.dispose();
    throw error;
  }
}
