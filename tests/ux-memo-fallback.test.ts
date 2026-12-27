import { afterEach, describe, expect, it, vi } from "vitest";
import { translateSubtitleTrack } from "../lib/ai/translation-job";
import type { ChromeAIGlobalScope } from "../lib/ai/types";
import { getSessionMemo, saveSessionMemo } from "../lib/editor";
import { isExtensionMessage, isPanelRuntimeMessage } from "../lib/messaging";
import {
  normalizeSubtitlePresentationText,
  parseSubtitleTrack,
  readOriginalSubtitleBytes,
} from "../lib/subtitles/parser";
import {
  createDerivedTimedTrack,
  createUntimedSubtitleTrack,
} from "../lib/subtitles/serializer";
import {
  filterGeneratedTranscriptsForPlayer,
  filterSubtitlesForPlayer,
  resolveTabMediaCapability,
} from "../lib/video/media-capability";
import { buildOverlayCues } from "../lib/video/overlay";
import { buildFloatingPanelPayload } from "../lib/video/panel-payload";
import {
  clampPanelPosition,
  clearTabPanelState,
  computeResponsiveFontSize,
  createEmptyTabPanelState,
  DEFAULT_FLOATING_PANEL_POSITION,
  getFloatingPanelPosition,
  mediaSessionIdentityForState,
  resetTabPanelStateWriteCache,
  saveFloatingPanelPosition,
  saveTabPanelState,
} from "../lib/video/panel-state";
import {
  filterMeaningfulVideoPlayers,
  hasSameVerifiedMediaIdentity,
  requiresManualPlayerSelection,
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

describe("shared primary subtitle action", () => {
  it("accepts the popup action only with a valid tab and revision", () => {
    const message = { type: "START_TAB_PRIMARY_ACTION", tabId: 1, revision: 0 };
    expect(isExtensionMessage(message)).toBe(true);
    expect(isExtensionMessage({ ...message, revision: undefined })).toBe(false);
    expect(isExtensionMessage({ ...message, tabId: -1 })).toBe(false);
  });
});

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
  it("scales subtitle font size from panel geometry and restores automatic sizing for legacy saved values", async () => {
    stubChromeStorage();
    const narrow = computeResponsiveFontSize({ width: 280 });
    const medium = computeResponsiveFontSize({ width: 420 });
    const wide = computeResponsiveFontSize({ width: 640 });
    const extraWide = computeResponsiveFontSize({ width: 760 });
    expect(narrow).toBe(12);
    expect(medium).toBe(16);
    expect(computeResponsiveFontSize({ width: 390 })).toBeGreaterThan(narrow);
    expect(computeResponsiveFontSize({ width: 390, height: 121 })).toBe(12);
    expect(wide).toBeGreaterThan(medium);
    expect(extraWide).toBeGreaterThan(wide);
    expect(extraWide).toBeGreaterThan(28);

    // Short panels are constrained by available text area; taller panels allow width scaling.
    const shortWide = computeResponsiveFontSize({ width: 720, height: 92 });
    const tallWide = computeResponsiveFontSize({ width: 720, height: 280 });
    expect(tallWide).toBeGreaterThan(shortWide);

    // Old saved font values are accepted as legacy input and discarded on save.
    await saveFloatingPanelPosition({
      xRatio: 0.4,
      yRatio: 0.8,
      width: 600,
      height: 200,
      fontSize: 22,
      fontSizeOffset: 10,
    });
    const loaded = await getFloatingPanelPosition();
    expect(loaded).not.toHaveProperty("fontSize");
    expect(loaded).not.toHaveProperty("fontSizeOffset");
    expect(loaded.width).toBe(600);
    expect(loaded.height).toBe(200);

    const clampedLegacy = clampPanelPosition({
      xRatio: 0.5,
      yRatio: 0.5,
      fontSize: 42,
      fontSizeOffset: 10,
    });
    expect(clampedLegacy).not.toHaveProperty("fontSize");
    expect(clampedLegacy).not.toHaveProperty("fontSizeOffset");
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
      width: 640,
      height: 360,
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
    expect(singleFiltered[0]?.width).toBe(1280);

    const resolutionUpdated = filterMeaningfulVideoPlayers([
      { ...realMain, width: 640, height: 360 },
    ]);
    expect(resolutionUpdated[0]?.id).toBe(realMain.id);
    expect(resolutionUpdated[0]?.srcHash).toBe(realMain.srcHash);
    expect(
      hasSameVerifiedMediaIdentity(realMain, {
        ...realMain,
        id: "replacement-node",
        width: 640,
        height: 360,
      }),
    ).toBe(true);
    expect(
      mediaSessionIdentityForState({
        pageOrigin: "https://video.example",
        documentId: "doc-a",
        selectedPlayerId: "doc:1",
        players: [realMain],
      }),
    ).toBe(
      mediaSessionIdentityForState({
        pageOrigin: "https://video.example",
        documentId: "doc-a",
        selectedPlayerId: "replacement-node",
        players: [{ ...realMain, id: "replacement-node" }],
      }),
    );

    const multiFiltered = filterMeaningfulVideoPlayers([
      realMain,
      hiddenPlaceholder,
      secondLegitVideo,
    ]);
    expect(multiFiltered.map((p) => p.id)).toEqual(["doc:1", "doc:4"]);
    expect(hasSameVerifiedMediaIdentity(realMain, secondLegitVideo)).toBe(
      false,
    );
    expect(requiresManualPlayerSelection(multiFiltered)).toBe(false);
    expect(
      requiresManualPlayerSelection(
        multiFiltered.map((player) => ({ ...player, paused: false })),
      ),
    ).toBe(true);

    const sameMseSource = filterMeaningfulVideoPlayers([
      {
        ...realMain,
        id: "mse:1",
        srcKind: "blob",
        srcHash: "same-blob-hash",
      },
      {
        ...duplicateMain,
        id: "mse:2",
        srcKind: "blob",
        srcHash: "same-blob-hash",
      },
    ]);
    expect(sameMseSource).toHaveLength(1);
    expect(
      filterMeaningfulVideoPlayers([
        {
          ...realMain,
          id: "mse:1",
          srcKind: "blob",
          srcHash: "mse-a",
        },
        {
          ...duplicateMain,
          id: "mse:2",
          srcKind: "blob",
          srcHash: "mse-b",
        },
      ]),
    ).toHaveLength(2);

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
    expect(payload.showPlayerSelector).toBe(false);
    // Accessible media enables primary floating panel action even without original captions
    expect(payload.hasOriginalTrack).toBe(false);
    expect(payload.canGenerateAudio).toBe(true);
    expect(payload.primaryActionKind).toBe("generate");

    const manualSelectionPayload = buildFloatingPanelPayload(
      {
        ...state,
        players: multiFiltered.map((player) => ({ ...player, paused: false })),
      },
      DEFAULT_FLOATING_PANEL_POSITION,
      "can_generate",
    );
    expect(manualSelectionPayload.players).toHaveLength(2);
    expect(manualSelectionPayload.showPlayerSelector).toBe(true);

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

    // While a click still looks for captions or sound, nothing is missing yet.
    const startingPayload = buildFloatingPanelPayload(
      state,
      DEFAULT_FLOATING_PANEL_POSITION,
      "unsupported_stream",
      { canGenerateAudio: true, isStarting: true },
    );
    expect(startingPayload.noticeMessage).toBe("Generating subtitles…");

    // Lines that are there already stay in sight while more is started.
    const track = {
      cues: [{ id: "1", startMs: 0, endMs: 1_000, text: "Hello" }],
      plainText: "Hello",
      language: "en",
    } as unknown as NonNullable<typeof state.originalTrack>;
    const resumingPayload = buildFloatingPanelPayload(
      { ...state, originalTrack: track },
      DEFAULT_FLOATING_PANEL_POSITION,
      "can_generate",
      { canGenerateAudio: true, isStarting: true },
    );
    expect(resumingPayload.noticeMessage).not.toBe("Generating subtitles…");
  });

  it("excludes subtitles and generated transcripts explicitly bound to another video player", () => {
    const videoA: VideoPlayer = {
      id: "doc:1",
      duration: 120,
      width: 1280,
      height: 720,
      paused: true,
      visible: true,
      srcKind: "direct",
      srcHash: "hash-a",
      frameId: 0,
      frameOrigin: "https://video.example",
    };
    const videoB: VideoPlayer = {
      id: "doc:2",
      duration: 90,
      width: 1280,
      height: 720,
      paused: false,
      visible: true,
      srcKind: "direct",
      srcHash: "hash-b",
      frameId: 0,
      frameOrigin: "https://video.example",
    };
    const audioA = {
      id: "aud-a",
      name: "video-a.mp4",
      format: "mp4" as const,
      kind: "muxed" as const,
      urlHash: "hash-a",
      contentType: "video/mp4",
      contentLength: 1024,
      timelineOffsetMs: 0,
      detectedAt: 10,
    };
    const audioB = {
      id: "aud-b",
      name: "video-b.mp4",
      format: "mp4" as const,
      kind: "muxed" as const,
      urlHash: "hash-b",
      contentType: "video/mp4",
      contentLength: 2048,
      timelineOffsetMs: 0,
      detectedAt: 20,
    };
    const trackForA = {
      id: "sub-a",
      url: "https://video.example/a.vtt",
      name: "English",
      format: "vtt" as const,
      contentType: "text/vtt",
      detectedAt: 15,
      playerId: "doc:1",
    };
    const untaggedTabTrack = {
      id: "sub-tab",
      url: "https://video.example/tab.vtt",
      name: "Tab Track",
      format: "vtt" as const,
      contentType: "text/vtt",
      detectedAt: 25,
    };
    const genBuilt = createDerivedTimedTrack({
      id: "gen-a",
      origin: "generated",
      language: "en",
      generated: {
        engineId: "whisper-base-q8",
        sourceAudioId: "aud-a",
        sourceAudioName: "video-a.mp4",
        sourceType: "detected-resource",
        timingProvenance: "approximate",
        timingBasis: "media-time",
        timelineOffsetMs: 0,
        partialFailureCount: 0,
        generatedAt: 30,
      },
      cues: [{ id: "c1", startMs: 0, endMs: 2000, text: "Video A speech" }],
    });
    if (!genBuilt.ok) throw new Error(genBuilt.error);
    const genRecordA = {
      id: "gen-a",
      filename: "video-a.vtt",
      recognizedTrack: genBuilt.track,
      createdAt: 30,
      updatedAt: 30,
      status: "complete" as const,
    };

    // Selecting captionless Video B must NOT pick Video A's track or generated transcript
    expect(filterSubtitlesForPlayer([trackForA], videoB)).toEqual([]);
    expect(
      filterSubtitlesForPlayer([trackForA, untaggedTabTrack], videoB).map(
        (s) => s.id,
      ),
    ).toEqual(["sub-tab"]);
    expect(
      filterGeneratedTranscriptsForPlayer(
        [genRecordA],
        videoB,
        [audioA, audioB],
        2,
      ),
    ).toEqual([]);

    // Video B therefore resolves to its own direct_audio fallback instead of Video A's subtitles
    const capForB = resolveTabMediaCapability({
      origin: "https://video.example",
      subtitles: [trackForA],
      generatedTranscripts: [genRecordA],
      audioResources: [audioA, audioB],
      players: [videoA, videoB],
      selectedPlayer: videoB,
    });
    expect(capForB.prioritizeSubtitles).toBe(false);
    expect(capForB.primaryStrategy).toBe("direct_audio");
    expect(capForB.mediaAvailability.kind).toBe("accessible");
    if (capForB.mediaAvailability.kind === "accessible") {
      expect(capForB.mediaAvailability.resource.id).toBe("aud-b");
    }

    // Video A still matches its own subtitle and generated transcript
    expect(
      filterGeneratedTranscriptsForPlayer(
        [genRecordA],
        videoA,
        [audioA, audioB],
        2,
      ).map((r) => r.id),
    ).toEqual(["gen-a"]);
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
