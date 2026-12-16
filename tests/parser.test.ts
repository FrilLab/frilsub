import { describe, expect, it } from "vitest";
import {
  analyzeSubtitle,
  parseSubtitle,
  textFilename,
} from "../lib/subtitles/parser";

describe("plain text extraction", () => {
  it("extracts SRT and VTT dialogue, not cue timings or metadata", () => {
    expect(
      parseSubtitle(
        "1\n00:00:01,000 --> 00:00:02,000\n<b>Hello</b> &amp; 안녕\n\n2\n00:00:03,000 --> 00:00:04,000\nHello",
        "srt",
      ),
    ).toBe("Hello & 안녕\nHello");
    expect(
      parseSubtitle(
        "WEBVTT\n\nNOTE metadata\n\nid\n00:01.000 --> 00:02.000 align:start\n<v Speaker>Hi <i>there</i>",
        "vtt",
      ),
    ).toBe("Hi there");
    expect(
      parseSubtitle(
        "WEBVTT\n\n00:01.000 --> 00:02.000\n<v.loud Speaker>A &AMP; B</v> (1 < 2 > 0)",
        "vtt",
      ),
    ).toBe("A & B (1 < 2 > 0)");
  });
  it("reads JSON3 segments in order and keeps intentional repetitions", () => {
    const data = {
      events: [
        { segs: [{ utf8: "Hello" }, { utf8: " world" }] },
        { aAppend: 1, segs: [{ utf8: "!" }] },
        { segs: [{ utf8: "Hello" }] },
        { segs: [{ utf8: "Hello" }] },
      ],
    };
    expect(parseSubtitle(JSON.stringify(data), "json3")).toBe(
      "Hello world!\nHello\nHello",
    );
    expect(parseSubtitle('{"user":{"name":"private"}}', "json")).toBeNull();
  });
  it("preserves whitespace-only JSON3 append events", () => {
    const events = [
      { wWinId: 1, segs: [{ utf8: "Hello" }] },
      { wWinId: 1, aAppend: 1, segs: [{ utf8: "\n" }] },
      { wWinId: 1, aAppend: 1, segs: [{ utf8: "world" }] },
      { wWinId: 1, aAppend: 1, segs: [{ utf8: " " }] },
      { wWinId: 1, aAppend: 1, segs: [{ utf8: "again" }] },
      { wWinId: 2, segs: [{ utf8: " " }] },
    ];
    expect(parseSubtitle(JSON.stringify({ events }), "json3")).toBe(
      "Hello\nworld again",
    );
  });

  it("rejects malformed XML delimiters without rescanning their suffix", () => {
    for (const token of ["<?x>", "<!--x>", "<![CDATA[x>"]) {
      const raw = `<tt><body><p>${token.repeat(30000)}</p></body></tt>`;
      expect(parseSubtitle(raw, "ttml")).toBeNull();
    }
    expect(
      parseSubtitle(
        '<?xml version="1.0"?><tt><body><p>hello<!--note--><![CDATA[ <world>]]></p></body></tt>',
        "ttml",
      ),
    ).toBe("hello <world>");
    expect(
      parseSubtitle(
        '<tt><body><p data-note="a>b">hello</p></body></tt>',
        "ttml",
      ),
    ).toBe("hello");
  });

  it("reads TTML, SRV and legacy XML cues without expanding entities", () => {
    expect(
      parseSubtitle(
        '<tt:tt xmlns:tt="urn:test"><tt:body><tt:div><tt:p begin="1s">안녕<tt:br/>world &amp; more</tt:p></tt:div></tt:body></tt:tt>',
        "ttml",
      ),
    ).toBe("안녕\nworld & more");
    expect(
      parseSubtitle(
        '<timedtext><body><p t="1"><s>hello</s><s> world</s></p></body></timedtext>',
        "srv3",
      ),
    ).toBe("hello world");
    expect(
      parseSubtitle(
        '<transcript><text start="0">a &lt; b</text></transcript>',
        "xml",
      ),
    ).toBe("a < b");
    expect(
      parseSubtitle(
        '<!DOCTYPE tt [<!ENTITY x SYSTEM "file:///secret">]><tt><body><p>&x;</p></body></tt>',
        "ttml",
      ),
    ).toBeNull();
    expect(parseSubtitle("<root><p>unrelated</p></root>", "xml")).toBeNull();
    expect(parseSubtitle("<tt><body><p>broken</body></tt>", "ttml")).toBeNull();
  });
  it("extracts ASS, SAMI, SBV and MPsub dialogue", () => {
    expect(
      parseSubtitle(
        "[Events]\nFormat: Layer, Start, End, Text\nDialogue: 0,0:01,0:02,{\\i1}hello, world\\Nagain",
        "ass",
      ),
    ).toBe("hello, world\nagain");
    expect(
      parseSubtitle(
        "<SAMI><BODY><SYNC Start=1><P Class=KR>안녕<br>hello<SYNC Start=2><P>&nbsp;</BODY></SAMI>",
        "smi",
      ),
    ).toBe("안녕\nhello");
    expect(parseSubtitle("0:00:01.000,0:00:02.000\nhello", "sbv")).toBe(
      "hello",
    );
    expect(parseSubtitle("FORMAT=TIME\n\n0 1.5\nhello", "mpsub")).toBe("hello");
  });
  it("fails closed for unsupported or malformed data", () => {
    expect(parseSubtitle("Scenarist_SCC V1.0", "scc")).toBeNull();
    expect(parseSubtitle("<html>login</html>", "unknown")).toBeNull();
    expect(parseSubtitle("{broken", "json3")).toBeNull();
    expect(textFilename("captions.json3")).toBe("captions.txt");
  });
});

describe("non-dialogue subtitle candidates", () => {
  const sprite = "sprite.jpg#xywh=0,0,242,136";
  const second =
    "https://cdn.example/sprite.webp?key=sample#xywh=pixel:242,0,242,136";
  it("classifies only complete thumbnail-only cue sets across formats", () => {
    const vtt = "WEBVTT\n\n00:00.000 --> 00:01.000\n";
    expect(
      analyzeSubtitle(
        `${vtt}${sprite}\n\n00:01.000 --> 00:02.000\n${second}`,
        "vtt",
      ),
    ).toEqual({ kind: "thumbnail", text: null });
    expect(analyzeSubtitle(vtt + sprite, "unknown").kind).toBe("thumbnail");
    expect(
      analyzeSubtitle(`1\n00:00:00,000 --> 00:00:01,000\n${sprite}`, "srt")
        .kind,
    ).toBe("thumbnail");
    expect(
      analyzeSubtitle(
        JSON.stringify({ events: [{ segs: [{ utf8: sprite }] }] }),
        "json3",
      ).kind,
    ).toBe("thumbnail");
    expect(
      analyzeSubtitle(`<tt><body><p>${sprite}</p></body></tt>`, "ttml").kind,
    ).toBe("thumbnail");
  });

  it("preserves mixed dialogue, plain image links and ambiguous candidates", () => {
    const vtt = "WEBVTT\n\n00:00.000 --> 00:01.000\n";
    expect(
      parseSubtitle(`${vtt}${sprite}\n\n00:01.000 --> 00:02.000\nHello`, "vtt"),
    ).toBe(`${sprite}\nHello`);
    expect(parseSubtitle(`${vtt}See ${sprite}`, "vtt")).toBe(`See ${sprite}`);
    expect(parseSubtitle(`${vtt}photo.jpg`, "vtt")).toBe("photo.jpg");
    expect(
      parseSubtitle(`${vtt}sprite.jpg#xywh=0,0,0,136`, "vtt"),
    ).not.toBeNull();
    expect(analyzeSubtitle("WEBVTT\n\nNOTE only", "vtt").kind).toBe(
      "unreadable",
    );
    expect(analyzeSubtitle("Scenarist_SCC V1.0", "scc").kind).toBe(
      "unreadable",
    );
    expect(analyzeSubtitle('{"thumbnails":["sprite.jpg"]}', "json").kind).toBe(
      "unreadable",
    );
  });

  it("excludes ASS vector commands while retaining text after drawing mode", () => {
    const header =
      "[Events]\nFormat: Layer, Start, End, Text\nDialogue: 0,0:01,0:02,";
    expect(
      parseSubtitle(`${header}{\\p1}m 0 0 l 10 10{\\p0}`, "ass"),
    ).toBeNull();
    expect(
      parseSubtitle(`${header}{\\p1}m 0 0 l 10 10{\\p0}Hello`, "ssa"),
    ).toBe("Hello");
    expect(parseSubtitle(`${header}{\\pos(1,2)}Hello {world}`, "ass")).toBe(
      "Hello {world}",
    );
  });

  it("ignores nested XML metadata and head content", () => {
    expect(
      parseSubtitle(
        "<tt><head><p>not dialogue</p></head><body><metadata><p>image</p></metadata><p>Hello<metadata>internal</metadata> world</p></body></tt>",
        "ttml",
      ),
    ).toBe("Hello world");
    expect(
      parseSubtitle(
        "<timedtext><head><p>metadata</p></head><body><p>Hi</p></body></timedtext>",
        "srv3",
      ),
    ).toBe("Hi");
  });
});
