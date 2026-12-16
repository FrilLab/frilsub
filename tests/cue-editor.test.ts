import { describe, expect, it } from "vitest";
import {
  buildEditedTimedTrack,
  createCueEditorSession,
  formatEditableTimestamp,
  hasCueEdits,
  isCueModified,
  parseEditableTimestamp,
  revertAllCues,
  revertCue,
  updateCueField,
  validateCueEditorSession,
} from "../lib/subtitles/cue-editor";
import {
  parseSubtitleTrack,
  readOriginalSubtitleBytes,
} from "../lib/subtitles/parser";
import { serializeSubtitleTrack } from "../lib/subtitles/serializer";
import { buildOverlayCues } from "../lib/video/overlay";

const SAMPLE_VTT = `WEBVTT
Language: en

00:00:01.000 --> 00:00:03.000
Hello world

00:00:04.000 --> 00:00:06.500
Second line
`;

function loadTimedTrack(raw = SAMPLE_VTT) {
  const bytes = new TextEncoder().encode(raw);
  const parsed = parseSubtitleTrack(raw, "vtt", {
    trackId: "vtt-1",
    filename: "sample.vtt",
    contentType: "text/vtt",
    originalBytes: bytes,
  });
  if (parsed.kind !== "timed") throw new Error("Expected timed track");
  return { track: parsed.track, originalBytes: bytes };
}

describe("timed subtitle cue editor (#67)", () => {
  it("parses and formats editable timestamps strictly", () => {
    expect(parseEditableTimestamp("00:01:02.345")).toBe(62_345);
    expect(parseEditableTimestamp("00:01:02,345")).toBe(62_345);
    expect(parseEditableTimestamp("01:02.345")).toBe(62_345);
    expect(parseEditableTimestamp(" 02:00:00.000 ")).toBe(7_200_000);
    expect(parseEditableTimestamp("")).toBeNull();
    expect(parseEditableTimestamp("-00:00:01.000")).toBeNull();
    expect(parseEditableTimestamp("00:60:00.000")).toBeNull();
    expect(parseEditableTimestamp("00:00:60.000")).toBeNull();
    expect(parseEditableTimestamp("not-a-time")).toBeNull();

    expect(formatEditableTimestamp(62_345)).toBe("00:01:02.345");
    expect(formatEditableTimestamp(null)).toBe("");
  });

  it("edits cue text and timestamps as derived data while keeping originals immutable", () => {
    const { track, originalBytes } = loadTimedTrack();
    let session = createCueEditorSession(track);
    expect(hasCueEdits(session)).toBe(false);

    session = updateCueField(session, "cue-0", "startText", "00:00:01.250");
    session = updateCueField(session, "cue-0", "endText", "00:00:03.500");
    session = updateCueField(
      session,
      "cue-0",
      "text",
      "안녕하세요 🌍 Hello edited",
    );

    expect(hasCueEdits(session)).toBe(true);
    expect(isCueModified(session, "cue-0")).toBe(true);
    expect(isCueModified(session, "cue-1")).toBe(false);

    const built = buildEditedTimedTrack(session);
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    expect(built.edited).toBe(true);
    expect(built.track.edited).toBe(true);
    expect(built.track.cues[0]).toMatchObject({
      id: "cue-0",
      startMs: 1250,
      endMs: 3500,
      text: "안녕하세요 🌍 Hello edited",
    });
    expect(built.track.plainText).toBe(
      "안녕하세요 🌍 Hello edited\nSecond line",
    );

    // Original track and original bytes remain completely untouched.
    expect(track.cues[0]).toMatchObject({
      startMs: 1000,
      endMs: 3000,
      text: "Hello world",
    });
    expect(readOriginalSubtitleBytes(built.track.original)).toEqual(
      originalBytes,
    );

    // Edited track flows directly into SRT/VTT/TXT export and video overlay.
    const srt = serializeSubtitleTrack(built.track, "srt");
    expect(srt.ok).toBe(true);
    if (srt.ok) {
      expect(srt.content).toContain("00:00:01,250 --> 00:00:03,500");
      expect(srt.content).toContain("안녕하세요 🌍 Hello edited");
    }
    const overlay = buildOverlayCues(built.track);
    expect(overlay?.[0]).toEqual({
      startMs: 1250,
      endMs: 3500,
      text: "안녕하세요 🌍 Hello edited",
    });
  });

  it("reverts individual cues and full tracks cleanly", () => {
    const { track } = loadTimedTrack();
    let session = createCueEditorSession(track);
    session = updateCueField(session, "cue-0", "text", "Changed 1");
    session = updateCueField(session, "cue-1", "text", "Changed 2");
    expect(hasCueEdits(session)).toBe(true);

    session = revertCue(session, "cue-0");
    expect(isCueModified(session, "cue-0")).toBe(false);
    expect(isCueModified(session, "cue-1")).toBe(true);

    session = revertAllCues(session);
    expect(hasCueEdits(session)).toBe(false);
    const built = buildEditedTimedTrack(session);
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(built.edited).toBe(false);
      expect(built.track).toBe(track);
    }
  });

  it("blocks invalid timestamps and end-before-start without fabricating timing", () => {
    const { track } = loadTimedTrack();
    let session = createCueEditorSession(track);
    session = updateCueField(session, "cue-0", "startText", "bad-time");
    session = updateCueField(session, "cue-1", "endText", "00:00:02.000");

    const built = buildEditedTimedTrack(session);
    expect(built.ok).toBe(false);
    expect(built.validation.hasErrors).toBe(true);
    expect(built.validation.errorCount).toBe(2);
    expect(
      built.validation.issuesByCueId["cue-0"]?.map((i) => i.code),
    ).toContain("invalid_start");
    expect(
      built.validation.issuesByCueId["cue-1"]?.map((i) => i.code),
    ).toContain("end_before_start");
  });

  it("detects overlaps, out-of-order cues, blank cues, and missing end times deliberately", () => {
    const { track } = loadTimedTrack();
    let session = createCueEditorSession(track);
    // Overlap: cue-1 starts at 2.5s while cue-0 ends at 3.0s
    session = updateCueField(session, "cue-1", "startText", "00:00:02.500");
    // Blank text on cue-0
    session = updateCueField(session, "cue-0", "text", "   ");
    const overlapSummary = validateCueEditorSession(session);
    expect(overlapSummary.hasErrors).toBe(false);
    expect(overlapSummary.overlapCount).toBe(1);
    expect(overlapSummary.blankCount).toBe(1);

    // Out-of-order: cue-1 starts before cue-0
    session = updateCueField(session, "cue-1", "startText", "00:00:00.500");
    // Missing end time on cue-0 (preserved as null, never fabricated)
    session = updateCueField(session, "cue-0", "endText", "");
    const built = buildEditedTimedTrack(session);
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    expect(built.validation.outOfOrderCount).toBe(1);
    expect(built.validation.missingEndCount).toBe(1);
    expect(built.track.cues[0]?.id).toBe("cue-1");
    expect(built.track.cues[1]?.id).toBe("cue-0");
    expect(built.track.cues[1]?.endMs).toBeNull();
    expect(built.track.diagnostics.map((d) => d.code)).toContain(
      "reordered_cues",
    );
    expect(built.track.diagnostics.map((d) => d.code)).toContain(
      "missing_end_timestamp",
    );

    // Serializer must still reject SRT/VTT export when endMs is null.
    const srt = serializeSubtitleTrack(built.track, "srt");
    expect(srt.ok).toBe(false);
  });
});
