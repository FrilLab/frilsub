import { describe, expect, it } from "vitest";
import type { ChromeAIGlobalScope } from "../lib/ai/types";
import type { WindowedAudioSource } from "../lib/audio/windowed-decoder";
import {
  type ProgressiveJobSnapshot,
  runProgressiveWindowedSubtitleJob,
} from "../lib/stt/progressive-pipeline";
import type {
  LocalSttEngine,
  LocalSttHearing,
  LocalSttLanguageDetectionResult,
} from "../types/stt";
import type { SubtitleTrack } from "../types/subtitle";

const RATE = 16_000;
const PIECE_MS = 8_000;

const detection = (
  language: string,
  probability: number,
): LocalSttLanguageDetectionResult => ({
  status: probability >= 0.5 ? "detected" : "unknown",
  language: probability >= 0.5 ? language : null,
  probability,
  candidates: [{ language, probability }],
  mixedOrUncertain: probability < 0.5,
});

/** What each 8 s piece of the recording is. */
type Piece = "music" | "ko" | "en" | "ja" | "ko-lost";

const hearing = (piece: Piece, language: string): LocalSttHearing =>
  piece === "ko-lost"
    ? {
        noSpeech: 0.05,
        confidence: -3.5,
        looped: false,
        language: detection("ko", 0.99),
      }
    : piece === "music"
      ? {
          noSpeech: 0.3,
          confidence: -1.6,
          looped: false,
          language: detection("sn", 0.6),
        }
      : {
          noSpeech: 0.01,
          confidence: piece === language ? -0.3 : -1.3,
          looped: false,
          language: detection(piece, 0.98),
        };

async function run(
  pieces: readonly Piece[],
  options: {
    target?: string;
    resolve?: (source: string) => string;
    /** Languages whose translator would have to be downloaded first. */
    missing?: readonly string[];
  } = {},
) {
  const windows = pieces.map((_, index) => ({
    index,
    sourceStartMs: index * PIECE_MS,
    sourceEndMs: (index + 1) * PIECE_MS,
    durationMs: PIECE_MS,
  }));
  const samples = () => new Float32Array(RATE).fill(0.2);
  const source: WindowedAudioSource = {
    meta: {
      id: "a",
      sourceType: "detected-resource",
      name: "a",
      format: "wav",
      kind: "standalone",
      timelineOffsetMs: 0,
      durationMs: pieces.length * PIECE_MS,
      sampleRate: RATE,
      byteLength: 0,
      decodingStrategy: "pcm-subarray",
    },
    windows,
    decodeWindow: async (index) => ({
      ...(windows[index] as (typeof windows)[number]),
      samples: samples(),
      sampleRate: RATE,
      isSilence: false,
      rms: 0.2,
      ownsSamples: true,
    }),
    readProbeSamples: async () => samples(),
    releaseWindow: () => undefined,
    releaseAll: () => undefined,
  };
  const calls: string[] = [];
  const pairs: string[] = [];
  const snapshots: ProgressiveJobSnapshot[] = [];
  const engine: LocalSttEngine = {
    id: "fake",
    checkAvailability: async () => ({
      engineId: "fake",
      state: "ready",
      timingProvenance: "accurate",
    }),
    prepare: async () => ({
      ok: true,
      session: {
        engineId: "fake",
        timingProvenance: "accurate",
        detectLanguage: async () =>
          pieces[0] === "music"
            ? detection("sn", 0.59)
            : detection(pieces[0] ?? "", 0.98),
        transcribeChunk: async ({ chunkIndex: at, language, ...input }) => {
          const moved = input.samples.length > RATE;
          const piece = moved ? "ko" : (pieces[at] as Piece);
          calls.push(`${at}:${language}`);
          // Lets translation run beside recognition, as it does for real.
          await new Promise((resolve) => setTimeout(resolve, 5));
          return {
            timingProvenance: "accurate",
            segments: [
              {
                startOffsetMs: moved ? 600 : 100,
                endOffsetMs: moved ? 5_500 : 5_000,
                text: piece === language ? `${piece} ${at}` : `wrong ${at}`,
              },
            ],
            heard: hearing(piece, language),
          };
        },
        destroy: () => undefined,
      },
    }),
  };
  const scope: ChromeAIGlobalScope = {
    document: {},
    Translator: {
      availability: async ({ sourceLanguage }) =>
        options.missing?.includes(sourceLanguage)
          ? "downloadable"
          : "available",
      create: async ({ sourceLanguage, targetLanguage }) => {
        pairs.push(`${sourceLanguage}>${targetLanguage}`);
        return {
          translate: async (text: string) => {
            if (!text.startsWith(sourceLanguage)) throw Error("wrong pair");
            return `[${targetLanguage}] ${text}`;
          },
          destroy: () => undefined,
        };
      },
    },
  };
  const result = await runProgressiveWindowedSubtitleJob(source, {
    mode: options.target ? "generate-and-translate" : "generate-only",
    sourceLanguage: "auto",
    ...(options.target ? { targetLanguage: options.target } : {}),
    ...(options.resolve ? { resolveTargetLanguage: options.resolve } : {}),
    engine,
    scope,
    onSnapshot: (snapshot) => snapshots.push(snapshot),
  });
  const textsOf = (track: SubtitleTrack | null) =>
    track?.timing === "timed" ? track.cues.map(({ text }) => text) : [];
  return {
    result,
    calls,
    pairs,
    snapshots,
    texts: result.ok ? textsOf(result.track) : [],
    translated: result.ok ? textsOf(result.translatedTrack) : [],
  };
}

describe("following the spoken language", () => {
  it("is not misled by opening music", async () => {
    const { result, calls, pairs, snapshots, texts, translated } = await run(
      ["music", "music", "ko", "ko"],
      { target: "en" },
    );
    expect(texts).toEqual(["ko 2", "ko 3"]);
    expect(translated).toEqual(["[en] ko 2", "[en] ko 3"]);
    expect(result.ok && result.outputLanguage).toBe("ko");
    // Only the first spoken piece is heard twice.
    expect(calls).toEqual(["0:sn", "1:sn", "2:sn", "2:ko", "3:ko"]);
    // The guess is neither shown nor given to the translator.
    expect(pairs).toEqual(["ko>en"]);
    expect(
      snapshots.some(({ outputLanguage }) => outputLanguage === "sn"),
    ).toBe(false);
  });

  it("writes nothing for a video without speech", async () => {
    const { result } = await run(["music", "music", "music"]);
    expect(result).toMatchObject({ ok: false, errorCode: "stt_no_speech" });
  });

  it("writes nothing for music between sentences", async () => {
    const { texts, calls } = await run(["ko", "music", "ko"]);
    expect(texts).toEqual(["ko 0", "ko 2"]);
    expect(calls).toEqual(["0:ko", "1:ko", "2:ko"]);
  });

  it("hears a piece once more when the words got lost in it", async () => {
    const { result, texts, calls } = await run(["ko", "ko-lost", "ko"]);
    expect(texts).toEqual(["ko 0", "ko 1", "ko 2"]);
    expect(calls).toEqual(["0:ko", "1:ko", "1:ko", "2:ko"]);
    // The added silence does not move the cue.
    expect(
      result.ok && result.track.timing === "timed" && result.track.cues[1],
    ).toMatchObject({ startMs: 8_100, endMs: 13_000 });
  });

  it("writes a remark down in its own language and goes on", async () => {
    const { result, texts, translated, pairs } = await run(
      ["ko", "en", "ko", "ko"],
      { target: "en" },
    );
    expect(texts).toEqual(["ko 0", "en 1", "ko 2", "ko 3"]);
    expect(translated).toEqual(["[en] ko 0", "en 1", "[en] ko 2", "[en] ko 3"]);
    expect(result.ok && result.outputLanguage).toBe("ko");
    expect(pairs).toEqual(["ko>en"]);
  });

  it("translates a remark from the language it is in", async () => {
    const { result, translated, pairs } = await run(["en", "ja", "en"], {
      target: "ko",
    });
    expect(translated).toEqual(["[ko] en 0", "[ko] ja 1", "[ko] en 2"]);
    expect(result.ok && result.translationStage).toBe("completed");
    expect(pairs).toEqual(["en>ko", "ja>ko"]);
  });

  it("downloads nothing for a remark, and leaves it untranslated", async () => {
    const { result, translated, pairs } = await run(["en", "ja", "en"], {
      target: "ko",
      missing: ["ja"],
    });
    expect(translated.filter(Boolean)).toEqual(["[ko] en 0", "[ko] en 2"]);
    expect(result.ok && result.failedTranslationCueIds).toHaveLength(1);
    expect(pairs).toEqual(["en>ko"]);
  });

  it("changes over when the video goes on in another language", async () => {
    const { result, texts, translated, pairs } = await run(
      ["en", "ja", "ja", "ja", "ja"],
      { target: "ko" },
    );
    expect(texts).toEqual(["en 0", "ja 1", "ja 2", "ja 3", "ja 4"]);
    expect(translated.at(0)).toBe("[ko] en 0");
    expect(translated.at(-1)).toBe("[ko] ja 4");
    expect(result.ok && result.outputLanguage).toBe("ja");
    // Remarks have their own translator until the video changes over.
    expect([...new Set(pairs)]).toEqual(["en>ko", "ja>ko"]);
  });

  it("starts translating when the foreign part comes after all", async () => {
    const { translated, pairs } = await run(["ko", "en", "en", "en"], {
      target: "ko",
      resolve: () => "ko",
    });
    expect(pairs).toEqual(["en>ko"]);
    expect(translated).toEqual(["ko 0", "[ko] en 1", "[ko] en 2", "[ko] en 3"]);
  });
});
