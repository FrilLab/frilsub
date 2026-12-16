import type {
  GeneratedSubtitleMetadata,
  SubtitleDiagnostic,
  SubtitleExportFormat,
  SubtitleFormat,
  SubtitleOriginalRef,
  SubtitleSerializationOptions,
  SubtitleSerializationResult,
  SubtitleTrack,
  SubtitleTrackOrigin,
  TimedSubtitleCue,
  TimedSubtitleTrack,
  UntimedSubtitleTrack,
} from "../../types/subtitle";
import { normalizeLanguageTag } from "./parser";

export interface CreateUntimedTrackInput {
  readonly id?: string;
  readonly text: string;
  readonly origin?: SubtitleTrackOrigin;
  readonly format?: SubtitleFormat;
  readonly language?: string;
  readonly sourceLanguage?: string;
  readonly sourceTrackId?: string;
  readonly original?: SubtitleOriginalRef;
  readonly generated?: GeneratedSubtitleMetadata;
}

export interface DerivedTimedCueInput {
  readonly id: string;
  readonly sourceIndex?: number;
  readonly sourceCueId?: string;
  readonly startMs: number;
  readonly endMs: number | null;
  readonly text: string;
}

export interface CreateDerivedTimedTrackInput {
  readonly id: string;
  readonly origin: "translated" | "generated";
  readonly format?: SubtitleFormat;
  readonly language?: string;
  readonly sourceLanguage?: string;
  readonly sourceTrackId?: string;
  readonly original?: SubtitleOriginalRef;
  readonly generated?: GeneratedSubtitleMetadata;
  readonly cues: readonly DerivedTimedCueInput[];
}

export type CreateDerivedTimedTrackErrorCode =
  | "invalid_track_id"
  | "empty_track"
  | "invalid_cue_id"
  | "duplicate_cue_id"
  | "invalid_cue_timing";

export type CreateDerivedTimedTrackResult =
  | { readonly ok: true; readonly track: TimedSubtitleTrack }
  | {
      readonly ok: false;
      readonly error: CreateDerivedTimedTrackErrorCode;
      readonly message: string;
      readonly cueId?: string;
    };

function isValidTimestampMs(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function normalizeCueBlockText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\n(?:[ \t]*\n)+/g, "\n")
    .trim();
}

function escapeVttText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function formatClock(ms: number, decimalSeparator: "," | "."): string {
  if (!isValidTimestampMs(ms)) {
    throw new RangeError(`Invalid subtitle timestamp in milliseconds: ${ms}`);
  }
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);
  const seconds = Math.floor((ms % 60_000) / 1_000);
  const millis = ms % 1_000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}${decimalSeparator}${String(millis).padStart(3, "0")}`;
}

export function formatSrtTimestamp(ms: number): string {
  return formatClock(ms, ",");
}

export function formatVttTimestamp(ms: number): string {
  return formatClock(ms, ".");
}

export function createUntimedSubtitleTrack(
  input: CreateUntimedTrackInput,
): UntimedSubtitleTrack {
  const language = normalizeLanguageTag(input.language);
  const sourceLanguage = normalizeLanguageTag(input.sourceLanguage);
  return {
    id: input.id?.trim() || "manual-track",
    origin: input.origin ?? "manual",
    timing: "untimed",
    format: input.format ?? "unknown",
    ...(language ? { language } : {}),
    ...(sourceLanguage ? { sourceLanguage } : {}),
    ...(input.sourceTrackId ? { sourceTrackId: input.sourceTrackId } : {}),
    ...(input.original ? { original: input.original } : {}),
    ...(input.generated ? { generated: input.generated } : {}),
    plainText: input.text,
    diagnostics: [],
  };
}

export function createDerivedTimedTrack(
  input: CreateDerivedTimedTrackInput,
): CreateDerivedTimedTrackResult {
  const trackId = input.id.trim();
  if (!trackId) {
    return {
      ok: false,
      error: "invalid_track_id",
      message: "Derived timed track requires a non-empty track ID.",
    };
  }
  if (input.cues.length === 0) {
    return {
      ok: false,
      error: "empty_track",
      message: "Derived timed track requires at least one cue.",
    };
  }

  const seenIds = new Set<string>();
  const cues: TimedSubtitleCue[] = [];
  const diagnostics: SubtitleDiagnostic[] = [];

  for (let index = 0; index < input.cues.length; index += 1) {
    const cue = input.cues[index];
    if (!cue) continue;
    const cueId = cue.id.trim();
    if (!cueId) {
      return {
        ok: false,
        error: "invalid_cue_id",
        message: `Cue at index ${index} has an empty cue ID.`,
      };
    }
    if (seenIds.has(cueId)) {
      return {
        ok: false,
        error: "duplicate_cue_id",
        cueId,
        message: `Duplicate cue ID "${cueId}" in derived timed track.`,
      };
    }
    seenIds.add(cueId);

    if (!isValidTimestampMs(cue.startMs)) {
      return {
        ok: false,
        error: "invalid_cue_timing",
        cueId,
        message: `Cue "${cueId}" has an invalid start timestamp.`,
      };
    }
    if (
      cue.endMs !== null &&
      (!isValidTimestampMs(cue.endMs) || cue.endMs < cue.startMs)
    ) {
      return {
        ok: false,
        error: "invalid_cue_timing",
        cueId,
        message: `Cue "${cueId}" has an invalid end timestamp.`,
      };
    }

    const sourceIndex = cue.sourceIndex ?? index;
    if (cue.endMs === null) {
      diagnostics.push({
        code: "missing_end_timestamp",
        sourceIndex,
        message: `Cue "${cueId}" has no end timestamp.`,
      });
    }
    cues.push({
      id: cueId,
      sourceIndex,
      ...(cue.sourceCueId ? { sourceCueId: cue.sourceCueId } : {}),
      startMs: cue.startMs,
      endMs: cue.endMs,
      text: cue.text.replace(/\r\n?/g, "\n").trim(),
    });
  }

  let outOfOrder = false;
  for (let index = 1; index < cues.length; index += 1) {
    const previous = cues[index - 1];
    const current = cues[index];
    if (previous && current && current.startMs < previous.startMs) {
      outOfOrder = true;
      break;
    }
  }
  const normalizedCues = outOfOrder
    ? [...cues].sort(
        (left, right) =>
          left.startMs - right.startMs || left.sourceIndex - right.sourceIndex,
      )
    : cues;
  if (outOfOrder) {
    diagnostics.push({
      code: "reordered_cues",
      message: "Cues were normalized into chronological start-time order.",
    });
  }

  const language = normalizeLanguageTag(input.language);
  const sourceLanguage = normalizeLanguageTag(input.sourceLanguage);
  const plainText = normalizedCues
    .map((cue) => cue.text)
    .filter(Boolean)
    .join("\n");

  return {
    ok: true,
    track: {
      id: trackId,
      origin: input.origin,
      timing: "timed",
      format: input.format ?? input.original?.format ?? "vtt",
      ...(language ? { language } : {}),
      ...(sourceLanguage ? { sourceLanguage } : {}),
      ...(input.sourceTrackId ? { sourceTrackId: input.sourceTrackId } : {}),
      ...(input.original ? { original: input.original } : {}),
      ...(input.generated ? { generated: input.generated } : {}),
      plainText,
      cues: normalizedCues,
      diagnostics,
    },
  };
}

function validateBilingualAlignment(
  primary: SubtitleTrack,
  secondary: SubtitleTrack,
  format: SubtitleExportFormat,
): SubtitleSerializationResult | null {
  if (primary.timing !== "timed" || secondary.timing !== "timed") {
    return {
      ok: false,
      format,
      error: "mismatched_bilingual_tracks",
      message: "Bilingual serialization requires two timed subtitle tracks.",
    };
  }
  if (
    primary.cues.length === 0 ||
    primary.cues.length !== secondary.cues.length
  ) {
    return {
      ok: false,
      format,
      error: "mismatched_bilingual_tracks",
      message: "Bilingual tracks must contain the same number of timed cues.",
    };
  }
  for (let index = 0; index < primary.cues.length; index += 1) {
    const left = primary.cues[index];
    const right = secondary.cues[index];
    if (
      !left ||
      !right ||
      left.id !== right.id ||
      left.startMs !== right.startMs ||
      left.endMs !== right.endMs
    ) {
      return {
        ok: false,
        format,
        error: "mismatched_bilingual_tracks",
        ...(left ? { cueId: left.id } : {}),
        message: `Bilingual cue alignment mismatch at index ${index}.`,
      };
    }
  }
  return null;
}

function combineCueText(
  primaryText: string,
  secondaryText: string | undefined,
  separator: string,
): string {
  const first = normalizeCueBlockText(primaryText);
  if (secondaryText === undefined) return first;
  const second = normalizeCueBlockText(secondaryText);
  if (!first) return second;
  if (!second) return first;
  return `${first}${separator}${second}`;
}

export function serializeSubtitleTrack(
  track: SubtitleTrack,
  format: SubtitleExportFormat,
  options?: SubtitleSerializationOptions,
): SubtitleSerializationResult {
  const separator = options?.bilingualSeparator ?? "\n";
  const secondary = options?.secondaryTrack;

  if (secondary) {
    const alignmentError = validateBilingualAlignment(track, secondary, format);
    if (alignmentError) return alignmentError;
  }

  if (format === "txt") {
    if (track.timing === "untimed") {
      return {
        ok: true,
        format: "txt",
        content: track.plainText,
        mimeType: "text/plain;charset=utf-8",
      };
    }
    if (track.cues.length === 0) {
      return {
        ok: false,
        format: "txt",
        error: "empty_track",
        message: "Cannot serialize an empty timed track.",
      };
    }
    if (secondary && secondary.timing === "timed") {
      const blocks = track.cues
        .map((cue, index) =>
          combineCueText(cue.text, secondary.cues[index]?.text, separator),
        )
        .filter(Boolean);
      return {
        ok: true,
        format: "txt",
        content: blocks.join("\n\n"),
        mimeType: "text/plain;charset=utf-8",
      };
    }
    return {
      ok: true,
      format: "txt",
      content: track.cues
        .map((cue) => cue.text.replace(/\r\n?/g, "\n").trim())
        .filter(Boolean)
        .join("\n"),
      mimeType: "text/plain;charset=utf-8",
    };
  }

  if (
    track.timing !== "timed" ||
    track.generated?.timingProvenance === "unavailable" ||
    secondary?.generated?.timingProvenance === "unavailable"
  ) {
    return {
      ok: false,
      format,
      error: "untimed_track",
      message:
        "Untimed subtitle text cannot be serialized as SRT or WebVTT without fabricating timestamps.",
    };
  }
  if (track.cues.length === 0) {
    return {
      ok: false,
      format,
      error: "empty_track",
      message: "Cannot serialize an empty timed track.",
    };
  }

  const secondaryCues =
    secondary && secondary.timing === "timed" ? secondary.cues : undefined;
  const blocks: string[] = [];

  for (let index = 0; index < track.cues.length; index += 1) {
    const cue = track.cues[index];
    if (!cue) continue;
    if (!isValidTimestampMs(cue.startMs)) {
      return {
        ok: false,
        format,
        error: "invalid_cue_timing",
        cueId: cue.id,
        message: `Cue "${cue.id}" has an invalid start timestamp.`,
      };
    }
    if (cue.endMs === null) {
      return {
        ok: false,
        format,
        error: "missing_end_timestamp",
        cueId: cue.id,
        message: `Cue "${cue.id}" has no end timestamp and cannot be serialized without inventing timing.`,
      };
    }
    if (!isValidTimestampMs(cue.endMs) || cue.endMs < cue.startMs) {
      return {
        ok: false,
        format,
        error: "invalid_cue_timing",
        cueId: cue.id,
        message: `Cue "${cue.id}" has an invalid end timestamp.`,
      };
    }
    const payload = normalizeCueBlockText(
      combineCueText(cue.text, secondaryCues?.[index]?.text, separator),
    );
    if (format === "srt") {
      blocks.push(
        `${index + 1}\n${formatSrtTimestamp(cue.startMs)} --> ${formatSrtTimestamp(cue.endMs)}\n${payload}`,
      );
    } else {
      blocks.push(
        `${formatVttTimestamp(cue.startMs)} --> ${formatVttTimestamp(cue.endMs)}\n${escapeVttText(payload)}`,
      );
    }
  }

  if (format === "srt") {
    return {
      ok: true,
      format: "srt",
      content: `${blocks.join("\n\n")}\n`,
      mimeType: "application/x-subrip;charset=utf-8",
    };
  }

  const headerLines = ["WEBVTT"];
  const safeLanguage = normalizeLanguageTag(track.language);
  if (options?.includeVttLanguageHeader !== false && safeLanguage) {
    headerLines.push(`Language: ${safeLanguage}`);
  }
  const generatedMeta = track.generated ?? secondary?.generated;
  const noteBlock =
    generatedMeta && generatedMeta.timingProvenance === "approximate"
      ? `NOTE FrilSub generated subtitles (approximate timing, ${generatedMeta.timingBasis})\n\n`
      : "";
  return {
    ok: true,
    format: "vtt",
    content: `${headerLines.join("\n")}\n\n${noteBlock}${blocks.join("\n\n")}\n`,
    mimeType: "text/vtt;charset=utf-8",
  };
}

export function subtitleExportFilename(
  filename: string,
  format: SubtitleExportFormat,
  tag?: string,
): string {
  const safeBase =
    [...filename.normalize("NFKC")]
      .filter(
        (character) =>
          character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127,
      )
      .join("")
      .replace(/[\\/:*?"<>|]/g, "_")
      .replace(/\.{2,}/g, ".")
      .replace(/^\.+|\.+$/g, "")
      .replace(/\.[a-z\d]+$/i, "")
      .trim()
      .slice(0, 100) || "subtitle";
  const safeTag = tag
    ?.trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return safeTag ? `${safeBase}.${safeTag}.${format}` : `${safeBase}.${format}`;
}
