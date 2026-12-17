import { afterEach, describe, expect, it, vi } from "vitest";
import { translateSubtitleTrack } from "../lib/ai/translation-job";
import type { ChromeAIGlobalScope } from "../lib/ai/types";
import { getSessionMemo, saveSessionMemo } from "../lib/editor";
import { isPanelRuntimeMessage } from "../lib/messaging";
import {
  normalizeSubtitlePresentationText,
  parseSubtitleTrack,
  readOriginalSubtitleBytes,
} from "../lib/subtitles/parser";
import {
  createDerivedTimedTrack,
  createUntimedSubtitleTrack,
} from "../lib/subtitles/serializer";
import { buildOverlayCues } from "../lib/video/overlay";
import { buildFloatingPanelPayload } from "../lib/video/panel-payload";
import {
  clampPanelFontOffset,
  clampPanelPosition,
  clearTabPanelState,
  computeResponsiveFontSize,
  createEmptyTabPanelState,
  DEFAULT_FLOATING_PANEL_POSITION,
  getFloatingPanelPosition,
  resetTabPanelStateWriteCache,
  saveFloatingPanelPosition,
  saveTabPanelState,
} from "../lib/video/panel-state";
import {
  filterMeaningfulVideoPlayers,
  type VideoPlayer,
} from "../lib/video/players";

afterEach(() => {
  vi.unstubAllGlobals();
  resetTabPanelStateWriteCache();
});

function stubChromeStorage() {
  const local = new Map<string, unknown>();
  const session = new Map<string, unknown>();
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: vi.fn(async (keys: string | string[]) => {
          const list = Array.isArray(keys) ? keys : [keys];
          const out: Record<string, unknown> = {};
          for (const k of list) {
            if (local.has(k)) out[k] = local.get(k);
          }
          return out;
        }),
        set: vi.fn(async (obj: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(obj)) local.set(k, v);
        }),
      },
      session: {
        get: vi.fn(async (keys: string | string[]) => {
          const list = Array.isArray(keys) ? keys : [keys];
          const out: Record<string, unknown> = {};
          for (const k of list) {
            if (session.has(k)) out[k] = session.get(k);
          }
          return out;
        }),
        set: vi.fn(async (obj: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(obj)) session.set(k, v);
        }),
        remove: vi.fn(async (keys: string | string[]) => {
          const list = Array.isArray(keys) ? keys : [keys];
          for (const k of list) session.delete(k);
        }),
      },
    },
  });
  return { local, session };
}

describe("subtitle speaker-marker normalization", () => {
  it("strips leading speaker markers while preserving mid-line >, accessibility cues, line breaks, and original bytes", () => {
    expect(
      normalizeSubtitlePresentationText(">> I think you looked too closely."),
    ).toBe("I think you looked too closely.");
    expect(
      normalizeSubtitlePresentationText(
        ">> First speaker\n>>> Second speaker\n>> [Music]\n>> (applause)",
      ),
    ).toBe("First speaker\nSecond speaker\n[Music]\n(applause)");
    // Preserves mid-line greater-than operators and single leading >
    expect(
      normalizeSubtitlePresentationText("If x > 5 and y >> 1 then ok"),
    ).toBe("If x > 5 and y >> 1 then ok");
    expect(normalizeSubtitlePresentationText("> Single quote line")).toBe(
      "> Single quote line",
    );
    // Drops marker-only lines cleanly
    expect(normalizeSubtitlePresentationText(">>\n>> Actual speech")).toBe(
      "Actual speech",
    );

    // VTT parsing strips >> from cues while keeping raw original bytes untouched
    const rawVtt =
      "WEBVTT\n\n00:00:01.000 --> 00:00:03.500\n>> I think you looked too closely.\n>> [Music]\n";
    const originalBytes = new TextEncoder().encode(rawVtt);
    const parsed = parseSubtitleTrack(rawVtt, "vtt", { originalBytes });
    expect(parsed.kind).toBe("timed");
    if (parsed.kind !== "timed") return;
    expect(parsed.track.cues[0]?.text).toBe(
      "I think you looked too closely.\n[Music]",
    );
    expect(parsed.track.cues[0]?.startMs).toBe(1000);
    expect(parsed.track.cues[0]?.endMs).toBe(3500);
    // Original downloaded bytes are never mutated
    const roundTripped = readOriginalSubtitleBytes(parsed.track.original);
    expect(roundTripped).not.toBeNull();
    expect(new TextDecoder().decode(roundTripped ?? new Uint8Array())).toBe(
      rawVtt,
    );

    // JSON3 and TTML/XML formats also strip leading >>
    const rawJson3 = JSON.stringify({
      events: [
        {
          tStartMs: 500,
          dDurationMs: 2000,
          segs: [{ utf8: ">> Hello from YouTube." }],
        },
      ],
    });
    const parsedJson3 = parseSubtitleTrack(rawJson3, "json3");
    expect(parsedJson3.kind).toBe("timed");
    if (parsedJson3.kind === "timed") {
      expect(parsedJson3.track.cues[0]?.text).toBe("Hello from YouTube.");
    }

    const rawTtml =
      '<tt xml:lang="en"><body><div><p>&gt;&gt; Speaker line</p></div></body></tt>';
    const parsedTtml = parseSubtitleTrack(rawTtml, "ttml");
    expect(parsedTtml.kind).toBe("untimed");
    if (parsedTtml.kind === "untimed") {
      expect(parsedTtml.track.plainText).toBe("Speaker line");
    }
  });

  it("applies speaker-marker normalization consistently to overlay cues and translation input/output", async () => {
    const rawTrack = createDerivedTimedTrack({
      id: "t1",
      origin: "generated",
      language: "en",
      cues: [
        {
          id: "c1",
          startMs: 1000,
          endMs: 3000,
          text: ">> I think you looked too closely.",
        },
      ],
    });
    if (!rawTrack.ok) throw new Error(rawTrack.error);

    const overlayCues = buildOverlayCues(rawTrack.track);
    expect(overlayCues).toEqual([
      {
        startMs: 1000,
        endMs: 3000,
        text: "I think you looked too closely.",
      },
    ]);

    const seenInputs: string[] = [];
    const scope: ChromeAIGlobalScope = {
      Translator: {
        availability: async () => "available",
        create: async () => ({
          translate: async (text: string) => {
            seenInputs.push(text);
            return `>> 너무 자세히 본 것 같아요.`;
          },
          destroy: () => undefined,
        }),
      },
    };
    const res = await translateSubtitleTrack(
      rawTrack.track,
      { sourceLanguage: "en", targetLanguage: "ko" },
      { signal: new AbortController().signal, scope },
    );
    expect(seenInputs).toEqual(["I think you looked too closely."]);
    expect(res.track.plainText).toBe("너무 자세히 본 것 같아요.");
  });
});

describe("responsive floating panel typography and positioning", () => {
  it("scales subtitle font size proportionally with panel dimensions and respects manual A-/A+ offset", async () => {
    stubChromeStorage();
    const narrow = computeResponsiveFontSize({ width: 280 });
    const medium = computeResponsiveFontSize({ width: 420 });
    const wide = computeResponsiveFontSize({ width: 640 });
    const extraWide = computeResponsiveFontSize({ width: 760 });
    expect(narrow).toBe(13);
    expect(medium).toBe(16);
    expect(wide).toBeGreaterThan(medium);
    expect(extraWide).toBeGreaterThan(wide);
    expect(extraWide).toBeLessThanOrEqual(28);

    // Manual A-/A+ offset adjusts proportionally on top of responsive size
    expect(
      computeResponsiveFontSize({ width: 640, fontSizeOffset: 4 }),
    ).toBeGreaterThan(wide);
    expect(
      computeResponsiveFontSize({ width: 640, fontSizeOffset: -4 }),
    ).toBeLessThan(wide);

    // Tight panel height avoids clipping large text while taller panels allow larger typography
    const shortWide = computeResponsiveFontSize({ width: 720, height: 92 });
    const tallWide = computeResponsiveFontSize({ width: 720, height: 280 });
    expect(tallWide).toBeGreaterThanOrEqual(shortWide);

    expect(clampPanelFontOffset(-99)).toBe(-6);
    expect(clampPanelFontOffset(99)).toBe(10);

    // Persists fontSizeOffset alongside width/height/position and validates runtime messages
    await saveFloatingPanelPosition({
      xRatio: 0.4,
      yRatio: 0.8,
      width: 600,
      height: 200,
      fontSize: 22,
      fontSizeOffset: 2,
    });
    const loaded = await getFloatingPanelPosition();
    expect(loaded.fontSizeOffset).toBe(2);
    expect(loaded.width).toBe(600);
    expect(loaded.height).toBe(200);

    expect(
      clampPanelPosition({ xRatio: 0.5, yRatio: 0.5, fontSizeOffset: 4 })
        .fontSizeOffset,
    ).toBe(4);
    expect(
      isPanelRuntimeMessage({
        type: "PANEL_SET_POSITION",
        position: { xRatio: 0.5, yRatio: 0.8, width: 520, fontSizeOffset: 2 },
      }),
    ).toBe(true);
    expect(
      isPanelRuntimeMessage({
        type: "PANEL_SET_POSITION",
        position: {
          xRatio: 0.5,
          yRatio: 0.8,
          fontSizeOffset: Number.NaN,
        },
      }),
    ).toBe(false);
  });
});

describe("meaningful player filtering and automatic audio fallback payload", () => {
  it("filters hidden/decorative and duplicate video players so a single real video hides the selector", () => {
    const realMain: VideoPlayer = {
      id: "doc:1",
      duration: 240,
      width: 1280,
      height: 720,
      paused: false,
      visible: true,
      visibleArea: 921_600,
      srcKind: "direct",
      srcHash: "hash-main",
      frameId: 0,
      frameOrigin: "https://video.example",
    };
    const hiddenPlaceholder: VideoPlayer = {
      id: "doc:2",
      duration: null,
      width: 0,
      height: 0,
      paused: true,
      visible: false,
      visibleArea: 0,
      srcKind: "none",
      frameId: 0,
      frameOrigin: "https://video.example",
    };
    const duplicateMain: VideoPlayer = {
      ...realMain,
      id: "doc:3",
      paused: true,
    };
    const secondLegitVideo: VideoPlayer = {
      id: "doc:4",
      duration: 95,
      width: 640,
      height: 360,
      paused: true,
      visible: true,
      visibleArea: 230_400,
      srcKind: "direct",
      srcHash: "hash-second",
      frameId: 0,
      frameOrigin: "https://video.example",
    };

    const singleFiltered = filterMeaningfulVideoPlayers([
      realMain,
      hiddenPlaceholder,
      duplicateMain,
    ]);
    expect(singleFiltered.map((p) => p.id)).toEqual(["doc:1"]);

    const multiFiltered = filterMeaningfulVideoPlayers([
      realMain,
      hiddenPlaceholder,
      secondLegitVideo,
    ]);
    expect(multiFiltered.map((p) => p.id)).toEqual(["doc:1", "doc:4"]);

    const state = {
      ...createEmptyTabPanelState(1, 1, "https://video.example", "ko"),
      players: [realMain, hiddenPlaceholder, duplicateMain],
      selectedPlayerId: "doc:1",
    };
    const payload = buildFloatingPanelPayload(
      state,
      DEFAULT_FLOATING_PANEL_POSITION,
      "can_generate",
    );
    // Only 1 meaningful player remains -> panel hides manual video selector
    expect(payload.players).toHaveLength(1);
    // Accessible media enables primary floating panel action even without original captions
    expect(payload.hasOriginalTrack).toBe(false);
    expect(payload.canGenerateAudio).toBe(true);
    expect(payload.primaryActionKind).toBe("generate");

    // Unsupported stream or detection OFF keeps primary action disabled truthfully
    const unsupportedPayload = buildFloatingPanelPayload(
      state,
      DEFAULT_FLOATING_PANEL_POSITION,
      "unsupported_stream",
    );
    expect(unsupportedPayload.canGenerateAudio).toBe(false);
    expect(unsupportedPayload.primaryActionKind).toBe("none");

    const pausedPayload = buildFloatingPanelPayload(
      state,
      DEFAULT_FLOATING_PANEL_POSITION,
      "detection_off",
    );
    expect(pausedPayload.canGenerateAudio).toBe(false);
    expect(pausedPayload.primaryActionKind).toBe("none");
  });
});

describe("independent session memo persistence and isolation", () => {
  it("preserves session memo across tab panel state updates and clears without fabricating timestamps", async () => {
    stubChromeStorage();
    await saveSessionMemo("My personal study notes\nLine two");
    expect(await getSessionMemo()).toBe("My personal study notes\nLine two");

    // Updating or clearing tab panel state (e.g. detection toggle or subtitle updates) never overwrites memo
    const tabState = createEmptyTabPanelState(
      42,
      1,
      "https://video.example",
      "ko",
    );
    await saveTabPanelState(42, tabState);
    await clearTabPanelState(42);
    expect(await getSessionMemo()).toBe("My personal study notes\nLine two");

    // Manual memo translation uses an untimed track and never fabricates subtitle timestamps
    const memoTrack = createUntimedSubtitleTrack({
      id: "memo",
      text: "My personal study notes",
      origin: "manual",
    });
    expect(memoTrack.timing).toBe("untimed");
    expect(memoTrack.origin).toBe("manual");
  });
});
