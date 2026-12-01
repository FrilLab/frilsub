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
    ).toBe("json3");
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
  it("detects additional dedicated subtitle file extensions", () => {
    for (const format of [
      "json3",
      "srv1",
      "srv2",
      "srv3",
      "smi",
      "sami",
      "sbv",
      "itt",
      "scc",
      "mpsub",
      "ttml",
      "dfxp",
      "ass",
      "ssa",
    ]) {
      expect(
        detectSubtitle(`https://cdn.example/track.${format}?lang=ko`)?.format,
      ).toBe(format);
      expect(
        detectSubtitle(`https://cdn.example/track.${format}`, "text/plain")
          ?.format,
      ).toBe(format);
    }
  });

  it("preserves exact timedtext query formats and rejects unrelated APIs", () => {
    for (const format of ["json3", "srv1", "srv2", "srv3", "ttml", "vtt"]) {
      expect(
        detectSubtitle(
          `https://www.youtube.com/api/timedtext?fmt=${format}`,
          format === "json3" ? "application/json" : "text/xml",
        )?.format,
      ).toBe(format);
    }
    expect(
      detectSubtitle("https://site.example/api/data?fmt=json3"),
    ).toBeNull();
    expect(
      detectSubtitle("https://site.example/caption.png?fmt=json3"),
    ).toBeNull();
    expect(
      detectSubtitle("https://site.example/caption?fmt=constructor"),
    ).toBeNull();
  });

  it("recognizes subtitle MIME aliases on extensionless endpoints", () => {
    const url = "https://cdn.example/track";
    expect(detectSubtitle(url, "text/x-subrip")?.format).toBe("srt");
    expect(detectSubtitle(url, "application/x-ass")?.format).toBe("ass");
    expect(detectSubtitle(url, "text/x-sami")?.format).toBe("sami");
    expect(detectSubtitle(url, "application/x-subviewer")?.format).toBe("sbv");
    expect(detectSubtitle(url, "application/vnd.dece.ttml+xml")?.format).toBe(
      "ttml",
    );
    expect(detectSubtitle(url, "application/x-scc")?.format).toBe("scc");
    expect(detectSubtitle(url, "application/json")).toBeNull();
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
  it("rejects streaming manifests and media segments with misleading MIME", () => {
    for (const path of ["captions.m3u8", "captions.mpd", "captions.m4s"]) {
      expect(
        detectSubtitle(`https://cdn.example/${path}`, "text/vtt"),
      ).toBeNull();
    }
  });
  it("does not treat arbitrary endpoints or non-HTTP URLs as subtitles", () => {
    expect(detectSubtitle("https://site.example/api?format=json")).toBeNull();
    expect(detectSubtitle("file:///tmp/a.srt")).toBeNull();
  });
});

describe("file and character utilities", () => {
  it("uses safe format extensions for extensionless endpoints", () => {
    expect(filenameFor("timedtext", "json")).toBe("timedtext.json");
    expect(filenameFor("timedtext", "json3")).toBe("timedtext.json3");
    expect(filenameFor("timedtext", "srv3")).toBe("timedtext.srv3");
    expect(filenameFor("track.smi", "smi")).toBe("track.smi");
    expect(filenameFor("track.itt", "itt")).toBe("track.itt");
    expect(filenameFor("../bad:name", "vtt")).toBe("_bad_name.vtt");
  });
  it("counts Unicode code points", () => {
    expect(countCodePoints("A😀か")).toBe(3);
  });
});
