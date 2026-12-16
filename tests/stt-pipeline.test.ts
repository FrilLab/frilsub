import { describe, expect, it, vi } from "vitest";
import {
  createPendingLocalSttEngine,
  getDefaultLocalSttEngine,
  PENDING_STT_ENGINE_ID,
} from "../lib/stt/engine";
import {
  runBatchTranscriptionJob,
  trimOverlappingBoundaryDuplicate,
} from "../lib/stt/pipeline";
import { createSyntheticToneFixture } from "../lib/stt-poc/audio";
import type { ExtractedAudioSource } from "../types/audio";
import type { LocalSttChunkOutput, LocalSttEngine } from "../types/stt";

function makeAudioSource(options?: {
  durationSec?: number;
  timelineOffsetMs?: number;
  sourceType?: "detected-resource" | "local-file";
  segments?: Array<{ startSec: number; endSec: number }>;
}): ExtractedAudioSource {
  const durationSec = options?.durationSec ?? 6;
  const fixture = createSyntheticToneFixture({
    durationSec,
    segments: options?.segments ?? [
      { startSec: 0.5, endSec: 2.0 },
      { startSec: 3.5, endSec: 5.0 },
    ],
  });
  return {
    id: "audio-fixture-1",
    sourceType: options?.sourceType ?? "detected-resource",
    name: "lecture.wav",
    format: "wav",
    kind: options?.sourceType === "local-file" ? "local-file" : "standalone",
    timelineOffsetMs: options?.timelineOffsetMs ?? 0,
    durationMs: durationSec * 1000,
    sampleRate: fixture.sampleRate,
    originalChannels: 1,
    byteLength: fixture.wavBuffer.byteLength,
    samples: fixture.samples,
    intervals: [],
    speechIntervalCount: 2,
    silenceIntervalCount: 3,
    silenceRatio: 0.5,
  };
}

describe("local batch STT pipeline (#72)", () => {
  it("returns an explicit unavailable state when an unavailable engine is configured", async () => {
    const defaultEngine = getDefaultLocalSttEngine();
    expect(defaultEngine.id).toBe("whisper-base-q8");

    const pending = createPendingLocalSttEngine();
    expect(pending.id).toBe(PENDING_STT_ENGINE_ID);
    const availability = await pending.checkAvailability("en");
    expect(availability.state).toBe("unavailable");
    expect(availability.reasonCode).toBe("engine_decision_pending");

    const result = await runBatchTranscriptionJob(makeAudioSource(), {
      language: "en",
      engine: pending,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe("unavailable");
    expect(result.errorCode).toBe("engine_decision_pending");
  });

  it("converts accurate engine output into a normalized timed track with media-time offsets and cleans up buffers", async () => {
    const destroy = vi.fn();
    const seenChunkBuffers: Float32Array[] = [];
    const progressEvents: number[] = [];

    const engine: LocalSttEngine = {
      id: "test-accurate-stt",
      checkAvailability: async () => ({
        engineId: "test-accurate-stt",
        state: "ready",
        timingProvenance: "accurate",
      }),
      prepare: async () => ({
        ok: true,
        session: {
          engineId: "test-accurate-stt",
          timingProvenance: "accurate",
          transcribeChunk: async (input): Promise<LocalSttChunkOutput> => {
            seenChunkBuffers.push(input.samples);
            return {
              timingProvenance: "accurate",
              segments: [
                {
                  startOffsetMs: 100,
                  endOffsetMs: Math.min(input.durationMs, 1200),
                  text: `Chunk ${input.chunkIndex}`,
                },
              ],
            };
          },
          destroy,
        },
      }),
    };

    const result = await runBatchTranscriptionJob(
      makeAudioSource({ timelineOffsetMs: 15_000 }),
      {
        language: "en",
        engine,
        onProgress: (p) => progressEvents.push(p.completedChunks),
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.timingProvenance).toBe("accurate");
    expect(result.skippedSilenceChunks).toBeGreaterThan(0);
    expect(result.spokenChunks).toBe(2);
    expect(result.track.origin).toBe("generated");
    expect(result.track.timing).toBe("timed");
    expect(result.track.generated).toMatchObject({
      engineId: "test-accurate-stt",
      sourceAudioId: "audio-fixture-1",
      timingProvenance: "accurate",
      timingBasis: "media-time",
      timelineOffsetMs: 15_000,
      partialFailureCount: 0,
    });
    if (result.track.timing === "timed") {
      expect(result.track.cues).toHaveLength(2);
      expect(result.track.cues[0]?.startMs).toBeGreaterThanOrEqual(15_500);
    }
    expect(progressEvents.length).toBeGreaterThan(1);
    expect(destroy).toHaveBeenCalledTimes(1);
    // Every temporary chunk PCM copy must be zeroed on completion.
    for (const buf of seenChunkBuffers) {
      expect(buf.every((sample) => sample === 0)).toBe(true);
    }
  });

  it("distinguishes approximate timing and falls back to untimed when timing is unavailable", async () => {
    const makeEngine = (
      mode: "approximate" | "unavailable",
    ): LocalSttEngine => ({
      id: `test-${mode}`,
      checkAvailability: async () => ({
        engineId: `test-${mode}`,
        state: "ready",
        timingProvenance: mode,
      }),
      prepare: async () => ({
        ok: true,
        session: {
          engineId: `test-${mode}`,
          timingProvenance: mode,
          transcribeChunk: async (input) => ({
            timingProvenance: mode,
            segments: [
              {
                startOffsetMs: mode === "approximate" ? 0 : null,
                endOffsetMs: mode === "approximate" ? input.durationMs : null,
                text: "Spoken phrase",
              },
            ],
          }),
          destroy: () => undefined,
        },
      }),
    });

    const approx = await runBatchTranscriptionJob(
      makeAudioSource({ sourceType: "local-file" }),
      { language: "ko", engine: makeEngine("approximate") },
    );
    expect(approx.ok).toBe(true);
    if (approx.ok) {
      expect(approx.timingProvenance).toBe("approximate");
      expect(approx.track.timing).toBe("timed");
      expect(approx.track.generated?.timingBasis).toBe("local-file-time");
    }

    const untimed = await runBatchTranscriptionJob(makeAudioSource(), {
      language: "ja",
      engine: makeEngine("unavailable"),
    });
    expect(untimed.ok).toBe(true);
    if (untimed.ok) {
      expect(untimed.timingProvenance).toBe("unavailable");
      expect(untimed.track.timing).toBe("untimed");
      expect(untimed.track.plainText).toBe("Spoken phrase\nSpoken phrase");
    }
  });

  it("merges overlapping boundary duplicates without removing legitimate repetitions", () => {
    expect(
      trimOverlappingBoundaryDuplicate(
        "welcome back to the studio",
        "to the studio today we begin",
        true,
      ),
    ).toBe("today we begin");

    // Non-overlapping repetition must be preserved intact.
    expect(
      trimOverlappingBoundaryDuplicate("go go go", "go go go", false),
    ).toBe("go go go");
  });

  it("preserves repeated segments emitted within the same audio chunk", async () => {
    const engine: LocalSttEngine = {
      id: "test-same-chunk-repeat",
      checkAvailability: async () => ({
        engineId: "test-same-chunk-repeat",
        state: "ready",
        timingProvenance: "accurate",
      }),
      prepare: async () => ({
        ok: true,
        session: {
          engineId: "test-same-chunk-repeat",
          timingProvenance: "accurate",
          transcribeChunk: async () => ({
            timingProvenance: "accurate",
            segments: [
              { startOffsetMs: 0, endOffsetMs: 500, text: "Yes" },
              { startOffsetMs: 700, endOffsetMs: 1200, text: "Yes" },
            ],
          }),
          destroy: () => undefined,
        },
      }),
    };
    const result = await runBatchTranscriptionJob(
      makeAudioSource({
        durationSec: 3,
        segments: [{ startSec: 0.2, endSec: 2.5 }],
      }),
      { language: "en", engine },
    );
    expect(result.ok).toBe(true);
    if (!result.ok || result.track.timing !== "timed") return;
    expect(result.track.cues.map((c) => c.text)).toEqual(["Yes", "Yes"]);
  });

  it("isolates partial chunk failures and handles cancellation cleanly", async () => {
    const destroy = vi.fn();
    let calls = 0;
    const partialEngine: LocalSttEngine = {
      id: "test-partial",
      checkAvailability: async () => ({
        engineId: "test-partial",
        state: "ready",
        timingProvenance: "approximate",
      }),
      prepare: async () => ({
        ok: true,
        session: {
          engineId: "test-partial",
          timingProvenance: "approximate",
          transcribeChunk: async (input) => {
            calls += 1;
            if (calls === 1) throw new Error("transient decode error");
            return {
              timingProvenance: "approximate",
              segments: [
                {
                  startOffsetMs: 0,
                  endOffsetMs: input.durationMs,
                  text: "Recovered second chunk",
                },
              ],
            };
          },
          destroy,
        },
      }),
    };

    const partial = await runBatchTranscriptionJob(makeAudioSource(), {
      language: "en",
      engine: partialEngine,
    });
    expect(partial.ok).toBe(true);
    if (partial.ok) {
      expect(partial.failedChunkIndices).toHaveLength(1);
      expect(partial.track.plainText).toBe("Recovered second chunk");
      expect(partial.track.generated?.partialFailureCount).toBe(1);
    }

    // Abort mid-job
    const controller = new AbortController();
    const abortDestroy = vi.fn();
    const cancelEngine: LocalSttEngine = {
      id: "test-cancel",
      checkAvailability: async () => ({
        engineId: "test-cancel",
        state: "ready",
        timingProvenance: "accurate",
      }),
      prepare: async () => ({
        ok: true,
        session: {
          engineId: "test-cancel",
          timingProvenance: "accurate",
          transcribeChunk: async () => {
            controller.abort();
            throw new DOMException("Aborted", "AbortError");
          },
          destroy: abortDestroy,
        },
      }),
    };

    const cancelled = await runBatchTranscriptionJob(makeAudioSource(), {
      language: "en",
      engine: cancelEngine,
      signal: controller.signal,
    });
    expect(cancelled.ok).toBe(false);
    if (!cancelled.ok) {
      expect(cancelled.status).toBe("cancelled");
    }
    expect(abortDestroy).toHaveBeenCalledTimes(1);
  });
});
