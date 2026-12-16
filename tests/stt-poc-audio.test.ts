import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeRms,
  computeSilenceRatio,
  createSyntheticToneFixture,
  decodeAndSegmentAudio,
  decodePcm16WavToMono,
  encodeWavPcm16,
  MAX_AUDIO_INPUT_BYTES,
  parseWavHeader,
  segmentAudioBuffer,
} from "../lib/stt-poc/audio";
import type { ReferenceFixtureEntry } from "../lib/stt-poc/types";

const FIXTURE_DIR = resolve(process.cwd(), "tests/fixtures/stt");

describe("stt-poc audio encoding, decoding, and chunk segmentation", () => {
  it("round-trips PCM16 WAV headers and mono samples deterministically", () => {
    const sampleRate = 16_000;
    const samples = new Float32Array(sampleRate);
    for (let i = 0; i < samples.length; i += 1) {
      samples[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
    }

    const wav = encodeWavPcm16(samples, sampleRate);
    const header = parseWavHeader(wav);
    expect(header.audioFormat).toBe(1);
    expect(header.channels).toBe(1);
    expect(header.sampleRate).toBe(sampleRate);
    expect(header.bitsPerSample).toBe(16);
    expect(header.durationMs).toBe(1000);

    const decoded = decodePcm16WavToMono(wav);
    expect(decoded.samples.length).toBe(sampleRate);
    expect(computeRms(decoded.samples)).toBeCloseTo(0.5 / Math.SQRT2, 2);
  });

  it("classifies pure silence fixture as 100% silence with zero active chunks", () => {
    const wavBytes = readFileSync(resolve(FIXTURE_DIR, "silence-only.wav"));
    const arrayBuffer = wavBytes.buffer.slice(
      wavBytes.byteOffset,
      wavBytes.byteOffset + wavBytes.byteLength,
    );
    const decoded = decodePcm16WavToMono(arrayBuffer);
    const chunks = segmentAudioBuffer(decoded.samples, decoded.sampleRate);

    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.every((c) => c.isSilence)).toBe(true);
    expect(computeSilenceRatio(decoded.samples, decoded.sampleRate)).toBe(1);
  });

  it("never treats entirely silent short clips as active audio", () => {
    const silent = new Float32Array(1600);
    const chunks = segmentAudioBuffer(silent, 16000);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({
      isSilence: true,
      sourceStartMs: 0,
      sourceEndMs: 100,
    });
  });

  it("bounds long silence when the user elects not to skip it", () => {
    const chunks = segmentAudioBuffer(new Float32Array(16000 * 3), 16000, {
      targetChunkMs: 1000,
      maxChunkMs: 1000,
    });
    expect(chunks).toHaveLength(3);
    expect(
      chunks.every((chunk) => chunk.isSilence && chunk.durationMs === 1000),
    ).toBe(true);
    expect(chunks.at(-1)?.sourceEndMs).toBe(3000);
  });

  it("keeps forced active chunk splits within the configured maximum", () => {
    const sampleRate = 16000;
    const samples = new Float32Array(sampleRate * 5).fill(0.3);
    const chunks = segmentAudioBuffer(samples, sampleRate, {
      targetChunkMs: 1000,
      maxChunkMs: 1000,
      minChunkMs: 1000,
      overlapMs: 100,
    });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.durationMs <= 1000)).toBe(true);
    expect(chunks.at(-1)?.sourceEndMs).toBe(5000);
  });

  it("segments synthetic en-short.wav into leading/mid/trailing silence and two spoken chunks", () => {
    const manifest = JSON.parse(
      readFileSync(resolve(FIXTURE_DIR, "manifest.json"), "utf8"),
    ) as { fixtures: ReferenceFixtureEntry[] };
    const enShort = manifest.fixtures.find((f) => f.id === "en-short");
    expect(enShort).toBeDefined();
    expect(enShort?.segments.length).toBe(2);

    const wavBytes = readFileSync(resolve(FIXTURE_DIR, "en-short.wav"));
    const arrayBuffer = wavBytes.buffer.slice(
      wavBytes.byteOffset,
      wavBytes.byteOffset + wavBytes.byteLength,
    );
    const decoded = decodePcm16WavToMono(arrayBuffer);
    const chunks = segmentAudioBuffer(decoded.samples, decoded.sampleRate);

    const spoken = chunks.filter((c) => !c.isSilence);
    const silent = chunks.filter((c) => c.isSilence);
    expect(spoken.length).toBe(2);
    expect(silent.length).toBeGreaterThanOrEqual(1);

    // Source timeline alignment should closely match reference segment boundaries
    const firstRef = enShort?.segments[0];
    const secondRef = enShort?.segments[1];
    expect(firstRef).toBeDefined();
    expect(secondRef).toBeDefined();
    if (firstRef && secondRef && spoken[0] && spoken[1]) {
      expect(Math.abs(spoken[0].sourceStartMs - firstRef.startMs)).toBeLessThan(
        350,
      );
      expect(
        Math.abs(spoken[1].sourceStartMs - secondRef.startMs),
      ).toBeLessThan(350);
    }
  });

  it("splits long continuous speech across chunk boundaries with overlap and preserves source offsets", () => {
    const synth = createSyntheticToneFixture({
      durationSec: 32,
      segments: [{ startSec: 1, endSec: 31, frequencyHz: 440, amplitude: 0.3 }],
    });

    const chunks = segmentAudioBuffer(synth.samples, synth.sampleRate, {
      targetChunkMs: 10_000,
      maxChunkMs: 12_000,
      minChunkMs: 3_000,
      overlapMs: 500,
    });

    const spoken = chunks.filter((c) => !c.isSilence);
    expect(spoken.length).toBeGreaterThanOrEqual(3);
    // Forced mid-speech splits should overlap slightly to protect boundary words
    const first = spoken[0];
    const second = spoken[1];
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (first && second) {
      expect(second.sourceStartMs).toBeLessThan(first.sourceEndMs);
      expect(first.sourceEndMs - second.sourceStartMs).toBeGreaterThanOrEqual(
        400,
      );
    }
    const last = spoken[spoken.length - 1];
    expect(last?.sourceEndMs).toBeGreaterThanOrEqual(30_900);
  });

  it("enforces bounded audio input size and decodes via injected OfflineAudioContext adapter", async () => {
    const synth = createSyntheticToneFixture({
      durationSec: 6,
      segments: [
        { startSec: 0.5, endSec: 2.0 },
        { startSec: 3.5, endSec: 5.0 },
      ],
    });

    const stages: string[] = [];
    const result = await decodeAndSegmentAudio(synth.wavBuffer, {
      onStage: (stage) => stages.push(stage),
      adapter: {
        async decodeAudioData(buf) {
          const wav = decodePcm16WavToMono(buf);
          return {
            sampleRate: wav.sampleRate,
            length: wav.samples.length,
            duration: wav.samples.length / wav.sampleRate,
            numberOfChannels: 1,
            getChannelData: () => wav.samples,
          };
        },
        async resampleToMono(decoded) {
          return decoded.getChannelData(0);
        },
      },
    });

    expect(stages).toEqual(["decode", "resample", "segment"]);
    expect(result.summary.durationMs).toBe(6000);
    expect(result.summary.decodedSampleRate).toBe(16000);
    expect(result.monoSamples.length).toBe(96000);
    const preview = encodeWavPcm16(result.monoSamples, 16000);
    expect(parseWavHeader(preview).durationMs).toBe(6000);
    expect(result.chunks.filter((c) => !c.isSilence)).toHaveLength(2);

    // Reject empty and oversized buffers
    await expect(decodeAndSegmentAudio(new ArrayBuffer(0))).rejects.toThrow(
      /empty/i,
    );
    const oversized = { byteLength: MAX_AUDIO_INPUT_BYTES + 1 } as ArrayBuffer;
    await expect(decodeAndSegmentAudio(oversized)).rejects.toThrow(/exceeds/i);
  });
});
