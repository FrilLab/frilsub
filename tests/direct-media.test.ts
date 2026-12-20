import { afterEach, describe, expect, it, vi } from "vitest";
import { detectAudioResource } from "../lib/audio/detector";
import {
  hasMp4ProtectionBoxes,
  isKnownNonMediaText,
} from "../lib/audio/media-payload";
import {
  createPageBlobEntry,
  openPageBlobReader,
  readBlobInDocument,
} from "../lib/audio/page-blob";
import { openAuthorizedByteReader } from "../lib/audio/range-reader";
import {
  createSegmentedVodWindowedSource,
  loadSegmentedVodWindowedSource,
  parseDashManifest,
  parseHlsManifest,
} from "../lib/audio/segmented-vod";
import type { WindowedAudioSource } from "../lib/audio/windowed-decoder";
import { isRunnerRuntimeMessage } from "../lib/messaging";
import type { VideoPlayer } from "../lib/video/players";

const BASE = "https://v.example/show/";
const text = (value: string) => new TextEncoder().encode(value);
const allow = async () => true;
const meta = {
  id: "r",
  name: "r",
  format: "m3u8",
  kind: "hls-manifest",
} as const;

function box(type: string, ...children: Uint8Array[]): Uint8Array {
  const body = children.reduce((sum, child) => sum + child.length, 0);
  const out = new Uint8Array(8 + body);
  new DataView(out.buffer).setUint32(0, out.length);
  out.set(text(type), 4);
  let at = 8;
  for (const child of children) {
    out.set(child, at);
    at += child.length;
  }
  return out;
}

const readAll = (source: WindowedAudioSource) =>
  source.decodeWindow(
    source.planWindow?.(0, source.meta.durationMs).index ?? -1,
  );

describe("HLS audio choice", () => {
  const media = (attrs: string) => `#EXT-X-MEDIA:TYPE=AUDIO,${attrs}`;
  const variant = (attrs: string, uri: string) =>
    `#EXT-X-STREAM-INF:${attrs}\n${uri}`;
  const pick = (
    lines: string[],
    selection: Parameters<typeof parseHlsManifest>[2] = {},
  ) => {
    const result = parseHlsManifest(
      ["#EXTM3U", ...lines].join("\n"),
      `${BASE}master.m3u8`,
      selection,
    );
    return result.ok && result.kind === "master"
      ? result.variantUrl.replace(BASE, "")
      : result.ok
        ? result.kind
        : result.errorKey;
  };
  const dubbed = (marked: string) => [
    media(`GROUP-ID="a",LANGUAGE="fr",URI="fr.m3u8"`),
    media(`GROUP-ID="a",LANGUAGE="en",URI="en.m3u8"${marked}`),
    media(
      `GROUP-ID="a",LANGUAGE="en",URI="ad.m3u8",CHARACTERISTICS="public.accessibility.describes-video"`,
    ),
    variant('BANDWIDTH=900000,AUDIO="a",CODECS="avc1.4d,mp4a.40.2"', "v.m3u8"),
  ];

  it("prefers the chosen language, then the played track, then the default", () => {
    const manifest = dubbed(",DEFAULT=YES");
    expect(pick(manifest)).toBe("en.m3u8");
    expect(pick(manifest, { language: "fr-FR" })).toBe("fr.m3u8");
    expect(pick(manifest, { observedUrls: [`${BASE}fr.m3u8`] })).toBe(
      "fr.m3u8",
    );
    expect(
      pick(manifest, { language: "en", observedUrls: [`${BASE}fr.m3u8`] }),
    ).toBe("en.m3u8");
  });

  it("asks instead of guessing between unmarked languages", () => {
    expect(pick(dubbed(""))).toBe("audioTrackChoiceNeeded");
  });

  it("reads the default sound inside the variant when it has no address", () => {
    expect(
      pick([
        media('GROUP-ID="a",LANGUAGE="en",DEFAULT=YES'),
        media('GROUP-ID="a",LANGUAGE="de",URI="de.m3u8"'),
        variant('BANDWIDTH=9,AUDIO="a"', "high.m3u8"),
        variant('BANDWIDTH=3,AUDIO="a"', "low.m3u8"),
      ]),
    ).toBe("low.m3u8");
  });

  it("skips groups Chrome cannot decode and prefers audio-only variants", () => {
    expect(
      pick([
        media('GROUP-ID="dd",LANGUAGE="en",DEFAULT=YES,URI="ec3.m3u8"'),
        media('GROUP-ID="aac",LANGUAGE="en",DEFAULT=YES,URI="aac.m3u8"'),
        variant('BANDWIDTH=1,AUDIO="dd",CODECS="avc1.4d,ec-3"', "a.m3u8"),
        variant('BANDWIDTH=2,AUDIO="aac",CODECS="avc1.4d,mp4a.40.2"', "b.m3u8"),
      ]),
    ).toBe("aac.m3u8");
    expect(
      pick([
        variant('BANDWIDTH=1,CODECS="avc1.4d,mp4a.40.2"', "video.m3u8"),
        variant('BANDWIDTH=2,CODECS="mp4a.40.2"', "audio.m3u8"),
      ]),
    ).toBe("audio.m3u8");
  });
});

describe("HLS segments", () => {
  it("uses each part's own header, skips gaps and does not drift", async () => {
    const parsed = parseHlsManifest(
      [
        "#EXTM3U",
        '#EXT-X-MAP:URI="a.mp4"',
        "#EXTINF:1.0004,",
        "1.m4s",
        "#EXT-X-DISCONTINUITY",
        '#EXT-X-MAP:URI="b.mp4"',
        "#EXTINF:1.0004,",
        "2.m4s",
        "#EXT-X-GAP",
        "#EXTINF:1.0004,",
        "3.m4s",
        "#EXT-X-ENDLIST",
      ].join("\n"),
      `${BASE}x.m3u8`,
    );
    if (!parsed.ok || parsed.kind !== "media") throw new Error("not media");
    expect(parsed.plan.totalDurationMs).toBe(3001);
    const decoded: string[] = [];
    const source = createSegmentedVodWindowedSource(parsed.plan, meta, {
      authorizeUrl: allow,
      fetchImpl: (async (url: string) =>
        new Response(url.replace(BASE, "|"))) as unknown as typeof fetch,
      decodeSegment: async (bytes) => {
        decoded.push(new TextDecoder().decode(bytes));
        return new Float32Array(16_000).fill(0.5);
      },
    });
    await readAll(source);
    expect(decoded).toEqual(["|a.mp4|1.m4s", "|b.mp4|2.m4s"]);
  });

  it("refuses web pages and encrypted headers served as media", async () => {
    const parsed = parseHlsManifest(
      '#EXTM3U\n#EXT-X-MAP:URI="i.mp4"\n#EXTINF:4,\n1.m4s\n#EXT-X-ENDLIST',
      `${BASE}x.m3u8`,
    );
    if (!parsed.ok || parsed.kind !== "media") throw new Error("not media");
    const read = (init: Uint8Array, segment: Uint8Array) =>
      readAll(
        createSegmentedVodWindowedSource(parsed.plan, meta, {
          authorizeUrl: allow,
          fetchImpl: (async (url: string) =>
            new Response(
              (url.endsWith("i.mp4")
                ? init
                : segment) as Uint8Array<ArrayBuffer>,
            )) as unknown as typeof fetch,
          decodeSegment: async () => new Float32Array(1),
        }),
      );
    await expect(
      read(box("ftyp"), text("<!doctype html><title>Sign in")),
    ).rejects.toThrow("mediaNotAudio");
    const locked = box("moov", box("trak", box("mdia", box("tenc"))));
    await expect(read(locked, box("moof"))).rejects.toThrow(
      "audioUnsupportedDrm",
    );
  });

  it("resolves addresses from where the playlist was found", async () => {
    const requested: string[] = [];
    await loadSegmentedVodWindowedSource(`${BASE}x.m3u8`, meta.kind, meta, {
      authorizeUrl: allow,
      fetchImpl: (async (url: string) => {
        requested.push(url);
        const response = new Response(
          url.endsWith("x.m3u8")
            ? "#EXTM3U\n#EXTINF:4,\n1.ts\n#EXT-X-ENDLIST"
            : "media",
        );
        Object.defineProperty(response, "url", {
          value: url.replace("//v.example/show/", "//edge.example/s1/"),
        });
        return response;
      }) as unknown as typeof fetch,
    });
    expect(requested[1]).toBe("https://edge.example/s1/1.ts");
  });
});

describe("DASH audio", () => {
  const mpd = (sets: string, attrs = "", periodAttrs = "") =>
    `<MPD type="static" mediaPresentationDuration="PT8S" ${attrs}><Period ${periodAttrs}>${sets}</Period></MPD>`;
  const template = (extra = "") =>
    `<SegmentTemplate timescale="1000" duration="4000" initialization="$RepresentationID$-i.mp4" media="$RepresentationID$-$Number$.m4s?a=1&amp;b=2" ${extra}/>`;
  const set = (lang: string, inner = "") =>
    `<AdaptationSet contentType='audio' lang="${lang}">${inner}${template()}<Representation id="${lang}" bandwidth="64000" codecs="mp4a.40.2"/></AdaptationSet>`;
  const plan = (
    xml: string,
    selection: Parameters<typeof parseDashManifest>[2] = {},
  ) => {
    const result = parseDashManifest(xml, `${BASE}m.mpd`, selection);
    if (!result.ok) return result.errorKey;
    return result.kind === "media" ? result.plan : result;
  };
  const firstUrl = (...args: Parameters<typeof plan>) => {
    const result = plan(...args);
    return typeof result === "object" && "segments" in result
      ? result.segments[0]?.url
      : result;
  };

  it("chooses the track like HLS does and decodes signed addresses", () => {
    const main = '<Role schemeIdUri="urn:mpeg:dash:role:2011" value="main"/>';
    const xml = mpd(set("es") + set("en", main));
    expect(firstUrl(xml)).toBe(`${BASE}en-1.m4s?a=1&b=2`);
    expect(firstUrl(xml, { language: "es" })).toBe(`${BASE}es-1.m4s?a=1&b=2`);
    expect(
      firstUrl(xml, { observedUrls: [`${BASE}es-2.m4s?a=1&b=2`] }),
    ).toContain("es-1");
    expect(plan(mpd(set("es") + set("en")))).toBe("audioTrackChoiceNeeded");
  });

  it("reads a track that is one file", () => {
    expect(
      plan(
        mpd(
          '<AdaptationSet mimeType="audio/mp4"><Representation id="a"><BaseURL>a.mp4?k=1&amp;e=2</BaseURL><SegmentBase indexRange="0-99"/></Representation></AdaptationSet>',
        ),
      ),
    ).toEqual({
      ok: true,
      kind: "file",
      url: `${BASE}a.mp4?k=1&e=2`,
      durationMs: 8000,
    });
  });

  it("starts at zero when media time does not", () => {
    const result = plan(
      mpd(
        '<AdaptationSet contentType="audio"><Representation id="a"/><SegmentTemplate timescale="10" presentationTimeOffset="5000" media="$Time$.m4s"><SegmentTimeline><S t="5000" d="40" r="1"/></SegmentTimeline></SegmentTemplate></AdaptationSet>',
      ),
    );
    expect(result).toMatchObject({
      totalDurationMs: 8000,
      segments: [
        { url: `${BASE}5000.m4s`, startMs: 0 },
        { url: `${BASE}5040.m4s`, startMs: 4000 },
      ],
    });
  });

  it("counts from zero when the timeline names no start", async () => {
    const result = plan(
      mpd(
        '<AdaptationSet contentType="audio"><Representation id="a"/><SegmentTemplate presentationTimeOffset="6" media="$Time$.m4s"><SegmentTimeline><S d="4" r="3"/></SegmentTimeline></SegmentTemplate></AdaptationSet>',
      ),
    );
    if (typeof result === "string" || !("segments" in result)) {
      throw new Error("not a plan");
    }
    expect(result.totalDurationMs).toBe(10_000);
    expect(
      result.segments.map(({ url, startMs, endMs, leadMs }) => [
        url.replace(BASE, ""),
        startMs,
        endMs,
        leadMs,
      ]),
    ).toEqual([
      ["4.m4s", 0, 2000, 2000],
      ["8.m4s", 2000, 6000, undefined],
      ["12.m4s", 6000, 10_000, undefined],
    ]);
    // What lies before zero is cut off, so the rest keeps its place.
    const source = createSegmentedVodWindowedSource(result, meta, {
      authorizeUrl: allow,
      fetchImpl: (async () => new Response("media")) as typeof fetch,
      decodeSegment: async (_bytes, durationMs) =>
        Float32Array.from({ length: durationMs * 16 }, (_, i) =>
          i < 32_000 ? 0.1 : 0.2,
        ),
    });
    const { samples } = await readAll(source);
    expect(samples[0]).toBeCloseTo(0.2);
    expect(samples[2 * 16_000]).toBeCloseTo(0.1);
  });

  it("reads byte ranges of a segment list", () => {
    expect(
      plan(
        mpd(
          '<AdaptationSet contentType="audio"><Representation id="a"><BaseURL>a.mp4</BaseURL><SegmentList duration="4"><Initialization range="0-9"/><SegmentURL mediaRange="10-19"/><SegmentURL mediaRange="20-29"/></SegmentList></Representation></AdaptationSet>',
        ),
      ),
    ).toMatchObject({
      initSegmentUrl: `${BASE}a.mp4`,
      initByteRange: { start: 0, end: 9 },
      segments: [
        { url: `${BASE}a.mp4`, byteRange: { start: 10, end: 19 } },
        { url: `${BASE}a.mp4`, byteRange: { start: 20, end: 29 } },
      ],
    });
  });

  it("rejects several periods, entities and protection", () => {
    const one = mpd(set("en"));
    expect(plan(one.replace("</MPD>", "<Period></Period></MPD>"))).toBe(
      "audioUnsupportedStream",
    );
    expect(plan(`<!DOCTYPE MPD [<!ENTITY a "b">]>${one}`)).toBe(
      "audioUnsupportedStream",
    );
    expect(plan(mpd(set("en", "<ContentProtection/>")))).toBe(
      "audioUnsupportedDrm",
    );
  });
});

describe("received bytes", () => {
  it("tells media from pages, data and captions", () => {
    for (const other of ["<html>", '{"error":1}', "[1,2]", "WEBVTT\n"]) {
      expect(isKnownNonMediaText(text(other))).toBe(true);
    }
    expect(isKnownNonMediaText(text("ID3\u0004"))).toBe(false);
    expect(isKnownNonMediaText(box("ftyp"))).toBe(false);
  });

  it("finds protection inside nested boxes only", () => {
    const entry = box("enca");
    const stsd = box("stsd", new Uint8Array(8), entry);
    const stbl = box("stbl", stsd);
    expect(
      hasMp4ProtectionBoxes(
        box("moov", box("trak", box("mdia", box("minf", stbl)))),
      ),
    ).toBe(true);
    expect(hasMp4ProtectionBoxes(box("mdat", text("xxxxpssh")))).toBe(false);
  });

  it("refuses a web page before reading all of it", async () => {
    const open = (response: () => Response) =>
      openAuthorizedByteReader(`${BASE}v.mp4`, {
        authorizeUrl: allow,
        fetchImpl: (async () => response()) as typeof fetch,
      });
    await expect(
      open(
        () =>
          new Response("<html>", { headers: { "content-type": "text/html" } }),
      ),
    ).rejects.toThrow("mediaNotAudio");
    await expect(open(() => new Response('{"error":"no"}'))).rejects.toThrow(
      "mediaNotAudio",
    );
  });
});

describe("media seen without an extension", () => {
  it("uses the reported type, but not a page's XML", () => {
    expect(detectAudioResource(`${BASE}play?id=1`, "audio/mp4")?.kind).toBe(
      "standalone",
    );
    expect(
      detectAudioResource(`${BASE}play?id=1`, "application/vnd.apple.mpegurl")
        ?.kind,
    ).toBe("hls-manifest");
    expect(detectAudioResource(`${BASE}dash/1`, "text/xml")?.kind).toBe(
      "dash-manifest",
    );
    expect(detectAudioResource(`${BASE}feed`, "text/xml")).toBeNull();
    expect(detectAudioResource(`${BASE}play?id=1`)).toBeNull();
  });
});

describe("a file held by the page", () => {
  afterEach(() => vi.unstubAllGlobals());
  const player = {
    id: "p",
    srcKind: "blob",
    srcHash: "abcd",
    frameId: 3,
    frameOrigin: "https://frame.example",
  } as VideoPlayer;

  it("is named by its frame and never by its address", () => {
    expect(createPageBlobEntry(player, "https://v.example", 10)).toMatchObject({
      kind: "page-blob",
      urlHash: "abcd",
      url: "https://frame.example/#frilsub-blob-3-abcd",
      pageOrigin: "https://v.example",
      frameId: 3,
    });
  });

  it("is read in parts from the page, and a stream is not", async () => {
    const file = Uint8Array.from({ length: 300_000 }, (_, i) => i % 251);
    vi.stubGlobal("location", { origin: "https://frame.example" });
    vi.stubGlobal("__frilsubPlayers", {
      blobs: new Map([
        ["abcd", "blob:https://frame.example/1"],
        ["mse", "blob:https://frame.example/2"],
      ]),
    });
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.endsWith("/2")) throw new TypeError("Failed to fetch");
      const [, from, to] =
        /bytes=(\d+)-(\d+)/.exec(
          new Headers(init.headers).get("range") ?? "",
        ) ?? [];
      const end = Math.min(Number(to) + 1, file.length);
      return new Response(file.slice(Number(from), end), {
        status: 206,
        headers: { "content-range": `bytes ${from}-${end - 1}/${file.length}` },
      });
    });
    const read = (hash: string, origin = "https://frame.example") =>
      openPageBlobReader((start, end) =>
        readBlobInDocument(origin, hash, start, end),
      );
    const reader = await read("abcd");
    expect(reader).toMatchObject({ size: 300_000, ranged: true });
    expect(await reader.read(262_000, 300_000)).toEqual(file.slice(262_000));
    reader.release();
    await expect(reader.read(0, 1)).rejects.toThrow("audioCancelled");
    await expect(read("mse")).rejects.toThrow("audioUnavailable");
    await expect(read("gone")).rejects.toThrow("audioUnavailable");
    await expect(read("abcd", "https://evil.example")).rejects.toThrow(
      "audioUnavailable",
    );
  });

  it("is requested only in bounded parts", () => {
    const ask = (start: number, end: number) =>
      isRunnerRuntimeMessage({
        type: "RUNNER_READ_PAGE_BLOB",
        tabId: 1,
        jobId: "job",
        start,
        end,
      });
    expect(ask(0, 1024)).toBe(true);
    expect(ask(10, 10)).toBe(false);
    expect(ask(0, 4 * 1024 * 1024 + 1)).toBe(false);
  });
});
