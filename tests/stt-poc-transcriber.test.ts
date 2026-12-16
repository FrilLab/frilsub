import { describe, expect, it, vi } from "vitest";
import {
  createSyntheticToneFixture,
  segmentAudioBuffer,
} from "../lib/stt-poc/audio";
import { probeSttEnvironment } from "../lib/stt-poc/probe";
import {
  evaluateTranscriptQuality,
  formatCuesAsVtt,
  parseModelEstimatedTimestampMarkers,
  preparePromptAudioSession,
  transcribeAudioChunks,
} from "../lib/stt-poc/transcriber";
import type {
  LanguageModelGlobal,
  LanguageModelSession,
  SttProbeGlobalScope,
} from "../lib/stt-poc/types";

describe("stt-poc capability probing (Chrome 102 + Chrome 159 scenarios)", () => {
  it("reports unsupported cleanly when built-in AI APIs are absent (Chrome 102 compatibility)", async () => {
    const scope: SttProbeGlobalScope = {
      isSecureContext: true,
      navigator: { userAgent: "Chrome/102.0.0.0", onLine: true },
    };

    const probe = await probeSttEnvironment(scope);
    expect(probe.hasLanguageModel).toBe(false);
    expect(probe.promptApiMatrix.every((m) => m.state === "unsupported")).toBe(
      true,
    );
    expect(probe.speechRecognition.supportsOfflineAudioBufferBatch).toBe(false);
  });

  it("never calls LanguageModel.create() during passive capability probes", async () => {
    const createSpy = vi.fn();
    const availabilitySpy = vi.fn(
      async (opts?: {
        expectedInputs?: Array<{ type: string; languages?: string[] }>;
      }) => {
        const inputs = opts?.expectedInputs ?? [];
        if (inputs.some((i) => i.type === "audio"))
          return "unavailable" as const;
        if (inputs.some((i) => i.languages?.includes("ko"))) {
          return "unavailable" as const;
        }
        return "downloadable" as const;
      },
    );

    const scope: SttProbeGlobalScope = {
      isSecureContext: true,
      navigator: {
        userAgent: "Chrome/159.0.0.0",
        onLine: true,
        deviceMemory: 8,
      },
      LanguageModel: {
        availability: availabilitySpy,
        create: createSpy,
      } as unknown as LanguageModelGlobal,
    };

    const probe = await probeSttEnvironment(scope);
    expect(createSpy).not.toHaveBeenCalled();
    expect(probe.promptApiMatrix.find((m) => m.id === "text_en")?.state).toBe(
      "downloadable",
    );
    expect(probe.promptApiMatrix.find((m) => m.id === "text_ko")?.state).toBe(
      "unavailable",
    );
    expect(probe.promptApiMatrix.find((m) => m.id === "image_en")?.state).toBe(
      "downloadable",
    );
    expect(probe.promptApiMatrix.find((m) => m.id === "audio_en")?.state).toBe(
      "unavailable",
    );
  });
});

describe("stt-poc session setup, chunk transcription, edge cases, and timestamp taxonomy", () => {
  it("reports unavailable without calling create() when audio modality is unavailable", async () => {
    const createSpy = vi.fn();
    const scope: SttProbeGlobalScope = {
      LanguageModel: {
        availability: vi.fn(async () => "unavailable" as const),
        create: createSpy,
      },
    };

    const res = await preparePromptAudioSession({ language: "en", scope });
    expect(res.state).toBe("unavailable");
    expect(res.errorCode).toBe("audio_modality_unavailable");
    expect(res.session).toBeNull();
    expect(createSpy).not.toHaveBeenCalled();
  });

  it("supports explicit download progress, abort cleanup, and offline reuse when available", async () => {
    const destroySpy = vi.fn();
    const mockSession: LanguageModelSession = {
      prompt: vi.fn(async () => "Test transcript."),
      destroy: destroySpy,
    };

    const progressValues: number[] = [];
    const scope: SttProbeGlobalScope = {
      navigator: { onLine: false },
      LanguageModel: {
        availability: vi.fn(async () => "downloadable" as const),
        create: vi.fn(async (opts) => {
          opts?.monitor?.({
            addEventListener: (
              _type: "downloadprogress",
              cb: (ev: { loaded: number; total?: number }) => void,
            ) => {
              cb({ loaded: 0.5, total: 1 });
              cb({ loaded: 1, total: 1 });
            },
          });
          return mockSession;
        }),
      },
    };

    const ready = await preparePromptAudioSession({
      language: "en",
      scope,
      onProgress: (r) => progressValues.push(r),
    });
    expect(ready.state).toBe("ready");
    expect(ready.session).toBe(mockSession);
    expect(progressValues).toEqual([0.5, 1]);

    // Verify abort race destroys late-resolving session cleanly
    const controller = new AbortController();
    const lateDestroy = vi.fn();
    const abortScope: SttProbeGlobalScope = {
      LanguageModel: {
        availability: vi.fn(async () => "downloadable" as const),
        create: vi.fn(async () => {
          controller.abort();
          return { prompt: vi.fn(), destroy: lateDestroy };
        }),
      },
    };
    const cancelled = await preparePromptAudioSession({
      language: "en",
      signal: controller.signal,
      scope: abortScope,
    });
    expect(cancelled.session).toBeNull();
    expect(cancelled.errorCode).toBe("aborted");
    expect(lateDestroy).toHaveBeenCalledTimes(1);
  });

  it("skips silence chunks, isolates partial failures, preserves repeated speech, and labels approximate intervals honestly", async () => {
    const synth = createSyntheticToneFixture({
      durationSec: 12,
      segments: [
        { startSec: 1, endSec: 3 },
        { startSec: 5, endSec: 7 },
        { startSec: 9, endSec: 11 },
      ],
    });
    const chunks = segmentAudioBuffer(synth.samples, synth.sampleRate);
    const spokenIndices = chunks
      .filter((c) => !c.isSilence)
      .map((c) => c.index);
    expect(spokenIndices).toHaveLength(3);

    const replies = [
      "Check one two. Check one two. Check one two.",
      "Final segment recovered cleanly.",
    ];
    let callIdx = 0;
    const session: LanguageModelSession = {
      prompt: vi.fn(async () => {
        const text = replies[callIdx] ?? "";
        callIdx += 1;
        return text;
      }),
      destroy: vi.fn(),
    };

    // Inject partial failure on the second spoken chunk
    const failIndex = spokenIndices[1];
    expect(failIndex).toBeDefined();

    const cues = await transcribeAudioChunks(chunks, {
      session,
      language: "en",
      skipSilenceChunks: true,
      ...(typeof failIndex === "number" ? { failChunkIndex: failIndex } : {}),
    });

    // Silence chunks are skipped without invoking the model
    const skipped = cues.filter((c) => c.status === "skipped-silence");
    const failed = cues.filter((c) => c.status === "failed");
    const succeeded = cues.filter((c) => c.status === "ok");

    expect(skipped.length).toBeGreaterThanOrEqual(2);
    expect(failed).toHaveLength(1);
    expect(failed[0]?.chunkIndex).toBe(failIndex);
    expect(succeeded).toHaveLength(2);
    expect(
      succeeded.every(
        (c) => c.timestampPrecision === "approximate-chunk-interval",
      ),
    ).toBe(true);

    const vtt = formatCuesAsVtt(cues);
    expect(vtt).toContain("timestampPrecision: approximate-chunk-interval");
    expect(vtt).toContain("Check one two. Check one two. Check one two.");

    const quality = evaluateTranscriptQuality(
      [
        {
          id: "r1",
          startMs: 1000,
          endMs: 3000,
          text: "Check one two. Check one two. Check one two.",
          language: "en",
        },
        {
          id: "r2",
          startMs: 9000,
          endMs: 11000,
          text: "Final segment recovered cleanly.",
          language: "en",
        },
      ],
      cues,
      "check one two",
    );

    expect(quality.wordErrorRate).toBe(0);
    expect(quality.charErrorRate).toBe(0);
    expect(quality.silenceHallucinationCount).toBe(0);
    expect(quality.repeatedPhraseExpectedCount).toBe(3);
    expect(quality.repeatedPhraseActualCount).toBe(3);
    expect(quality.timestampError.precisionKind).toBe(
      "approximate-chunk-interval",
    );
  });

  it("does not fabricate subtitle text when the model returns an empty result or fails", async () => {
    const tone = createSyntheticToneFixture({
      durationSec: 3,
      segments: [
        { startSec: 0, endSec: 1 },
        { startSec: 2, endSec: 3 },
      ],
    });
    const chunks = segmentAudioBuffer(tone.samples, tone.sampleRate);
    const prompt = vi
      .fn()
      .mockResolvedValueOnce("   ")
      .mockRejectedValueOnce(new Error("Audio input rejected"));
    const cues = await transcribeAudioChunks(chunks, {
      session: { prompt, destroy: vi.fn() },
      language: "en",
    });
    expect(cues.some((cue) => cue.status === "ok" && !cue.text)).toBe(true);
    expect(cues.some((cue) => cue.status === "failed")).toBe(true);
    const vtt = formatCuesAsVtt(cues);
    expect(vtt).toContain("timestampPrecision: none");
    expect(vtt).not.toContain("-->");
  });

  it("distinguishes unverified model-estimated [MM:SS] text markers from exact engine timestamps and evaluates them separately", async () => {
    const markers = parseModelEstimatedTimestampMarkers(
      "[00:01.200] First line\n[00:04.500] Second line\n[09:99] Clamped",
      10_000,
      6_000,
    );
    expect(markers).toHaveLength(3);
    expect(markers[0]).toMatchObject({
      offsetMs: 1200,
      absoluteMs: 11_200,
      text: "First line",
    });
    expect(markers[1]).toMatchObject({
      offsetMs: 4500,
      absoluteMs: 14_500,
      text: "Second line",
    });
    // Out-of-bounds LLM timestamp is clamped to chunk duration
    expect(markers[2]?.offsetMs).toBe(6000);
    expect(markers[2]?.absoluteMs).toBe(16_000);

    // Ensure late model-estimated timestamps are measured separately from chunk boundaries
    const synth = createSyntheticToneFixture({
      durationSec: 6,
      segments: [{ startSec: 0, endSec: 6 }],
    });
    const chunks = segmentAudioBuffer(synth.samples, synth.sampleRate);
    const session: LanguageModelSession = {
      prompt: vi.fn(async () => "[00:05] Hello"),
      destroy: vi.fn(),
    };
    const cues = await transcribeAudioChunks(chunks, {
      session,
      language: "en",
      requestModelEstimatedTimestamps: true,
    });
    const quality = evaluateTranscriptQuality(
      [
        {
          id: "ref-0",
          startMs: 0,
          endMs: 6000,
          text: "Hello",
          language: "en",
        },
      ],
      cues,
    );

    expect(quality.timestampError.precisionKind).toBe(
      "approximate-chunk-interval",
    );
    expect(quality.timestampError.meanStartErrorMs).toBe(0);
    expect(quality.modelTimestampError).toBeDefined();
    expect(quality.modelTimestampError?.precisionKind).toBe(
      "unverified-model-estimate",
    );
    expect(quality.modelTimestampError?.meanStartErrorMs).toBe(5000);
    expect(quality.modelTimestampError?.maxStartErrorMs).toBe(5000);
  });
});
