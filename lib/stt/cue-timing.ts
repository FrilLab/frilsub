import type { LocalSttSegmentOutput } from "../../types/stt";

const FRAME_MS = 20;
/** A shorter dip in the sound is part of a word. */
const MIN_PAUSE_MS = 120;
/** A click in a pause does not end it. */
const MAX_BLIP_MS = 40;
/** Below this difference between loud and quiet, pauses cannot be told. */
const MIN_CONTRAST_DB = 10;
/** Quieter than this under the speech counts as silence without any noise. */
const MAX_CONTRAST_DB = 40;
/** How far up from the noise towards the speech the line is drawn. */
const LINE = 0.35;

/** A subtitle appears just before its first word and stays a moment longer. */
const LEAD_MS = 100;
const HOLD_MS = 400;

/** The model is seldom further off than this about where a sentence ends. */
const MAX_MOVE_MS = 3_000;
const MOVE_SCALE_MS = 900;
/** It dates nearly every first sentence from 0, which says little. */
const FIRST_MOVE_SCALE_MS = 2_500;
/** What it costs to leave a boundary where the model put it. */
const KEEP_COST = 2.5;
/** What it costs to leave two sentences of one segment together. */
const JOIN_COST = 1.5;
/** People seldom stop for longer than this within a sentence. */
const INNER_PAUSE_MS = 600;
/** After a comma, only a pause this long begins a new subtitle. */
const CLAUSE_PAUSE_MS = 600;
/** A part shown for less than this could not be read. */
const MIN_PART_MS = 1_000;
/** In letters. Anything shorter stays with its neighbour. */
const MIN_PART_WEIGHT = 8;

interface Pause {
  readonly startMs: number;
  readonly endMs: number;
  /** Sound heard before it, in milliseconds. */
  readonly soundMs: number;
}

/** Where in a window something is said, and where not. */
export interface SpeechMap {
  readonly pauses: readonly Pause[];
  /** Sound heard up to a position. */
  soundUntil(ms: number): number;
}

function percentile(sorted: readonly number[], share: number): number {
  return sorted[Math.floor((sorted.length - 1) * share)] ?? 0;
}

/**
 * Finds the pauses of a window. Null when loud and quiet hardly differ, as with
 * music under the whole of it: then the model's own times are the better guess.
 */
export function mapSpeech(
  samples: Float32Array,
  sampleRate: number,
): SpeechMap | null {
  const size = Math.max(1, Math.round((sampleRate * FRAME_MS) / 1000));
  const count = Math.floor(samples.length / size);
  if (count < 5) return null;
  const levels: number[] = [];
  for (let frame = 0; frame < count; frame += 1) {
    let sum = 0;
    for (let i = frame * size; i < (frame + 1) * size; i += 1) {
      const value = samples[i] ?? 0;
      sum += value * value;
    }
    levels.push(10 * Math.log10(sum / size + 1e-10));
  }
  const sorted = [...levels].sort((a, b) => a - b);
  const loud = percentile(sorted, 0.9);
  const quiet = Math.max(percentile(sorted, 0.05), loud - MAX_CONTRAST_DB);
  if (loud - quiet < MIN_CONTRAST_DB) return null;
  const line = quiet + (loud - quiet) * LINE;
  const sounds = levels.map((level) => level >= line);

  const runs: { sound: boolean; from: number; to: number }[] = [];
  const add = (sound: boolean, from: number, to: number) => {
    const last = runs.at(-1);
    if (last?.sound === sound) last.to = to;
    else runs.push({ sound, from, to });
  };
  for (let from = 0; from < count; ) {
    let to = from + 1;
    while (to < count && sounds[to] === sounds[from]) to += 1;
    const isBlip = (to - from) * FRAME_MS <= MAX_BLIP_MS;
    add(Boolean(sounds[from]) && !isBlip, from, to);
    from = to;
  }

  const pauses: Pause[] = [];
  const soundAt = new Float64Array(count + 1);
  let heard = 0;
  for (const { sound, from, to } of runs) {
    const isEdge = from === 0 || to === count;
    const isPause =
      !sound && (isEdge || (to - from) * FRAME_MS >= MIN_PAUSE_MS);
    if (isPause) {
      pauses.push({
        startMs: from * FRAME_MS,
        endMs: to * FRAME_MS,
        soundMs: heard,
      });
    }
    for (let frame = from; frame < to; frame += 1) {
      soundAt[frame] = heard;
      if (!isPause) heard += FRAME_MS;
    }
  }
  soundAt[count] = heard;
  // Speech may also begin or end right at the edge of the window.
  if (pauses[0]?.startMs !== 0) {
    pauses.unshift({ startMs: 0, endMs: 0, soundMs: 0 });
  }
  const endMs = count * FRAME_MS;
  if (pauses.at(-1)?.endMs !== endMs) {
    pauses.push({ startMs: endMs, endMs, soundMs: heard });
  }
  return {
    pauses,
    soundUntil: (ms) =>
      soundAt[Math.max(0, Math.min(count, Math.round(ms / FRAME_MS)))] ?? 0,
  };
}

interface TextPart {
  readonly text: string;
  /** Ends with a comma, so that the sentence goes on. */
  readonly goesOn: boolean;
}

/**
 * Sentences and clauses of a text, each long enough to be worth a subtitle of
 * its own. Joined, they are the text again.
 */
export function splitText(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let from = 0;
  const add = (to: number, goesOn: boolean) => {
    const part = text.slice(from, to);
    from = to;
    if (!part) return;
    const last = parts.at(-1);
    if (
      last &&
      (weigh(last.text) < MIN_PART_WEIGHT || weigh(part) < MIN_PART_WEIGHT)
    ) {
      parts[parts.length - 1] = { text: last.text + part, goesOn };
    } else parts.push({ text: part, goesOn });
  };
  for (const match of text.matchAll(
    /[.!?]+["'”’)]*\s+|[。！？]+[」』”’）]*\s*|[,;:]\s+|[、，]\s*/gu,
  )) {
    add(match.index + match[0].length, /^[,;:、，]/u.test(match[0]));
  }
  add(text.length, false);
  return parts;
}

/** About how long a text takes to say, in letters. A syllable sign is longer. */
function weigh(text: string): number {
  let weight = 0;
  for (const sign of text) {
    if (
      /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(
        sign,
      )
    ) {
      weight += 2.5;
    } else if (/\p{N}/u.test(sign)) weight += 3;
    else if (/\p{L}/u.test(sign)) weight += 1;
  }
  return weight;
}

interface Boundary {
  /** Where the model put it, unless it lies inside one of its segments. */
  readonly atMs: number | null;
  /** The segment around it, for a boundary between two of its sentences. */
  readonly within?: readonly [number, number];
  /** Follows a comma. */
  readonly inSentence?: boolean;
}

/**
 * Whisper dates sentences roughly: a start may lie seconds before the first
 * word, and two sentences may share one long segment. This moves the boundaries
 * into the pauses that are really there. Which pause belongs to which boundary
 * follows from the model's times and from how long each text takes to say.
 */
export function alignSegments(
  segments: readonly LocalSttSegmentOutput[],
  speech: SpeechMap | null,
): readonly LocalSttSegmentOutput[] {
  if (!speech || segments.length === 0) return segments;
  const units: { text: string; weight: number; segment: number }[] = [];
  const bounds: Boundary[] = [];
  let previousEndMs = 0;
  for (const [index, segment] of segments.entries()) {
    const { startOffsetMs: startMs, endOffsetMs: endMs } = segment;
    if (startMs === null || endMs === null || startMs < previousEndMs - 50) {
      return segments;
    }
    previousEndMs = endMs;
    let inSentence = false;
    for (const [at, { text, goesOn }] of splitText(segment.text).entries()) {
      bounds.push(
        at === 0
          ? { atMs: startMs }
          : { atMs: null, within: [startMs, endMs], inSentence },
      );
      inSentence = goesOn;
      units.push({ text, weight: Math.max(1, weigh(text)), segment: index });
    }
  }
  if (units.length === 0) return segments;
  bounds.push({ atMs: previousEndMs });

  const { pauses, soundUntil } = speech;
  const totalMs = pauses.at(-1)?.soundMs ?? 0;
  const totalWeight = units.reduce((sum, { weight }) => sum + weight, 0);
  if (totalMs <= 0) return segments;
  const msPerWeight = totalMs / totalWeight;

  type Place = Pause & { readonly cost: number };
  const places: Place[][] = bounds.map(
    ({ atMs, within, inSentence }, index) => {
      const found: Place[] = [];
      for (const pause of pauses) {
        const isOuter = index === 0 || index === units.length;
        const shortness = isOuter
          ? 0
          : 0.6 * Math.max(0, 1 - (pause.endMs - pause.startMs) / 300);
        if (atMs !== null) {
          const offMs = Math.max(0, pause.startMs - atMs, atMs - pause.endMs);
          // The silence before the first word may be longer than any other.
          const saysLittle = index === 0 && atMs < 100;
          if (offMs > MAX_MOVE_MS && !saysLittle) continue;
          const scaleMs = saysLittle ? FIRST_MOVE_SCALE_MS : MOVE_SCALE_MS;
          found.push({ ...pause, cost: shortness + (offMs / scaleMs) ** 2 });
        } else if (
          within &&
          pause.startMs > within[0] &&
          pause.endMs < within[1] + MAX_MOVE_MS &&
          (!inSentence || pause.endMs - pause.startMs >= CLAUSE_PAUSE_MS)
        ) {
          found.push({ ...pause, cost: shortness });
        }
      }
      if (atMs !== null) {
        found.push({
          startMs: atMs,
          endMs: atMs,
          soundMs: soundUntil(atMs),
          cost: KEEP_COST,
        });
      }
      return found;
    },
  );

  const innerPauses = (from: Pause, to: Pause): number =>
    pauses.reduce(
      (sum, { startMs, endMs }) =>
        startMs > from.endMs && endMs < to.startMs
          ? sum + Math.max(0, endMs - startMs - INNER_PAUSE_MS) / 1_000
          : sum,
      0,
    );

  /** The best way to place all boundaries up to this one. */
  interface Path {
    readonly place: Place;
    readonly index: number;
    readonly cost: number;
    readonly from: Path | null;
  }
  const paths: Path[][] = [];
  for (const [index, options] of places.entries()) {
    paths.push(
      options.flatMap((place): Path[] => {
        if (index === 0) {
          // Sound before the first word belongs to nobody.
          const skipped = (place.soundMs / 1_500) ** 2;
          return [{ place, index, cost: place.cost + skipped, from: null }];
        }
        let best: Path | null = null;
        let weight = 0;
        let joins = 0;
        for (let before = index - 1; before >= 0; before -= 1) {
          weight += units[before]?.weight ?? 0;
          const expectedMs = weight * msPerWeight;
          for (const path of paths[before] ?? []) {
            const soundMs = place.soundMs - path.place.soundMs;
            const lengthMs = place.startMs - path.place.endMs;
            if (soundMs <= 0 || lengthMs <= 0) continue;
            const isPart =
              bounds[index]?.atMs === null || bounds[before]?.atMs === null;
            if (isPart && lengthMs < MIN_PART_MS) continue;
            const off = (soundMs - expectedMs) / (250 + 0.2 * expectedMs);
            const cost =
              path.cost +
              place.cost +
              off * off +
              joins * JOIN_COST +
              innerPauses(path.place, place);
            if (!best || cost < best.cost) {
              best = { place, index, cost, from: path };
            }
          }
          // Only sentences of one segment may stay together.
          if (bounds[before]?.atMs !== null) break;
          if (!bounds[before]?.inSentence) joins += 1;
        }
        return best ? [best] : [];
      }),
    );
  }
  let last: Path | null = null;
  for (const path of paths.at(-1) ?? []) {
    const cost = path.cost + ((totalMs - path.place.soundMs) / 1_500) ** 2;
    if (!last || cost < last.cost) last = { ...path, cost };
  }
  if (!last) return segments;

  const aligned: LocalSttSegmentOutput[] = [];
  let nextStartMs = Number.POSITIVE_INFINITY;
  for (let path: Path = last; path.from; path = path.from) {
    const { place: start, index: first } = path.from;
    const startMs = Math.max(start.startMs, start.endMs - LEAD_MS);
    aligned.unshift({
      text: units
        .slice(first, path.index)
        .map(({ text }) => text)
        .join("")
        .trim(),
      startOffsetMs: startMs,
      endOffsetMs: Math.max(
        startMs,
        Math.min(nextStartMs, path.place.endMs, path.place.startMs + HOLD_MS),
      ),
    });
    nextStartMs = startMs;
  }
  return aligned;
}
