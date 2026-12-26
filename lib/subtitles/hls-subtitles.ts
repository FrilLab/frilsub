/**
 * Subtitles of an HLS stream (RFC 8216) are a playlist of short WebVTT files.
 * Puts them together again as one file on the timeline of the video.
 */

const MAX_SEGMENTS = 3_000;
/** MPEG-2 clock: 90 kHz, starting again after 33 bits. */
const MPEG_HZ = 90_000;
const MPEG_WRAP = 2 ** 33;
/** How far a cue may lie outside its segment and still belong there. */
const SEGMENT_SLACK_MS = 10_000;

export interface HlsSubtitleSegment {
  readonly url: string;
  readonly startMs: number;
  readonly durationMs: number;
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
    if (last?.url === url.href) {
      // Byte ranges of one file, which is read as a whole.
      segments[segments.length - 1] = {
        ...last,
        durationMs: last.durationMs + durationMs,
      };
    } else {
      segments.push({ url: url.href, startMs, durationMs });
    }
    startMs += durationMs;
    durationMs = 0;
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
  readonly startMs: number;
  readonly endMs: number;
  readonly settings: string;
  readonly text: string;
}

export function joinHlsSubtitleSegments(
  segments: readonly HlsSubtitleSegment[],
  texts: readonly string[],
): string {
  const styles: string[] = [];
  const cues: SegmentCue[] = [];
  let firstMpeg: number | null = null;
  segments.forEach((segment, index) => {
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
      firstMpeg ??= map.mpeg;
      let passed = map.mpeg - firstMpeg;
      if (passed < -MPEG_WRAP / 2) passed += MPEG_WRAP;
      shiftMs = (passed / MPEG_HZ) * 1000 - map.localMs;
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
        startMs: toMs(match.slice(1, 5)) + shiftMs,
        endMs: toMs(match.slice(5, 9)) + shiftMs,
        settings: (match[9] ?? "").trim(),
        text: lines.slice(at + 1).join("\n"),
      });
    }
  });

  // Some packagers start every file at zero without saying so.
  const fits = (cue: SegmentCue, offsetMs: number) =>
    cue.endMs + offsetMs >= cue.segment.startMs - SEGMENT_SLACK_MS &&
    cue.startMs + offsetMs <=
      cue.segment.startMs + cue.segment.durationMs + SEGMENT_SLACK_MS;
  const asWritten = cues.filter((cue) => fits(cue, 0)).length;
  const fromSegment = cues.filter((cue) =>
    fits(cue, cue.segment.startMs),
  ).length;
  const relative = fromSegment > asWritten;

  const seen = new Set<string>();
  const written: { startMs: number; block: string }[] = [];
  for (const cue of cues) {
    const offsetMs = relative ? cue.segment.startMs : 0;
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
