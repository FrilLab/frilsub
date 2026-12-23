import type {
  SubtitleDiagnostic,
  SubtitleFormat,
  SubtitleOriginalRef,
  SubtitleTrackParseResult,
  TimedSubtitleCue,
  TimedSubtitleTrack,
  UntimedSubtitleTrack,
} from "../../types/subtitle";

const MAX_LENGTH = 2 * 1024 * 1024;
const MAX_HOURS = Math.floor(Number.MAX_SAFE_INTEGER / 3_600_000);
const STRUCTURAL_SRT_VTT_TIMING =
  /^(?:\d+:)?\d{2}:\d{2}[.,]\d{3}\s+-->\s+(?:\d+:)?\d{2}:\d{2}[.,]\d{3}(?:[ \t].*)?$/;
const SBV_TIMING = /^\d+:\d{2}:\d{2}\.\d+,\d+:\d{2}:\d{2}\.\d+$/;
const LANGUAGE_TAG = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;

const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

interface ExtractedCue {
  readonly sourceIndex: number;
  readonly sourceCueId?: string;
  readonly text: string;
  readonly startMs?: number;
  readonly endMs?: number | null;
  readonly malformedTiming?: boolean;
}

interface ExtractedDocument {
  readonly format: SubtitleFormat;
  readonly supportsTiming: boolean;
  readonly cues: readonly ExtractedCue[];
  readonly language?: string;
  readonly malformedBlocks: number;
}

export interface ParseSubtitleTrackOptions {
  readonly trackId?: string;
  readonly filename?: string;
  readonly contentType?: string;
  readonly language?: string;
  readonly originalBytes?: Uint8Array;
  readonly originalBase64?: string;
}

export function normalizeLanguageTag(value?: string): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 35 || !LANGUAGE_TAG.test(trimmed))
    return undefined;
  const [primary, ...rest] = trimmed.split("-");
  if (!primary) return undefined;
  const normalized = [
    primary.toLowerCase(),
    ...rest.map((subtag) => {
      if (/^[a-zA-Z]{4}$/.test(subtag))
        return subtag[0]?.toUpperCase() + subtag.slice(1).toLowerCase();
      if (/^[a-zA-Z]{2}$/.test(subtag)) return subtag.toUpperCase();
      return subtag.toLowerCase();
    }),
  ];
  return normalized.join("-");
}

export function encodeSubtitleBytes(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

export function decodeSubtitleBytes(base64: string): Uint8Array {
  const raw = atob(base64);
  return Uint8Array.from(raw, (character) => character.charCodeAt(0));
}

export function readOriginalSubtitleBytes(
  original?: SubtitleOriginalRef,
): Uint8Array | null {
  if (!original || original.base64 === undefined) return null;
  return decodeSubtitleBytes(original.base64);
}

function stableTrackId(raw: string, format: SubtitleFormat): string {
  let hash = 0x811c9dc5;
  const input = `${format}:${raw}`;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `track-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

function decodeEntities(text: string): string {
  return text.replace(
    /&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,
    (match, value: string) => {
      if (!value.startsWith("#")) {
        const lower = value.toLowerCase();
        return Object.hasOwn(entities, lower)
          ? (entities[lower] ?? match)
          : match;
      }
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

/**
 * Strips redundant leading closed-caption speaker-change markers (such as
 * `>> ` or `>>> `) from each line while preserving mid-line `>` characters,
 * punctuation, line breaks, and accessibility cues like `[Music]`.
 */
export function normalizeSubtitlePresentationText(text: string): string {
  const lines = text.split("\n");
  const normalized: string[] = [];
  for (const line of lines) {
    const hadMarker = /^[ \t]*>{2,}/.test(line);
    const stripped = hadMarker ? line.replace(/^[ \t]*>{2,}[ \t]*/, "") : line;
    if (hadMarker && !stripped.trim()) continue;
    normalized.push(stripped);
  }
  return normalized.join("\n").trim();
}

function cleanCue(value: string): string {
  return normalizeSubtitlePresentationText(
    decodeEntities(
      value
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(
          /<\/?(?:b|i|u|c|v|lang|ruby|rt|font)(?:\.[\w-]+)*(?:\s+[^<>]*?)?>/gi,
          "",
        )
        .replace(/<(?:\d+:)?\d{2}:\d{2}\.\d{3}>/g, ""),
    ),
  );
}

function parseClockTimestamp(raw: string, allowComma: boolean): number | null {
  const pattern = allowComma
    ? /^(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})$/
    : /^(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})$/;
  const match = pattern.exec(raw);
  if (!match) return null;
  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const millis = Number(match[4]);
  if (
    !Number.isSafeInteger(hours) ||
    hours < 0 ||
    hours > MAX_HOURS ||
    minutes >= 60 ||
    seconds >= 60
  )
    return null;
  const total = hours * 3_600_000 + minutes * 60_000 + seconds * 1_000 + millis;
  return Number.isSafeInteger(total) ? total : null;
}

function parseTimedLine(
  line: string,
  format: "srt" | "vtt",
): { startMs: number; endMs: number } | null {
  const match = /^(\S+)\s+-->\s+(\S+)(?:[ \t].*)?$/.exec(line.trim());
  if (!match) return null;
  const allowComma = format === "srt";
  const startMs = parseClockTimestamp(match[1] ?? "", allowComma);
  const endMs = parseClockTimestamp(match[2] ?? "", allowComma);
  if (startMs === null || endMs === null || endMs < startMs) return null;
  return { startMs, endMs };
}

function extractVttLanguage(raw: string): string | undefined {
  const header = raw.split(/\n[ \t]*\n+/, 1)[0] ?? "";
  for (const line of header.split("\n").slice(1)) {
    const match = /^Language:[ \t]*(\S.*)$/i.exec(line.trim());
    if (match?.[1]) {
      const normalized = normalizeLanguageTag(match[1]);
      if (normalized) return normalized;
    }
  }
  return undefined;
}

function extractSrtVttCues(
  raw: string,
  format: "srt" | "vtt",
): ExtractedDocument {
  if (format === "vtt" && !/^WEBVTT(?:[ \t].*)?(?:\n|$)/.test(raw)) {
    return { format, supportsTiming: true, cues: [], malformedBlocks: 0 };
  }
  const language = format === "vtt" ? extractVttLanguage(raw) : undefined;
  const cues: ExtractedCue[] = [];
  let malformedBlocks = 0;
  for (const block of raw.split(/\n[ \t]*\n+/)) {
    const lines = block.split("\n");
    if (
      format === "vtt" &&
      /^(?:WEBVTT|NOTE(?:\s|$)|STYLE(?:\s|$)|REGION(?:\s|$))/.test(
        lines[0] ?? "",
      )
    )
      continue;
    const index = lines.findIndex((line) =>
      STRUCTURAL_SRT_VTT_TIMING.test(line.trim()),
    );
    if (index >= 0 && index <= 1) {
      const text = cleanCue(lines.slice(index + 1).join("\n"));
      if (!text) continue;
      const sourceCueId =
        index === 1 && !lines[0]?.includes("-->")
          ? lines[0]?.trim() || undefined
          : undefined;
      const timing = parseTimedLine(lines[index] ?? "", format);
      const sourceIndex = cues.length;
      cues.push({
        sourceIndex,
        ...(sourceCueId ? { sourceCueId } : {}),
        text,
        ...(timing
          ? { startMs: timing.startMs, endMs: timing.endMs }
          : { malformedTiming: true }),
      });
    } else if (lines.slice(0, 2).some((line) => line.includes("-->"))) {
      malformedBlocks += 1;
    }
  }
  return {
    format,
    supportsTiming: true,
    cues,
    ...(language ? { language } : {}),
    malformedBlocks,
  };
}

function extractSbvCues(raw: string): ExtractedDocument {
  const cues: ExtractedCue[] = [];
  for (const block of raw.split(/\n[ \t]*\n+/)) {
    const lines = block.split("\n");
    const index = lines.findIndex((line) => SBV_TIMING.test(line.trim()));
    if (index >= 0 && index <= 1) {
      const text = cleanCue(lines.slice(index + 1).join("\n"));
      if (text) cues.push({ sourceIndex: cues.length, text });
    }
  }
  return { format: "sbv", supportsTiming: false, cues, malformedBlocks: 0 };
}

function parseJson3Ms(value: unknown): number | "absent" | "invalid" {
  if (value === undefined) return "absent";
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > Number.MAX_SAFE_INTEGER
  )
    return "invalid";
  const rounded = Math.round(value);
  return Number.isSafeInteger(rounded) ? rounded : "invalid";
}

interface RawJson3Cue {
  rawText: string;
  startMs?: number;
  endMs?: number | null;
  malformedTiming?: boolean;
}

function extractJson3Cues(raw: string): ExtractedDocument {
  const parsed: unknown = JSON.parse(raw);
  if (
    !parsed ||
    typeof parsed !== "object" ||
    !("events" in parsed) ||
    !Array.isArray(parsed.events)
  )
    return {
      format: "json3",
      supportsTiming: true,
      cues: [],
      malformedBlocks: 0,
    };
  const rawCues: RawJson3Cue[] = [];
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
    const start = parseJson3Ms(
      "tStartMs" in event ? event.tStartMs : undefined,
    );
    const duration = parseJson3Ms(
      "dDurationMs" in event ? event.dDurationMs : undefined,
    );
    const eventWindow = "wWinId" in event ? event.wWinId : undefined;
    const isAppend = "aAppend" in event && event.aAppend === 1;
    if (isAppend && rawCues.length && eventWindow === previousWindow) {
      const last = rawCues[rawCues.length - 1];
      if (!last) continue;
      last.rawText += text;
      if (start === "invalid" || duration === "invalid") {
        last.malformedTiming = true;
      } else if (
        !last.malformedTiming &&
        last.startMs !== undefined &&
        typeof start === "number" &&
        typeof duration === "number"
      ) {
        const appendEnd = start + duration;
        if (!Number.isSafeInteger(appendEnd)) {
          last.malformedTiming = true;
        } else if (appendEnd >= last.startMs) {
          last.endMs =
            last.endMs === null || last.endMs === undefined
              ? appendEnd
              : Math.max(last.endMs, appendEnd);
        }
      }
      previousWindow = eventWindow;
    } else if (text.trim()) {
      const next: RawJson3Cue = { rawText: text };
      if (start === "invalid" || duration === "invalid") {
        next.malformedTiming = true;
      } else if (typeof start === "number") {
        if (duration === "absent") {
          next.startMs = start;
          next.endMs = null;
        } else {
          const end = start + duration;
          if (!Number.isSafeInteger(end)) {
            next.malformedTiming = true;
          } else {
            next.startMs = start;
            next.endMs = end;
          }
        }
      }
      rawCues.push(next);
      previousWindow = eventWindow;
    }
  }
  const cues: ExtractedCue[] = [];
  for (const entry of rawCues) {
    const trimmed = normalizeSubtitlePresentationText(entry.rawText);
    if (!trimmed) continue;
    cues.push({
      sourceIndex: cues.length,
      text: trimmed,
      ...(entry.malformedTiming
        ? { malformedTiming: true }
        : entry.startMs !== undefined
          ? { startMs: entry.startMs, endMs: entry.endMs ?? null }
          : {}),
    });
  }
  return { format: "json3", supportsTiming: true, cues, malformedBlocks: 0 };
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

function extractXmlLanguage(rootToken: string): string | undefined {
  const match = /\b(?:xml:)?lang\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(
    rootToken,
  );
  return normalizeLanguageTag(match?.[1] ?? match?.[2]);
}

// Restricted XML caption reader, not an HTML renderer. No DTD/entity expansion,
// external references, or DOM insertion. Only recognized root/cue elements.
function extractXmlCues(
  raw: string,
  format: SubtitleFormat,
): ExtractedDocument {
  if (/<!DOCTYPE|<!ENTITY/i.test(raw))
    return { format, supportsTiming: false, cues: [], malformedBlocks: 0 };
  const stack: string[] = [];
  const cues: ExtractedCue[] = [];
  let root = "";
  let language: string | undefined;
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
      else if (!stack.length)
        return { format, supportsTiming: false, cues: [], malformedBlocks: 0 };
      continue;
    }
    if (!token.startsWith("<")) {
      if (cueDepth && !inMetadata()) cue += decodeEntities(token);
      else if (!stack.length && token.trim())
        return { format, supportsTiming: false, cues: [], malformedBlocks: 0 };
      continue;
    }
    const tag = /^<(\/?)([\w:.-]+)(?=[\s/>])/.exec(token);
    if (!tag)
      return { format, supportsTiming: false, cues: [], malformedBlocks: 0 };
    const qualified = tag[2] ?? "";
    const name = qualified.split(":").at(-1)?.toLowerCase() ?? "";
    if (tag[1]) {
      if (stack.pop() !== qualified)
        return { format, supportsTiming: false, cues: [], malformedBlocks: 0 };
      if (cueDepth && stack.length < cueDepth) {
        const trimmed = normalizeSubtitlePresentationText(cue);
        if (trimmed) cues.push({ sourceIndex: cues.length, text: trimmed });
        cueDepth = 0;
        cue = "";
      }
      continue;
    }
    if (!stack.length) {
      if (root || !["tt", "transcript", "timedtext"].includes(name))
        return { format, supportsTiming: false, cues: [], malformedBlocks: 0 };
      root = name;
      language = extractXmlLanguage(token);
    }
    if (token.endsWith("/>")) {
      if (cueDepth && name === "br" && !inMetadata()) cue += "\n";
      continue;
    }
    if (stack.length >= 128)
      return { format, supportsTiming: false, cues: [], malformedBlocks: 0 };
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
  return stack.length
    ? { format, supportsTiming: false, cues: [], malformedBlocks: 0 }
    : {
        format,
        supportsTiming: false,
        cues,
        ...(language ? { language } : {}),
        malformedBlocks: 0,
      };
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

function extractAssCues(raw: string, format: "ass" | "ssa"): ExtractedDocument {
  let events = false;
  let columns: string[] = [];
  const cues: ExtractedCue[] = [];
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
      if (valid) {
        const cleaned = normalizeSubtitlePresentationText(cleanAssCue(text));
        if (cleaned) cues.push({ sourceIndex: cues.length, text: cleaned });
      }
    }
  }
  return { format, supportsTiming: false, cues, malformedBlocks: 0 };
}

function extractSamiCues(
  raw: string,
  format: "smi" | "sami",
): ExtractedDocument {
  if (!/<sami(?:\s|>)/i.test(raw))
    return { format, supportsTiming: false, cues: [], malformedBlocks: 0 };
  const cues: ExtractedCue[] = [];
  for (const block of raw.split(/<sync\b[^>]*>/i).slice(1)) {
    const paragraphs = block.split(/<p\b[^>]*>/i).slice(1);
    for (const paragraph of paragraphs) {
      const text = paragraph.split(/<\/(?:p|sync|body|sami)\s*>/i)[0] ?? "";
      const cleaned = cleanCue(text);
      if (cleaned) cues.push({ sourceIndex: cues.length, text: cleaned });
    }
  }
  return { format, supportsTiming: false, cues, malformedBlocks: 0 };
}

function extractMpsubCues(raw: string): ExtractedDocument {
  if (!/^FORMAT=(?:TIME|\d+(?:\.\d+)?)(?:\n|$)/i.test(raw))
    return {
      format: "mpsub",
      supportsTiming: false,
      cues: [],
      malformedBlocks: 0,
    };
  const cues: ExtractedCue[] = [];
  for (const block of raw.split(/\n[ \t]*\n+/)) {
    const lines = block.split("\n");
    const timing = lines.findIndex((line) =>
      /^\s*\d+(?:\.\d+)?[ \t]+\d+(?:\.\d+)?\s*$/.test(line),
    );
    if (timing >= 0 && timing <= 1) {
      const text = normalizeSubtitlePresentationText(
        lines.slice(timing + 1).join("\n"),
      );
      if (text) cues.push({ sourceIndex: cues.length, text });
    }
  }
  return { format: "mpsub", supportsTiming: false, cues, malformedBlocks: 0 };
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

function extractDocument(
  raw: string,
  format: SubtitleFormat,
): ExtractedDocument | null {
  if (raw.length > MAX_LENGTH) return null;
  const text = raw
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if (!text) return null;
  // Reject HTML error documents served under subtitle URLs.
  if (
    /^<(?:!doctype\s+html|html|head|body|script|title|meta|svg)\b/i.test(text)
  ) {
    return null;
  }
  try {
    switch (format) {
      case "srt":
      case "vtt":
        return extractSrtVttCues(text, format);
      case "sbv":
        return extractSbvCues(text);
      case "json":
      case "json3":
        return extractJson3Cues(text);
      case "ttml":
      case "dfxp":
      case "itt":
      case "xml":
      case "srv1":
      case "srv2":
      case "srv3":
        return extractXmlCues(text, format);
      case "ass":
      case "ssa":
        return extractAssCues(text, format);
      case "smi":
      case "sami":
        return extractSamiCues(text, format);
      case "mpsub":
        return extractMpsubCues(text);
      case "unknown":
        if (text.startsWith("{")) return extractJson3Cues(text);
        if (text.startsWith("<")) return extractXmlCues(text, "xml");
        if (text.startsWith("WEBVTT")) return extractSrtVttCues(text, "vtt");
        return extractSrtVttCues(text, "srt");
      default:
        return null;
    }
  } catch {
    return null;
  }
}

export function analyzeSubtitle(
  raw: string,
  format: SubtitleFormat,
): SubtitleAnalysis {
  const document = extractDocument(raw, format);
  if (!document || document.cues.length === 0)
    return { kind: "unreadable", text: null };
  if (document.cues.every((cue) => isThumbnailCue(cue.text)))
    return { kind: "thumbnail", text: null };
  // Preserve mixed and ambiguous cues; avoid deleting legitimate dialogue
  // that happens to mention an image reference.
  return {
    kind: "text",
    text: document.cues.map((cue) => cue.text).join("\n"),
  };
}

export function parseSubtitleTrack(
  raw: string,
  format: SubtitleFormat,
  options?: ParseSubtitleTrackOptions,
): SubtitleTrackParseResult {
  const document = extractDocument(raw, format);
  if (!document || document.cues.length === 0)
    return { kind: "unreadable", text: null };
  if (document.cues.every((cue) => isThumbnailCue(cue.text)))
    return { kind: "thumbnail", text: null };

  const plainText = document.cues.map((cue) => cue.text).join("\n");
  const trackId = options?.trackId?.trim() || stableTrackId(raw, format);
  const optionLanguage = normalizeLanguageTag(options?.language);
  const language = optionLanguage ?? document.language;
  const originalBase64 =
    options?.originalBase64 !== undefined
      ? options.originalBase64
      : options?.originalBytes !== undefined
        ? encodeSubtitleBytes(options.originalBytes)
        : undefined;
  const original: SubtitleOriginalRef = {
    trackId,
    format,
    ...(options?.filename ? { filename: options.filename } : {}),
    ...(options?.contentType ? { contentType: options.contentType } : {}),
    ...(language ? { language } : {}),
    ...(originalBase64 !== undefined ? { base64: originalBase64 } : {}),
  };

  const diagnostics: SubtitleDiagnostic[] = [];
  if (document.malformedBlocks > 0) {
    diagnostics.push({
      code: "malformed_timestamp",
      message: `${document.malformedBlocks} block(s) had invalid timing syntax and were skipped.`,
    });
  }

  if (document.supportsTiming) {
    const timedCues: TimedSubtitleCue[] = [];
    for (const cue of document.cues) {
      if (cue.malformedTiming) {
        diagnostics.push({
          code: "malformed_timestamp",
          sourceIndex: cue.sourceIndex,
          message: `Cue ${cue.sourceIndex} has a malformed timestamp and was excluded from timed cues.`,
        });
        continue;
      }
      if (cue.startMs === undefined) {
        diagnostics.push({
          code: "missing_timestamp",
          sourceIndex: cue.sourceIndex,
          message: `Cue ${cue.sourceIndex} has no start timestamp and was excluded from timed cues.`,
        });
        continue;
      }
      if (cue.endMs === null || cue.endMs === undefined) {
        diagnostics.push({
          code: "missing_end_timestamp",
          sourceIndex: cue.sourceIndex,
          message: `Cue ${cue.sourceIndex} has no end timestamp in source data.`,
        });
      }
      timedCues.push({
        id: `cue-${cue.sourceIndex}`,
        sourceIndex: cue.sourceIndex,
        ...(cue.sourceCueId ? { sourceCueId: cue.sourceCueId } : {}),
        startMs: cue.startMs,
        endMs: cue.endMs ?? null,
        text: cue.text,
      });
    }

    if (timedCues.length > 0) {
      let outOfOrder = false;
      for (let index = 1; index < timedCues.length; index += 1) {
        const previous = timedCues[index - 1];
        const current = timedCues[index];
        if (previous && current && current.startMs < previous.startMs) {
          outOfOrder = true;
          break;
        }
      }
      const normalizedCues = outOfOrder
        ? [...timedCues].sort(
            (left, right) =>
              left.startMs - right.startMs ||
              left.sourceIndex - right.sourceIndex,
          )
        : timedCues;
      if (outOfOrder) {
        diagnostics.push({
          code: "reordered_cues",
          message: "Cues were normalized into chronological start-time order.",
        });
      }
      const track: TimedSubtitleTrack = {
        id: trackId,
        origin: "detected",
        timing: "timed",
        format: document.format,
        ...(language ? { language } : {}),
        original,
        plainText,
        cues: normalizedCues,
        diagnostics,
      };
      return { kind: "timed", track, text: plainText };
    }
  }

  diagnostics.push({
    code: "untimed_fallback",
    message: document.supportsTiming
      ? "No valid timestamps were found; preserved as untimed plain text."
      : `Format "${document.format}" is preserved as untimed plain text.`,
  });
  const track: UntimedSubtitleTrack = {
    id: trackId,
    origin: "detected",
    timing: "untimed",
    format: document.format,
    ...(language ? { language } : {}),
    original,
    plainText,
    diagnostics,
  };
  return { kind: "untimed", track, text: plainText };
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
