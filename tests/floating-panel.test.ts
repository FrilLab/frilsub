import { describe, expect, it, vi } from "vitest";
import {
  isExtensionMessage,
  isPanelClockMessage,
  isPanelRuntimeMessage,
  isRunnerRuntimeMessage,
} from "../lib/messaging";
import { computeTrackContentRevision } from "../lib/stt/history";
import { createDerivedTimedTrack } from "../lib/subtitles/serializer";
import {
  clampPanelCoordinates,
  findActiveCueText,
  reportPanelClockInDocument,
} from "../lib/video/overlay";
import { buildFloatingPanelPayload } from "../lib/video/panel-payload";
import {
  computeTabPanelStateSignature,
  createEmptyTabPanelState,
  createGenerationStartingState,
  DEFAULT_FLOATING_PANEL_POSITION,
  findCachedTabTranslation,
  isStaleJobUpdate,
  resolveRunnerUpdateTracks,
  sanitizeTrackForSession,
  saveTabPanelState,
  upsertCachedTabTranslation,
} from "../lib/video/panel-state";
import type { SubtitleTrack } from "../types/subtitle";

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
      selectedPlayerId: "iframe-player",
      players: [
        {
          id: "top-player",
          duration: 120,
          width: 1280,
          height: 720,
          paused: false,
          frameId: 0,
          frameOrigin: "https://video.example",
        },
        {
          id: "iframe-player",
          duration: 120,
          width: 1280,
          height: 720,
          paused: false,
          frameId: 4,
          frameOrigin: "https://player.example",
        },
      ],
    };

    const payload = buildFloatingPanelPayload(
      state,
      DEFAULT_FLOATING_PANEL_POSITION,
    );
    expect(payload.origin).toBe("https://video.example");
    expect(payload.frameId).toBe(4);
    expect(payload.frameOrigin).toBe("https://player.example");
    expect(payload.players.map((player) => player.id)).toEqual([
      "iframe-player",
    ]);
    expect(payload.view).toBe("translated");
    expect(payload.originalCues).toEqual([
      { startMs: 1000, endMs: 3000, text: "Line 1" },
    ]);
    expect(payload.translatedCues).toEqual([
      { startMs: 1000, endMs: 3000, text: "行1" },
    ]);
    expect(payload.hasOriginalTrack).toBe(true);
    expect(payload.hasTranslatedTrack).toBe(true);
    // The page shows the panel, so it can be moved beyond the player's frame.
    expect(payload.hostFrameId).toBe(0);
    const fullscreen = buildFloatingPanelPayload(
      { ...state, panelInPlayerFrame: true },
      DEFAULT_FLOATING_PANEL_POSITION,
      "no_subtitles",
    );
    expect(fullscreen.hostFrameId).toBe(4);
  });

  it("accepts only a clock without addresses from a player in a frame", () => {
    const clock = {
      timeMs: 1_500,
      durationMs: 60_000,
      live: false,
      paused: false,
      ended: false,
      advancing: true,
      rate: 1,
      source: 1,
      connected: true,
    };
    const report = {
      type: "PANEL_CLOCK",
      playerId: "p1",
      event: "timeupdate",
      clock,
    };
    expect(isPanelClockMessage(report)).toBe(true);
    expect(isPanelClockMessage({ ...report, event: "check" })).toBe(true);
    for (const invalid of [
      { ...report, event: "click" },
      { ...report, playerId: "" },
      { ...report, clock: { ...clock, timeMs: Number.NaN } },
      { ...report, clock: { ...clock, rate: 100 } },
      { ...report, clock: { ...clock, source: 1.5 } },
      { ...report, clock: { ...clock, paused: "no" } },
      { ...report, clock: null },
    ]) {
      expect(isPanelClockMessage(invalid)).toBe(false);
    }
    expect(
      isPanelRuntimeMessage({ type: "PANEL_WATCH_PLAYER", playerId: "p1" }),
    ).toBe(true);
    expect(
      isPanelRuntimeMessage({ type: "PANEL_WATCH_PLAYER", playerId: "" }),
    ).toBe(false);
    expect(
      isPanelRuntimeMessage({
        type: "PANEL_PLAYER_FULLSCREEN",
        active: true,
        handover: 1,
      }),
    ).toBe(true);
    expect(
      isPanelRuntimeMessage({
        type: "PANEL_PLAYER_FULLSCREEN",
        active: 1,
        handover: 1,
      }),
    ).toBe(false);
  });

  it("reports a framed player's clock without its address, until nobody listens", async () => {
    const address = "https://media.example/video.mp4?token=secret";
    const media = Object.assign(new EventTarget(), {
      currentSrc: address,
      currentTime: 12.5,
      duration: 60,
      paused: false,
      ended: false,
      seeking: false,
      readyState: 4,
      playbackRate: 1,
      isConnected: true,
    });
    const sent: unknown[] = [];
    let reply = { ok: true };
    vi.stubGlobal("HTMLMediaElement", { HAVE_FUTURE_DATA: 3 });
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: async (message: unknown) => {
          sent.push(message);
          return reply;
        },
      },
    });
    const scope = globalThis as typeof globalThis & {
      __frilsubPlayers?: { elements: Map<string, WeakRef<object>> };
      __frilsubPanelClock?: unknown;
    };
    scope.__frilsubPlayers = {
      elements: new Map([["p1", new WeakRef(media)]]),
    };
    try {
      expect(reportPanelClockInDocument("p1")).toBe(true);
      media.currentSrc = `${address}&quality=high`;
      media.dispatchEvent(new Event("loadstart"));
      await Promise.resolve();
      expect(JSON.stringify(sent)).not.toContain("media.example");
      expect(sent).toMatchObject([
        { type: "PANEL_CLOCK", playerId: "p1", event: "check" },
        {
          event: "loadstart",
          clock: { timeMs: 12_500, durationMs: 60_000, source: 2 },
        },
      ]);
      // A new panel gets the current clock from the same report.
      expect(reportPanelClockInDocument("p1")).toBe(true);
      expect(sent).toHaveLength(3);
      reply = { ok: false };
      media.dispatchEvent(new Event("timeupdate"));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(scope.__frilsubPanelClock).toBeUndefined();
      media.dispatchEvent(new Event("timeupdate"));
      expect(sent).toHaveLength(4);
    } finally {
      reportPanelClockInDocument(null);
      delete scope.__frilsubPlayers;
      vi.unstubAllGlobals();
    }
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

  it("accepts only well-formed requests for what the panel can do itself", () => {
    for (const valid of [
      { type: "PANEL_REQUEST_TRANSLATE" },
      { type: "PANEL_REQUEST_TRANSLATE", resourceId: "a1", resume: true },
      { type: "PANEL_SELECT_SOURCE", kind: "generated", id: "g1" },
      { type: "PANEL_DOWNLOAD_MODEL" },
      { type: "PANEL_OPEN_POPUP" },
    ]) {
      expect(isPanelRuntimeMessage(valid)).toBe(true);
    }
    for (const invalid of [
      { type: "PANEL_EXPORT" },
      { type: "PANEL_REQUEST_TRANSLATE", resourceId: "" },
      { type: "PANEL_REQUEST_TRANSLATE", resume: "yes" },
      { type: "PANEL_SELECT_SOURCE", kind: "media", id: "a1" },
      { type: "PANEL_SELECT_SOURCE", kind: "subtitle", id: "x".repeat(129) },
    ]) {
      expect(isPanelRuntimeMessage(invalid)).toBe(false);
    }
  });

  it("shows subtitles in the viewer's own language without an error", () => {
    const track: SubtitleTrack = {
      id: "s",
      origin: "detected",
      timing: "timed",
      format: "vtt",
      language: "ko",
      plainText: "줄",
      diagnostics: [],
      cues: [{ id: "1", sourceIndex: 0, startMs: 0, endMs: 1000, text: "줄" }],
    };
    const error = (view: "original" | "translated") =>
      buildFloatingPanelPayload(
        {
          ...createEmptyTabPanelState(1, 1, "https://a.test", "ko", "d"),
          originalTrack: track,
          view,
          translationStatus: {
            state: "error",
            errorKey: "translationRouteSameLanguage",
          },
        },
        DEFAULT_FLOATING_PANEL_POSITION,
      ).errorMessage;
    expect(error("original")).toBeUndefined();
    expect(error("translated")).toBeTruthy();
  });

  it("offers every missing model itself, naming what is downloaded", () => {
    const state = createEmptyTabPanelState(1, 1, "https://a.test", "ko", "d");
    const asking = (
      sourceId: string,
      needs: "generationStatus" | "translationStatus",
    ) =>
      buildFloatingPanelPayload(
        {
          ...state,
          [needs]: { state: "needs_consent" },
          detectedSourceLanguage: "ja",
          activeJob: {
            jobId: "j",
            kind: "generate-and-translate",
            tabRevision: 1,
            documentId: "d",
            playerId: "p",
            sourceId,
            sourceLanguage: "",
            targetLanguage: "ko",
            status: "generating",
            updatedAt: 1,
          },
        },
        DEFAULT_FLOATING_PANEL_POSITION,
      ).consent;
    for (const source of ["file", "tab-audio:p"]) {
      expect(asking(source, "generationStatus")).toMatchObject({
        size: "76 MB",
        text: expect.any(String),
      });
    }
    // Chrome does not say how large its models are.
    const translation = asking("file", "translationStatus");
    expect(translation?.label).toContain("→");
    expect(translation).not.toHaveProperty("size");
    expect(translation).not.toHaveProperty("text");
    expect(
      buildFloatingPanelPayload(state, DEFAULT_FLOATING_PANEL_POSITION).consent,
    ).toBeUndefined();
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

  it("rejects stale job updates by revision, jobId, terminal status, or mismatched job playerId", () => {
    const base = {
      ...createEmptyTabPanelState(1, 5, "https://video.example", "ko", "doc-1"),
      selectedPlayerId: "doc-1:1",
      activeJob: {
        jobId: "job-active",
        kind: "generate-and-translate" as const,
        tabRevision: 5,
        documentId: "doc-1",
        playerId: "doc-1:1",
        sourceId: "audio-1",
        sourceLanguage: "",
        targetLanguage: "ko",
        status: "generating" as const,
        updatedAt: 100,
      },
    };

    expect(
      isStaleJobUpdate(base, {
        tabRevision: 5,
        jobId: "job-active",
        playerId: "doc-1:1",
      }),
    ).toBe(false);
    // Stale revision after navigation
    expect(
      isStaleJobUpdate(base, { tabRevision: 4, jobId: "job-active" }),
    ).toBe(true);
    // The service worker restarted and counts revisions anew
    expect(
      isStaleJobUpdate(
        { ...base, revision: 0 },
        { tabRevision: 5, jobId: "job-active" },
      ),
    ).toBe(false);
    // Superseded job ID
    expect(isStaleJobUpdate(base, { tabRevision: 5, jobId: "job-old" })).toBe(
      true,
    );
    // Mismatched player after switching players
    expect(
      isStaleJobUpdate(base, {
        tabRevision: 5,
        jobId: "job-active",
        playerId: "doc-1:2",
      }),
    ).toBe(true);
    // A verified same-source node replacement may update panel selection while
    // the in-flight runner still reports against the player it started with.
    expect(
      isStaleJobUpdate(
        { ...base, selectedPlayerId: "replacement-node" },
        { tabRevision: 5, jobId: "job-active", playerId: "doc-1:1" },
      ),
    ).toBe(false);
    // Cancelled job ignores late snapshots
    expect(
      isStaleJobUpdate(
        { ...base, activeJob: { ...base.activeJob, status: "cancelled" } },
        { tabRevision: 5, jobId: "job-active" },
      ),
    ).toBe(true);
  });

  it("preserves immutable recognizedOriginalTrack separately from editedOriginalTrack and reports storage failure explicitly", async () => {
    const recognized = createDerivedTimedTrack({
      id: "gen-1",
      origin: "generated",
      language: "en",
      cues: [{ id: "c1", startMs: 0, endMs: 2000, text: "Original line" }],
    });
    const edited = createDerivedTimedTrack({
      id: "gen-1",
      origin: "generated",
      language: "en",
      cues: [{ id: "c1", startMs: 0, endMs: 2000, text: "Edited line" }],
    });
    if (!recognized.ok || !edited.ok) throw new Error("track build failed");

    const store = new Map<string, unknown>();
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          set: vi.fn(async (obj: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(obj)) store.set(k, v);
          }),
          get: vi.fn(async (k: string) =>
            store.has(k) ? { [k]: store.get(k) } : {},
          ),
          remove: vi.fn(async (k: string) => {
            store.delete(k);
          }),
        },
      },
    });

    const saved = await saveTabPanelState(1, {
      ...createEmptyTabPanelState(1, 1, "https://video.example", "ko"),
      recognizedOriginalTrack: recognized.track,
      editedOriginalTrack: edited.track,
      originalTrack: edited.track,
    });
    expect(saved.ok).toBe(true);
    expect(saved.state.recognizedOriginalTrack?.plainText).toBe(
      "Original line",
    );
    expect(saved.state.editedOriginalTrack?.plainText).toBe("Edited line");
    expect(saved.state.originalTrack?.plainText).toBe("Edited line");

    // Storage write failure must return ok: false rather than faking sync success.
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          set: vi.fn(async () => {
            throw new Error("QUOTA_BYTES exceeded");
          }),
        },
      },
    });
    const failed = await saveTabPanelState(
      1,
      createEmptyTabPanelState(1, 1, "https://video.example", "ko"),
    );
    expect(failed.ok).toBe(false);
    vi.unstubAllGlobals();
  });

  it("validates runner and field-specific extension messages strictly", () => {
    expect(isRunnerRuntimeMessage({ type: "RUNNER_READY" })).toBe(true);
    expect(
      isRunnerRuntimeMessage({
        type: "RUNNER_RESOLVE_TARGET_LANGUAGE",
        tabId: 1,
        tabRevision: 2,
        jobId: "gen:1:abc",
        sourceLanguage: "es",
      }),
    ).toBe(true);
    expect(
      isRunnerRuntimeMessage({
        type: "RUNNER_RESOLVE_TARGET_LANGUAGE",
        tabId: 1,
        tabRevision: 2,
        jobId: "gen:1:abc",
        sourceLanguage: "x".repeat(33),
      }),
    ).toBe(false);
    expect(
      isRunnerRuntimeMessage({
        type: "RUNNER_JOB_UPDATE",
        tabId: 1,
        tabRevision: 2,
        jobId: "gen:1:abc",
        status: "generating",
      }),
    ).toBe(true);
    expect(
      isRunnerRuntimeMessage({
        type: "RUNNER_JOB_UPDATE",
        tabId: 1,
        tabRevision: 2,
        jobId: "gen:1:abc",
        status: "bogus",
      }),
    ).toBe(false);
    expect(
      isExtensionMessage({
        type: "START_TAB_GENERATION",
        tabId: 1,
        revision: 2,
        resourceId: "res-1",
        sourceLanguage: "",
        targetLanguage: "ko",
        withTranslation: true,
      }),
    ).toBe(true);
    expect(
      isExtensionMessage({
        type: "SET_PANEL_VISIBILITY",
        tabId: 1,
        revision: 2,
        open: true,
      }),
    ).toBe(true);
    expect(isPanelRuntimeMessage({ type: "PANEL_CANCEL_JOB" })).toBe(true);
  });

  it("clears previous source translations when starting or applying a replacement generation job", () => {
    const oldOrig = createDerivedTimedTrack({
      id: "sub-old",
      origin: "generated",
      language: "en",
      cues: [{ id: "c1", startMs: 0, endMs: 2000, text: "Old subtitle" }],
    });
    const oldTr = createDerivedTimedTrack({
      id: "sub-old:translated:ko",
      origin: "translated",
      language: "ko",
      sourceLanguage: "en",
      cues: [{ id: "c1", startMs: 0, endMs: 2000, text: "이전 번역" }],
    });
    const newGen = createDerivedTimedTrack({
      id: "gen-new",
      origin: "generated",
      language: "en",
      cues: [{ id: "c1", startMs: 0, endMs: 2000, text: "Fresh transcript" }],
    });
    if (!oldOrig.ok || !oldTr.ok || !newGen.ok) {
      throw new Error("track build failed");
    }

    const withOldTranslation = {
      ...createEmptyTabPanelState(1, 3, "https://video.example", "ko", "doc-1"),
      selectedSourceKind: "detected" as const,
      selectedSourceId: "sub-old",
      selectedFilename: "old.vtt",
      recognizedOriginalTrack: oldOrig.track,
      originalTrack: oldOrig.track,
      translatedTrack: oldTr.track,
      translationRouteKind: "direct" as const,
      translationFailedIds: ["c9"],
      detectedSourceLanguage: "en",
      view: "translated" as const,
      panelOpen: true,
      panelClosedEpoch: 2,
      selectedPlayerId: "doc-1:1",
    };

    const starting = createGenerationStartingState(withOldTranslation, {
      revision: 3,
      sourceLanguage: "",
      targetLanguage: "ko",
      withTranslation: false,
      job: {
        jobId: "gen:1:new",
        kind: "generate",
        tabRevision: 3,
        documentId: "doc-1",
        playerId: "doc-1:1",
        sourceId: "audio-2",
        sourceLanguage: "",
        targetLanguage: "ko",
        status: "starting",
        updatedAt: 200,
      },
    });
    expect(starting.selectedSourceId).toBeNull();
    expect(starting.originalTrack).toBeNull();
    expect(starting.translatedTrack).toBeNull();
    expect(starting.translationRouteKind).toBeNull();
    expect(starting.translationFailedIds).toEqual([]);
    expect(starting.view).toBe("original");
    expect(starting.translationStatus).toEqual({ state: "idle" });
    // Preserves independent panel visibility & player binding
    expect(starting.panelOpen).toBe(true);
    expect(starting.panelClosedEpoch).toBe(2);
    expect(starting.selectedPlayerId).toBe("doc-1:1");

    // Even if a replacement recognizedTrack snapshot arrives directly against a
    // state holding an old source's translation, resolveRunnerUpdateTracks must
    // drop the stale translation rather than attaching it to the new source.
    const resolvedReplaced = resolveRunnerUpdateTracks(withOldTranslation, {
      recognizedTrack: newGen.track,
      filename: "fresh.vtt",
    });
    expect(resolvedReplaced.selectedSourceId).toBe("gen-new");
    expect(resolvedReplaced.effectiveOriginal?.plainText).toBe(
      "Fresh transcript",
    );
    expect(resolvedReplaced.translatedTrack).toBeNull();
    expect(resolvedReplaced.translationRouteKind).toBeNull();
    expect(resolvedReplaced.translationFailedIds).toEqual([]);

    // Updating the same source retains its existing translation when omitted.
    const resolvedSame = resolveRunnerUpdateTracks(withOldTranslation, {
      recognizedTrack: oldOrig.track,
    });
    expect(resolvedSame.translatedTrack?.plainText).toBe("이전 번역");
  });
});
