import { describe, expect, it } from "vitest";
import { buildExportFile } from "../lib/subtitles/export-file";
import { createUntimedSubtitleTrack } from "../lib/subtitles/serializer";
import type { SubtitleTrack } from "../types/subtitle";

const untimed = createUntimedSubtitleTrack({
  id: "memo",
  text: "Line",
  language: "en",
});
const timed = (texts: string[], language: string): SubtitleTrack => ({
  id: language,
  origin: "generated",
  timing: "timed",
  format: "vtt",
  language,
  plainText: texts.join("\n"),
  diagnostics: [],
  cues: texts.map((text, index) => ({
    id: `c${index}`,
    sourceIndex: index,
    startMs: index * 1000,
    endMs: index * 1000 + 900,
    text,
  })),
});
const base = {
  original: timed(["One", "Two"], "en"),
  format: "srt",
  sourceName: "clip.mp4",
  targetLanguage: "ko",
  generated: true,
  edited: false,
  partial: false,
} as const;

describe("exported subtitle file", () => {
  it("names what it holds", () => {
    expect(buildExportFile(base)?.filename).toBe("clip.generated.srt");
    expect(
      buildExportFile({
        ...base,
        translated: timed(["하나"], "ko"),
        partial: true,
      })?.filename,
    ).toBe("clip.generated-ko-partial.srt");
    expect(buildExportFile({ ...base, generated: false })?.filename).toBe(
      "clip.original.srt",
    );
  });

  it("leaves out cues that are not translated yet", () => {
    const file = buildExportFile({
      ...base,
      translated: timed(["하나", ""], "ko"),
    });
    expect(file?.content).toContain("하나");
    expect(file?.content).not.toContain("00:00:01,000 -->");
  });

  it("has no timed file without times", () => {
    const original = { ...base, original: untimed };
    expect(buildExportFile(original)).toBeNull();
    expect(buildExportFile({ ...original, format: "txt" })?.content).toContain(
      "Line",
    );
  });
});
