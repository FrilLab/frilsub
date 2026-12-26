/**
 * Subtitles of an HLS stream (RFC 8216) are a playlist of short WebVTT files.
 * Puts them together again as one file on the timeline of the video.
 */

const MAX_SEGMENTS = 3_000;
/** MPEG-2 clock: 90 kHz, starting again after 33 bits. */
const MPEG_HZ = 90_000;
const MPEG_WRAP = 2 ** 33;

export interface HlsSubtitleSegment {
  readonly url: string;
  readonly startMs: number;
  readonly durationMs: number;
  readonly discontinuity?: boolean;
}

export function isHlsPlaylist(text: string): boolean {
  return /^\uFEFF?\s*#EXTM3U/.test(text);
}

/** Throws for what cannot be read as a whole: live, encrypted or not WebVTT. */
export function parseHlsSubtitlePlaylist(
  text: string,
  playlistUrl: string,
): HlsSubtitleSegment[] {
  const segments: HlsSubtitleSegment[] = [];
  let startMs = 0;
  let durationMs = 0;
  let discontinuity = false;
  let ended = false;
  for (const raw of text.split(/\r\n?|\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#EXT-X-STREAM-INF")) throw new Error("requestFailed");
    if (line.startsWith("#EXT-X-KEY:") && !/METHOD=NONE/i.test(line)) {
      throw new Error("requestFailed");
    }
    // An initialization segment means MP4, which is not text.
    if (line.startsWith("#EXT-X-MAP:")) throw new Error("requestFailed");
    if (line === "#EXT-X-DISCONTINUITY") {
      discontinuity = true;
      continue;
    }
    if (line.startsWith("#EXTINF:")) {
      const seconds = Number.parseFloat(line.slice(8));
      durationMs = Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : 0;
      continue;
    }
    if (line.startsWith("#EXT-X-ENDLIST")) ended = true;
    if (/^#EXT-X-PLAYLIST-TYPE:\s*VOD/i.test(line)) ended = true;
    if (line.startsWith("#")) continue;
    const url = new URL(line, playlistUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("requestFailed");
    }
    const last = segments.at(-1);
    if (last?.url === url.href && !discontinuity) {
      // Byte ranges of one file, which is read as a whole.
      segments[segments.length - 1] = {
        ...last,
        durationMs: last.durationMs + durationMs,
      };
    } else {
      segments.push({
        url: url.href,
        startMs,
        durationMs,
        ...(discontinuity ? { discontinuity: true } : {}),
      });
    }
    startMs += durationMs;
    durationMs = 0;
    discontinuity = false;
    if (segments.length > MAX_SEGMENTS) throw new Error("responseTooLarge");
  }
  if (!ended || segments.length === 0) throw new Error("requestFailed");
  return segments;
}

const TIME = String.raw`(?:(\d{1,4}):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})`;
const TIMING = new RegExp(String.raw`^\s*${TIME}\s*-->\s*${TIME}(.*)$`);

function toMs(parts: readonly (string | undefined)[]): number {
  const [hours, minutes, seconds, fraction] = parts;
  return (
    Number(hours ?? 0) * 3_600_000 +
    Number(minutes) * 60_000 +
    Number(seconds) * 1000 +
    Number((fraction ?? "0").padEnd(3, "0"))
  );
}

function formatTime(ms: number): string {
  const total = Math.max(0, Math.round(ms));
  const pad = (value: number, length = 2) =>
    String(Math.floor(value)).padStart(length, "0");
  return `${pad(total / 3_600_000)}:${pad((total / 60_000) % 60)}:${pad(
    (total / 1000) % 60,
  )}.${pad(total % 1000, 3)}`;
}

interface TimestampMap {
  readonly mpeg: number;
  readonly localMs: number;
}

/** `X-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:900000` */
function readTimestampMap(header: string): TimestampMap | null {
  const line = /^X-TIMESTAMP-MAP=(.*)$/m.exec(header)?.[1];
  if (!line) return null;
  const mpeg = /MPEGTS:(\d+)/i.exec(line)?.[1];
  const local = new RegExp(`LOCAL:${TIME}`, "i").exec(line);
  return mpeg === undefined || !local
    ? null
    : { mpeg: Number(mpeg), localMs: toMs(local.slice(1, 5)) };
}

interface SegmentCue {
  readonly segment: HlsSubtitleSegment;
  readonly epoch: number;
  readonly epochStartMs: number;
  readonly hasMap: boolean;
  readonly startMs: number;
  readonly endMs: number;
  readonly settings: string;
  readonly text: string;
}

type UnmappedMode = "absolute" | "epoch" | "segment";

function cueOvershootMs(cue: SegmentCue, offsetMs: number): number {
  const segStart = cue.segment.startMs;
  const segEnd = segStart + cue.segment.durationMs;
  const start = cue.startMs + offsetMs;
  const end = cue.endMs + offsetMs;
  if (end < segStart) return segStart - end;
  if (start > segEnd) return start - segEnd;
  return 0;
}

function chooseUnmappedMode(epochCues: readonly SegmentCue[]): UnmappedMode {
  const first = epochCues[0];
  if (!first) return "absolute";
  const modes: UnmappedMode[] =
    first.epochStartMs > 0
      ? ["absolute", "epoch", "segment"]
      : ["absolute", "segment"];
  let bestMode: UnmappedMode = "absolute";
  let bestError = Number.POSITIVE_INFINITY;
  for (const mode of modes) {
    let error = 0;
    for (const cue of epochCues) {
      const offsetMs =
        mode === "absolute"
          ? 0
          : mode === "epoch"
            ? cue.epochStartMs
            : cue.segment.startMs;
      error += cueOvershootMs(cue, offsetMs);
    }
    if (error < bestError) {
      bestError = error;
      bestMode = mode;
    }
  }
  return bestMode;
}

export function joinHlsSubtitleSegments(
  segments: readonly HlsSubtitleSegment[],
  texts: readonly string[],
): string {
  const styles: string[] = [];
  const cues: SegmentCue[] = [];
  let epoch = 0;
  let epochStartMs = 0;
  let epochBaseMpeg: number | null = null;
  let epochAnchorMs = 0;
  segments.forEach((segment, index) => {
    if (index > 0 && segment.discontinuity) {
      epoch += 1;
      epochStartMs = segment.startMs;
      epochBaseMpeg = null;
      epochAnchorMs = segment.startMs;
    }
    const blocks = (texts[index] ?? "")
      .replace(/^\uFEFF/, "")
      .replace(/\r\n?/g, "\n")
      .split(/\n{2,}/)
      .map((block) => block.replace(/^\n+|\n+$/g, ""));
    const header = blocks[0] ?? "";
    if (!header.startsWith("WEBVTT")) {
      if (blocks.every((block) => !block.trim())) return;
      throw new Error("requestFailed");
    }
    const map = readTimestampMap(header);
    let shiftMs = 0;
    if (map) {
      if (epochBaseMpeg === null) {
        epochBaseMpeg = map.mpeg;
        epochAnchorMs = segment.startMs;
      }
      let passed = map.mpeg - epochBaseMpeg;
      if (passed < -MPEG_WRAP / 2) passed += MPEG_WRAP;
      else if (passed > MPEG_WRAP / 2) passed -= MPEG_WRAP;
      shiftMs = epochAnchorMs + (passed / MPEG_HZ) * 1000 - map.localMs;
    }
    for (const block of blocks.slice(1)) {
      if (/^(?:STYLE|REGION)\b/.test(block)) {
        if (!styles.includes(block)) styles.push(block);
        continue;
      }
      const lines = block.split("\n");
      const at = lines.findIndex((line) => TIMING.test(line));
      if (at < 0 || at > 1) continue;
      const match = TIMING.exec(lines[at] ?? "");
      if (!match) continue;
      cues.push({
        segment,
        epoch,
        epochStartMs,
        hasMap: map !== null,
        startMs: toMs(match.slice(1, 5)) + shiftMs,
        endMs: toMs(match.slice(5, 9)) + shiftMs,
        settings: (match[9] ?? "").trim(),
        text: lines.slice(at + 1).join("\n"),
      });
    }
  });

  // Some packagers omit X-TIMESTAMP-MAP and start cues at zero per segment or
  // per discontinuity epoch. Never re-shift cues already anchored by a map.
  const unmappedByEpoch = new Map<number, SegmentCue[]>();
  for (const cue of cues) {
    if (cue.hasMap) continue;
    const list = unmappedByEpoch.get(cue.epoch) ?? [];
    list.push(cue);
    unmappedByEpoch.set(cue.epoch, list);
  }
  const modeByEpoch = new Map<number, UnmappedMode>();
  for (const [ep, epCues] of unmappedByEpoch) {
    modeByEpoch.set(ep, chooseUnmappedMode(epCues));
  }

  const seen = new Set<string>();
  const written: { startMs: number; block: string }[] = [];
  for (const cue of cues) {
    let offsetMs = 0;
    if (!cue.hasMap) {
      const mode = modeByEpoch.get(cue.epoch) ?? "absolute";
      offsetMs =
        mode === "epoch"
          ? cue.epochStartMs
          : mode === "segment"
            ? cue.segment.startMs
            : 0;
    }
    const startMs = cue.startMs + offsetMs;
    const endMs = cue.endMs + offsetMs;
    if (endMs <= 0) continue;
    const block = `${formatTime(startMs)} --> ${formatTime(endMs)}${
      cue.settings ? ` ${cue.settings}` : ""
    }\n${cue.text}`;
    // A cue across a boundary is written in both files.
    if (seen.has(block)) continue;
    seen.add(block);
    written.push({ startMs, block });
  }
  written.sort((a, b) => a.startMs - b.startMs);
  return `${["WEBVTT", ...styles, ...written.map(({ block }) => block)].join(
    "\n\n",
  )}\n`;
}
