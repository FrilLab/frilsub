import { describe, expect, it, vi } from "vitest";
import { translateSubtitleTrack } from "../lib/ai/translation-job";
import { createDerivedTimedTrack } from "../lib/subtitles/serializer";

describe("track translation", () => {
  it("isolates failures, preserves cue times and destroys the session", async () => {
    const source = createDerivedTimedTrack({
      id: "a",
      origin: "generated",
      cues: [
        { id: "x", startMs: 10, endMs: 20, text: "one" },
        { id: "y", startMs: 25, endMs: 30, text: "two" },
      ],
    });
    if (!source.ok) throw new Error("fixture");
    const destroy = vi.fn();
    const scope = {
      document: {},
      Translator: {
        availability: async () => "available" as const,
        create: async () => ({
          translate: vi
            .fn()
            .mockResolvedValueOnce("하나")
            .mockRejectedValueOnce(new Error("failed")),
          destroy,
        }),
      },
    };
    const result = await translateSubtitleTrack(
      source.track,
      { sourceLanguage: "en", targetLanguage: "ko" },
      { scope, signal: new AbortController().signal },
    );
    expect(result.failedIds).toEqual(["y"]);
    expect(result.track.timing).toBe("timed");
    if (result.track.timing === "timed")
      expect(result.track.cues).toMatchObject([
        { id: "x", startMs: 10, endMs: 20, text: "하나" },
        { id: "y", startMs: 25, endMs: 30, text: "" },
      ]);
    expect(source.track.cues[0]?.text).toBe("one");
    expect(destroy).toHaveBeenCalled();
  });
});
