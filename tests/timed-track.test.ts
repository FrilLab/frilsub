import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  analyzeSubtitle,
  decodeSubtitleBytes,
  encodeSubtitleBytes,
  normalizeLanguageTag,
  parseSubtitle,
  parseSubtitleTrack,
  readOriginalSubtitleBytes,
} from "../lib/subtitles/parser";
import {
  createDerivedTimedTrack,
  createUntimedSubtitleTrack,
  formatSrtTimestamp,
  formatVttTimestamp,
  serializeSubtitleTrack,
  subtitleExportFilename,
} from "../lib/subtitles/serializer";

const fixturePath = (name: string) =>
  resolve(import.meta.dirname, "fixtures", name);
const readFixtureText = (name: string) =>
  readFileSync(fixturePath(name), "utf8");
const readFixtureBytes = (name: string) =>
  new Uint8Array(readFileSync(fixturePath(name)));

describe("normalized timed subtitle parsing (SRT, WebVTT, JSON3)", () => {
  it("parses multilingual SRT fixture with exact timestamps, overlaps, repeated speech, markup and immutable bytes", () => {
    const raw = readFixtureText("timed-multilingual.srt");
    const bytes = readFixtureBytes("timed-multilingual.srt");
    const originalCopy = new Uint8Array(bytes);

    const parsed = parseSubtitleTrack(raw, "srt", {
      trackId: "entry-srt-1",
      filename: "timed-multilingual.srt",
      contentType: "application/x-subrip",
      language: "en-us",
      originalBytes: bytes,
    });

    // Mutating caller buffer must never alter stored original bytes.
    bytes[0] = 0x00;

    expect(parsed.kind).toBe("timed");
    if (parsed.kind !== "timed") return;
    expect(parsed.text).toBe(parseSubtitle(raw, "srt"));
    expect(parsed.track.id).toBe("entry-srt-1");
    expect(parsed.track.origin).toBe("detected");
    expect(parsed.track.format).toBe("srt");
    expect(parsed.track.language).toBe("en-US");
    expect(parsed.track.diagnostics).toEqual([]);
    expect(parsed.track.cues).toEqual([
      {
        id: "cue-0",
        sourceIndex: 0,
        sourceCueId: "1",
        startMs: 1000,
        endMs: 3500,
        text: "Hello & 안녕\n日本語 테스트 😀",
      },
      {
        id: "cue-1",
        sourceIndex: 1,
        sourceCueId: "2",
        startMs: 2000,
        endMs: 4000,
        text: "Overlapping cue & 1 < 2",
      },
      {
        id: "cue-2",
        sourceIndex: 2,
        sourceCueId: "3",
        startMs: 5000,
        endMs: 6250,
        text: "Wait",
      },
      {
        id: "cue-3",
        sourceIndex: 3,
        sourceCueId: "4",
        startMs: 7000,
        endMs: 8250,
        text: "Wait",
      },
    ]);

    const restored = readOriginalSubtitleBytes(parsed.track.original);
    expect(restored).toEqual(originalCopy);
    if (restored) {
      restored[0] = 0xff;
      expect(readOriginalSubtitleBytes(parsed.track.original)).toEqual(
        originalCopy,
      );
    }

    // Re-parsing produces identical stable cue IDs.
    const reparsed = parseSubtitleTrack(raw, "srt", { trackId: "entry-srt-1" });
    expect(reparsed.kind).toBe("timed");
    if (reparsed.kind === "timed") {
      expect(reparsed.track.cues.map((cue) => cue.id)).toEqual(
        parsed.track.cues.map((cue) => cue.id),
      );
    }
  });

  it("parses WebVTT fixture with header language, short/long timestamps, settings, markup and comments", () => {
    const raw = readFixtureText("timed-features.vtt");
    const parsed = parseSubtitleTrack(raw, "vtt", {
      filename: "timed-features.vtt",
      contentType: "text/vtt",
    });

    expect(parsed.kind).toBe("timed");
    if (parsed.kind !== "timed") return;
    expect(parsed.text).toBe(parseSubtitle(raw, "vtt"));
    expect(parsed.track.language).toBe("ko-KR");
    expect(parsed.track.original?.language).toBe("ko-KR");
    expect(parsed.track.diagnostics).toEqual([]);
    expect(parsed.track.cues).toEqual([
      {
        id: "cue-0",
        sourceIndex: 0,
        sourceCueId: "intro-1",
        startMs: 1000,
        endMs: 3500,
        text: "안녕하세요\nHello world",
      },
      {
        id: "cue-1",
        sourceIndex: 1,
        sourceCueId: "overlap-2",
        startMs: 2500,
        endMs: 5000,
        text: "漢字かんじ <script>",
      },
      {
        id: "cue-2",
        sourceIndex: 2,
        sourceCueId: "repeat-3",
        startMs: 6000,
        endMs: 7000,
        text: "Same line",
      },
      {
        id: "cue-3",
        sourceIndex: 3,
        sourceCueId: "repeat-4",
        startMs: 8000,
        endMs: 9000,
        text: "Same line",
      },
    ]);
  });

  it("parses JSON3 fixture with multi-segment appends, extended duration, overlapping windows and repeated speech", () => {
    const raw = readFixtureText("timed-rolling.json3");
    const parsed = parseSubtitleTrack(raw, "json3", {
      filename: "timed-rolling.json3",
    });

    expect(parsed.kind).toBe("timed");
    if (parsed.kind !== "timed") return;
    expect(parsed.text).toBe(parseSubtitle(raw, "json3"));
    expect(parsed.track.format).toBe("json3");
    expect(parsed.track.diagnostics).toEqual([]);
    expect(parsed.track.cues).toEqual([
      {
        id: "cue-0",
        sourceIndex: 0,
        startMs: 1000,
        endMs: 4500,
        text: "Hello world\n안녕 😀",
      },
      {
        id: "cue-1",
        sourceIndex: 1,
        startMs: 2500,
        endMs: 5500,
        text: "日本語の字幕",
      },
      {
        id: "cue-2",
        sourceIndex: 2,
        startMs: 6000,
        endMs: 7000,
        text: "Again",
      },
      {
        id: "cue-3",
        sourceIndex: 3,
        startMs: 7500,
        endMs: 8500,
        text: "Again",
      },
    ]);
  });

  it("handles existing sample fixtures without inventing missing end timestamps", () => {
    const srt = parseSubtitleTrack(readFixtureText("sample.srt"), "srt");
    expect(srt.kind).toBe("timed");
    if (srt.kind === "timed") {
      expect(srt.track.cues).toEqual([
        {
          id: "cue-0",
          sourceIndex: 0,
          sourceCueId: "1",
          startMs: 1000,
          endMs: 2500,
          text: "Hello subtitle",
        },
      ]);
    }

    const vtt = parseSubtitleTrack(readFixtureText("sample.vtt"), "vtt");
    expect(vtt.kind).toBe("timed");
    if (vtt.kind === "timed") {
      expect(vtt.track.cues[0]).toMatchObject({
        startMs: 1000,
        endMs: 2500,
        text: "Hello subtitle",
      });
    }

    // sample.json has tStartMs=1000 without dDurationMs: keep endMs=null, never invent duration.
    const json = parseSubtitleTrack(readFixtureText("sample.json"), "json");
    expect(json.kind).toBe("timed");
    if (json.kind === "timed") {
      expect(json.track.cues).toEqual([
        {
          id: "cue-0",
          sourceIndex: 0,
          startMs: 1000,
          endMs: null,
          text: "Hello subtitle",
        },
      ]);
      expect(
        json.track.diagnostics.some(
          (item) => item.code === "missing_end_timestamp",
        ),
      ).toBe(true);
    }

    // sample.xml is TTML (plain-text verified, timed extraction deferred): preserve untimed plain text.
    const xml = parseSubtitleTrack(readFixtureText("sample.xml"), "ttml");
    expect(xml.kind).toBe("untimed");
    if (xml.kind === "untimed") {
      expect(xml.text).toBe("Hello subtitle");
      expect(xml.track.plainText).toBe("Hello subtitle");
      expect(
        xml.track.diagnostics.some((item) => item.code === "untimed_fallback"),
      ).toBe(true);
    }
  });

  it("handles BOM, CRLF, CR line endings, long recordings (>99h) and unknown-format sniffing", () => {
    const crlfSrt =
      "\uFEFF1\r\n100:00:01,000 --> 100:00:02,500\r\nLong video\r\n";
    const parsed = parseSubtitleTrack(crlfSrt, "unknown");
    expect(parsed.kind).toBe("timed");
    if (parsed.kind === "timed") {
      expect(parsed.track.format).toBe("srt");
      expect(parsed.track.original?.format).toBe("unknown");
      expect(parsed.track.cues[0]).toMatchObject({
        startMs: 360_001_000,
        endMs: 360_002_500,
        text: "Long video",
      });
    }

    const vttUnknown = parseSubtitleTrack(
      "WEBVTT\r\r00:00.000 --> 00:01.000\rHello",
      "unknown",
    );
    expect(vttUnknown.kind).toBe("timed");
    if (vttUnknown.kind === "timed") {
      expect(vttUnknown.track.format).toBe("vtt");
      expect(vttUnknown.track.original?.format).toBe("unknown");
    }

    const json3Unknown = parseSubtitleTrack(
      JSON.stringify({
        events: [{ tStartMs: 0, dDurationMs: 500, segs: [{ utf8: "Hi" }] }],
      }),
      "unknown",
    );
    expect(json3Unknown.kind).toBe("timed");
    if (json3Unknown.kind === "timed") {
      expect(json3Unknown.track.format).toBe("json3");
      expect(json3Unknown.track.original?.format).toBe("unknown");
    }
  });
});

describe("malformed timestamps, ordering, untimed fallbacks and thumbnails", () => {
  it("excludes malformed SRT timestamps from timed cues while preserving existing plain-text extraction", () => {
    const raw = readFixtureText("timed-malformed.srt");
    const plain = parseSubtitle(raw, "srt");
    expect(plain).toBe(
      "First valid cue\nReversed range cue\nInvalid seconds cue\nSecond valid cue",
    );

    const parsed = parseSubtitleTrack(raw, "srt");
    expect(parsed.kind).toBe("timed");
    if (parsed.kind !== "timed") return;
    expect(parsed.text).toBe(plain);
    expect(parsed.track.cues).toEqual([
      {
        id: "cue-0",
        sourceIndex: 0,
        sourceCueId: "1",
        startMs: 1000,
        endMs: 2500,
        text: "First valid cue",
      },
      {
        id: "cue-3",
        sourceIndex: 3,
        sourceCueId: "5",
        startMs: 9000,
        endMs: 10500,
        text: "Second valid cue",
      },
    ]);
    const malformedDiagnostics = parsed.track.diagnostics.filter(
      (item) => item.code === "malformed_timestamp",
    );
    // 1 broken syntax block + 2 invalid ranges (reversed, seconds >= 60).
    expect(malformedDiagnostics).toHaveLength(3);
  });

  it("falls back to untimed track when all timestamps are malformed or absent", () => {
    const commaVtt =
      "WEBVTT\n\n00:00:01,000 --> 00:00:02,000\nComma separator is invalid in WebVTT";
    const parsedVtt = parseSubtitleTrack(commaVtt, "vtt");
    expect(parsedVtt.kind).toBe("untimed");
    if (parsedVtt.kind === "untimed") {
      expect(parsedVtt.text).toBe("Comma separator is invalid in WebVTT");
      expect(
        parsedVtt.track.diagnostics.some(
          (item) => item.code === "malformed_timestamp",
        ),
      ).toBe(true);
      expect(
        parsedVtt.track.diagnostics.some(
          (item) => item.code === "untimed_fallback",
        ),
      ).toBe(true);
    }

    const untimedJson3 = JSON.stringify({
      events: [{ segs: [{ utf8: "No timing here" }] }],
    });
    const parsedJson3 = parseSubtitleTrack(untimedJson3, "json3");
    expect(parsedJson3.kind).toBe("untimed");
    if (parsedJson3.kind === "untimed") {
      expect(parsedJson3.text).toBe("No timing here");
      expect(
        parsedJson3.track.diagnostics.some(
          (item) => item.code === "missing_timestamp",
        ),
      ).toBe(true);
    }

    const malformedJson3 = JSON.stringify({
      events: [
        { tStartMs: -10, dDurationMs: 500, segs: [{ utf8: "Negative start" }] },
        { tStartMs: 1000, dDurationMs: -5, segs: [{ utf8: "Negative dur" }] },
        {
          tStartMs: "1000",
          dDurationMs: 500,
          segs: [{ utf8: "String start" }],
        },
        {
          tStartMs: 2000,
          dDurationMs: 1000,
          segs: [{ utf8: "Valid event" }],
        },
      ],
    });
    const mixedJson3 = parseSubtitleTrack(malformedJson3, "json3");
    expect(mixedJson3.kind).toBe("timed");
    if (mixedJson3.kind === "timed") {
      expect(mixedJson3.track.cues).toEqual([
        {
          id: "cue-3",
          sourceIndex: 3,
          startMs: 2000,
          endMs: 3000,
          text: "Valid event",
        },
      ]);
      expect(
        mixedJson3.track.diagnostics.filter(
          (item) => item.code === "malformed_timestamp",
        ),
      ).toHaveLength(3);
    }

    const overflowSrt =
      "1\n999999999999999:00:00,000 --> 999999999999999:00:01,000\nOverflow";
    expect(parseSubtitleTrack(overflowSrt, "srt").kind).toBe("untimed");
  });

  it("normalizes out-of-order cues chronologically while preserving tie order and sourceIndex", () => {
    const outOfOrder = [
      "1",
      "00:00:05,000 --> 00:00:07,000",
      "Later",
      "",
      "2",
      "00:00:01,000 --> 00:00:04,000",
      "Simultaneous A",
      "",
      "3",
      "00:00:01,000 --> 00:00:02,000",
      "Simultaneous B",
    ].join("\n");

    const parsed = parseSubtitleTrack(outOfOrder, "srt");
    expect(parsed.kind).toBe("timed");
    if (parsed.kind !== "timed") return;
    expect(
      parsed.track.cues.map((cue) => [cue.id, cue.sourceIndex, cue.text]),
    ).toEqual([
      ["cue-1", 1, "Simultaneous A"],
      ["cue-2", 2, "Simultaneous B"],
      ["cue-0", 0, "Later"],
    ]);
    expect(
      parsed.track.diagnostics.some((item) => item.code === "reordered_cues"),
    ).toBe(true);
    // Plain-text extraction still preserves original order.
    expect(parseSubtitle(outOfOrder, "srt")).toBe(
      "Later\nSimultaneous A\nSimultaneous B",
    );
  });

  it("excludes thumbnail-only sprite tracks and rejects unreadable or unsafe XML payloads", () => {
    const spriteVtt = readFixtureText("thumbnail-sprites.vtt");
    expect(analyzeSubtitle(spriteVtt, "vtt")).toEqual({
      kind: "thumbnail",
      text: null,
    });
    expect(parseSubtitleTrack(spriteVtt, "vtt")).toEqual({
      kind: "thumbnail",
      text: null,
    });

    const mixedVtt = `${spriteVtt}\n00:00:10.000 --> 00:00:12.000\nReal dialogue\n`;
    const mixedParsed = parseSubtitleTrack(mixedVtt, "vtt");
    expect(mixedParsed.kind).toBe("timed");
    if (mixedParsed.kind === "timed") {
      expect(mixedParsed.track.cues).toHaveLength(3);
    }

    expect(
      parseSubtitleTrack(
        '<!DOCTYPE tt [<!ENTITY x SYSTEM "file:///secret">]><tt><body><p>&x;</p></body></tt>',
        "ttml",
      ),
    ).toEqual({ kind: "unreadable", text: null });
    expect(parseSubtitleTrack("Scenarist_SCC V1.0", "scc")).toEqual({
      kind: "unreadable",
      text: null,
    });
    expect(parseSubtitleTrack('{"user":{"secret":"token"}}', "json")).toEqual({
      kind: "unreadable",
      text: null,
    });
    expect(
      parseSubtitleTrack(
        `1\n00:00:01,000 --> 00:00:02,000\n${"a".repeat(2 * 1024 * 1024)}`,
        "srt",
      ),
    ).toEqual({ kind: "unreadable", text: null });
  });

  it("validates and normalizes language tags safely", () => {
    expect(normalizeLanguageTag("EN")).toBe("en");
    expect(normalizeLanguageTag("ko-kr")).toBe("ko-KR");
    expect(normalizeLanguageTag("zh-hans-cn")).toBe("zh-Hans-CN");
    expect(normalizeLanguageTag("en\nInjected: bad")).toBeUndefined();
    expect(normalizeLanguageTag("not a tag")).toBeUndefined();

    const vttWithBadLang =
      "WEBVTT\nLanguage: bad header value\n\n00:00:01.000 --> 00:00:02.000\nHi";
    const parsed = parseSubtitleTrack(vttWithBadLang, "vtt");
    expect(parsed.kind).toBe("timed");
    if (parsed.kind === "timed") {
      expect(parsed.track.language).toBeUndefined();
    }
  });
});

describe("untimed manual text, derived tracks and serialization contract", () => {
  it("keeps untimed manual text usable for TXT export without inventing SRT/VTT timestamps", () => {
    const manual = createUntimedSubtitleTrack({
      text: "Manual note\n한국어 메모\n日本語メモ",
      language: "ko",
    });
    expect(manual.timing).toBe("untimed");
    expect(manual.origin).toBe("manual");
    expect(manual.language).toBe("ko");

    const txt = serializeSubtitleTrack(manual, "txt");
    expect(txt).toEqual({
      ok: true,
      format: "txt",
      content: "Manual note\n한국어 메모\n日本語メモ",
      mimeType: "text/plain;charset=utf-8",
    });

    const srt = serializeSubtitleTrack(manual, "srt");
    expect(srt.ok).toBe(false);
    if (!srt.ok) expect(srt.error).toBe("untimed_track");

    const vtt = serializeSubtitleTrack(manual, "vtt");
    expect(vtt.ok).toBe(false);
    if (!vtt.ok) expect(vtt.error).toBe("untimed_track");
  });

  it("refuses SRT/VTT serialization when any cue lacks an end timestamp", () => {
    const parsed = parseSubtitleTrack(readFixtureText("sample.json"), "json3");
    expect(parsed.kind).toBe("timed");
    if (parsed.kind !== "timed") return;

    expect(serializeSubtitleTrack(parsed.track, "txt")).toEqual({
      ok: true,
      format: "txt",
      content: "Hello subtitle",
      mimeType: "text/plain;charset=utf-8",
    });

    const srt = serializeSubtitleTrack(parsed.track, "srt");
    expect(srt.ok).toBe(false);
    if (!srt.ok) {
      expect(srt.error).toBe("missing_end_timestamp");
      expect(srt.cueId).toBe("cue-0");
    }

    const vtt = serializeSubtitleTrack(parsed.track, "vtt");
    expect(vtt.ok).toBe(false);
    if (!vtt.ok) {
      expect(vtt.error).toBe("missing_end_timestamp");
      expect(vtt.cueId).toBe("cue-0");
    }
  });

  it("round-trips SRT and WebVTT including Unicode, overlaps, repeated speech and VTT escaping", () => {
    const sourceRaw = readFixtureText("timed-multilingual.srt");
    const parsed = parseSubtitleTrack(sourceRaw, "srt", {
      language: "en",
      originalBytes: readFixtureBytes("timed-multilingual.srt"),
    });
    expect(parsed.kind).toBe("timed");
    if (parsed.kind !== "timed") return;

    const srtOut = serializeSubtitleTrack(parsed.track, "srt");
    expect(srtOut.ok).toBe(true);
    if (srtOut.ok) {
      const roundTripped = parseSubtitleTrack(srtOut.content, "srt");
      expect(roundTripped.kind).toBe("timed");
      if (roundTripped.kind === "timed") {
        expect(
          roundTripped.track.cues.map(({ id, startMs, endMs, text }) => ({
            id,
            startMs,
            endMs,
            text,
          })),
        ).toEqual(
          parsed.track.cues.map(({ id, startMs, endMs, text }) => ({
            id,
            startMs,
            endMs,
            text,
          })),
        );
      }
    }

    // Verify WebVTT escaping protects against `-->`, `<tag>`, `&` and blank-line injection.
    const generated = createDerivedTimedTrack({
      id: "gen-1",
      origin: "generated",
      language: "ja",
      cues: [
        {
          id: "cue-0",
          startMs: 0,
          endMs: 1234,
          text: "Go left --> right\n\n<script> & 1 < 2",
        },
        {
          id: "cue-1",
          startMs: 1500,
          endMs: 3000,
          text: "日本語テスト 😀",
        },
      ],
    });
    expect(generated.ok).toBe(true);
    if (!generated.ok) return;

    const vttOut = serializeSubtitleTrack(generated.track, "vtt");
    expect(vttOut.ok).toBe(true);
    if (vttOut.ok) {
      expect(vttOut.content).toContain("Language: ja\n\n");
      expect(vttOut.content).toContain(
        "Go left --&gt; right\n&lt;script&gt; &amp; 1 &lt; 2",
      );
      const reparsedVtt = parseSubtitleTrack(vttOut.content, "vtt");
      expect(reparsedVtt.kind).toBe("timed");
      if (reparsedVtt.kind === "timed") {
        expect(reparsedVtt.track.language).toBe("ja");
        expect(reparsedVtt.track.cues).toEqual([
          {
            id: "cue-0",
            sourceIndex: 0,
            startMs: 0,
            endMs: 1234,
            text: "Go left --> right\n<script> & 1 < 2",
          },
          {
            id: "cue-1",
            sourceIndex: 1,
            startMs: 1500,
            endMs: 3000,
            text: "日本語テスト 😀",
          },
        ]);
      }
    }
  });

  it("supports translated/generated derived tracks, bilingual serialization and mismatch rejection", () => {
    const sourceRaw = readFixtureText("sample.srt");
    const sourceBytes = readFixtureBytes("sample.srt");
    const originalParsed = parseSubtitleTrack(sourceRaw, "srt", {
      trackId: "orig-1",
      filename: "sample.srt",
      language: "en",
      originalBytes: sourceBytes,
    });
    expect(originalParsed.kind).toBe("timed");
    if (originalParsed.kind !== "timed") return;

    const translatedResult = createDerivedTimedTrack({
      id: "orig-1:ko",
      origin: "translated",
      language: "ko",
      sourceLanguage: "en",
      sourceTrackId: originalParsed.track.id,
      ...(originalParsed.track.original
        ? { original: originalParsed.track.original }
        : {}),
      cues: originalParsed.track.cues.map((cue) => ({
        id: cue.id,
        sourceIndex: cue.sourceIndex,
        startMs: cue.startMs,
        endMs: cue.endMs,
        text: "안녕하세요 자막",
      })),
    });
    expect(translatedResult.ok).toBe(true);
    if (!translatedResult.ok) return;

    // Original bytes remain intact on the derived translated track.
    expect(readOriginalSubtitleBytes(translatedResult.track.original)).toEqual(
      sourceBytes,
    );

    const bilingualVtt = serializeSubtitleTrack(originalParsed.track, "vtt", {
      secondaryTrack: translatedResult.track,
      bilingualSeparator: "\n\n",
    });
    expect(bilingualVtt.ok).toBe(true);
    if (bilingualVtt.ok) {
      expect(bilingualVtt.content).toBe(
        "WEBVTT\nLanguage: en\n\n00:00:01.000 --> 00:00:02.500\nHello subtitle\n안녕하세요 자막\n",
      );
    }

    // Verify originalBase64 passthrough preserves exact bytes without re-encoding.
    const base64Original = encodeSubtitleBytes(sourceBytes);
    const fromBase64 = parseSubtitleTrack(sourceRaw, "srt", {
      originalBase64: base64Original,
    });
    expect(fromBase64.kind).toBe("timed");
    if (fromBase64.kind === "timed") {
      expect(fromBase64.track.original?.base64).toBe(base64Original);
      expect(readOriginalSubtitleBytes(fromBase64.track.original)).toEqual(
        sourceBytes,
      );
    }

    const bilingualTxt = serializeSubtitleTrack(originalParsed.track, "txt", {
      secondaryTrack: translatedResult.track,
    });
    expect(bilingualTxt).toEqual({
      ok: true,
      format: "txt",
      content: "Hello subtitle\n안녕하세요 자막",
      mimeType: "text/plain;charset=utf-8",
    });

    // Reject bilingual export when timing or cue IDs diverge or a track is untimed.
    const mismatched = createDerivedTimedTrack({
      id: "bad-align",
      origin: "translated",
      language: "ko",
      cues: [
        {
          id: "cue-0",
          startMs: 1000,
          endMs: 3000,
          text: "Mismatch timing",
        },
      ],
    });
    expect(mismatched.ok).toBe(true);
    if (mismatched.ok) {
      const rejected = serializeSubtitleTrack(originalParsed.track, "srt", {
        secondaryTrack: mismatched.track,
      });
      expect(rejected.ok).toBe(false);
      if (!rejected.ok)
        expect(rejected.error).toBe("mismatched_bilingual_tracks");
    }

    const untimedSecondary = createUntimedSubtitleTrack({ text: "Plain only" });
    const rejectedUntimed = serializeSubtitleTrack(
      originalParsed.track,
      "txt",
      {
        secondaryTrack: untimedSecondary,
      },
    );
    expect(rejectedUntimed.ok).toBe(false);
    if (!rejectedUntimed.ok)
      expect(rejectedUntimed.error).toBe("mismatched_bilingual_tracks");

    // Reject invalid derived tracks (duplicate cue ID, reversed timing, empty cues).
    expect(
      createDerivedTimedTrack({
        id: "dup",
        origin: "generated",
        cues: [
          { id: "cue-0", startMs: 0, endMs: 1000, text: "A" },
          { id: "cue-0", startMs: 1000, endMs: 2000, text: "B" },
        ],
      }),
    ).toMatchObject({ ok: false, error: "duplicate_cue_id" });
    expect(
      createDerivedTimedTrack({
        id: "rev",
        origin: "generated",
        cues: [{ id: "cue-0", startMs: 2000, endMs: 1000, text: "A" }],
      }),
    ).toMatchObject({ ok: false, error: "invalid_cue_timing" });
    expect(
      createDerivedTimedTrack({
        id: "empty",
        origin: "generated",
        cues: [],
      }),
    ).toMatchObject({ ok: false, error: "empty_track" });
  });

  it("formats timestamps, converts bytes safely and builds sanitized export filenames", () => {
    expect(formatSrtTimestamp(0)).toBe("00:00:00,000");
    expect(formatSrtTimestamp(3_723_456)).toBe("01:02:03,456");
    expect(formatVttTimestamp(360_001_005)).toBe("100:00:01.005");
    expect(() => formatSrtTimestamp(-1)).toThrow(RangeError);
    expect(() => formatVttTimestamp(1.5)).toThrow(RangeError);

    const sampleBytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x48, 0x69]);
    expect(decodeSubtitleBytes(encodeSubtitleBytes(sampleBytes))).toEqual(
      sampleBytes,
    );

    expect(subtitleExportFilename("captions.json3", "txt")).toBe(
      "captions.txt",
    );
    expect(subtitleExportFilename("captions.json3", "vtt", "ko")).toBe(
      "captions.ko.vtt",
    );
    expect(subtitleExportFilename("../bad:name.vtt", "srt", "../ja")).toBe(
      "_bad_name.ja.srt",
    );
    expect(subtitleExportFilename("..", "txt")).toBe("subtitle.txt");
  });
});
