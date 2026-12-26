import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeLanguageTag } from "../lib/ai/capability";
import { isSameSpokenLanguage } from "../lib/ai/languages";
import { TranslatorSessionPool } from "../lib/ai/session-pool";
import { detectSubtitleLanguage } from "../lib/ai/subtitle-language";
import { prepareRouteTranslator } from "../lib/ai/translation-route";
import { timelineOf } from "../lib/audio/demuxed-source";
import { detectAudioResource } from "../lib/audio/detector";
import {
  hasMp4ProtectionBoxes,
  offsetOfLateMp4Index,
} from "../lib/audio/media-payload";
import { openAuthorizedByteReader } from "../lib/audio/range-reader";
import {
  extractManifestSubtitleRenditions,
  parseDashManifest,
} from "../lib/audio/segmented-vod";
import { videoPageKey } from "../lib/page-key";
import { isReplayable } from "../lib/permissions";
import {
  addSubtitle,
  getTabSubtitles,
  recordSubtitleStreamSegments,
} from "../lib/storage";
import { isBelievable } from "../lib/stt/hearing";
import { buildExportFile } from "../lib/subtitles/export-file";
import {
  fetchSubtitle,
  isPermanentFetchFailure,
} from "../lib/subtitles/fetcher";
import { parseSubtitleTrack } from "../lib/subtitles/parser";
import { createDerivedTimedTrack } from "../lib/subtitles/serializer";
import { decodeSubtitleBytes } from "../lib/subtitles/text-encoding";
import {
  assessSubtitleOwnership,
  validateParsedSubtitleContent,
} from "../lib/subtitles/validation";
import { createTabRevisions } from "../lib/tab-revisions";
import { failureStageFor } from "../lib/video/audio-action";
import {
  createEmptyTabPanelState,
  resetTabPanelStateWriteCache,
  saveTabPanelState,
} from "../lib/video/panel-state";
import {
  discoverPageMediaInDocument,
  requiresManualPlayerSelection,
  selectPreferredVideoPlayer,
  type VideoPlayer,
} from "../lib/video/players";
import type { LocalSttHearing } from "../types/stt";
import type { SubtitleEntry, SubtitleFormat } from "../types/subtitle";

afterEach(() => {
  vi.unstubAllGlobals();
  resetTabPanelStateWriteCache();
});

function stubSession(session = new Map<string, unknown>()) {
  vi.stubGlobal("chrome", {
    storage: {
      session: {
        get: async (key: string | null) =>
          key === null
            ? Object.fromEntries(session)
            : session.has(key)
              ? { [key]: session.get(key) }
              : {},
        set: async (values: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(values)) {
            session.set(key, value);
          }
        },
        remove: async (key: string) => void session.delete(key),
      },
    },
  });
  return session;
}

const player = (over: Partial<VideoPlayer> = {}): VideoPlayer => ({
  id: "doc:1",
  duration: 600,
  width: 1280,
  height: 720,
  paused: false,
  visible: true,
  visibleArea: 900_000,
  srcKind: "direct",
  srcHash: "a",
  ...over,
});

const entry = (over: Partial<SubtitleEntry> = {}): SubtitleEntry => ({
  id: "s",
  url: "https://cdn.example/a.vtt",
  name: "a.vtt",
  format: "vtt",
  contentType: "text/vtt",
  detectedAt: 0,
  pageOrigin: "https://site.example",
  ...over,
});

const timed = (raw: string, format: SubtitleFormat) => {
  const parsed = parseSubtitleTrack(raw, format);
  if (parsed.kind !== "timed") throw new Error(parsed.kind);
  return parsed.track.cues.map(({ startMs, endMs, text }) => [
    startMs,
    endMs,
    text,
  ]);
};

describe("tab revisions", () => {
  it("survive a restart of the service worker", async () => {
    stubSession();
    const before = createTabRevisions();
    await before.ready;
    before.invalidate(7);
    before.invalidate(7);
    const revision = before.current(7);
    expect(revision).toBeGreaterThan(0);
    await Promise.resolve();

    const after = createTabRevisions();
    await after.ready;
    expect(after.current(7)).toBe(revision);
    after.invalidate(7);
    expect(after.current(7)).toBeGreaterThan(revision);
  });

  it("refuse what was seen before a change during the restart", async () => {
    stubSession();
    const revisions = createTabRevisions();
    const seen = revisions.observe(7);
    revisions.invalidate(7);
    expect(await seen).toBe(-1);
    expect(await revisions.observe(7)).toBe(revisions.current(7));
  });
});

describe("page identity", () => {
  it("ignores jumps within a page but not other videos", () => {
    const key = videoPageKey("https://site.example/watch?v=1");
    expect(videoPageKey("https://site.example/watch?v=1&t=90s")).toBe(key);
    expect(videoPageKey("https://site.example/watch?v=1#comments")).toBe(key);
    expect(videoPageKey("https://site.example/watch?v=2")).not.toBe(key);
    expect(videoPageKey("https://site.example/watch?v=1#/other")).not.toBe(key);
    expect(videoPageKey("chrome://newtab")).toBeNull();
  });
});

describe("reading subtitle files", () => {
  const respond = (routes: Record<string, () => Response>) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (url: string) =>
          routes[url]?.() ?? new Response("", { status: 404 }),
      ),
    );
  const vtt = (body: string) =>
    new Response(body, { headers: { "content-type": "text/vtt" } });

  it("asks for access to where a redirect leads", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const response = vtt("WEBVTT\n\n00:00.000 --> 00:01.000\nHi");
        Object.defineProperty(response, "url", {
          value: "https://other.example/a.vtt",
        });
        return response;
      }),
    );
    const read = (allowed: boolean) =>
      fetchSubtitle("https://cdn.example/a", "a", "vtt", undefined, {
        authorizeUrl: async (url) =>
          allowed || !url.startsWith("https://other.example"),
      });
    await expect(read(false)).rejects.toThrow("permissionDenied");
    expect((await read(true)).text).toContain("Hi");
  });

  it("joins the parts of an HLS subtitle playlist", async () => {
    respond({
      "https://cdn.example/subs/ko.m3u8": () =>
        new Response(
          "#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\n1.vtt\n#EXTINF:10,\n2.vtt\n#EXT-X-ENDLIST",
          { headers: { "content-type": "application/vnd.apple.mpegurl" } },
        ),
      "https://cdn.example/subs/1.vtt": () =>
        vtt(
          "WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:900000,LOCAL:00:00:00.000\n\n00:01.000 --> 00:02.000\nOne",
        ),
      "https://cdn.example/subs/2.vtt": () =>
        vtt(
          "WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:1800000,LOCAL:00:00:00.000\n\n00:01.000 --> 00:02.000\nTwo",
        ),
    });
    const content = await fetchSubtitle(
      "https://cdn.example/subs/ko.m3u8",
      "ko",
      "vtt",
    );
    expect(timed(content.text, "vtt")).toEqual([
      [1_000, 2_000, "One"],
      [11_000, 12_000, "Two"],
    ]);
  });

  it("honors HLS discontinuities when mapping subtitle timestamps", async () => {
    respond({
      "https://cdn.example/subs/disc.m3u8": () =>
        new Response(
          [
            "#EXTM3U",
            "#EXT-X-TARGETDURATION:10",
            "#EXTINF:10,",
            "1.vtt",
            "#EXTINF:10,",
            "2.vtt",
            "#EXT-X-DISCONTINUITY",
            "#EXTINF:10,",
            "3.vtt",
            "#EXT-X-ENDLIST",
          ].join("\n"),
          { headers: { "content-type": "application/vnd.apple.mpegurl" } },
        ),
      "https://cdn.example/subs/1.vtt": () =>
        vtt(
          "WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:900000,LOCAL:00:00:00.000\n\n00:01.000 --> 00:02.000\nOne",
        ),
      "https://cdn.example/subs/2.vtt": () =>
        vtt(
          "WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:1800000,LOCAL:00:00:00.000\n\n00:01.000 --> 00:02.000\nTwo",
        ),
      "https://cdn.example/subs/3.vtt": () =>
        vtt(
          "WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:900000,LOCAL:00:00:00.000\n\n00:01.000 --> 00:02.000\nThree",
        ),
    });
    const content = await fetchSubtitle(
      "https://cdn.example/subs/disc.m3u8",
      "disc",
      "vtt",
    );
    expect(timed(content.text, "vtt")).toEqual([
      [1_000, 2_000, "One"],
      [11_000, 12_000, "Two"],
      [21_000, 22_000, "Three"],
    ]);
  });

  it("anchors unmapped HLS subtitle epochs across discontinuities", async () => {
    respond({
      "https://cdn.example/subs/unmapped-disc.m3u8": () =>
        new Response(
          [
            "#EXTM3U",
            "#EXT-X-TARGETDURATION:10",
            "#EXTINF:10,",
            "a.vtt",
            "#EXTINF:10,",
            "b.vtt",
            "#EXT-X-DISCONTINUITY",
            "#EXTINF:10,",
            "c.vtt",
            "#EXTINF:10,",
            "d.vtt",
            "#EXT-X-ENDLIST",
          ].join("\n"),
          { headers: { "content-type": "application/vnd.apple.mpegurl" } },
        ),
      "https://cdn.example/subs/a.vtt": () =>
        vtt("WEBVTT\n\n00:01.000 --> 00:02.000\nA"),
      "https://cdn.example/subs/b.vtt": () =>
        vtt("WEBVTT\n\n00:11.000 --> 00:12.000\nB"),
      "https://cdn.example/subs/c.vtt": () =>
        vtt("WEBVTT\n\n00:01.000 --> 00:02.000\nC"),
      "https://cdn.example/subs/d.vtt": () =>
        vtt("WEBVTT\n\n00:11.000 --> 00:12.000\nD"),
    });
    const content = await fetchSubtitle(
      "https://cdn.example/subs/unmapped-disc.m3u8",
      "unmapped-disc",
      "vtt",
    );
    expect(timed(content.text, "vtt")).toEqual([
      [1_000, 2_000, "A"],
      [11_000, 12_000, "B"],
      [21_000, 22_000, "C"],
      [31_000, 32_000, "D"],
    ]);
  });

  it("refuses live and encrypted subtitle playlists", async () => {
    const playlist = (lines: string) => () =>
      new Response(`#EXTM3U\n#EXT-X-TARGETDURATION:10\n${lines}`, {
        headers: { "content-type": "application/vnd.apple.mpegurl" },
      });
    respond({
      "https://cdn.example/live.m3u8": playlist("#EXTINF:10,\n1.vtt"),
      "https://cdn.example/key.m3u8": playlist(
        '#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF:10,\n1.vtt\n#EXT-X-ENDLIST',
      ),
    });
    for (const name of ["live", "key"]) {
      await expect(
        fetchSubtitle(`https://cdn.example/${name}.m3u8`, name, "vtt"),
      ).rejects.toThrow();
    }
  });

  it("gives up only on what trying again cannot change", () => {
    const permanent = (key: string) => isPermanentFetchFailure(new Error(key));
    expect(permanent("http404")).toBe(true);
    expect(permanent("http429")).toBe(false);
    expect(permanent("http503")).toBe(false);
    expect(permanent("timeout")).toBe(false);
  });

  it("counts a cached answer as a file", () => {
    expect(isReplayable("GET", 304, "xmlhttprequest")).toBe(true);
  });

  it("reads files older than UTF-8", () => {
    const utf16 = new Uint8Array([0xff, 0xfe, 0x48, 0xc5, 0x55, 0xb1]);
    expect(decodeSubtitleBytes(utf16, {}).replace("\uFEFF", "")).toBe("안녕");
    const eucKr = new Uint8Array([0xbe, 0xc8, 0xb3, 0xe7]);
    expect(decodeSubtitleBytes(eucKr, { language: "ko" })).toBe("안녕");
    const shiftJis = new Uint8Array([0x82, 0xb1, 0x82, 0xf1]);
    expect(
      decodeSubtitleBytes(shiftJis, {
        contentType: "text/vtt; charset=shift_jis",
      }),
    ).toBe("こん");
  });

  it("keeps numbered captions unless they belong to a verified subtitle playlist", async () => {
    stubSession(new Map([["audioTab:1", [{ kind: "hls-manifest" }]]]));
    for (let part = 1; part <= 4; part += 1) {
      await addSubtitle(
        1,
        entry({
          id: `c${part}`,
          url: `https://cdn.example/subs/subtitle-${part}.vtt`,
          sourceKind: "network",
        }),
      );
    }
    expect(await getTabSubtitles(1)).toHaveLength(4);
    expect(
      await addSubtitle(
        1,
        entry({
          id: "t1",
          url: "https://cdn.example/subs/subtitle-1.vtt",
          sourceKind: "track-element",
          playerId: "doc:1",
        }),
      ),
    ).toBe(true);
    expect(
      (await getTabSubtitles(1)).find(
        ({ url }) => url === "https://cdn.example/subs/subtitle-1.vtt",
      )?.playerId,
    ).toBe("doc:1");

    // Verified playlist segments are removed and suppressed passively.
    const segmentUrls = Array.from(
      { length: 6 },
      (_, i) => `https://cdn.example/hls/seg-${i + 1}.vtt`,
    );
    for (const [i, url] of segmentUrls.slice(0, 3).entries()) {
      await addSubtitle(
        1,
        entry({ id: `seg-${i}`, url, sourceKind: "network" }),
      );
    }
    expect(await recordSubtitleStreamSegments(1, segmentUrls)).toBe(3);
    for (const [i, url] of segmentUrls.slice(3).entries()) {
      expect(
        await addSubtitle(
          1,
          entry({ id: `seg-later-${i}`, url, sourceKind: "network" }),
        ),
      ).toBe(false);
    }
    // Unrelated numbered captions remain intact; verified segments are gone.
    expect((await getTabSubtitles(1)).map(({ url }) => url)).toEqual([
      "https://cdn.example/subs/subtitle-1.vtt",
      "https://cdn.example/subs/subtitle-2.vtt",
      "https://cdn.example/subs/subtitle-3.vtt",
      "https://cdn.example/subs/subtitle-4.vtt",
    ]);
  });
});

describe("times in every subtitle format", () => {
  it("reads YouTube's XML formats", () => {
    expect(
      timed(
        '<transcript><text start="1.5" dur="2">Hi</text></transcript>',
        "srv1",
      ),
    ).toEqual([[1_500, 3_500, "Hi"]]);
    expect(
      timed('<timedtext><text t="1500" d="2000">Hi</text></timedtext>', "srv2"),
    ).toEqual([[1_500, 3_500, "Hi"]]);
    expect(
      timed(
        '<timedtext format="3"><body><p t="1500" d="2000"><s>Hi</s></p></body></timedtext>',
        "srv3",
      ),
    ).toEqual([[1_500, 3_500, "Hi"]]);
  });

  it("reads TTML clocks, frames, ticks and nested times", () => {
    const ttml = (attributes: string, body: string) =>
      timed(`<tt ${attributes}><body>${body}</body></tt>`, "ttml");
    expect(
      ttml("", '<div begin="10s"><p begin="00:00:01.5" dur="2s">A</p></div>'),
    ).toEqual([[11_500, 13_500, "A"]]);
    expect(
      ttml(
        'ttp:frameRate="25"',
        '<p begin="00:00:01:05" end="00:00:02:00">A</p>',
      ),
    ).toEqual([[1_200, 2_000, "A"]]);
    expect(
      ttml(
        'ttp:tickRate="10000000"',
        '<p begin="15000000t" end="25000000t">A</p>',
      ),
    ).toEqual([[1_500, 2_500, "A"]]);
    expect(
      ttml(
        "",
        '<p><span begin="1s" end="2s">A</span> <span begin="2s" end="4s">B</span></p>',
      ),
    ).toEqual([[1_000, 4_000, "A B"]]);
  });

  it("reads ASS, SBV and SAMI", () => {
    expect(
      timed(
        "[Events]\nFormat: Layer, Start, End, Text\nDialogue: 0,0:00:01.50,0:00:03.00,Hi, you",
        "ass",
      ),
    ).toEqual([[1_500, 3_000, "Hi, you"]]);
    expect(timed("0:00:01.500,0:00:03.000\nHi", "sbv")).toEqual([
      [1_500, 3_000, "Hi"],
    ]);
    expect(
      timed(
        "<SAMI><BODY><SYNC Start=1000><P Class=KRCC>안녕<SYNC Start=3000><P Class=KRCC>&nbsp;</BODY></SAMI>",
        "smi",
      ),
    ).toEqual([[1_000, 3_000, "안녕"]]);
  });

  it("keeps all text untimed when only a part of it has times", () => {
    const parsed = parseSubtitleTrack(
      '<tt><body><p begin="1s" end="2s">A</p><p>B</p></body></tt>',
      "ttml",
    );
    expect(parsed.kind).toBe("untimed");
    expect(parsed.text).toBe("A\nB");
  });

  it("recognizes seek previews without a picture area", () => {
    const vtt = (...cues: string[]) =>
      `WEBVTT\n\n${cues.map((cue, i) => `00:0${i}.000 --> 00:0${i + 1}.000\n${cue}`).join("\n\n")}`;
    const status = (raw: string) =>
      validateParsedSubtitleContent(parseSubtitleTrack(raw, "vtt")).status;
    expect(status(vtt("thumb_001.jpg", "thumb_002.jpg"))).toBe("thumbnail");
    expect(
      status(
        vtt(
          "https://image.example/x/storyboard#xywh=0,0,160,90",
          "https://image.example/x/storyboard#xywh=160,0,160,90",
        ),
      ),
    ).toBe("thumbnail");
    expect(status(vtt("photo.jpg", "Look at this."))).toBe("valid");
  });

  it("exports cues whose length the file leaves out, and skips empty ones", () => {
    const parsed = parseSubtitleTrack(
      JSON.stringify({
        events: [
          { tStartMs: 1_000, segs: [{ utf8: "One" }] },
          { tStartMs: 3_000, segs: [{ utf8: "Two" }] },
        ],
      }),
      "json3",
    );
    if (parsed.kind !== "timed") throw new Error(parsed.kind);
    const save = (track: typeof parsed.track) =>
      buildExportFile({
        original: track,
        format: "srt",
        sourceName: "a",
        targetLanguage: "ko",
        generated: false,
        edited: false,
        partial: false,
      })?.content;
    expect(save(parsed.track)).toContain("00:00:01,000 --> 00:00:03,000\nOne");
    expect(
      save({
        ...parsed.track,
        cues: parsed.track.cues.map((cue, i) =>
          i === 0 ? { ...cue, text: " " } : cue,
        ),
      }),
    ).not.toContain("00:00:01,000");
  });
});

describe("finding captions inside the page", () => {
  /** Chrome gives the cues of a track only while it is not off. */
  const textTrack = (
    mode: string,
    text: string,
  ): { mode: string; cues: unknown[] | null; [key: string]: unknown } => ({
    kind: "subtitles",
    label: text,
    language: "ko",
    mode,
    get cues() {
      return this.mode === "disabled"
        ? null
        : [{ startTime: 1, endTime: 2, text }];
    },
  });
  const discover = (tracks: unknown[], elements: unknown[]) => {
    class FakeElement {
      shadowRoot = null;
      querySelectorAll = () => [];
    }
    class FakeVideo extends FakeElement {
      currentSrc = "https://watch.example/clip.mp4";
      src = "";
      duration = 10;
      currentTime = 0;
      videoWidth = 640;
      videoHeight = 360;
      paused = false;
      textTracks = tracks;
      override querySelectorAll = ((selector: string) =>
        selector === "track" ? elements : []) as () => never[];
      getBoundingClientRect = () => ({
        left: 0,
        top: 0,
        right: 640,
        bottom: 360,
        width: 640,
        height: 360,
      });
    }
    const video = new FakeVideo();
    const component = new FakeElement();
    const win = {
      top: undefined as unknown,
      innerWidth: 1280,
      innerHeight: 720,
      getComputedStyle: () => ({ opacity: "1" }),
    };
    win.top = win;
    vi.stubGlobal("window", win);
    vi.stubGlobal("location", {
      origin: "https://watch.example",
      protocol: "https:",
      hostname: "watch.example",
      pathname: "/",
    });
    vi.stubGlobal("HTMLElement", FakeElement);
    vi.stubGlobal("HTMLVideoElement", FakeVideo);
    vi.stubGlobal("performance", { getEntriesByType: () => [] });
    vi.stubGlobal("document", {
      documentElement: {},
      hasFocus: () => true,
      querySelectorAll: (selector: string) =>
        selector === "*" ? [component] : [],
    });
    // The player lies in a closed shadow root.
    vi.stubGlobal("chrome", {
      dom: {
        openOrClosedShadowRoot: (element: unknown) =>
          element === component
            ? {
                querySelectorAll: (selector: string) =>
                  selector === "video, audio" ? [video] : [],
              }
            : null,
      },
    });
    return discoverPageMediaInDocument("https://watch.example");
  };

  it("reads tracks that are off, and leaves them off", () => {
    const added = textTrack("disabled", "added by script");
    const found = discover([added], []);
    expect(found?.players).toHaveLength(1);
    expect(found?.nativeTracks[0]?.cues).toEqual([
      { startMs: 1_000, endMs: 2_000, text: "added by script" },
    ]);
    expect(added.mode).toBe("disabled");
  });

  it("loads only tracks kept in the page, never files on the web", () => {
    const element = (track: unknown, src: string) => {
      const listeners = new Map<string, () => void>();
      return {
        track,
        src,
        readyState: 0,
        kind: "subtitles",
        addEventListener: (name: string, run: () => void) =>
          listeners.set(name, run),
        finish: () => listeners.get("load")?.(),
      };
    };
    const local = textTrack("disabled", "blob");
    const remote = textTrack("disabled", "remote");
    const blob = element(local, "blob:https://watch.example/1");
    const file = element(remote, "https://cdn.example/a.vtt");
    const found = discover([local, remote], [blob, file]);
    expect(found?.loadingTracks).toBe(true);
    expect(local.mode).toBe("hidden");
    expect(remote.mode).toBe("disabled");
    expect(found?.trackElements.map(({ src }) => src)).toEqual([
      "https://cdn.example/a.vtt",
    ]);
    blob.finish();
    expect(local.mode).toBe("disabled");
  });
});

describe("whose subtitles they are", () => {
  it("accepts the page's and the frame's own document in a frame", () => {
    const selectedPlayer = player({ id: "frame:1", frameId: 4 });
    const owned = (documentId: string) =>
      assessSubtitleOwnership(
        entry({
          playerId: "frame:1",
          frameId: 4,
          documentId,
          sourceKind: "track-element",
        }),
        { selectedPlayer, documentId: "page" },
      ).owned;
    expect(owned("page")).toBe(true);
    expect(owned("frame")).toBe(true);
    expect(owned("earlier")).toBe(false);
  });

  it("recognizes the video of an embedded YouTube player", () => {
    const selectedPlayer = player({
      frameId: 4,
      frameOrigin: "https://www.youtube-nocookie.com",
      embedUrl: "https://www.youtube-nocookie.com/embed/abcdefghijk",
    });
    const owned = (video: string) =>
      assessSubtitleOwnership(
        entry({
          frameId: 4,
          url: `https://www.youtube.com/api/timedtext?v=${video}&lang=en`,
        }),
        { selectedPlayer, tabUrl: "https://blog.example/post" },
      ).owned;
    expect(owned("abcdefghijk")).toBe(true);
    expect(owned("zzzzzzzzzzz")).toBe(false);
  });

  it("prefers a paused video to a silent loop and lets the user choose", () => {
    const loop = player({
      id: "doc:2",
      srcHash: "b",
      duration: 8,
      ambient: true,
      visibleArea: 40_000,
    });
    const main = player({ paused: true });
    expect(selectPreferredVideoPlayer([loop, main])?.id).toBe("doc:1");
    expect(
      selectPreferredVideoPlayer([loop, { ...main, duration: null }])?.id,
    ).toBe("doc:1");
    expect(selectPreferredVideoPlayer([loop])?.id).toBe("doc:2");
    expect(requiresManualPlayerSelection([loop, main])).toBe(true);
  });
});

describe("reading media", () => {
  const box = (type: string, body: Uint8Array | number) => {
    const size = typeof body === "number" ? body : body.length;
    const bytes = new Uint8Array(8 + size);
    new DataView(bytes.buffer).setUint32(0, bytes.length);
    bytes.set(new TextEncoder().encode(type), 4);
    if (typeof body !== "number") bytes.set(body, 8);
    return bytes;
  };
  const concat = (...parts: Uint8Array[]) =>
    new Uint8Array(parts.flatMap((part) => [...part]));
  /** Serves `file` in answers of at most `most` bytes. */
  const serve = (file: Uint8Array, most: number) =>
    vi.fn(async (_url: unknown, init?: RequestInit) => {
      const range = new Headers(init?.headers).get("range") ?? "";
      const [start = 0, end = 0] = range
        .replace("bytes=", "")
        .split("-")
        .map(Number);
      const stop = Math.min(end + 1, start + most, file.length);
      return new Response(file.slice(start, stop), {
        status: 206,
        headers: {
          "content-range": `bytes ${start}-${stop - 1}/${file.length}`,
        },
      });
    }) as unknown as typeof fetch;

  it("puts together answers shorter than asked for", async () => {
    const file = Uint8Array.from({ length: 5_000 }, (_, i) => i % 251);
    const reader = await openAuthorizedByteReader("https://cdn.example/a.mp3", {
      authorizeUrl: async () => true,
      fetchImpl: serve(file, 1_000),
    });
    expect(await reader.read(1_500, 4_800)).toEqual(file.slice(1_500, 4_800));
  });

  it("finds encryption in an index behind the media data", async () => {
    const file = concat(
      box("ftyp", 16),
      box("mdat", 300 * 1024),
      box("moov", box("trak", box("sinf", 8))),
    );
    expect(offsetOfLateMp4Index(file.slice(0, 1_000))).toBe(
      24 + 8 + 300 * 1024,
    );
    expect(hasMp4ProtectionBoxes(file.slice(0, 256 * 1024))).toBe(false);
    await expect(
      openAuthorizedByteReader("https://cdn.example/a.mp4", {
        authorizeUrl: async () => true,
        fetchImpl: serve(file, 1024 * 1024),
      }),
    ).rejects.toThrow("audioUnsupportedDrm");
  });

  it("does not take a start time in the address for a shifted file", () => {
    expect(
      detectAudioResource("https://cdn.example/a.mp4#t=60", "video/mp4"),
    ).toMatchObject({ timelineOffsetMs: 0 });
  });

  it("follows the player when a clip keeps its old timestamps", async () => {
    const end = async () => 180;
    expect(await timelineOf(end, 120_000, 60_000, 120_000)).toEqual({
      durationMs: 120_000,
      shiftMs: 60_000,
    });
    expect(await timelineOf(end, 180_000, 60_000, 180_000)).toEqual({
      durationMs: 180_000,
      shiftMs: 0,
    });
    expect(await timelineOf(end, 120_000, 60_000, null)).toEqual({
      durationMs: 120_000,
      shiftMs: 60_000,
    });
    expect(await timelineOf(end, 180_000, 40, 180_000)).toEqual({
      durationMs: 180_000,
      shiftMs: 0,
    });
  });

  it("recognizes a DASH manifest named .xml", () => {
    expect(
      detectAudioResource("https://cdn.example/v.xml", "application/dash+xml"),
    ).toMatchObject({ kind: "dash-manifest" });
    expect(
      detectAudioResource("https://cdn.example/feed.xml", "application/xml"),
    ).toBeNull();
  });

  it("combines segment templates of a track and its quality", () => {
    const parsed = parseDashManifest(
      `<MPD type="static" mediaPresentationDuration="PT8S"><Period>
        <AdaptationSet contentType="video"/>
        <AdaptationSet contentType="audio" mimeType="audio/mp4">
          <SegmentTemplate timescale="1000" duration="4000" startNumber="7"/>
          <Representation id="low" bandwidth="1" codecs="mp4a.40.2">
            <SegmentTemplate initialization="i-$RepresentationID$.mp4" media="$RepresentationID$-$Number%05u$.m4s"/>
          </Representation>
          <Representation id="high" bandwidth="9" codecs="mp4a.40.2">
            <SegmentTemplate initialization="h.mp4" media="h-$Number%d$.m4s"/>
          </Representation>
        </AdaptationSet></Period></MPD>`,
      "https://cdn.example/v/main.mpd",
    );
    if (!parsed.ok || parsed.kind !== "media") throw new Error("unreadable");
    expect(parsed.plan.segments.map(({ url }) => url)).toEqual([
      "https://cdn.example/v/low-00007.m4s",
      "https://cdn.example/v/low-00008.m4s",
    ]);
    expect(parsed.plan.initSegmentUrl).toBe("https://cdn.example/v/i-low.mp4");
  });

  it("offers the subtitle playlists of a master playlist", () => {
    expect(
      extractManifestSubtitleRenditions(
        '#EXTM3U\n#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="Korean",LANGUAGE="ko",URI="ko.m3u8"',
        "https://cdn.example/main.m3u8",
        "hls-manifest",
      ),
    ).toMatchObject([
      { url: "https://cdn.example/ko.m3u8", language: "ko", format: "vtt" },
    ]);
  });
});

describe("hearing speech", () => {
  const heard = (
    noSpeech: number,
    confidence: number,
    language: string,
    probability: number,
  ): LocalSttHearing => ({
    noSpeech,
    confidence,
    looped: false,
    language: { candidates: [{ language, probability }] } as never,
  });
  it("refuses sure words on music and keeps unsure words of real speech", () => {
    expect(isBelievable(heard(0.92, -0.7, "en", 0.35), "en", false)).toBe(
      false,
    );
    expect(isBelievable(heard(0.05, -1.15, "ko", 0.72), "ko", false)).toBe(
      true,
    );
    expect(isBelievable(heard(0.4, -1.15, "ko", 0.72), "ko", false)).toBe(
      false,
    );
  });

  it("treats every refusal of the media server as a failed read", () => {
    for (const status of [401, 410, 416, 502, 503]) {
      expect(failureStageFor(`http${status}`)).toBe("acquisition");
    }
  });
});

describe("languages and translation", () => {
  it("normalizes tags and knows which name no language", () => {
    expect(normalizeLanguageTag("en_US")).toBe("en-US");
    expect(normalizeLanguageTag("kor")).toBe("ko");
    expect(normalizeLanguageTag("und")).toBeNull();
  });

  it("takes both Chinese scripts for the same speech", () => {
    expect(isSameSpokenLanguage("zh-Hant", "zh")).toBe(true);
    expect(isSameSpokenLanguage("zh-Hans", "ja")).toBe(false);
  });

  it("never downloads a language detector by itself", async () => {
    const create = vi.fn();
    const detected = await detectSubtitleLanguage("안녕하세요", {
      signal: new AbortController().signal,
      scope: {
        document: {},
        LanguageDetector: { availability: async () => "downloadable", create },
      } as never,
      withoutModel: async () => "ko",
    });
    expect(detected).toBe("ko");
    expect(create).not.toHaveBeenCalled();
  });

  const pivot = {
    kind: "pivot-en",
    sourceLanguage: "ko",
    targetLanguage: "ja",
    pivotLanguage: "en",
    legs: [
      {
        pair: { sourceLanguage: "ko", targetLanguage: "en" },
        state: "downloadable",
      },
      {
        pair: { sourceLanguage: "en", targetLanguage: "ja" },
        state: "downloadable",
      },
    ],
    state: "downloadable",
    requiresDownload: true,
  } as never;

  it("asks for both halves of a detour within the same click", async () => {
    const asked: string[] = [];
    let release = () => {};
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prepared = prepareRouteTranslator(pivot, {
      allowDownload: true,
      scope: {
        document: {},
        navigator: { userActivation: { isActive: true } },
        Translator: {
          availability: async () => "downloadable",
          create: async (pair: { sourceLanguage: string }) => {
            asked.push(pair.sourceLanguage);
            await waiting;
            return { translate: async (text: string) => text, destroy() {} };
          },
        },
      } as never,
    });
    await vi.waitFor(() => expect(asked.sort()).toEqual(["en", "ko"]));
    release();
    expect((await prepared).ok).toBe(true);
  });

  it("does not reuse a translator that failed", async () => {
    let made = 0;
    const scope = {
      document: {},
      Translator: {
        availability: async () => "available",
        create: async () => {
          made += 1;
          return {
            translate: async () => {
              throw new Error("broken");
            },
            destroy() {},
          };
        },
      },
    } as never;
    const pool = new TranslatorSessionPool();
    const plan = {
      kind: "direct",
      sourceLanguage: "en",
      targetLanguage: "ko",
      legs: [
        {
          pair: { sourceLanguage: "en", targetLanguage: "ko" },
          state: "ready",
        },
      ],
      state: "ready",
      requiresDownload: false,
    } as never;
    for (let use = 0; use < 2; use += 1) {
      const got = await pool.acquire(plan, { scope });
      if (!got.ok) throw new Error("unavailable");
      await expect(
        got.translator.translateText("a", new AbortController().signal),
      ).rejects.toThrow();
      got.translator.destroy();
    }
    expect(made).toBe(2);
  });
});

describe("keeping long subtitles", () => {
  const track = (chars: number) => {
    const built = createDerivedTimedTrack({
      id: "t",
      origin: "generated",
      cues: Array.from({ length: chars / 100 }, (_, i) => ({
        id: `c${i}`,
        startMs: i * 1_000,
        endMs: i * 1_000 + 900,
        text: "a".repeat(100),
      })),
    });
    if (!built.ok) throw new Error(built.error);
    return built.track;
  };
  const save = (chars: number) =>
    saveTabPanelState(1, {
      ...createEmptyTabPanelState(1, 0, "https://site.example", "ko", "doc"),
      recognizedOriginalTrack: track(chars),
    });

  it("keeps hours of speech and never drops subtitles silently", async () => {
    stubSession();
    const long = await save(300_000);
    expect(long.ok).toBe(true);
    expect(long.state.originalTrack).not.toBeNull();
    expect((await save(500_000)).ok).toBe(false);
  });
});
