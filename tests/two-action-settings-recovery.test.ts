import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getTranslationPreferences,
  resolveDefaultTargetLanguage,
  saveSourceTargetPreference,
  saveUserPreferences,
} from "../lib/ai/languages";
import { isExtensionMessage } from "../lib/messaging";
import type { MediaAvailabilityState } from "../lib/video/media-association";
import type { TabActiveJob } from "../lib/video/panel-state";
import type { VideoPlayer } from "../lib/video/players";
import {
  checkPageSafeForAutoReloadInDocument,
  evaluateReloadRecoveryEligibility,
  MAX_RELOAD_RECOVERY_ATTEMPTS,
} from "../lib/video/reload-recovery";

afterEach(() => {
  vi.unstubAllGlobals();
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
        set: vi.fn(async (vals: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(vals)) local.set(k, v);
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
        set: vi.fn(async (vals: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(vals)) session.set(k, v);
        }),
        remove: vi.fn(async (k: string) => {
          session.delete(k);
        }),
      },
    },
  });
  return { local, session };
}

describe("configured fixed target language precedence and Settings preferences", () => {
  it("gives an explicitly configured fixed target language precedence over remembered per-source targets and preserves same-language originals", async () => {
    stubChromeStorage();

    // User previously remembered ja -> en, en -> ko
    await saveSourceTargetPreference("ja", "en");
    await saveSourceTargetPreference("en", "ko");

    // Without fixed target: per-source preferences apply as before
    let prefs = await getTranslationPreferences();
    expect(prefs.fixedTarget).toBeNull();
    expect(
      resolveDefaultTargetLanguage({
        fixedTargetLanguage: prefs.fixedTarget,
        resolvedSourceLanguage: "ja",
        preferencesBySource: prefs.bySource,
        globalPreferredTarget: prefs.globalTarget,
      }),
    ).toBe("en");

    // User explicitly configures fixed default target = Korean in Settings
    prefs = await saveUserPreferences({
      fixedTarget: "ko",
      autoDetectSource: false,
      defaultSourceLanguage: "ja",
      autoReloadRecovery: true,
    });
    expect(prefs.fixedTarget).toBe("ko");
    expect(prefs.autoDetectSource).toBe(false);
    expect(prefs.defaultSourceLanguage).toBe("ja");
    expect(prefs.autoReloadRecovery).toBe(true);

    // Fixed target "ko" overrides remembered "ja -> en"
    expect(
      resolveDefaultTargetLanguage({
        fixedTargetLanguage: prefs.fixedTarget,
        resolvedSourceLanguage: "ja",
        preferencesBySource: prefs.bySource,
        globalPreferredTarget: prefs.globalTarget,
      }),
    ).toBe("ko");

    // When source and configured fixed target are identical ("ko" == "ko"),
    // stays "ko" so original subtitles display without unnecessary translation!
    expect(
      resolveDefaultTargetLanguage({
        fixedTargetLanguage: prefs.fixedTarget,
        resolvedSourceLanguage: "ko",
        preferencesBySource: prefs.bySource,
        globalPreferredTarget: prefs.globalTarget,
      }),
    ).toBe("ko");

    // Track-level explicit user override still takes top priority
    expect(
      resolveDefaultTargetLanguage({
        explicitTargetLanguage: "fr",
        fixedTargetLanguage: prefs.fixedTarget,
        resolvedSourceLanguage: "ja",
        preferencesBySource: prefs.bySource,
        globalPreferredTarget: prefs.globalTarget,
      }),
    ).toBe("fr");

    // Clearing fixed target back to Automatic restores preserved per-source preferences!
    const cleared = await saveUserPreferences({ fixedTarget: null });
    expect(cleared.fixedTarget).toBeNull();
    expect(cleared.bySource.ja).toBe("en");
    expect(
      resolveDefaultTargetLanguage({
        fixedTargetLanguage: cleared.fixedTarget,
        resolvedSourceLanguage: "ja",
        preferencesBySource: cleared.bySource,
        globalPreferredTarget: cleared.globalTarget,
      }),
    ).toBe("en");
  });
});

describe("bounded page reload recovery", () => {
  const basePlayer: VideoPlayer = {
    id: "doc:1",
    duration: 120,
    currentTimeMs: 15_000,
    width: 1280,
    height: 720,
    paused: false,
    srcKind: "blob",
  };
  const noMedia: MediaAvailabilityState = { kind: "no_media" };
  const accessible: MediaAvailabilityState = {
    kind: "accessible",
    matchConfidence: "exact_player",
    resource: {
      id: "a1",
      name: "clip.mp4",
      format: "mp4",
      kind: "muxed",
      contentType: "video/mp4",
      contentLength: 100_000,
      timelineOffsetMs: 0,
      detectedAt: 1,
    },
  };
  const runningJob: TabActiveJob = {
    jobId: "gen:1:abc",
    kind: "generate-and-translate",
    tabRevision: 1,
    documentId: "doc",
    playerId: "doc:1",
    sourceId: "a1",
    sourceLanguage: "",
    targetLanguage: "ko",
    status: "generating",
    updatedAt: 100,
  };

  it("never reloads successfully detected pages, active jobs, live broadcasts, DRM, or past loop cap", () => {
    expect(
      evaluateReloadRecoveryEligibility({
        authorized: true,
        hasOwnedSubtitles: true,
        mediaAvailability: noMedia,
        selectedPlayer: basePlayer,
        activeJob: null,
        attemptsForActivation: 0,
        autoReloadEnabled: true,
        pageSafeForAutoReload: true,
      }),
    ).toMatchObject({
      canAutoReload: false,
      canOfferManualReload: false,
      reason: "already_detected",
    });

    expect(
      evaluateReloadRecoveryEligibility({
        authorized: true,
        hasOwnedSubtitles: false,
        mediaAvailability: accessible,
        selectedPlayer: basePlayer,
        activeJob: null,
        attemptsForActivation: 0,
        autoReloadEnabled: true,
        pageSafeForAutoReload: true,
      }),
    ).toMatchObject({
      canAutoReload: false,
      canOfferManualReload: false,
      reason: "already_detected",
    });

    expect(
      evaluateReloadRecoveryEligibility({
        authorized: true,
        hasOwnedSubtitles: false,
        mediaAvailability: noMedia,
        selectedPlayer: basePlayer,
        activeJob: runningJob,
        attemptsForActivation: 0,
        autoReloadEnabled: true,
        pageSafeForAutoReload: true,
      }),
    ).toMatchObject({
      canAutoReload: false,
      canOfferManualReload: false,
      reason: "active_job",
    });

    expect(
      evaluateReloadRecoveryEligibility({
        authorized: true,
        hasOwnedSubtitles: false,
        mediaAvailability: { kind: "live" },
        selectedPlayer: { ...basePlayer, isLive: true },
        activeJob: null,
        attemptsForActivation: 0,
        autoReloadEnabled: true,
        pageSafeForAutoReload: true,
      }),
    ).toMatchObject({
      canAutoReload: false,
      canOfferManualReload: false,
      reason: "live_broadcast",
    });

    expect(
      evaluateReloadRecoveryEligibility({
        authorized: true,
        hasOwnedSubtitles: false,
        mediaAvailability: { kind: "unsupported_drm" },
        selectedPlayer: { ...basePlayer, drmProtected: true },
        activeJob: null,
        attemptsForActivation: 0,
        autoReloadEnabled: true,
        pageSafeForAutoReload: true,
      }),
    ).toMatchObject({
      canAutoReload: false,
      canOfferManualReload: false,
      reason: "drm_protected",
    });

    expect(
      evaluateReloadRecoveryEligibility({
        authorized: true,
        hasOwnedSubtitles: false,
        mediaAvailability: noMedia,
        selectedPlayer: basePlayer,
        activeJob: null,
        attemptsForActivation: MAX_RELOAD_RECOVERY_ATTEMPTS,
        autoReloadEnabled: true,
        pageSafeForAutoReload: true,
      }),
    ).toMatchObject({
      canAutoReload: false,
      canOfferManualReload: false,
      reason: "loop_limit_reached",
    });
  });

  it("offers manual reload when auto-reload is off or unsaved work is present, and allows at most one auto-reload when safe and opted in", () => {
    expect(
      evaluateReloadRecoveryEligibility({
        authorized: true,
        hasOwnedSubtitles: false,
        mediaAvailability: noMedia,
        selectedPlayer: basePlayer,
        activeJob: null,
        attemptsForActivation: 0,
        autoReloadEnabled: false,
        pageSafeForAutoReload: true,
      }),
    ).toMatchObject({
      canAutoReload: false,
      canOfferManualReload: true,
      reason: "auto_disabled",
    });

    expect(
      evaluateReloadRecoveryEligibility({
        authorized: true,
        hasOwnedSubtitles: false,
        mediaAvailability: noMedia,
        selectedPlayer: basePlayer,
        activeJob: null,
        attemptsForActivation: 0,
        autoReloadEnabled: true,
        pageSafeForAutoReload: false,
      }),
    ).toMatchObject({
      canAutoReload: false,
      canOfferManualReload: true,
      reason: "unsafe_unsaved_work",
    });

    expect(
      evaluateReloadRecoveryEligibility({
        authorized: true,
        hasOwnedSubtitles: false,
        mediaAvailability: { kind: "unresolved" },
        selectedPlayer: basePlayer,
        activeJob: null,
        attemptsForActivation: 0,
        autoReloadEnabled: true,
        pageSafeForAutoReload: true,
      }),
    ).toMatchObject({
      canAutoReload: true,
      canOfferManualReload: true,
      reason: "eligible_auto",
    });
  });

  it("detects unsaved form inputs and beforeunload handlers before allowing auto-reload", () => {
    vi.stubGlobal("location", { origin: "https://watch.example" });
    vi.stubGlobal("window", { onbeforeunload: null });
    vi.stubGlobal("document", {
      querySelectorAll: (selector: string) =>
        selector.includes("contenteditable")
          ? []
          : [{ disabled: false, readOnly: false, value: "", defaultValue: "" }],
    });
    expect(checkPageSafeForAutoReloadInDocument("https://watch.example")).toBe(
      true,
    );

    // Dirty textarea blocks auto-reload
    vi.stubGlobal("document", {
      querySelectorAll: (selector: string) =>
        selector.includes("contenteditable")
          ? []
          : [
              {
                disabled: false,
                readOnly: false,
                value: "Unsaved comment draft",
                defaultValue: "",
              },
            ],
    });
    expect(checkPageSafeForAutoReloadInDocument("https://watch.example")).toBe(
      false,
    );

    // beforeunload handler blocks auto-reload
    vi.stubGlobal("window", { onbeforeunload: () => "Leave?" });
    vi.stubGlobal("document", { querySelectorAll: () => [] });
    expect(checkPageSafeForAutoReloadInDocument("https://watch.example")).toBe(
      false,
    );
  });

  it("validates RECOVER_TAB_RELOAD and START_TAB_PRIMARY_ACTION extension messages", () => {
    expect(
      isExtensionMessage({
        type: "RECOVER_TAB_RELOAD",
        tabId: 1,
        revision: 3,
        manual: true,
      }),
    ).toBe(true);
    expect(
      isExtensionMessage({
        type: "RECOVER_TAB_RELOAD",
        tabId: 1,
        revision: -1,
      }),
    ).toBe(false);
    expect(
      isExtensionMessage({
        type: "START_TAB_PRIMARY_ACTION",
        tabId: 1,
        revision: 2,
        allowSttModelDownload: true,
        allowTranslationDownload: true,
      }),
    ).toBe(true);
  });
});
