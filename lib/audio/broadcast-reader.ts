import { DEFAULT_TARGET_SAMPLE_RATE } from "../stt-poc/audio";
import { decodeTimedSegment } from "./demuxed-source";
import { hasMp4ProtectionBoxes, isKnownNonMediaText } from "./media-payload";
import {
  fetchBoundedBytes,
  MAX_MANIFEST_BYTES,
  parseHlsManifest,
  type VodInitSegment,
  type VodLoadOptions,
  type VodSegmentPlan,
} from "./segmented-vod";

/** One second of sound fits many times over, also with a picture beside it. */
const MAX_SEGMENT_BYTES = 32 * 1024 * 1024;
const MAX_INIT_BYTES = 4 * 1024 * 1024;
/** What the player may still have before it when reading begins. */
const FIRST_READ_MS = 30_000;
/** Playlists change about once per segment. */
const MIN_POLL_MS = 500;
const MAX_POLL_MS = 3_000;
/** In a row, before the broadcast counts as gone. */
const MAX_FAILURES = 4;

/** One piece of a broadcast, at the time its container states. */
export interface BroadcastPiece {
  readonly samples: Float32Array;
  readonly startMs: number;
}

/**
 * Reads a broadcast's segments as they are published, which is some seconds
 * before its player shows them. Encrypted ones are refused. Resolves when the
 * broadcast ends, and rejects when it cannot be read (any more).
 */
export async function readBroadcast(
  playlistUrl: string,
  options: VodLoadOptions & {
    readonly signal: AbortSignal;
    readonly onPiece: (piece: BroadcastPiece) => void;
    readonly decodeSegment?: typeof decodeTimedSegment;
    readonly wait?: (ms: number) => Promise<void>;
  },
): Promise<void> {
  const { signal } = options;
  const wait =
    options.wait ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(done, ms);
        signal.addEventListener("abort", done, { once: true });
      }));
  let mediaUrl = playlistUrl;

  const readPlaylist = async (): Promise<VodSegmentPlan> => {
    for (let hop = 0; hop < 2; hop += 1) {
      const { bytes, finalUrl } = await fetchBoundedBytes(mediaUrl, {
        ...options,
        maxBytes: MAX_MANIFEST_BYTES,
      });
      const parsed = parseHlsManifest(
        new TextDecoder().decode(bytes),
        finalUrl,
        options.selection,
        true,
      );
      if (!parsed.ok) throw new Error(parsed.errorKey);
      if (parsed.kind === "media") return parsed.plan;
      if (parsed.kind !== "master") break;
      mediaUrl = parsed.variantUrl;
    }
    throw new Error("audioUnsupportedStream");
  };

  let init: { readonly key: string; readonly bytes: Uint8Array } | null = null;
  const readInit = async (from: VodInitSegment): Promise<Uint8Array> => {
    const key = `${from.url}#${from.byteRange?.start ?? 0}`;
    if (init?.key === key) return init.bytes;
    const { bytes } = await fetchBoundedBytes(from.url, {
      ...options,
      maxBytes: MAX_INIT_BYTES,
      ...(from.byteRange ? { byteRange: from.byteRange } : {}),
    });
    if (hasMp4ProtectionBoxes(bytes)) throw new Error("audioUnsupportedDrm");
    init = { key, bytes };
    return bytes;
  };

  const readSegment = async (
    plan: VodSegmentPlan,
    segment: VodSegmentPlan["segments"][number],
  ) => {
    const from =
      segment.init ??
      (plan.initSegmentUrl
        ? {
            url: plan.initSegmentUrl,
            ...(plan.initByteRange ? { byteRange: plan.initByteRange } : {}),
          }
        : null);
    const header = from ? await readInit(from) : new Uint8Array(0);
    const { bytes } = await fetchBoundedBytes(segment.url, {
      ...options,
      maxBytes: MAX_SEGMENT_BYTES,
      ...(segment.byteRange ? { byteRange: segment.byteRange } : {}),
    });
    if (isKnownNonMediaText(bytes)) throw new Error("mediaNotAudio");
    if (hasMp4ProtectionBoxes(bytes)) throw new Error("audioUnsupportedDrm");
    const media = new Uint8Array(header.byteLength + bytes.byteLength);
    media.set(header, 0);
    media.set(bytes, header.byteLength);
    bytes.fill(0);
    try {
      return await (options.decodeSegment ?? decodeTimedSegment)(
        media,
        DEFAULT_TARGET_SAMPLE_RATE,
        signal,
        options.selection?.language,
      );
    } finally {
      media.fill(0);
    }
  };

  /** Number of the next segment to read. */
  let next: number | null = null;
  let failures = 0;
  while (!signal.aborted) {
    let pollMs = MAX_POLL_MS;
    try {
      const plan = await readPlaylist();
      const { live, segments } = plan;
      const first = live?.firstNumber ?? 0;
      if (live) {
        pollMs = Math.min(
          MAX_POLL_MS,
          Math.max(MIN_POLL_MS, live.targetDurationMs / 4),
        );
      } else if (next === null) {
        // A recording, or a broadcast that is over: read in another way.
        return;
      }
      const start = segments.find(
        ({ endMs }) => endMs > plan.totalDurationMs - FIRST_READ_MS,
      );
      const last: number = first + segments.length;
      // A playlist that started again counts from the beginning.
      if (next === null || next > last + 1) next = first + (start?.index ?? 0);
      for (const segment of segments) {
        const number = first + segment.index;
        if (number < next || signal.aborted) continue;
        next = number + 1;
        if (segment.gap) continue;
        const piece = await readSegment(plan, segment);
        if (signal.aborted) {
          piece.samples.fill(0);
          return;
        }
        options.onPiece(piece);
        failures = 0;
      }
      if (!live) return;
    } catch (error) {
      if (signal.aborted) return;
      const reason = error instanceof Error ? error.message : "";
      failures += 1;
      // Encryption, a refusal or an unknown format does not change by itself.
      if (
        failures >= MAX_FAILURES ||
        /^(?:audio|media|permission|invalid)/.test(reason)
      ) {
        throw error;
      }
    }
    await wait(pollMs);
  }
}
