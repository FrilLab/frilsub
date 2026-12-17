import { describe, expect, it } from "vitest";
import { isPanelRuntimeMessage } from "../lib/messaging";
import { computeTrackContentRevision } from "../lib/stt/history";
import { createDerivedTimedTrack } from "../lib/subtitles/serializer";
import { clampPanelCoordinates, findActiveCueText } from "../lib/video/overlay";
import { buildFloatingPanelPayload } from "../lib/video/panel-payload";
import {
  computeTabPanelStateSignature,
  createEmptyTabPanelState,
  DEFAULT_FLOATING_PANEL_POSITION,
  findCachedTabTranslation,
  sanitizeTrackForSession,
  upsertCachedTabTranslation,
} from "../lib/video/panel-state";

describe("floating subtitle panel helpers and shared state", () => {
  it("resolves active cues accurately including overlapping cues and boundaries", () => {
    const cues = [
      { startMs: 1000, endMs: 3000, text: "First line" },
      { startMs: 2500, endMs: 4500, text: "Overlapping line" },
      { startMs: 5000, endMs: 7000, text: "Later line" },
    ];
    expect(findActiveCueText(cues, 999)).toBe("");
    expect(findActiveCueText(cues, 1000)).toBe("First line");
    expect(findActiveCueText(cues, 2600)).toBe("First line\nOverlapping line");
    expect(findActiveCueText(cues, 3000)).toBe("Overlapping line");
    expect(findActiveCueText(cues, 4500)).toBe("");
    expect(findActiveCueText(cues, 5500)).toBe("Later line");
  });

  it("clamps floating panel coordinates strictly within the visible viewport", () => {
    const clampedTopLeft = clampPanelCoordinates({
      left: -200,
      top: -50,
      panelWidth: 320,
      panelHeight: 90,
      viewportWidth: 1280,
      viewportHeight: 720,
    });
    expect(clampedTopLeft.left).toBe(8);
    expect(clampedTopLeft.top).toBe(8);
    expect(clampedTopLeft.xRatio).toBe(0);
    expect(clampedTopLeft.yRatio).toBe(0);

    const clampedBottomRight = clampPanelCoordinates({
      left: 5000,
      top: 4000,
      panelWidth: 320,
      panelHeight: 90,
      viewportWidth: 1280,
      viewportHeight: 720,
    });
    expect(clampedBottomRight.left).toBe(1280 - 320 - 8);
    expect(clampedBottomRight.top).toBe(720 - 90 - 8);
    expect(clampedBottomRight.xRatio).toBe(1);
    expect(clampedBottomRight.yRatio).toBe(1);
  });

  it("strips original raw bytes from session panel tracks and reuses valid cached translations", () => {
    const built = createDerivedTimedTrack({
      id: "sub-1",
      origin: "generated",
      language: "en",
      original: {
        trackId: "sub-1",
        format: "vtt",
        filename: "clip.vtt",
        base64: "V0VCVlRUCg==",
      },
      cues: [{ id: "c1", startMs: 0, endMs: 2000, text: "Hello world" }],
    });
    if (!built.ok) throw new Error(built.error);

    const sanitized = sanitizeTrackForSession(built.track);
    expect(sanitized?.original?.base64).toBeUndefined();
    expect(sanitized?.original?.filename).toBe("clip.vtt");

    const trBuilt = createDerivedTimedTrack({
      id: "sub-1:translated:ko",
      origin: "translated",
      language: "ko",
      sourceLanguage: "en",
      cues: [{ id: "c1", startMs: 0, endMs: 2000, text: "안녕하세요" }],
    });
    if (!trBuilt.ok) throw new Error(trBuilt.error);

    const cachedMap = upsertCachedTabTranslation({}, "sub-1", built.track, {
      sourceTrackRevision: computeTrackContentRevision(built.track),
      sourceLanguage: "en",
      targetLanguage: "ko",
      routeKind: "direct",
      status: "complete",
      coveredThroughMs: 2000,
      failedIds: [],
      translatedTrack: trBuilt.track,
      updatedAt: 100,
    });

    const hit = findCachedTabTranslation(
      { cachedTranslations: cachedMap },
      "sub-1",
      built.track,
      "ko",
      "en",
    );
    expect(hit?.translatedTrack.plainText).toBe("안녕하세요");

    // Editing source cue invalidates cached translation cleanly.
    const edited = createDerivedTimedTrack({
      id: "sub-1",
      origin: "generated",
      language: "en",
      cues: [{ id: "c1", startMs: 0, endMs: 2000, text: "Hello edited" }],
    });
    if (!edited.ok) throw new Error(edited.error);
    expect(
      findCachedTabTranslation(
        { cachedTranslations: cachedMap },
        "sub-1",
        edited.track,
        "ko",
        "en",
      ),
    ).toBeNull();
  });

  it("builds a safe floating panel payload synchronizing original and translated tracks", () => {
    const orig = createDerivedTimedTrack({
      id: "t1",
      origin: "generated",
      language: "en",
      cues: [{ id: "c1", startMs: 1000, endMs: 3000, text: "Line 1" }],
    });
    const tr = createDerivedTimedTrack({
      id: "t1:translated:ja",
      origin: "translated",
      language: "ja",
      sourceLanguage: "en",
      cues: [{ id: "c1", startMs: 1000, endMs: 3000, text: "行1" }],
    });
    if (!orig.ok || !tr.ok) throw new Error("track creation failed");

    const state = {
      ...createEmptyTabPanelState(1, 2, "https://video.example", "ja"),
      selectedSourceKind: "detected" as const,
      selectedSourceId: "t1",
      originalTrack: orig.track,
      translatedTrack: tr.track,
      view: "translated" as const,
      panelOpen: true,
    };

    const payload = buildFloatingPanelPayload(
      state,
      DEFAULT_FLOATING_PANEL_POSITION,
    );
    expect(payload.origin).toBe("https://video.example");
    expect(payload.view).toBe("translated");
    expect(payload.originalCues).toEqual([
      { startMs: 1000, endMs: 3000, text: "Line 1" },
    ]);
    expect(payload.translatedCues).toEqual([
      { startMs: 1000, endMs: 3000, text: "行1" },
    ]);
    expect(payload.hasOriginalTrack).toBe(true);
    expect(payload.hasTranslatedTrack).toBe(true);
  });

  it("validates panel runtime messages strictly", () => {
    expect(
      isPanelRuntimeMessage({ type: "PANEL_SET_VIEW", view: "original" }),
    ).toBe(true);
    expect(
      isPanelRuntimeMessage({ type: "PANEL_SET_VIEW", view: "bilingual" }),
    ).toBe(false);
    expect(
      isPanelRuntimeMessage({
        type: "PANEL_SET_LANGUAGES",
        sourceLanguage: "",
        targetLanguage: "ko",
      }),
    ).toBe(true);
    expect(
      isPanelRuntimeMessage({
        type: "PANEL_SET_LANGUAGES",
        sourceLanguage: "",
        targetLanguage: "",
      }),
    ).toBe(false);
    expect(
      isPanelRuntimeMessage({
        type: "PANEL_SET_POSITION",
        position: { xRatio: 0.5, yRatio: 0.8 },
      }),
    ).toBe(true);
    expect(
      isPanelRuntimeMessage({
        type: "PANEL_SET_POSITION",
        position: { xRatio: Number.NaN, yRatio: 0.5 },
      }),
    ).toBe(false);
    expect(isPanelRuntimeMessage({ type: "PANEL_CLOSED_BY_USER" })).toBe(true);
    expect(isPanelRuntimeMessage({ type: "PANEL_REQUEST_TRANSLATE" })).toBe(
      true,
    );
    expect(isPanelRuntimeMessage({ type: "UNKNOWN_MSG" })).toBe(false);
  });

  it("produces identical shared-state signatures across updatedAt and sanitized bytes to prevent echo sync loops", () => {
    const withBytes = createDerivedTimedTrack({
      id: "sub-1",
      origin: "generated",
      language: "en",
      original: {
        trackId: "sub-1",
        format: "vtt",
        filename: "clip.vtt",
        base64: "V0VCVlRUCg==",
      },
      cues: [{ id: "c1", startMs: 0, endMs: 1500, text: "Hello" }],
    });
    if (!withBytes.ok) throw new Error(withBytes.error);

    const popupState = {
      ...createEmptyTabPanelState(1, 3, "https://video.example", "ko"),
      selectedSourceKind: "detected" as const,
      selectedSourceId: "sub-1",
      originalTrack: withBytes.track,
      panelOpen: true,
      updatedAt: 1000,
    };

    const echoedFromStorage = {
      ...popupState,
      originalTrack: sanitizeTrackForSession(withBytes.track),
      updatedAt: 9999,
    };

    expect(computeTabPanelStateSignature(popupState)).toBe(
      computeTabPanelStateSignature(echoedFromStorage),
    );

    const changedTarget = {
      ...echoedFromStorage,
      targetLanguage: "ja",
    };
    expect(computeTabPanelStateSignature(changedTarget)).not.toBe(
      computeTabPanelStateSignature(popupState),
    );
  });
});
