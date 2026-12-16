import { describe, expect, it, vi } from "vitest";
import {
  detectSubtitleLanguage,
  languageSample,
} from "../lib/ai/subtitle-language";

describe("subtitle language detection", () => {
  it("samples long input from multiple positions and keeps Unicode intact", () => {
    const sample = languageSample("😀".repeat(6000));
    expect(Array.from(sample).length).toBeLessThanOrEqual(3002);
    expect(sample).not.toContain("\uFFFD");
  });
  it("uses an explicitly prepared detector, respects confidence and disposes it", async () => {
    const destroy = vi.fn();
    const scope = {
      document: {},
      LanguageDetector: {
        availability: async () => "available" as const,
        create: async () => ({
          detect: async () => [{ detectedLanguage: "ko-KR", confidence: 0.95 }],
          destroy,
        }),
      },
    };
    expect(
      await detectSubtitleLanguage("안녕하세요", {
        signal: new AbortController().signal,
        scope,
      }),
    ).toBe("ko");
    expect(destroy).toHaveBeenCalled();
  });
});
