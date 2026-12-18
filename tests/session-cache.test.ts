import { beforeEach, describe, expect, it, vi } from "vitest";
import { isExtensionMessage } from "../lib/messaging";
import {
  clearDetectedGeneratedTranscripts,
  clearTabGeneratedTranscripts,
  computeAudioFingerprint,
  computeTrackContentRevision,
  createAudioFingerprintBuilder,
  findMatchingCachedTranslation,
  findMatchingGeneratedCache,
  type GeneratedCacheIdentity,
  getTabGeneratedTranscripts,
  MAX_CACHED_TRANSLATIONS_PER_RECORD,
  saveGeneratedTranscript,
  saveGeneratedTranslation,
  updateGeneratedTranscriptEdit,
} from "../lib/stt/history";
import { createSyntheticToneFixture } from "../lib/stt-poc/audio";
import { createDerivedTimedTrack } from "../lib/subtitles/serializer";
import type { ExtractedAudioSource } from "../types/audio";

function makeAudio(
  overrides?: Partial<ExtractedAudioSource>,
): ExtractedAudioSource {
  const fixture = createSyntheticToneFixture({
    durationSec: 4,
    segments: [{ startSec: 0.4, endSec: 3.0 }],
  });
  return {
    id: "audio-cache-1",
    sourceType: "detected-resource",
    name: "lesson.mp3",
    format: "mp3",
    kind: "standalone",
    pageOrigin: "https://example.com",
    timelineOffsetMs: 0,
    durationMs: 4_000,
    sampleRate: fixture.sampleRate,
    originalChannels: 1,
    byteLength: fixture.wavBuffer.byteLength,
    samples: fixture.samples,
    intervals: [],
    speechIntervalCount: 1,
    silenceIntervalCount: 1,
    silenceRatio: 0.3,
    ...overrides,
  };
}

function makeTimedTrack(
  id: string,
  text: string,
  language = "es",
  sourceType: "detected-resource" | "local-file" = "detected-resource",
) {
  const built = createDerivedTimedTrack({
    id,
    origin: "generated",
    language,
    generated: {
      engineId: "whisper-base-q8:webgpu",
      sourceAudioId: "audio-cache-1",
      sourceAudioName: "lesson.mp3",
      sourceType,
      timingProvenance: "accurate",
      timingBasis:
        sourceType === "local-file" ? "local-file-time" : "media-time",
      timelineOffsetMs: 0,
      partialFailureCount: 0,
      generatedAt: 1000,
      languageMode: "auto",
      requestedLanguage: "auto",
      detectedLanguage: language,
      outputLanguage: language,
    },
    cues: [
      {
        id: "cue-400-3000",
        startMs: 400,
        endMs: 3_000,
        text,
      },
    ],
  });
  if (!built.ok) throw new Error(built.error);
  return built.track;
}

describe("Session-scoped generated subtitle and translation caching (#110)", () => {
  const session = new Map<string, unknown>();

  beforeEach(() => {
    session.clear();
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          get: vi.fn(async (key: string | null) => {
            if (key === null) return Object.fromEntries(session.entries());
            return session.has(key) ? { [key]: session.get(key) } : {};
          }),
          set: vi.fn(async (values: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(values)) session.set(k, v);
          }),
          remove: vi.fn(async (keys: string | string[]) => {
            const list = Array.isArray(keys) ? keys : [keys];
            for (const k of list) session.delete(k);
          }),
        },
      },
    });
  });

  it("computes safe content/PCM fingerprints and rejects cross-origin, different-audio, or overridden-language reuse", async () => {
    const audioA = makeAudio();
    const fpA = computeAudioFingerprint(audioA);
    expect(fpA).toBeTruthy();

    const windowedBuilder = createAudioFingerprintBuilder(audioA);
    if (!windowedBuilder) throw new Error("expected fingerprint builder");
    const split = Math.floor(audioA.samples.length / 3);
    windowedBuilder.update(audioA.samples.subarray(0, split));
    windowedBuilder.update(audioA.samples.subarray(split, split * 2));
    windowedBuilder.update(audioA.samples.subarray(split * 2));
    expect(windowedBuilder.finish()).toBe(fpA);

    // Missing samples cannot establish safe identity -> null (skip reuse).
    expect(
      computeAudioFingerprint(makeAudio({ samples: new Float32Array(0) })),
    ).toBeNull();

    // Same metadata but different PCM waveform at an unsampled/small-delta position
    // must produce a different fingerprint (hashes full PCM, never 64-point subsample).
    const modifiedSamples = new Float32Array(audioA.samples);
    modifiedSamples[17] = (modifiedSamples[17] ?? 0) + 0.0001;
    const fpB = computeAudioFingerprint(
      makeAudio({ samples: modifiedSamples }),
    );
    expect(fpB).not.toBe(fpA);

    const changedTail = new Float32Array(audioA.samples);
    changedTail[changedTail.length - 1] =
      (changedTail[changedTail.length - 1] ?? 0) + 0.0001;
    const tailBuilder = createAudioFingerprintBuilder(audioA);
    if (!tailBuilder) throw new Error("expected fingerprint builder");
    const tailSplit = Math.floor(changedTail.length / 2);
    tailBuilder.update(changedTail.subarray(0, tailSplit));
    tailBuilder.update(changedTail.subarray(tailSplit));
    expect(tailBuilder.finish()).not.toBe(fpA);

    const track = makeTimedTrack("gen-es-1", "Hola mundo", "es");
    const identity: GeneratedCacheIdentity = {
      sourceType: "detected-resource",
      pageOrigin: "https://example.com",
      sourceAudioId: audioA.id,
      audioFingerprint: fpA as string,
      timelineOffsetMs: 0,
      durationMs: 4_000,
      engineId: "whisper-base-q8:webgpu",
      modelRevision: "rev-1",
      requestedLanguage: "auto",
      outputLanguage: "es",
    };

    const saved = await saveGeneratedTranscript(1, track, "lesson.mp3.vtt", {
      cacheIdentity: identity,
      status: "complete",
      coveredThroughMs: 4_000,
      completedRanges: [[0, 25_000]],
      failedChunkIndices: [],
    });
    expect(saved).not.toBeNull();

    const records = await getTabGeneratedTranscripts(1);
    // Exact match reuses cache.
    expect(
      findMatchingGeneratedCache(records, {
        sourceType: "detected-resource",
        pageOrigin: "https://example.com",
        audioFingerprint: fpA,
        durationMs: 4_000,
        timelineOffsetMs: 0,
        modelRevision: "rev-1",
        requestedLanguage: "auto",
      })?.id,
    ).toBe("gen-es-1");

    // Cross-origin must NEVER match.
    expect(
      findMatchingGeneratedCache(records, {
        sourceType: "detected-resource",
        pageOrigin: "https://other.example",
        audioFingerprint: fpA,
        durationMs: 4_000,
        timelineOffsetMs: 0,
        modelRevision: "rev-1",
        requestedLanguage: "auto",
      }),
    ).toBeNull();

    // Manual speech language override to French invalidates Spanish cached match.
    expect(
      findMatchingGeneratedCache(records, {
        sourceType: "detected-resource",
        pageOrigin: "https://example.com",
        audioFingerprint: fpA,
        durationMs: 4_000,
        timelineOffsetMs: 0,
        modelRevision: "rev-1",
        requestedLanguage: "fr",
      }),
    ).toBeNull();

    // Manual match to Spanish reuses safely.
    expect(
      findMatchingGeneratedCache(records, {
        sourceType: "detected-resource",
        pageOrigin: "https://example.com",
        audioFingerprint: fpA,
        durationMs: 4_000,
        timelineOffsetMs: 0,
        modelRevision: "rev-1",
        requestedLanguage: "es",
      })?.id,
    ).toBe("gen-es-1");

    // Verify zero raw audio or signed URLs are persisted in storage.
    const serialized = JSON.stringify(Array.from(session.entries()));
    expect(serialized).not.toContain("samples");
    expect(serialized).not.toContain("token=");
  });

  it("caches derived translations per target, invalidates selectively on cue edit, and restores warm reuse on revert", async () => {
    const recognized = makeTimedTrack("gen-es-2", "Hola mundo", "es");
    await saveGeneratedTranscript(1, recognized, "lesson.mp3.vtt", {
      status: "complete",
      coveredThroughMs: 3_000,
    });

    const revOriginal = computeTrackContentRevision(recognized);
    const firstCue = recognized.cues[0];
    if (!firstCue) throw new Error("missing cue");
    const koTrack = {
      ...recognized,
      id: `${recognized.id}:translated:ko`,
      origin: "translated" as const,
      language: "ko",
      sourceLanguage: "es",
      translationRoute: "pivot-en" as const,
      cues: [{ ...firstCue, text: "안녕 세상" }],
      plainText: "안녕 세상",
    };

    const withKo = await saveGeneratedTranslation(1, recognized.id, {
      sourceTrackRevision: revOriginal,
      sourceLanguage: "es",
      targetLanguage: "ko",
      routeKind: "pivot-en",
      status: "complete",
      coveredThroughMs: 3_000,
      failedIds: [],
      translatedTrack: koTrack,
      updatedAt: 2000,
    });
    expect(withKo).not.toBeNull();
    if (!withKo) return;
    expect(withKo.translations?.ko?.translatedTrack.plainText).toBe(
      "안녕 세상",
    );

    // Warm hit when target and source language match and track is unedited.
    expect(
      findMatchingCachedTranslation(withKo, recognized, "ko", "es")
        ?.translatedTrack.plainText,
    ).toBe("안녕 세상");

    // Changing selected source language in editor (es -> fr) invalidates cached translation!
    expect(
      findMatchingCachedTranslation(withKo, recognized, "ko", "fr"),
    ).toBeNull();

    // Editing a cue changes content revision -> invalidates cached translation selectively!
    const edited = {
      ...recognized,
      edited: true as const,
      cues: [{ ...firstCue, text: "Hola amigos" }],
      plainText: "Hola amigos",
    };
    const withEdit = await updateGeneratedTranscriptEdit(
      1,
      recognized.id,
      edited,
    );
    expect(withEdit).not.toBeNull();
    if (!withEdit) return;
    expect(withEdit.recognizedTrack.plainText).toBe("Hola mundo");
    expect(findMatchingCachedTranslation(withEdit, edited, "ko")).toBeNull();

    // Reverting edit restores original revision -> warm hit returns immediately!
    const reverted = await updateGeneratedTranscriptEdit(
      1,
      recognized.id,
      null,
    );
    expect(reverted).not.toBeNull();
    if (!reverted) return;
    expect(
      findMatchingCachedTranslation(reverted, reverted.recognizedTrack, "ko")
        ?.translatedTrack.plainText,
    ).toBe("안녕 세상");
  });

  it("enforces per-record translation caps, source-type OFF cleanup, and quota-exceeded recovery", async () => {
    const detectedTrack = makeTimedTrack(
      "gen-det",
      "Detected line",
      "en",
      "detected-resource",
    );
    const localTrack = makeTimedTrack(
      "gen-loc",
      "Local line",
      "en",
      "local-file",
    );
    await saveGeneratedTranscript(1, detectedTrack, "det.vtt");
    await saveGeneratedTranscript(1, localTrack, "loc.vtt");

    const rev = computeTrackContentRevision(localTrack);
    const langs = ["ko", "ja", "es", "fr", "de", "pt", "it", "ru"];
    for (let i = 0; i < langs.length; i += 1) {
      const lang = langs[i] as string;
      await saveGeneratedTranslation(1, localTrack.id, {
        sourceTrackRevision: rev,
        sourceLanguage: "en",
        targetLanguage: lang,
        routeKind: "direct",
        status: "complete",
        coveredThroughMs: 3_000,
        failedIds: [],
        translatedTrack: {
          ...localTrack,
          id: `${localTrack.id}:translated:${lang}`,
          origin: "translated",
          language: lang,
        },
        updatedAt: 1000 + i,
      });
    }

    const afterCaps = await getTabGeneratedTranscripts(1);
    const locRec = afterCaps.find((r) => r.id === "gen-loc");
    expect(Object.keys(locRec?.translations ?? {}).length).toBe(
      MAX_CACHED_TRANSLATIONS_PER_RECORD,
    );

    // Turning site detection OFF clears detected-resource cache while keeping local-file.
    await clearDetectedGeneratedTranscripts(1);
    expect((await getTabGeneratedTranscripts(1)).map((r) => r.id)).toEqual([
      "gen-loc",
    ]);

    // Explicit clear removes all tab session cache records.
    await clearTabGeneratedTranscripts(1);
    expect(await getTabGeneratedTranscripts(1)).toEqual([]);

    // Quota error falls back gracefully without throwing.
    let firstCall = true;
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          get: vi.fn(async () => ({})),
          set: vi.fn(async () => {
            if (firstCall) {
              firstCall = false;
              throw new Error("QUOTA_BYTES exceeded");
            }
          }),
          remove: vi.fn(async () => undefined),
        },
      },
    });
    const recovered = await saveGeneratedTranscript(1, localTrack, "loc.vtt");
    expect(recovered).not.toBeNull();
  });

  it("validates new background cache messages strictly", () => {
    expect(
      isExtensionMessage({
        type: "CLEAR_GENERATED_TRANSCRIPTS",
        tabId: 1,
        revision: 0,
      }),
    ).toBe(true);
    expect(
      isExtensionMessage({
        type: "CLEAR_GENERATED_TRANSCRIPTS",
        tabId: -1,
        revision: 0,
      }),
    ).toBe(false);
    expect(
      isExtensionMessage({
        type: "SAVE_GENERATED_TRANSLATION",
        tabId: 1,
        revision: 2,
        id: "gen-1",
        entry: {
          sourceTrackRevision: "abc123",
          sourceLanguage: "es",
          targetLanguage: "ko",
          routeKind: "pivot-en",
          status: "complete",
          coveredThroughMs: 3000,
          failedIds: [],
          translatedTrack: {
            id: "gen-1:translated:ko",
            plainText: "안녕",
            timing: "untimed",
          },
          updatedAt: 1000,
        },
      }),
    ).toBe(true);
  });

  it("removes fully evicted tab keys from chrome.storage.session when enforcing the 2 MiB global budget", async () => {
    // Save 12 large (~220 KB each) records in separate tabs -> exceeds 2 MiB global budget.
    const bigText = "x".repeat(55_000);
    for (let tab = 1; tab <= 12; tab += 1) {
      const track = makeTimedTrack(`big-tab-${tab}`, bigText, "en");
      await saveGeneratedTranscript(tab, track, `tab-${tab}.vtt`);
    }

    // Oldest tabs must actually be removed from chrome.storage.session, not left orphaned!
    const remainingKeys = Array.from(session.keys()).filter((k) =>
      k.startsWith("generatedTab:"),
    );
    expect(remainingKeys.length).toBeLessThan(12);
    expect(session.has("generatedTab:1")).toBe(false);
    expect(session.has("generatedTab:12")).toBe(true);
  });
});
