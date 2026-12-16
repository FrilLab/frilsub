import { encodeWavPcm16 } from "./audio";
import { mapRawAvailability } from "./probe";
import type {
  AudioChunkWindow,
  CapabilityState,
  LanguageModelSession,
  ParsedModelTimestampMarker,
  QualityEvaluation,
  ReferenceSegment,
  SttProbeGlobalScope,
  TimestampErrorMetrics,
  TimestampPrecision,
  TranscribedCue,
} from "./types";

export interface PreparedAudioSessionResult {
  state: CapabilityState;
  session: LanguageModelSession | null;
  elapsedMs: number;
  errorCode?: string;
  errorMessage?: string;
}

export interface PrepareAudioSessionOptions {
  language: string;
  signal?: AbortSignal;
  onProgress?: (ratio: number) => void;
  scope?: SttProbeGlobalScope;
  now?: () => number;
}

export function normalizeDownloadProgress(
  loaded: number,
  total?: number,
): number {
  if (!Number.isFinite(loaded) || loaded <= 0) return 0;
  if (typeof total === "number" && Number.isFinite(total) && total > 0) {
    return Math.max(0, Math.min(1, loaded / total));
  }
  return loaded <= 1 ? Math.max(0, Math.min(1, loaded)) : 1;
}

export function safeDestroySession(
  session: LanguageModelSession | null | undefined,
): void {
  if (!session) return;
  try {
    session.destroy();
  } catch {
    // Ignore secondary disposal errors during abort/cleanup.
  }
}

/**
 * Explicit user-initiated Chrome Prompt API audio session setup.
 * Must ONLY be called from a direct user gesture when availability is
 * "downloadable" or "downloading". Never called passively on load.
 */
export async function preparePromptAudioSession(
  options: PrepareAudioSessionOptions,
): Promise<PreparedAudioSessionResult> {
  const scope = options.scope ?? (globalThis as unknown as SttProbeGlobalScope);
  const now = options.now ?? (() => performance.now());
  const start = now();
  const lm = scope.LanguageModel;

  if (
    !lm ||
    typeof lm.availability !== "function" ||
    typeof lm.create !== "function"
  ) {
    return {
      state: "unsupported",
      session: null,
      elapsedMs: Math.max(0, now() - start),
      errorCode: "api_unsupported",
      errorMessage:
        "LanguageModel API is not supported in this browser/context.",
    };
  }

  const expectedInputs = [
    { type: "text" as const, languages: [options.language] },
    { type: "audio" as const },
  ];
  const expectedOutputs = [
    { type: "text" as const, languages: [options.language] },
  ];

  try {
    const rawAvailability = await lm.availability({
      expectedInputs,
      expectedOutputs,
    });
    if (rawAvailability === "unavailable") {
      return {
        state: "unavailable",
        session: null,
        elapsedMs: Math.max(0, now() - start),
        errorCode: "audio_modality_unavailable",
        errorMessage: `LanguageModel audio input reported "unavailable" for language "${options.language}".`,
      };
    }

    const createOpts: {
      expectedInputs: typeof expectedInputs;
      expectedOutputs: typeof expectedOutputs;
      signal?: AbortSignal;
      monitor?: (monitor: {
        addEventListener(
          type: "downloadprogress",
          listener: (event: { loaded: number; total?: number }) => void,
        ): void;
      }) => void;
    } = {
      expectedInputs,
      expectedOutputs,
      monitor(monitor) {
        monitor.addEventListener("downloadprogress", (ev) => {
          options.onProgress?.(normalizeDownloadProgress(ev.loaded, ev.total));
        });
      },
    };
    if (options.signal) {
      createOpts.signal = options.signal;
    }

    const session = await lm.create(createOpts);
    if (options.signal?.aborted) {
      safeDestroySession(session);
      const refreshed = await lm
        .availability({ expectedInputs, expectedOutputs })
        .catch(() => "downloadable" as const);
      return {
        state: mapRawAvailability(refreshed),
        session: null,
        elapsedMs: Math.max(0, now() - start),
        errorCode: "aborted",
        errorMessage: "Model preparation was cancelled by user.",
      };
    }

    return {
      state: "ready",
      session,
      elapsedMs: Math.max(0, now() - start),
    };
  } catch (error) {
    const errName = error instanceof Error ? error.name : "Error";
    const errMsg = error instanceof Error ? error.message : String(error);
    if (errName === "AbortError" || options.signal?.aborted) {
      const refreshed = await lm
        .availability({ expectedInputs, expectedOutputs })
        .catch(() => "downloadable" as const);
      return {
        state: mapRawAvailability(refreshed),
        session: null,
        elapsedMs: Math.max(0, now() - start),
        errorCode: "aborted",
        errorMessage: "Model preparation was cancelled by user.",
      };
    }
    return {
      state: "failure",
      session: null,
      elapsedMs: Math.max(0, now() - start),
      errorCode: errName,
      errorMessage: errMsg,
    };
  }
}

export interface TranscribeChunksOptions {
  session: LanguageModelSession;
  language: string;
  skipSilenceChunks?: boolean;
  requestModelEstimatedTimestamps?: boolean;
  /** Optional fault-injection index for deterministic partial-failure testing. */
  failChunkIndex?: number;
  signal?: AbortSignal;
  onChunkComplete?: (cue: TranscribedCue) => void;
  now?: () => number;
}

/**
 * Parses `[MM:SS]` or `[MM:SS.mmm]` markers emitted in free-form LLM text.
 * Always labeled `unverified-model-estimate`, never `exact-engine`.
 */
export function parseModelEstimatedTimestampMarkers(
  rawText: string,
  chunkSourceStartMs: number,
  chunkDurationMs: number,
): ParsedModelTimestampMarker[] {
  const markers: ParsedModelTimestampMarker[] = [];
  const pattern = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]\s*([^\n[]+)/g;
  for (const match of rawText.matchAll(pattern)) {
    const minutes = Number.parseInt(match[1] ?? "0", 10);
    const seconds = Number.parseInt(match[2] ?? "0", 10);
    const msStr = (match[3] ?? "0").padEnd(3, "0");
    const millis = Number.parseInt(msStr, 10);
    const text = (match[4] ?? "").trim();
    if (!text) continue;
    const rawOffsetMs = (minutes * 60 + seconds) * 1000 + millis;
    const clampedOffsetMs = Math.max(0, Math.min(chunkDurationMs, rawOffsetMs));
    markers.push({
      rawMarker: match[0].slice(0, match[0].indexOf("]") + 1),
      offsetMs: clampedOffsetMs,
      absoluteMs: chunkSourceStartMs + clampedOffsetMs,
      text,
    });
  }
  return markers;
}

/**
 * Runs batch chunked transcription against a prepared LanguageModelSession.
 * Handles silence skipping, partial failures, cancellation, and explicit
 * timestamp precision labeling (`approximate-chunk-interval` vs
 * `unverified-model-estimate`).
 */
export async function transcribeAudioChunks(
  chunks: AudioChunkWindow[],
  options: TranscribeChunksOptions,
): Promise<TranscribedCue[]> {
  const skipSilence = options.skipSilenceChunks ?? true;
  const requestModelTimestamps =
    options.requestModelEstimatedTimestamps ?? false;
  const now = options.now ?? (() => performance.now());
  const cues: TranscribedCue[] = [];

  for (const chunk of chunks) {
    if (options.signal?.aborted) {
      const cue: TranscribedCue = {
        index: cues.length,
        chunkIndex: chunk.index,
        startMs: chunk.sourceStartMs,
        endMs: chunk.sourceEndMs,
        text: "",
        timestampPrecision: "approximate-chunk-interval",
        status: "aborted",
        elapsedMs: 0,
        isSilenceChunk: chunk.isSilence,
        errorCode: "aborted",
        errorMessage: "Batch transcription aborted.",
      };
      cues.push(cue);
      options.onChunkComplete?.(cue);
      break;
    }

    if (chunk.isSilence && skipSilence) {
      const cue: TranscribedCue = {
        index: cues.length,
        chunkIndex: chunk.index,
        startMs: chunk.sourceStartMs,
        endMs: chunk.sourceEndMs,
        text: "",
        timestampPrecision: "approximate-chunk-interval",
        status: "skipped-silence",
        elapsedMs: 0,
        isSilenceChunk: true,
      };
      cues.push(cue);
      options.onChunkComplete?.(cue);
      continue;
    }

    const chunkStart = now();
    try {
      if (
        typeof options.failChunkIndex === "number" &&
        chunk.index === options.failChunkIndex
      ) {
        throw new Error(
          `Injected partial failure on chunk ${chunk.index} (spike resilience test)`,
        );
      }

      const wavBuffer = encodeWavPcm16(chunk.samples, chunk.sampleRate);
      const audioBlob = new Blob([wavBuffer], { type: "audio/wav" });
      const instruction = requestModelTimestamps
        ? `Transcribe the spoken ${options.language} speech verbatim. Prefix each sentence with [MM:SS] relative to the start of this clip. Return empty text if only silence.`
        : `Transcribe the spoken ${options.language} speech verbatim without commentary. Return empty text if only silence.`;

      const promptOpts = options.signal
        ? { signal: options.signal }
        : undefined;
      const rawResponse = await options.session.prompt(
        [
          {
            role: "user",
            content: [
              { type: "text", value: instruction },
              { type: "audio", value: audioBlob },
            ],
          },
        ],
        promptOpts,
      );

      const cleaned = rawResponse.trim();
      const markers = requestModelTimestamps
        ? parseModelEstimatedTimestampMarkers(
            cleaned,
            chunk.sourceStartMs,
            chunk.durationMs,
          )
        : [];
      const precision: TimestampPrecision =
        requestModelTimestamps && markers.length > 0
          ? "unverified-model-estimate"
          : "approximate-chunk-interval";

      const cue: TranscribedCue = {
        index: cues.length,
        chunkIndex: chunk.index,
        startMs: chunk.sourceStartMs,
        endMs: chunk.sourceEndMs,
        text: cleaned,
        timestampPrecision: precision,
        status: "ok",
        elapsedMs: Math.max(0, now() - chunkStart),
        isSilenceChunk: chunk.isSilence,
        ...(markers.length > 0 ? { modelEstimatedMarkers: markers } : {}),
      };
      cues.push(cue);
      options.onChunkComplete?.(cue);
    } catch (error) {
      const errName = error instanceof Error ? error.name : "Error";
      const errMsg = error instanceof Error ? error.message : String(error);
      const isAbort =
        errName === "AbortError" || Boolean(options.signal?.aborted);
      const cue: TranscribedCue = {
        index: cues.length,
        chunkIndex: chunk.index,
        startMs: chunk.sourceStartMs,
        endMs: chunk.sourceEndMs,
        text: "",
        timestampPrecision: "approximate-chunk-interval",
        status: isAbort ? "aborted" : "failed",
        elapsedMs: Math.max(0, now() - chunkStart),
        isSilenceChunk: chunk.isSilence,
        errorCode: isAbort ? "aborted" : errName,
        errorMessage: errMsg,
      };
      cues.push(cue);
      options.onChunkComplete?.(cue);
      if (isAbort) break;
    }
  }

  return cues;
}

export function normalizeTextForMetric(text: string): string {
  return text
    .toLowerCase()
    .replace(/\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function levenshteinDistance<T>(a: readonly T[], b: readonly T[]): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Uint32Array(n + 1);
  let curr = new Uint32Array(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    const ai = a[i - 1];
    for (let j = 1; j <= n; j += 1) {
      const cost = ai === b[j - 1] ? 0 : 1;
      const del = (prev[j] ?? 0) + 1;
      const ins = (curr[j - 1] ?? 0) + 1;
      const sub = (prev[j - 1] ?? 0) + cost;
      curr[j] = Math.min(del, ins, sub);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n] ?? 0;
}

/**
 * Evaluates transcription accuracy (WER/CER), silence hallucinations,
 * repeated-speech retention, and start/end timestamp error against a known
 * synthetic reference manifest.
 */
export function evaluateTranscriptQuality(
  referenceSegments: ReferenceSegment[],
  actualCues: TranscribedCue[],
  repeatedPhrase?: string,
): QualityEvaluation {
  const refFull = normalizeTextForMetric(
    referenceSegments.map((s) => s.text).join(" "),
  );
  const spokenCues = actualCues.filter(
    (c) => c.status === "ok" && !c.isSilenceChunk && c.text.trim().length > 0,
  );
  const actualFull = normalizeTextForMetric(
    spokenCues.map((c) => c.text).join(" "),
  );

  const refWords = refFull ? refFull.split(" ") : [];
  const actualWords = actualFull ? actualFull.split(" ") : [];
  const refChars = [...refFull.replace(/\s+/g, "")];
  const actualChars = [...actualFull.replace(/\s+/g, "")];

  const wordErrorRate =
    refWords.length > 0
      ? levenshteinDistance(refWords, actualWords) / refWords.length
      : null;
  const charErrorRate =
    refChars.length > 0
      ? levenshteinDistance(refChars, actualChars) / refChars.length
      : null;

  const silenceHallucinationCount = actualCues.filter(
    (c) => c.isSilenceChunk && c.status === "ok" && c.text.trim().length > 0,
  ).length;

  let repeatedPhraseExpectedCount = 0;
  let repeatedPhraseActualCount = 0;
  if (repeatedPhrase) {
    const needle = normalizeTextForMetric(repeatedPhrase);
    if (needle) {
      repeatedPhraseExpectedCount = countOccurrences(refFull, needle);
      repeatedPhraseActualCount = countOccurrences(actualFull, needle);
    }
  }

  const timestampError = computeChunkBoundaryTimestampError(
    referenceSegments,
    spokenCues,
  );
  const modelTimestampError = computeModelMarkerTimestampError(
    referenceSegments,
    spokenCues,
  );

  return {
    referenceWordCount: refWords.length,
    actualWordCount: actualWords.length,
    wordErrorRate,
    charErrorRate,
    silenceHallucinationCount,
    repeatedPhraseExpectedCount,
    repeatedPhraseActualCount,
    timestampError,
    ...(modelTimestampError ? { modelTimestampError } : {}),
  };
}

function countOccurrences(haystack: string, needle: string): number {
  if (!haystack || !needle) return 0;
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = haystack.indexOf(needle, pos);
    if (idx < 0) break;
    count += 1;
    pos = idx + needle.length;
  }
  return count;
}

function computeChunkBoundaryTimestampError(
  referenceSegments: ReferenceSegment[],
  spokenCues: TranscribedCue[],
): TimestampErrorMetrics {
  if (referenceSegments.length === 0 || spokenCues.length === 0) {
    return {
      comparedSegments: 0,
      meanStartErrorMs: null,
      maxStartErrorMs: null,
      meanEndErrorMs: null,
      maxEndErrorMs: null,
      precisionKind:
        spokenCues.length > 0 ? "approximate-chunk-interval" : "none",
    };
  }

  let startErrSum = 0;
  let maxStartErr = 0;
  let endErrSum = 0;
  let maxEndErr = 0;
  let compared = 0;

  for (const ref of referenceSegments) {
    // Match each reference segment with the cue that maximizes time overlap
    let bestCue: TranscribedCue | null = null;
    let bestOverlap = -1;
    for (const cue of spokenCues) {
      const overlap =
        Math.min(ref.endMs, cue.endMs) - Math.max(ref.startMs, cue.startMs);
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        bestCue = cue;
      }
    }
    if (!bestCue) continue;
    const sErr = Math.abs(bestCue.startMs - ref.startMs);
    const eErr = Math.abs(bestCue.endMs - ref.endMs);
    startErrSum += sErr;
    endErrSum += eErr;
    maxStartErr = Math.max(maxStartErr, sErr);
    maxEndErr = Math.max(maxEndErr, eErr);
    compared += 1;
  }

  return {
    comparedSegments: compared,
    meanStartErrorMs: compared > 0 ? Math.round(startErrSum / compared) : null,
    maxStartErrorMs: compared > 0 ? maxStartErr : null,
    meanEndErrorMs: compared > 0 ? Math.round(endErrSum / compared) : null,
    maxEndErrorMs: compared > 0 ? maxEndErr : null,
    precisionKind: "approximate-chunk-interval",
  };
}

function computeModelMarkerTimestampError(
  referenceSegments: ReferenceSegment[],
  spokenCues: TranscribedCue[],
): TimestampErrorMetrics | undefined {
  const markers = spokenCues.flatMap((cue) => cue.modelEstimatedMarkers ?? []);
  if (markers.length === 0 || referenceSegments.length === 0) {
    return undefined;
  }

  let startErrSum = 0;
  let maxStartErr = 0;
  let compared = 0;

  for (const ref of referenceSegments) {
    let bestErr = Number.POSITIVE_INFINITY;
    for (const marker of markers) {
      const err = Math.abs(marker.absoluteMs - ref.startMs);
      if (err < bestErr) {
        bestErr = err;
      }
    }
    if (!Number.isFinite(bestErr)) continue;
    startErrSum += bestErr;
    maxStartErr = Math.max(maxStartErr, bestErr);
    compared += 1;
  }

  return {
    comparedSegments: compared,
    meanStartErrorMs: compared > 0 ? Math.round(startErrSum / compared) : null,
    maxStartErrorMs: compared > 0 ? maxStartErr : null,
    meanEndErrorMs: null,
    maxEndErrorMs: null,
    precisionKind: "unverified-model-estimate",
  };
}

export function formatVttTimestamp(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const hours = Math.floor(safe / 3_600_000);
  const minutes = Math.floor((safe % 3_600_000) / 60_000);
  const seconds = Math.floor((safe % 60_000) / 1000);
  const millis = safe % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

/**
 * Formats cues into WebVTT with an explicit NOTE declaring timestamp precision
 * so coarse chunk intervals or unverified LLM estimates are never presented as
 * exact acoustic timestamps.
 */
export function formatCuesAsVtt(cues: TranscribedCue[]): string {
  const spoken = cues.filter(
    (c) => c.status === "ok" && c.text.trim().length > 0,
  );
  const precisions = [...new Set(spoken.map((c) => c.timestampPrecision))];
  const precisionNote = precisions.length > 0 ? precisions.join(", ") : "none";

  const lines = [
    "WEBVTT",
    "",
    `NOTE FrilSub #70 spike output — timestampPrecision: ${precisionNote}`,
    "",
  ];
  for (const cue of spoken) {
    lines.push(
      `${formatVttTimestamp(cue.startMs)} --> ${formatVttTimestamp(cue.endMs)}`,
    );
    lines.push(cue.text.trim());
    lines.push("");
  }
  return lines.join("\n");
}
