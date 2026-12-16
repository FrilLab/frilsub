import { describe, expect, it, vi } from "vitest";
import { translateSubtitleTrack } from "../lib/ai/translation-job";
import { runBatchTranscriptionJob } from "../lib/stt/pipeline";
import { createSyntheticToneFixture } from "../lib/stt-poc/audio";
import { parseSubtitleTrack } from "../lib/subtitles/parser";
import {
  createDerivedTimedTrack,
  createUntimedSubtitleTrack,
} from "../lib/subtitles/serializer";
import {
  buildOverlayCues,
  isGeneratedSubtitleTrack,
  overlayTrackLabel,
} from "../lib/video/overlay";
import type { ExtractedAudioSource } from "../types/audio";
import type { LocalSttEngine } from "../types/stt";

function makeAudio(timelineOffsetMs = 5_000): ExtractedAudioSource {
  const fixture = createSyntheticToneFixture({
    durationSec: 4,
    segments: [{ startSec: 0.5, endSec: 2.5 }],
  });
  return {
    id: "audio-73",
    sourceType: "detected-resource",
    name: "clip.mp3",
    format: "mp3",
    kind: "standalone",
    timelineOffsetMs,
    durationMs: 4_000,
    sampleRate: fixture.sampleRate,
    originalChannels: 1,
    byteLength: fixture.wavBuffer.byteLength,
    samples: fixture.samples,
    intervals: [],
    speechIntervalCount: 1,
    silenceIntervalCount: 2,
    silenceRatio: 0.5,
  };
}

describe("generated subtitle translation and overlay (#73)", () => {
  it("translates generated tracks via the existing local translator and preserves timing + provenance", async () => {
    const engine: LocalSttEngine = {
      id: "synthetic-stt",
      checkAvailability: async () => ({
        engineId: "synthetic-stt",
        state: "ready",
        timingProvenance: "accurate",
      }),
      prepare: async () => ({
        ok: true,
        session: {
          engineId: "synthetic-stt",
          timingProvenance: "accurate",
          transcribeChunk: async () => ({
            timingProvenance: "accurate",
            segments: [
              { startOffsetMs: 0, endOffsetMs: 1500, text: "Hello video" },
            ],
          }),
          destroy: () => undefined,
        },
      }),
    };

    const generatedResult = await runBatchTranscriptionJob(makeAudio(5_000), {
      language: "en",
      engine,
    });
    expect(generatedResult.ok).toBe(true);
    if (!generatedResult.ok) return;

    const destroyTranslator = vi.fn();
    const translation = await translateSubtitleTrack(
      generatedResult.track,
      { sourceLanguage: "en", targetLanguage: "ko" },
      {
        signal: new AbortController().signal,
        scope: {
          document: {},
          Translator: {
            availability: async () => "available",
            create: async () => ({
              translate: async () => "안녕 비디오",
              destroy: destroyTranslator,
            }),
          },
        },
      },
    );

    expect(destroyTranslator).toHaveBeenCalledTimes(1);
    expect(translation.failedIds).toEqual([]);
    expect(translation.track.origin).toBe("translated");
    expect(translation.track.generated).toEqual(
      generatedResult.track.generated,
    );
    expect(isGeneratedSubtitleTrack(translation.track)).toBe(true);
    expect(generatedResult.track.plainText).toBe("Hello video");

    // Bilingual overlay combines generated + translated cues at exact preserved media times.
    const bilingualOverlay = buildOverlayCues(
      generatedResult.track,
      translation.track,
    );
    expect(bilingualOverlay).toEqual([
      {
        startMs: 5_500,
        endMs: 7_000,
        text: "Hello video\n안녕 비디오",
      },
    ]);
    expect(overlayTrackLabel(generatedResult.track, translation.track)).toBe(
      "FrilSub (Generated)",
    );
  });

  it("distinguishes site-provided, generated, and approximate overlay labels and blocks unavailable timing", () => {
    const parsedSite = parseSubtitleTrack(
      "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nSite caption\n",
      "vtt",
    );
    if (parsedSite.kind !== "timed") throw new Error("expected timed");
    expect(isGeneratedSubtitleTrack(parsedSite.track)).toBe(false);
    expect(overlayTrackLabel(parsedSite.track)).toBe("FrilSub");

    const approx = createDerivedTimedTrack({
      id: "gen-approx",
      origin: "generated",
      generated: {
        engineId: "test",
        sourceAudioId: "a1",
        sourceAudioName: "a.wav",
        sourceType: "detected-resource",
        timingProvenance: "approximate",
        timingBasis: "media-time",
        timelineOffsetMs: 0,
        partialFailureCount: 0,
        generatedAt: 1,
      },
      cues: [{ id: "c1", startMs: 0, endMs: 2000, text: "Approx line" }],
    });
    if (!approx.ok) throw new Error(approx.error);
    expect(overlayTrackLabel(approx.track)).toBe(
      "FrilSub (Generated · Approx.)",
    );
    expect(buildOverlayCues(approx.track)).toHaveLength(1);

    // Unavailable timing provenance must never be rendered as synchronized overlay cues.
    const unavailableTimed = createDerivedTimedTrack({
      id: "gen-unavail",
      origin: "generated",
      generated: {
        engineId: "test",
        sourceAudioId: "a2",
        sourceAudioName: "a.wav",
        sourceType: "local-file",
        timingProvenance: "unavailable",
        timingBasis: "local-file-time",
        timelineOffsetMs: 0,
        partialFailureCount: 0,
        generatedAt: 1,
      },
      cues: [{ id: "c1", startMs: 0, endMs: 2000, text: "No real timing" }],
    });
    if (!unavailableTimed.ok) throw new Error(unavailableTimed.error);
    expect(buildOverlayCues(unavailableTimed.track)).toBeNull();

    const unavailableUntimed = createUntimedSubtitleTrack({
      id: "gen-untimed",
      origin: "generated",
      text: "Untimed transcript",
      generated: {
        engineId: "test",
        sourceAudioId: "a3",
        sourceAudioName: "a.wav",
        sourceType: "local-file",
        timingProvenance: "unavailable",
        timingBasis: "local-file-time",
        timelineOffsetMs: 0,
        partialFailureCount: 0,
        generatedAt: 1,
      },
    });
    expect(buildOverlayCues(unavailableUntimed)).toBeNull();
  });
});
