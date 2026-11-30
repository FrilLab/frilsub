import { describe, expect, it } from "vitest";
import {
  countCodePoints,
  detectSubtitle,
  filenameFor,
} from "../lib/subtitles/detector";

describe("subtitle detection", () => {
  it("detects SRT and VTT URLs and preserves query strings", () => {
    expect(
      detectSubtitle("https://media.example/subs/movie.srt?token=secret")
        ?.format,
    ).toBe("srt");
    expect(
      detectSubtitle("https://media.example/movie.vtt?lang=ko")?.format,
    ).toBe("vtt");
  });
  it("detects timedtext endpoints without an extension", () => {
    expect(
      detectSubtitle("https://www.youtube.com/api/timedtext?v=abc&fmt=json3")
        ?.format,
    ).toBe("json");
    expect(
      detectSubtitle("https://captions.example/timedtext?lang=en")?.format,
    ).toBe("unknown");
  });
  it("detects subtitle content types but ignores unrelated JSON/XML APIs", () => {
    expect(
      detectSubtitle("https://cdn.example/caption?id=1", "text/vtt")?.format,
    ).toBe("vtt");
    expect(
      detectSubtitle("https://api.example/v1/data", "application/json"),
    ).toBeNull();
    expect(
      detectSubtitle("https://api.example/v1/data", "application/xml"),
    ).toBeNull();
    expect(
      detectSubtitle("https://site.example/subtitle?id=1", "application/json")
        ?.format,
    ).toBe("json");
    expect(detectSubtitle("https://site.example/api/data.json")).toBeNull();
    expect(detectSubtitle("https://site.example/captions.json")?.format).toBe(
      "json",
    );
    expect(
      detectSubtitle(
        "https://site.example/health",
        "text/plain; charset=utf-8",
      ),
    ).toBeNull();
    expect(
      detectSubtitle(
        "https://site.example/timedtext",
        "text/plain; charset=utf-8",
      )?.format,
    ).toBe("unknown");
  });
  it("rejects caption button assets even without response headers", () => {
    for (const path of [
      "btn_caption.png",
      "btn_caption_f.png",
      "caption.svg",
    ]) {
      const url = `https://site.example/assets/${path}`;
      expect(detectSubtitle(url, "image/png")).toBeNull();
      expect(detectSubtitle(url)).toBeNull();
      expect(detectSubtitle(url, "application/octet-stream")).toBeNull();
    }
    expect(
      detectSubtitle("https://site.example/caption.js", "text/plain"),
    ).toBeNull();
    expect(
      detectSubtitle("https://site.example/subtitle.vtt", "text/html"),
    ).toBeNull();
    expect(
      detectSubtitle("https://site.example/caption", "text/plain"),
    ).toBeNull();
    expect(
      detectSubtitle("https://caption.example/api/data", "application/json"),
    ).toBeNull();
  });
  it("does not treat arbitrary endpoints or non-HTTP URLs as subtitles", () => {
    expect(detectSubtitle("https://site.example/api?format=json")).toBeNull();
    expect(detectSubtitle("file:///tmp/a.srt")).toBeNull();
  });
});

describe("file and character utilities", () => {
  it("uses safe format extensions for extensionless endpoints", () => {
    expect(filenameFor("timedtext", "json")).toBe("timedtext.json");
    expect(filenameFor("../bad:name", "vtt")).toBe("_bad_name.vtt");
  });
  it("counts Unicode code points", () => {
    expect(countCodePoints("A😀か")).toBe(3);
  });
});
