import { afterEach, describe, expect, it, vi } from "vitest";
import { discoverPageMediaInDocument } from "../lib/video/players";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("native cue tag sanitization (CodeQL #3)", () => {
  it("strips nested HTML/VTT tags completely without leaving reconstructed tags while preserving plain text", () => {
    const cues = [
      {
        startTime: 0,
        endTime: 2,
        text: "<v Speaker><i>Hello</i></v> <00:00:01.000>world",
      },
      {
        startTime: 2,
        endTime: 4,
        text: "<scr<script>ipt>alert(1)</scr</script>ipt> safe",
      },
      {
        startTime: 4,
        endTime: 6,
        text: "a < b stays readable",
      },
    ];
    const fakeVideo = {
      currentSrc: "https://watch.example/clip.mp4",
      src: "",
      duration: 10,
      currentTime: 0,
      videoWidth: 640,
      videoHeight: 360,
      paused: false,
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        right: 640,
        bottom: 360,
        width: 640,
        height: 360,
      }),
      querySelectorAll: () => [],
      textTracks: [
        {
          kind: "subtitles",
          label: "English",
          language: "en",
          cues,
        },
      ],
    };

    vi.stubGlobal("window", {
      top: undefined,
      innerWidth: 1280,
      innerHeight: 720,
      getComputedStyle: () => ({
        display: "block",
        visibility: "visible",
        opacity: "1",
      }),
    });
    (globalThis.window as { top: unknown }).top = globalThis.window;
    vi.stubGlobal("location", {
      origin: "https://watch.example",
      protocol: "https:",
    });
    vi.stubGlobal("HTMLVideoElement", class {});
    vi.stubGlobal("document", {
      documentElement: { clientWidth: 1280, clientHeight: 720 },
      hasFocus: () => true,
      querySelectorAll: (selector: string) =>
        selector === "video, audio" ? [fakeVideo] : [],
    });
    vi.stubGlobal("performance", {
      getEntriesByType: () => [],
    });

    const discovered = discoverPageMediaInDocument("https://watch.example");
    expect(discovered?.nativeTracks).toHaveLength(1);
    const texts = discovered?.nativeTracks[0]?.cues.map((c) => c.text) ?? [];
    expect(texts[0]).toBe("Hello world");
    expect(texts[1]).not.toContain("<script");
    expect(texts[1]).not.toContain("</script");
    expect(texts[1]).toContain("safe");
    expect(texts[2]).toBe("a < b stays readable");
  });
});
