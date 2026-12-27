import { diagnose } from "../diagnostics";
import { computeRms, DEFAULT_TARGET_SAMPLE_RATE } from "../stt-poc/audio";
import { type BroadcastPiece, readBroadcast } from "./broadcast-reader";
import { canonicalMediaPath } from "./detector";
import type { VodLoadOptions } from "./segmented-vod";
import { findSound, type SoundMatch, TOO_QUIET_RMS } from "./sound-match";

const RATE = DEFAULT_TARGET_SAMPLE_RATE;
/** Sound of the tab that is looked for in the stream. */
const COMPARE_MS = 3_000;
/** A busy computer loses a moment now and then; the newest part may be whole. */
const SHORT_COMPARE_MS = 1_500;
/** How often to look again: until found, and to see that it still fits. */
const SEARCH_EVERY_MS = 1_000;
const CHECK_EVERY_MS = 8_000;
/** The page's clock is read this exactly at best. */
const CLOCK_TOLERANCE_MS = 400;
/** Beyond this, the player's time and the stream's have shifted. */
const SHIFT_MS = 150;
/** Audible stretches compared with a stream before it is given up. */
const MAX_SEARCHES = 20;
/** Another sound over the video may hide it once. */
const MAX_MISSES = 2;
/** Sound of the stream that is kept to compare with, in memory only. */
const KEPT_MS = 90_000;
/** Pieces that follow each other this closely share one clock. */
const JOIN_MS = 1_000;
/** Read at the same time until one of them is found to be the player's. */
const MAX_STREAMS = 4;
/** In all, so that a page cannot keep FrilSub reading for nothing. */
const MAX_TRIES = 12;
/** A page may ask for its playlist only after listening began. */
const LOOK_EVERY_MS = 2_000;

const toSamples = (ms: number) => Math.round((ms / 1000) * RATE);
const toMs = (samples: number) => (samples / RATE) * 1000;

/** What the stream gives, in the stream's own time. */
interface Stretch {
  startMs: number;
  samples: Float32Array;
  /** Media time minus stream time, once it is known. */
  shiftMs: number | null;
}

export interface BroadcastSink {
  pushAhead(samples: Float32Array, startMs: number): boolean;
  endAhead(): void;
}

/**
 * Reads the broadcast that a player shows before it is played. Which of the
 * page's streams that is, and how the two clocks relate, only the sound can
 * tell: what is heard in the tab is looked for in each stream. Without a match
 * nothing is used, and the tab is heard as before.
 */
export function followBroadcast(
  findStreams: () => Promise<readonly string[]>,
  sink: BroadcastSink,
  options: VodLoadOptions & {
    readonly signal: AbortSignal;
    /** A stream that is, or still may be, the player's is encrypted. */
    readonly onEncrypted?: () => void;
    readonly read?: typeof readBroadcast;
  },
) {
  const stop = new AbortController();
  const abort = () => stop.abort();
  options.signal.addEventListener("abort", abort, { once: true });
  if (options.signal.aborted) abort();

  interface Reader {
    readonly path: string;
    stretches: Stretch[];
    /** Comparisons in a row without a match. */
    searches: number;
    readonly controller: AbortController;
  }
  let readers: Reader[] = [];
  /** Streams that were tried, whatever changes in their addresses. */
  const tried = new Set<string>();
  let tries = 0;
  let chosen: Reader | null = null;
  let heard: { startMs: number; samples: Float32Array } | null = null;
  let checkedAtMs = 0;
  let misses = 0;

  const give = (stretch: Stretch, samples: Float32Array, streamMs: number) => {
    if (stretch.shiftMs === null) return;
    // The viewer pauses. Nothing more is read until the video plays on.
    if (!sink.pushAhead(samples, streamMs + stretch.shiftMs)) retire();
  };

  const trim = (stretches: Stretch[]) => {
    let keptMs = 0;
    for (let i = stretches.length - 1; i >= 0; i -= 1) {
      const stretch = stretches[i];
      if (!stretch) continue;
      const spareMs = KEPT_MS - keptMs;
      const lengthMs = toMs(stretch.samples.length);
      if (spareMs <= 0) {
        stretch.samples.fill(0);
        stretches.splice(i, 1);
      } else if (lengthMs > spareMs) {
        const cut = toSamples(lengthMs - spareMs);
        const rest = stretch.samples.slice(cut);
        stretch.samples.fill(0);
        stretch.samples = rest;
        stretch.startMs += toMs(cut);
      }
      keptMs += lengthMs;
    }
  };

  const take = (reader: Reader, piece: BroadcastPiece) => {
    diagnose("broadcast-read", () => ({
      index: readers.indexOf(reader),
      fromMs: Math.round(piece.startMs),
      audioMs: Math.round(toMs(piece.samples.length)),
    }));
    const last = reader.stretches.at(-1);
    const lastEndMs = last ? last.startMs + toMs(last.samples.length) : 0;
    const { samples, startMs } = piece;
    if (last && Math.abs(startMs - lastEndMs) <= JOIN_MS) {
      // Placed by its own time: a missing or doubled moment must not shift all.
      const at = Math.max(0, toSamples(startMs - last.startMs));
      const joined = new Float32Array(at + samples.length);
      joined.set(last.samples.subarray(0, Math.min(at, last.samples.length)));
      joined.set(samples, at);
      last.samples.fill(0);
      last.samples = joined;
      give(last, samples, startMs);
    } else {
      // Another clock, as at an advert. Players go on without a gap.
      const next: Stretch = {
        startMs,
        samples,
        shiftMs:
          last && last.shiftMs !== null
            ? last.shiftMs + lastEndMs - startMs
            : null,
      };
      reader.stretches.push(next);
      give(next, samples, startMs);
    }
    trim(reader.stretches);
  };

  const release = (reader: Reader) => {
    reader.controller.abort();
    for (const { samples } of reader.stretches) samples.fill(0);
    reader.stretches = [];
  };

  const lose = () => {
    if (!chosen) return;
    for (const stretch of chosen.stretches) stretch.shiftMs = null;
    sink.endAhead();
  };

  const drop = (reader: Reader) => {
    readers = readers.filter((other) => other !== reader);
    release(reader);
  };

  /** Stops reading the chosen stream; what is heard may lead to it again. */
  const retire = () => {
    if (!chosen) return;
    const reader = chosen;
    lose();
    chosen = null;
    tried.delete(reader.path);
    drop(reader);
  };

  const begin = (url: string, path: string) => {
    const reader: Reader = {
      path,
      stretches: [],
      searches: 0,
      controller: new AbortController(),
    };
    readers.push(reader);
    void (options.read ?? readBroadcast)(url, {
      ...options,
      signal: reader.controller.signal,
      onPiece: (piece) => take(reader, piece),
    })
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : "";
        diagnose("broadcast-unreadable", () => ({ reason }));
        if (
          reason === "audioUnsupportedDrm" &&
          !stop.signal.aborted &&
          (!chosen || chosen === reader)
        ) {
          options.onEncrypted?.();
        }
      })
      .then(() => {
        // The tab is heard again after what was read. The page may go on with
        // another address of the same stream.
        if (reader === chosen) retire();
        else drop(reader);
      });
  };

  let looking = false;
  let lookedAt = Number.NEGATIVE_INFINITY;
  const look = async () => {
    const now = performance.now();
    if (looking || chosen || tries >= MAX_TRIES) return;
    if (now - lookedAt < LOOK_EVERY_MS) return;
    lookedAt = now;
    looking = true;
    try {
      const urls = await findStreams();
      for (const url of [...urls].reverse()) {
        const path = canonicalMediaPath(url) ?? url;
        if (stop.signal.aborted || chosen) return;
        if (readers.length >= MAX_STREAMS || tries >= MAX_TRIES) return;
        if (tried.has(path)) continue;
        tried.add(path);
        tries += 1;
        begin(url, path);
      }
    } catch {
      // Asked again soon.
    } finally {
      looking = false;
    }
  };

  /** Where the sound begins in the stream, also if only its end is found. */
  const locate = (
    sound: Float32Array,
    stream: Float32Array,
    near?: { readonly at: number; readonly within: number },
  ): SoundMatch | null => {
    const whole = findSound(sound, stream, RATE, near);
    if (whole) return whole;
    const skipped = sound.length - toSamples(SHORT_COMPARE_MS);
    const end = findSound(
      sound.subarray(skipped),
      stream,
      RATE,
      near && { ...near, at: near.at + skipped },
    );
    return end && end.at >= skipped ? { ...end, at: end.at - skipped } : null;
  };

  const search = (sound: Float32Array, soundMs: number): void => {
    if (computeRms(sound) < TOO_QUIET_RMS) return;
    for (const reader of chosen ? [chosen] : readers) {
      for (const stretch of [...reader.stretches].reverse()) {
        const match = locate(sound, stretch.samples);
        if (!match) continue;
        diagnose("broadcast-found", () => ({
          index: readers.indexOf(reader),
          score: match.score,
          aheadMs: toMs(stretch.samples.length - match.at) - COMPARE_MS,
        }));
        if (!chosen) {
          chosen = reader;
          for (const other of readers) if (other !== reader) drop(other);
        }
        stretch.shiftMs = soundMs - (stretch.startMs + toMs(match.at));
        misses = 0;
        tries = 0;
        reader.searches = 0;
        // Everything after it continues without a gap.
        const from = reader.stretches.indexOf(stretch);
        for (const [i, each] of reader.stretches.entries()) {
          const before = reader.stretches[i - 1];
          if (i > from && before && before.shiftMs !== null) {
            each.shiftMs =
              before.shiftMs +
              before.startMs +
              toMs(before.samples.length) -
              each.startMs;
          }
          if (i < from) continue;
          const skip = i === from ? match.at : 0;
          give(each, each.samples.subarray(skip), each.startMs + toMs(skip));
        }
        return;
      }
      if (reader.stretches.length > 0) reader.searches += 1;
      if (reader.searches < MAX_SEARCHES) continue;
      // Another player's stream, or the viewer watches an older part.
      if (reader === chosen) retire();
      else drop(reader);
    }
  };

  /** Whether the stream still is what the tab gives, at the time expected. */
  const check = (
    stretch: Stretch,
    sound: Float32Array,
    soundMs: number,
  ): void => {
    if (computeRms(sound) < TOO_QUIET_RMS) return;
    const at = toSamples(soundMs - (stretch.shiftMs ?? 0) - stretch.startMs);
    const match = locate(sound, stretch.samples, {
      at,
      within: toSamples(CLOCK_TOLERANCE_MS),
    });
    if (match) {
      misses = 0;
      const shiftMs = soundMs - (stretch.startMs + toMs(match.at));
      if (Math.abs(shiftMs - (stretch.shiftMs ?? shiftMs)) > SHIFT_MS) {
        stretch.shiftMs = shiftMs;
      }
      return;
    }
    misses += 1;
    diagnose("broadcast-missed", () => ({ misses }));
    if (misses >= MAX_MISSES) lose();
  };

  return {
    /** Sound of the tab at normal speed, in playing order. */
    hear(samples: Float32Array, startMs: number): void {
      if (stop.signal.aborted) return;
      void look();
      const endMs = heard ? heard.startMs + toMs(heard.samples.length) : 0;
      if (!heard || Math.abs(startMs - endMs) > CLOCK_TOLERANCE_MS) {
        heard?.samples.fill(0);
        heard = { startMs, samples: samples.slice() };
        checkedAtMs = startMs;
        return;
      }
      const kept = heard.samples.subarray(
        Math.max(
          0,
          heard.samples.length + samples.length - toSamples(COMPARE_MS),
        ),
      );
      const joined = new Float32Array(kept.length + samples.length);
      joined.set(kept);
      joined.set(samples, kept.length);
      const nowMs = startMs + toMs(samples.length);
      // Counted back from the newest block, so that no error adds up.
      heard = { startMs: nowMs - toMs(joined.length), samples: joined };
      if (joined.length < toSamples(COMPARE_MS) - 1) return;

      const current = chosen?.stretches.find(
        (stretch) =>
          stretch.shiftMs !== null &&
          heard !== null &&
          heard.startMs >= stretch.startMs + stretch.shiftMs &&
          nowMs <=
            stretch.startMs + stretch.shiftMs + toMs(stretch.samples.length),
      );
      const isFollowing = chosen?.stretches.some(
        ({ shiftMs }) => shiftMs !== null,
      );
      const everyMs = isFollowing ? CHECK_EVERY_MS : SEARCH_EVERY_MS;
      if (Math.abs(nowMs - checkedAtMs) < everyMs) return;
      checkedAtMs = nowMs;
      if (current) check(current, joined, heard.startMs);
      else if (!isFollowing) search(joined, heard.startMs);
    },
    /** The player's clock started again. */
    forget() {
      lose();
      heard = null;
    },
    stop() {
      stop.abort();
      options.signal.removeEventListener("abort", abort);
      for (const reader of readers) drop(reader);
      heard?.samples.fill(0);
      heard = null;
    },
  };
}
