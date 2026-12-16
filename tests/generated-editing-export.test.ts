import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearTabGeneratedTranscripts,
  getTabGeneratedTranscripts,
  MAX_GENERATED_PER_TAB,
  MAX_GENERATED_TRACK_CHARS,
  removeGeneratedTranscript,
  revertGeneratedTranscriptEdit,
  saveGeneratedTranscript,
  updateGeneratedTranscriptEdit,
} from "../lib/stt/history";
import {
  buildEditedTimedTrack,
  createCueEditorSession,
  updateCueField,
} from "../lib/subtitles/cue-editor";
import {
  createDerivedTimedTrack,
  createUntimedSubtitleTrack,
  serializeSubtitleTrack,
} from "../lib/subtitles/serializer";
import type { SubtitleTimingProvenance } from "../types/subtitle";

function makeGeneratedTimedTrack(
  id: string,
  timingProvenance: Exclude<SubtitleTimingProvenance, "source"> = "accurate",
  text = "Recognized speech line",
) {
  const result = createDerivedTimedTrack({
    id,
    origin: "generated",
    language: "en",
    generated: {
      engineId: "test-engine",
      sourceAudioId: "audio-1",
      sourceAudioName: "talk.mp3",
      sourceType: "detected-resource",
      timingProvenance,
      timingBasis: "media-time",
      timelineOffsetMs: 2_000,
      partialFailureCount: 0,
      generatedAt: 100,
    },
    cues: [
      {
        id: "gen-cue-0",
        startMs: 2_000,
        endMs: 4_500,
        text,
      },
    ],
  });
  if (!result.ok) throw new Error(result.error);
  return result.track;
}

describe("generated subtitle editing, history, and export (#74)", () => {
  const session = new Map<string, unknown>();

  beforeEach(() => {
    session.clear();
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          get: vi.fn(async (key: string) =>
            session.has(key) ? { [key]: session.get(key) } : {},
          ),
          set: vi.fn(async (values: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(values)) session.set(k, v);
          }),
          remove: vi.fn(async (key: string) => {
            session.delete(key);
          }),
        },
      },
    });
  });

  it("edits generated tracks via the shared cue editor while keeping the recognized transcript separate in session history", async () => {
    const recognized = makeGeneratedTimedTrack("gen-1", "accurate");
    const saved = await saveGeneratedTranscript(1, recognized, "talk.mp3.vtt");
    expect(saved).not.toBeNull();

    let editor = createCueEditorSession(recognized);
    editor = updateCueField(editor, "gen-cue-0", "text", "Edited speech line");
    editor = updateCueField(editor, "gen-cue-0", "endText", "00:00:05.000");
    const built = buildEditedTimedTrack(editor);
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    const updated = await updateGeneratedTranscriptEdit(
      1,
      recognized.id,
      built.track,
    );
    expect(updated?.recognizedTrack.plainText).toBe("Recognized speech line");
    expect(updated?.editedTrack?.plainText).toBe("Edited speech line");
    expect(updated?.recognizedTrack.original).toBeUndefined();

    // Revert restores clean state without mutating recognizedTrack.
    const reverted = await revertGeneratedTranscriptEdit(1, recognized.id);
    expect(reverted?.editedTrack).toBeUndefined();
    expect(reverted?.recognizedTrack.plainText).toBe("Recognized speech line");

    await removeGeneratedTranscript(1, recognized.id);
    expect(await getTabGeneratedTranscripts(1)).toEqual([]);
  });

  it("enforces tab isolation, history caps, and text size bounds", async () => {
    for (let i = 0; i < MAX_GENERATED_PER_TAB + 3; i += 1) {
      await saveGeneratedTranscript(
        1,
        makeGeneratedTimedTrack(`gen-${i}`),
        `clip-${i}.vtt`,
      );
    }
    const tab1 = await getTabGeneratedTranscripts(1);
    expect(tab1).toHaveLength(MAX_GENERATED_PER_TAB);

    // Oversized transcript rejected cleanly.
    const huge = createUntimedSubtitleTrack({
      id: "gen-huge",
      origin: "generated",
      text: "a".repeat(MAX_GENERATED_TRACK_CHARS + 1),
    });
    expect(await saveGeneratedTranscript(1, huge, "huge.vtt")).toBeNull();

    // Tab isolation & navigation cleanup.
    await saveGeneratedTranscript(
      2,
      makeGeneratedTimedTrack("tab2-gen"),
      "b.vtt",
    );
    await clearTabGeneratedTranscripts(1);
    expect(await getTabGeneratedTranscripts(1)).toEqual([]);
    expect((await getTabGeneratedTranscripts(2)).map((r) => r.id)).toEqual([
      "tab2-gen",
    ]);
  });

  it("discloses approximate timing in VTT and blocks SRT/VTT when reliable timing is unavailable", () => {
    const approx = makeGeneratedTimedTrack("gen-approx", "approximate");
    const vtt = serializeSubtitleTrack(approx, "vtt");
    expect(vtt.ok).toBe(true);
    if (vtt.ok) {
      expect(vtt.content).toContain(
        "NOTE FrilSub generated subtitles (approximate timing, media-time)",
      );
      expect(vtt.content).toContain("00:00:02.000 --> 00:00:04.500");
    }

    const srt = serializeSubtitleTrack(approx, "srt");
    expect(srt.ok).toBe(true);
    if (srt.ok) {
      expect(srt.content).toContain("00:00:02,000 --> 00:00:04,500");
    }

    // Reliable timing unavailable -> block SRT/VTT, allow TXT!
    const unavailable = makeGeneratedTimedTrack("gen-no-timing", "unavailable");
    expect(serializeSubtitleTrack(unavailable, "srt").ok).toBe(false);
    expect(serializeSubtitleTrack(unavailable, "vtt").ok).toBe(false);
    const txt = serializeSubtitleTrack(unavailable, "txt");
    expect(txt.ok).toBe(true);
    if (txt.ok) {
      expect(txt.content).toBe("Recognized speech line");
    }
  });
});
