import type { SubtitleFormat } from "../../types/subtitle";

const MAX_LENGTH = 2 * 1024 * 1024;
const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntities(text: string): string {
  return text.replace(
    /&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,
    (match, value: string) => {
      if (!value.startsWith("#"))
        return Object.hasOwn(entities, value)
          ? (entities[value] ?? match)
          : match;
      const code =
        value[1]?.toLowerCase() === "x"
          ? Number.parseInt(value.slice(2), 16)
          : Number.parseInt(value.slice(1), 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : match;
    },
  );
}

function cleanCue(value: string): string {
  return decodeEntities(
    value
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(
        /<\/?(?:b|i|u|c(?:\.[\w-]+)*|v|lang|ruby|rt|font)(?:\s+[^<>]*?)?>/gi,
        "",
      )
      .replace(/<\d{2}:\d{2}(?::\d{2})?\.\d{3}>/g, ""),
  ).trim();
}

function timedCues(raw: string, format: "srt" | "vtt" | "sbv"): string[] {
  if (format === "vtt" && !/^WEBVTT(?:[ \t].*)?(?:\n|$)/.test(raw)) return [];
  const timing =
    format === "sbv"
      ? /^\d+:\d{2}:\d{2}\.\d+,\d+:\d{2}:\d{2}\.\d+$/
      : /^(?:\d+:)?\d{2}:\d{2}[.,]\d{3}\s+-->\s+(?:\d+:)?\d{2}:\d{2}[.,]\d{3}(?:[ \t].*)?$/;
  const cues: string[] = [];
  for (const block of raw.split(/\n[ \t]*\n+/)) {
    const lines = block.split("\n");
    if (
      format === "vtt" &&
      /^(?:WEBVTT|NOTE(?:\s|$)|STYLE(?:\s|$)|REGION(?:\s|$))/.test(
        lines[0] ?? "",
      )
    )
      continue;
    const index = lines.findIndex((line) => timing.test(line.trim()));
    if (index >= 0 && index <= 1)
      cues.push(cleanCue(lines.slice(index + 1).join("\n")));
  }
  return cues;
}

function jsonCues(raw: string): string[] {
  const parsed: unknown = JSON.parse(raw);
  if (
    !parsed ||
    typeof parsed !== "object" ||
    !("events" in parsed) ||
    !Array.isArray(parsed.events)
  )
    return [];
  const cues: string[] = [];
  let previousWindow: unknown;
  for (const event of parsed.events) {
    if (!event || typeof event !== "object" || !Array.isArray(event.segs))
      continue;
    const text = event.segs
      .map((segment: unknown) =>
        segment &&
        typeof segment === "object" &&
        "utf8" in segment &&
        typeof segment.utf8 === "string"
          ? segment.utf8
          : "",
      )
      .join("");
    if (event.aAppend === 1 && cues.length && event.wWinId === previousWindow)
      cues[cues.length - 1] = (cues.at(-1) ?? "") + text;
    else if (text.trim()) cues.push(text);
    else continue;
    previousWindow = event.wWinId;
  }
  return cues;
}

// Scan each input range once. Missing terminators abort immediately instead
// of retrying an unbounded regex at every subsequent opening delimiter.
function* xmlTokens(raw: string): Generator<string> {
  let cursor = 0;
  while (cursor < raw.length) {
    const start = cursor;
    if (raw[start] !== "<") {
      const end = raw.indexOf("<", start);
      cursor = end < 0 ? raw.length : end;
    } else {
      const terminator = raw.startsWith("<!--", start)
        ? "-->"
        : raw.startsWith("<![CDATA[", start)
          ? "]]>"
          : raw.startsWith("<?", start)
            ? "?>"
            : null;
      if (terminator) {
        const end = raw.indexOf(terminator, start + 2);
        if (end < 0) throw new Error("Malformed XML");
        cursor = end + terminator.length;
      } else {
        let quote = "";
        cursor = start + 1;
        for (; cursor < raw.length; cursor += 1) {
          const character = raw[cursor];
          if (character === "<") throw new Error("Malformed XML");
          if (quote) {
            if (character === quote) quote = "";
          } else if (character === '"' || character === "'") {
            quote = character;
          } else if (character === ">") {
            break;
          }
        }
        if (cursor === raw.length) throw new Error("Malformed XML");
        cursor += 1;
      }
    }
    yield raw.slice(start, cursor);
  }
}

// Restricted XML caption reader, not an HTML renderer. No DTD/entity expansion,
// external references, or DOM insertion. Only recognized root/cue elements.
function xmlCues(raw: string): string[] {
  if (/<!DOCTYPE|<!ENTITY/i.test(raw)) return [];
  const stack: string[] = [];
  const cues: string[] = [];
  let root = "";
  let cueDepth = 0;
  let cue = "";
  const inMetadata = () =>
    stack.some((entry) =>
      ["metadata", "head"].includes(
        entry.split(":").at(-1)?.toLowerCase() ?? "",
      ),
    );
  for (const token of xmlTokens(raw)) {
    if (token.startsWith("<!--") || token.startsWith("<?")) continue;
    if (token.startsWith("<![CDATA[")) {
      if (cueDepth && !inMetadata()) cue += token.slice(9, -3);
      else if (!stack.length) return [];
      continue;
    }
    if (!token.startsWith("<")) {
      if (cueDepth && !inMetadata()) cue += decodeEntities(token);
      else if (!stack.length && token.trim()) return [];
      continue;
    }
    const tag = /^<(\/?)([\w:.-]+)(?=[\s/>])/.exec(token);
    if (!tag) return [];
    const qualified = tag[2] ?? "";
    const name = qualified.split(":").at(-1)?.toLowerCase() ?? "";
    if (tag[1]) {
      if (stack.pop() !== qualified) return [];
      if (cueDepth && stack.length < cueDepth) {
        cues.push(cue.trim());
        cueDepth = 0;
        cue = "";
      }
      continue;
    }
    if (!stack.length) {
      if (root || !["tt", "transcript", "timedtext"].includes(name)) return [];
      root = name;
    }
    if (token.endsWith("/>")) {
      if (cueDepth && name === "br" && !inMetadata()) cue += "\n";
      continue;
    }
    if (stack.length >= 128) return [];
    stack.push(qualified);
    if (
      !cueDepth &&
      !inMetadata() &&
      ((root === "tt" &&
        name === "p" &&
        stack.some((entry) => entry.split(":").at(-1) === "body")) ||
        (root === "transcript" && name === "text") ||
        (root === "timedtext" && name === "p"))
    )
      cueDepth = stack.length;
    else if (cueDepth && name === "br" && !inMetadata()) cue += "\n";
  }
  return stack.length ? [] : cues;
}

// ASS drawing mode contains vector commands rather than dialogue.
function cleanAssCue(text: string): string {
  let drawing = false;
  let cursor = 0;
  const parts: string[] = [];
  for (const block of text.matchAll(/\{\\[^{}]*\}/g)) {
    const index = block.index ?? 0;
    if (!drawing) parts.push(text.slice(cursor, index));
    for (const tag of block[0].matchAll(/\\p(\d+)(?![\d\w])/gi))
      drawing = Number(tag[1]) > 0;
    cursor = index + block[0].length;
  }
  if (!drawing) parts.push(text.slice(cursor));
  return parts
    .join("")
    .replace(/\\[Nn]/g, "\n")
    .replace(/\\h/g, " ");
}

function assCues(raw: string): string[] {
  let events = false;
  let columns: string[] = [];
  const cues: string[] = [];
  for (const line of raw.split("\n")) {
    if (/^\s*\[/.test(line)) {
      events = /^\s*\[Events\]\s*$/i.test(line);
      columns = [];
    } else if (events && /^Format:/i.test(line)) {
      columns = line
        .slice(7)
        .split(",")
        .map((value) => value.trim().toLowerCase());
    } else if (
      events &&
      /^Dialogue:/i.test(line) &&
      columns.at(-1) === "text"
    ) {
      let text = line.slice(9);
      let valid = true;
      for (let i = 1; i < columns.length; i += 1) {
        const comma = text.indexOf(",");
        if (comma < 0) {
          valid = false;
          break;
        }
        text = text.slice(comma + 1);
      }
      if (valid) cues.push(cleanAssCue(text));
    }
  }
  return cues;
}

function samiCues(raw: string): string[] {
  if (!/<sami(?:\s|>)/i.test(raw)) return [];
  const cues: string[] = [];
  for (const block of raw.split(/<sync\b[^>]*>/i).slice(1)) {
    const paragraphs = block.split(/<p\b[^>]*>/i).slice(1);
    for (const paragraph of paragraphs) {
      const text = paragraph.split(/<\/(?:p|sync|body|sami)\s*>/i)[0] ?? "";
      cues.push(cleanCue(text));
    }
  }
  return cues;
}

function mpsubCues(raw: string): string[] {
  if (!/^FORMAT=(?:TIME|\d+(?:\.\d+)?)(?:\n|$)/i.test(raw)) return [];
  const cues: string[] = [];
  for (const block of raw.split(/\n[ \t]*\n+/)) {
    const lines = block.split("\n");
    const timing = lines.findIndex((line) =>
      /^\s*\d+(?:\.\d+)?[ \t]+\d+(?:\.\d+)?\s*$/.test(line),
    );
    if (timing >= 0 && timing <= 1)
      cues.push(lines.slice(timing + 1).join("\n"));
  }
  return cues;
}

export type SubtitleAnalysis =
  | { kind: "text"; text: string }
  | { kind: "thumbnail"; text: null }
  | { kind: "unreadable"; text: null };

// Require a whole cue with an image path and explicit spatial fragment.
// A bare URL, filename, chapter title, or unsupported format is ambiguous.
function isThumbnailCue(cue: string): boolean {
  if (/\s|[<>]/.test(cue)) return false;
  const hash = cue.indexOf("#");
  if (hash < 0) return false;
  const path = cue.slice(0, hash).split("?", 1)[0] ?? "";
  if (!/\.(?:jpe?g|png|webp|avif|gif)$/i.test(path)) return false;
  const fragment = /^#xywh=(?:pixel:|percent:)?\d+,\d+,(\d+),(\d+)$/i.exec(
    cue.slice(hash),
  );
  return !!fragment && Number(fragment[1]) > 0 && Number(fragment[2]) > 0;
}

export function analyzeSubtitle(
  raw: string,
  format: SubtitleFormat,
): SubtitleAnalysis {
  if (raw.length > MAX_LENGTH) return { kind: "unreadable", text: null };
  const text = raw
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if (!text) return { kind: "unreadable", text: null };
  let cues: string[];
  try {
    switch (format) {
      case "srt":
      case "vtt":
      case "sbv":
        cues = timedCues(text, format);
        break;
      case "json":
      case "json3":
        cues = jsonCues(text);
        break;
      case "ttml":
      case "dfxp":
      case "itt":
      case "xml":
      case "srv1":
      case "srv2":
      case "srv3":
        cues = xmlCues(text);
        break;
      case "ass":
      case "ssa":
        cues = assCues(text);
        break;
      case "smi":
      case "sami":
        cues = samiCues(text);
        break;
      case "mpsub":
        cues = mpsubCues(text);
        break;
      case "unknown":
        if (text.startsWith("{")) cues = jsonCues(text);
        else if (text.startsWith("<")) cues = xmlCues(text);
        else if (text.startsWith("WEBVTT")) cues = timedCues(text, "vtt");
        else cues = timedCues(text, "srt");
        break;
      default:
        return { kind: "unreadable", text: null };
    }
  } catch {
    return { kind: "unreadable", text: null };
  }
  const nonempty = cues.map((cue) => cue.trim()).filter(Boolean);
  if (nonempty.length && nonempty.every(isThumbnailCue))
    return { kind: "thumbnail", text: null };
  // Preserve mixed and ambiguous cues; avoid deleting legitimate dialogue
  // that happens to mention an image reference.
  const result = nonempty.join("\n");
  return result
    ? { kind: "text", text: result }
    : { kind: "unreadable", text: null };
}

// Keep the plain-text API for callers and parser regression tests.
export function parseSubtitle(
  raw: string,
  format: SubtitleFormat,
): string | null {
  return analyzeSubtitle(raw, format).text;
}

export function textFilename(filename: string): string {
  return `${filename.replace(/\.[a-z\d]+$/i, "")}.txt`;
}
