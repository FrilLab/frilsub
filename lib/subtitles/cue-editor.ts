import type {
  SubtitleDiagnostic,
  TimedSubtitleCue,
  TimedSubtitleTrack,
} from "../../types/subtitle";
import { formatVttTimestamp } from "./serializer";

const MAX_HOURS = Math.floor(Number.MAX_SAFE_INTEGER / 3_600_000);
const MAX_CUE_TEXT_LENGTH = 16_384;

export type CueValidationCode =
  | "invalid_start"
  | "invalid_end"
  | "end_before_start"
  | "zero_duration"
  | "missing_end"
  | "blank_text"
  | "out_of_order"
  | "overlap";

export type CueValidationSeverity = "error" | "warning";

export interface CueValidationIssue {
  readonly cueId: string;
  readonly code: CueValidationCode;
  readonly severity: CueValidationSeverity;
}

export interface EditableCueDraft {
  readonly id: string;
  readonly sourceIndex: number;
  readonly sourceCueId?: string;
  readonly startText: string;
  readonly endText: string;
  readonly startMs: number | null;
  readonly endMs: number | null;
  readonly text: string;
}

export interface CueEditorSession {
  readonly originalTrack: TimedSubtitleTrack;
  readonly cues: readonly EditableCueDraft[];
}

export interface CueValidationSummary {
  readonly hasErrors: boolean;
  readonly issues: readonly CueValidationIssue[];
  readonly issuesByCueId: Readonly<
    Record<string, readonly CueValidationIssue[]>
  >;
  readonly errorCount: number;
  readonly warningCount: number;
  readonly overlapCount: number;
  readonly outOfOrderCount: number;
  readonly blankCount: number;
  readonly missingEndCount: number;
}

export type BuildEditedTrackResult =
  | {
      readonly ok: true;
      readonly track: TimedSubtitleTrack;
      readonly edited: boolean;
      readonly validation: CueValidationSummary;
    }
  | {
      readonly ok: false;
      readonly validation: CueValidationSummary;
    };

export function formatEditableTimestamp(ms: number | null): string {
  if (ms === null || !Number.isSafeInteger(ms) || ms < 0) return "";
  return formatVttTimestamp(ms);
}

/**
 * Parses editable timestamp inputs in HH:MM:SS.mmm, HH:MM:SS,mmm, MM:SS.mmm,
 * or MM:SS,mmm format into non-negative integer milliseconds.
 */
export function parseEditableTimestamp(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = /^(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})$/.exec(trimmed);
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
    seconds >= 60 ||
    millis >= 1000
  ) {
    return null;
  }
  const total = hours * 3_600_000 + minutes * 60_000 + seconds * 1_000 + millis;
  return Number.isSafeInteger(total) ? total : null;
}

function toEditableCue(cue: TimedSubtitleCue): EditableCueDraft {
  return {
    id: cue.id,
    sourceIndex: cue.sourceIndex,
    ...(cue.sourceCueId ? { sourceCueId: cue.sourceCueId } : {}),
    startText: formatEditableTimestamp(cue.startMs),
    endText: formatEditableTimestamp(cue.endMs),
    startMs: cue.startMs,
    endMs: cue.endMs,
    text: cue.text,
  };
}

export function createCueEditorSession(
  originalTrack: TimedSubtitleTrack,
): CueEditorSession {
  return {
    originalTrack,
    cues: originalTrack.cues.map(toEditableCue),
  };
}

export function updateCueField(
  session: CueEditorSession,
  cueId: string,
  field: "startText" | "endText" | "text",
  value: string,
): CueEditorSession {
  return {
    ...session,
    cues: session.cues.map((cue) => {
      if (cue.id !== cueId) return cue;
      if (field === "startText") {
        return {
          ...cue,
          startText: value,
          startMs: parseEditableTimestamp(value),
        };
      }
      if (field === "endText") {
        const trimmed = value.trim();
        return {
          ...cue,
          endText: value,
          endMs: trimmed ? parseEditableTimestamp(value) : null,
        };
      }
      return {
        ...cue,
        text: value.replace(/\r\n?/g, "\n").slice(0, MAX_CUE_TEXT_LENGTH),
      };
    }),
  };
}

export function revertCue(
  session: CueEditorSession,
  cueId: string,
): CueEditorSession {
  const original = session.originalTrack.cues.find((cue) => cue.id === cueId);
  if (!original) return session;
  return {
    ...session,
    cues: session.cues.map((cue) =>
      cue.id === cueId ? toEditableCue(original) : cue,
    ),
  };
}

export function revertAllCues(session: CueEditorSession): CueEditorSession {
  return createCueEditorSession(session.originalTrack);
}

const originalCueIndexCache = new WeakMap<
  TimedSubtitleTrack,
  ReadonlyMap<string, TimedSubtitleCue>
>();

const sessionCueIndexCache = new WeakMap<
  CueEditorSession,
  ReadonlyMap<string, EditableCueDraft>
>();

function getOriginalCueById(
  track: TimedSubtitleTrack,
  cueId: string,
): TimedSubtitleCue | undefined {
  let index = originalCueIndexCache.get(track);
  if (!index) {
    const map = new Map<string, TimedSubtitleCue>();
    for (const cue of track.cues) map.set(cue.id, cue);
    originalCueIndexCache.set(track, map);
    index = map;
  }
  return index.get(cueId);
}

function getSessionCueById(
  session: CueEditorSession,
  cueId: string,
): EditableCueDraft | undefined {
  let index = sessionCueIndexCache.get(session);
  if (!index) {
    const map = new Map<string, EditableCueDraft>();
    for (const cue of session.cues) map.set(cue.id, cue);
    sessionCueIndexCache.set(session, map);
    index = map;
  }
  return index.get(cueId);
}

function cueDiffersFromOriginal(
  current: EditableCueDraft,
  original: TimedSubtitleCue,
): boolean {
  return (
    current.startText !== formatEditableTimestamp(original.startMs) ||
    current.endText !== formatEditableTimestamp(original.endMs) ||
    current.text !== original.text
  );
}

export function isCueModified(
  session: CueEditorSession,
  cueId: string,
): boolean {
  const original = getOriginalCueById(session.originalTrack, cueId);
  const current = getSessionCueById(session, cueId);
  if (!original || !current) return false;
  return cueDiffersFromOriginal(current, original);
}

export function hasCueEdits(session: CueEditorSession): boolean {
  const originals = session.originalTrack.cues;
  for (let i = 0; i < session.cues.length; i += 1) {
    const current = session.cues[i];
    if (!current) continue;
    const positional = originals[i];
    const original =
      positional && positional.id === current.id
        ? positional
        : getOriginalCueById(session.originalTrack, current.id);
    if (original && cueDiffersFromOriginal(current, original)) return true;
  }
  return false;
}

export function validateCueEditorSession(
  session: CueEditorSession,
): CueValidationSummary {
  const issues: CueValidationIssue[] = [];
  const issuesByCueId: Record<string, CueValidationIssue[]> = {};
  let errorCount = 0;
  let warningCount = 0;
  let overlapCount = 0;
  let outOfOrderCount = 0;
  let blankCount = 0;
  let missingEndCount = 0;

  const pushIssue = (issue: CueValidationIssue) => {
    issues.push(issue);
    const list = issuesByCueId[issue.cueId] ?? [];
    list.push(issue);
    issuesByCueId[issue.cueId] = list;
    if (issue.severity === "error") errorCount += 1;
    else warningCount += 1;
  };

  let previousStartMs: number | null = null;
  let previousEndMs: number | null = null;

  for (const cue of session.cues) {
    const startValid = cue.startMs !== null;
    if (!startValid) {
      pushIssue({
        cueId: cue.id,
        code: "invalid_start",
        severity: "error",
      });
    }

    const hasEndInput = cue.endText.trim().length > 0;
    const endInvalid = hasEndInput && cue.endMs === null;
    if (endInvalid) {
      pushIssue({
        cueId: cue.id,
        code: "invalid_end",
        severity: "error",
      });
    } else if (!hasEndInput) {
      missingEndCount += 1;
      pushIssue({
        cueId: cue.id,
        code: "missing_end",
        severity: "warning",
      });
    }

    if (cue.startMs !== null && cue.endMs !== null) {
      if (cue.endMs < cue.startMs) {
        pushIssue({
          cueId: cue.id,
          code: "end_before_start",
          severity: "error",
        });
      } else if (cue.endMs === cue.startMs) {
        pushIssue({
          cueId: cue.id,
          code: "zero_duration",
          severity: "warning",
        });
      }
    }

    if (cue.text.trim().length === 0) {
      blankCount += 1;
      pushIssue({
        cueId: cue.id,
        code: "blank_text",
        severity: "warning",
      });
    }

    if (cue.startMs !== null && previousStartMs !== null) {
      if (cue.startMs < previousStartMs) {
        outOfOrderCount += 1;
        pushIssue({
          cueId: cue.id,
          code: "out_of_order",
          severity: "warning",
        });
      } else if (previousEndMs !== null && cue.startMs < previousEndMs) {
        overlapCount += 1;
        pushIssue({
          cueId: cue.id,
          code: "overlap",
          severity: "warning",
        });
      }
    }

    if (cue.startMs !== null) {
      previousStartMs = cue.startMs;
      previousEndMs =
        cue.endMs !== null && cue.endMs >= cue.startMs ? cue.endMs : null;
    }
  }

  return {
    hasErrors: errorCount > 0,
    issues,
    issuesByCueId,
    errorCount,
    warningCount,
    overlapCount,
    outOfOrderCount,
    blankCount,
    missingEndCount,
  };
}

export function buildEditedTimedTrack(
  session: CueEditorSession,
): BuildEditedTrackResult {
  const validation = validateCueEditorSession(session);
  if (validation.hasErrors) {
    return { ok: false, validation };
  }
  const edited = hasCueEdits(session);
  if (!edited) {
    return {
      ok: true,
      track: session.originalTrack,
      edited: false,
      validation,
    };
  }

  const diagnostics: SubtitleDiagnostic[] = [];
  const rawCues: TimedSubtitleCue[] = session.cues.map((cue) => {
    const startMs = cue.startMs ?? 0;
    if (cue.endMs === null) {
      diagnostics.push({
        code: "missing_end_timestamp",
        sourceIndex: cue.sourceIndex,
        message: `Cue "${cue.id}" has no end timestamp.`,
      });
    }
    return {
      id: cue.id,
      sourceIndex: cue.sourceIndex,
      ...(cue.sourceCueId ? { sourceCueId: cue.sourceCueId } : {}),
      startMs,
      endMs: cue.endMs,
      text: cue.text.trim(),
    };
  });

  let outOfOrder = false;
  for (let index = 1; index < rawCues.length; index += 1) {
    const prev = rawCues[index - 1];
    const curr = rawCues[index];
    if (prev && curr && curr.startMs < prev.startMs) {
      outOfOrder = true;
      break;
    }
  }

  const cues = outOfOrder
    ? [...rawCues].sort(
        (left, right) =>
          left.startMs - right.startMs || left.sourceIndex - right.sourceIndex,
      )
    : rawCues;

  if (outOfOrder) {
    diagnostics.push({
      code: "reordered_cues",
      message:
        "Edited cues were normalized into chronological start-time order.",
    });
  }

  const plainText = cues
    .map((cue) => cue.text)
    .filter(Boolean)
    .join("\n");

  const track: TimedSubtitleTrack = {
    ...session.originalTrack,
    edited: true,
    sourceTrackId: session.originalTrack.id,
    plainText,
    cues,
    diagnostics,
  };

  return {
    ok: true,
    track,
    edited: true,
    validation,
  };
}
