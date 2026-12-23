import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  addSubtitle,
  getTabSubtitles,
  setSubtitleStatus,
} from "../lib/storage";
import { parseSubtitleTrack } from "../lib/subtitles/parser";
import {
  audioActionHistory,
  failureStageFor,
  isUsableSubtitle,
  jobErrorMessageKey,
  lastFailureStageOf,
  mayBeCaptions,
  panelHintForAudioAction,
  playerSourceKey,
  resolveAudioAction,
  statusForParsedSubtitle,
} from "../lib/video/audio-action";
import type { MediaAvailabilityState } from "../lib/video/media-association";
import type { VideoPlayer } from "../lib/video/players";
import type { AudioResourceSummary } from "../types/audio";
import type { SubtitleEntry } from "../types/subtitle";

const player = (overrides: Partial<VideoPlayer> = {}): VideoPlayer => ({
  id: "p1",
  duration: 60,
  width: 640,
  height: 360,
  paused: false,
  ...overrides,
});

const resource = (id: string): AudioResourceSummary => ({
  id,
  name: `${id}.mp4`,
  format: "mp4",
  kind: "muxed",
  contentType: "video/mp4",
  contentLength: 1000,
  timelineOffsetMs: 0,
  detectedAt: 1,
});

const entry = (overrides: Partial<SubtitleEntry> = {}): SubtitleEntry => ({
  id: "s1",
  url: "https://a.test/s1.vtt",
  name: "s1.vtt",
  format: "vtt",
  contentType: "text/vtt",
  detectedAt: 1,
  ...overrides,
});

const accessible: MediaAvailabilityState = {
  kind: "accessible",
  resource: resource("r1"),
  matchConfidence: "exact_player",
};
const noMedia: MediaAvailabilityState = { kind: "no_media" };
const segmented: MediaAvailabilityState = { kind: "unsupported_segmented" };

describe("resolveAudioAction", () => {
  it("reads accessible media directly before offering to listen", () => {
    expect(
      resolveAudioAction({
        mediaAvailability: accessible,
        selectedPlayer: player(),
      }),
    ).toEqual({ kind: "generate", resource: resource("r1") });
  });

  it("offers listening when a recorded player exposes no readable media", () => {
    for (const mediaAvailability of [noMedia, segmented]) {
      expect(
        resolveAudioAction({ mediaAvailability, selectedPlayer: player() }),
      ).toEqual({ kind: "listen" });
    }
  });

  it("offers listening after direct acquisition or decoding failed", () => {
    for (const lastFailureStage of ["acquisition", "decoding"] as const) {
      expect(
        resolveAudioAction({
          mediaAvailability: accessible,
          selectedPlayer: player(),
          lastFailureStage,
        }),
      ).toEqual({ kind: "listen" });
    }
    // A model or recognition failure is not fixed by listening instead.
    expect(
      resolveAudioAction({
        mediaAvailability: accessible,
        selectedPlayer: player(),
        lastFailureStage: "model",
      }).kind,
    ).toBe("generate");
  });

  it("lets the user pick among ambiguous media, then still offers listening", () => {
    const ambiguous: MediaAvailabilityState = {
      kind: "ambiguous",
      candidates: [resource("a"), resource("b")],
    };
    expect(
      resolveAudioAction({
        mediaAvailability: ambiguous,
        selectedPlayer: player(),
      }),
    ).toEqual({
      kind: "select",
      candidates: ambiguous.candidates,
      canListen: true,
    });
    expect(
      resolveAudioAction({
        mediaAvailability: ambiguous,
        selectedPlayer: player(),
        lastFailureStage: "acquisition",
      }).kind,
    ).toBe("listen");
  });

  it("looks for a blob player's source once, then offers the choice", () => {
    const blob = player({ srcKind: "blob", srcHash: "h1" });
    const ambiguous: MediaAvailabilityState = {
      kind: "ambiguous",
      candidates: [resource("a")],
    };
    const decide = (
      mediaAvailability: MediaAvailabilityState,
      unmatchedSource?: string,
    ) =>
      resolveAudioAction({
        mediaAvailability,
        selectedPlayer: blob,
        unmatchedSource,
      }).kind;
    expect(decide(ambiguous)).toBe("generate");
    expect(decide({ kind: "unresolved" })).toBe("generate");
    expect(decide(ambiguous, playerSourceKey(blob))).toBe("select");
    expect(decide({ kind: "unresolved" }, playerSourceKey(blob))).toBe(
      "listen",
    );
    // Another video in the same player is looked for again.
    expect(decide({ kind: "unresolved" }, "h0")).toBe("generate");
    // A stream that is known to be unreadable needs no search.
    expect(decide({ kind: "unsupported_segmented" })).toBe("listen");
  });

  it("listens to media that turned out to be live, never to encrypted media", () => {
    const actionAfter = (errorKey: string) =>
      resolveAudioAction({
        mediaAvailability: { kind: "unresolved" },
        selectedPlayer: player({ srcKind: "blob", srcHash: "h1" }),
        ...audioActionHistory({
          generationStatus: { state: "error", errorKey },
        }),
      });
    expect(actionAfter("mediaUnsupportedDrm")).toEqual({
      kind: "unsupported",
      reason: "drm",
    });
    expect(actionAfter("mediaUnsupportedLive")).toEqual({ kind: "listen" });
  });

  it("listens to broadcasts and never offers audio for DRM media", () => {
    expect(
      resolveAudioAction({
        mediaAvailability: accessible,
        selectedPlayer: player({ drmProtected: true }),
        lastFailureStage: "acquisition",
      }),
    ).toEqual({ kind: "unsupported", reason: "drm" });
    expect(
      resolveAudioAction({
        mediaAvailability: { kind: "live" },
        selectedPlayer: player({ isLive: true, duration: null }),
      }),
    ).toEqual({ kind: "listen" });
    expect(
      resolveAudioAction({
        mediaAvailability: { kind: "live" },
        selectedPlayer: player({ isLive: true, drmProtected: true }),
      }),
    ).toEqual({ kind: "unsupported", reason: "drm" });
    expect(
      resolveAudioAction({
        mediaAvailability: { kind: "unsupported_drm" },
        selectedPlayer: null,
      }).kind,
    ).toBe("unsupported");
  });

  it("listens to very long media, as broadcasts are often shown", () => {
    expect(
      resolveAudioAction({
        mediaAvailability: noMedia,
        selectedPlayer: player({ duration: 3 * 60 * 60 }),
      }),
    ).toEqual({ kind: "listen" });
  });

  it("keeps an action available while no player has been found yet", () => {
    expect(
      resolveAudioAction({ mediaAvailability: noMedia, selectedPlayer: null }),
    ).toEqual({ kind: "generate" });
  });
});

describe("panelHintForAudioAction", () => {
  it("points the panel to the popup when only listening is possible", () => {
    expect(
      panelHintForAudioAction(
        { kind: "listen" },
        { hasOriginal: false, hasCandidates: false },
      ),
    ).toEqual({ hintKind: "unsupported_stream", canGenerateAudio: false });
    expect(
      panelHintForAudioAction(
        { kind: "listen" },
        { hasOriginal: false, hasCandidates: true },
      ),
    ).toEqual({ hintKind: "unsupported_stream", canGenerateAudio: true });
  });

  it("lets the panel generate from readable media", () => {
    expect(
      panelHintForAudioAction(
        { kind: "generate" },
        { hasOriginal: false, hasCandidates: false },
      ),
    ).toEqual({ hintKind: "can_generate", canGenerateAudio: true });
    expect(
      panelHintForAudioAction(
        { kind: "unsupported", reason: "drm" },
        { hasOriginal: false, hasCandidates: false },
      ),
    ).toEqual({ hintKind: "no_subtitles", canGenerateAudio: false });
  });
});

describe("failure stages", () => {
  it("maps error keys to the stage that failed", () => {
    expect(failureStageFor("playerUnavailable")).toBe("player");
    expect(failureStageFor("permissionDenied")).toBe("permission");
    expect(failureStageFor("audioUnavailable")).toBe("acquisition");
    expect(failureStageFor("audioUnsupportedCodec")).toBe("decoding");
    expect(failureStageFor("sttIntegrityFailed")).toBe("model");
    expect(failureStageFor("sttNoSpeech")).toBe("recognition");
    expect(failureStageFor("translationFailed")).toBe("translation");
  });

  it("uses the stage the job reached for generic errors", () => {
    expect(failureStageFor("sttFailed", "model")).toBe("model");
    expect(failureStageFor("sttFailed", "recognition")).toBe("recognition");
    expect(failureStageFor("unknownError", "acquisition")).toBe("acquisition");
    expect(failureStageFor(undefined)).toBeUndefined();
  });

  it("reads the stage only from a failed generation", () => {
    expect(
      lastFailureStageOf({
        generationStatus: { state: "error", errorKey: "http403" },
      }),
    ).toBe("acquisition");
    expect(
      lastFailureStageOf({
        generationStatus: { state: "complete", errorKey: "http403" },
      }),
    ).toBeUndefined();
    expect(lastFailureStageOf(null)).toBeUndefined();
  });
});

describe("subtitle usability", () => {
  it("classifies fetched files by what they contain", () => {
    expect(
      statusForParsedSubtitle(
        parseSubtitleTrack(
          "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello there\n",
          "vtt",
        ),
      ),
    ).toBe("valid");
    expect(
      statusForParsedSubtitle(
        parseSubtitleTrack(
          "WEBVTT\n\n00:00:00.000 --> 00:00:05.000\nsprite.jpg#xywh=0,0,160,90\n",
          "vtt",
        ),
      ),
    ).toBe("thumbnail");
    expect(
      statusForParsedSubtitle(parseSubtitleTrack("WEBVTT\n\n", "vtt")),
    ).toBe("empty");
    expect(
      statusForParsedSubtitle(
        parseSubtitleTrack(
          'WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n{"scene":1}\n',
          "vtt",
        ),
      ),
    ).toBe("metadata");
    // Sound descriptions in brackets are captions, not metadata.
    expect(
      statusForParsedSubtitle(
        parseSubtitleTrack(
          "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n[Music]\n\n00:00:02.000 --> 00:00:04.000\n[door closes]\n\n00:00:04.000 --> 00:00:06.000\n[Applause]\n",
          "vtt",
        ),
      ),
    ).toBe("valid");
  });

  it("treats only verified captions as usable, and unverified ones as candidates", () => {
    expect(isUsableSubtitle(entry())).toBe(false);
    expect(mayBeCaptions(entry())).toBe(true);
    expect(isUsableSubtitle(entry({ status: "valid" }))).toBe(true);
    for (const status of [
      "chapters",
      "metadata",
      "empty",
      "inaccessible",
    ] as const) {
      expect(isUsableSubtitle(entry({ status }))).toBe(false);
      expect(mayBeCaptions(entry({ status }))).toBe(false);
    }
    expect(
      isUsableSubtitle(
        entry({
          sourceKind: "native-track",
          nativeTrack: {
            id: "nt-1",
            origin: "detected",
            format: "vtt",
            timing: "timed",
            plainText: "Hello",
            diagnostics: [],
            cues: [
              {
                id: "c0",
                sourceIndex: 0,
                startMs: 0,
                endMs: 2_000,
                text: "Hello",
              },
            ],
          },
        }),
      ),
    ).toBe(true);
    expect(
      isUsableSubtitle(
        entry({
          sourceKind: "native-track",
          nativeTrack: {
            id: "nt-empty",
            origin: "detected",
            format: "vtt",
            timing: "timed",
            plainText: "",
            diagnostics: [],
            cues: [],
          },
        }),
      ),
    ).toBe(false);
  });
});

describe("setSubtitleStatus", () => {
  const session = new Map<string, unknown>();
  beforeEach(() => {
    session.clear();
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          get: vi.fn(async (key: string) =>
            session.has(key) ? { [key]: session.get(key) } : {},
          ),
          set: vi.fn(async (values: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(values)) session.set(k, v);
          }),
          remove: vi.fn(async (key: string) => {
            session.delete(key);
          }),
        },
      },
    });
  });

  it("records a status by id or URL without touching other tabs or entries", async () => {
    await addSubtitle(1, entry());
    await addSubtitle(1, entry({ id: "s2", url: "https://a.test/s2.vtt" }));
    await addSubtitle(2, entry());

    expect(await setSubtitleStatus(1, { id: "s1" }, "inaccessible")).toBe(true);
    expect(await setSubtitleStatus(1, { id: "s1" }, "inaccessible")).toBe(
      false,
    );
    expect(
      await setSubtitleStatus(1, { url: "https://a.test/s2.vtt" }, "chapters"),
    ).toBe(true);
    expect(await setSubtitleStatus(1, { id: "missing" }, "empty")).toBe(false);

    const tab1 = await getTabSubtitles(1);
    expect(tab1.map((item) => [item.id, item.status])).toEqual([
      ["s1", "inaccessible"],
      ["s2", "chapters"],
    ]);
    expect((await getTabSubtitles(2))[0]?.status).toBeUndefined();
    // The original URL stays for the user's own download.
    expect(tab1[0]?.url).toBe("https://a.test/s1.vtt");
  });
});

describe("jobErrorMessageKey", () => {
  it("words server errors from reading media as media errors", () => {
    expect(jobErrorMessageKey("http403")).toBe("mediaServerRefused");
    expect(jobErrorMessageKey("timeout")).toBe("mediaServerRefused");
    expect(jobErrorMessageKey("sttNoSpeech")).toBe("sttNoSpeech");
  });
});
