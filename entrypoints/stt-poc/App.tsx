import { useEffect, useRef, useState } from "react";
import {
  createSyntheticToneFixture,
  decodeAndSegmentAudio,
  encodeWavPcm16,
  MAX_AUDIO_INPUT_BYTES,
} from "../../lib/stt-poc/audio";
import { probeSttEnvironment } from "../../lib/stt-poc/probe";
import {
  evaluateTranscriptQuality,
  formatCuesAsVtt,
  preparePromptAudioSession,
  safeDestroySession,
  transcribeAudioChunks,
} from "../../lib/stt-poc/transcriber";
import type {
  AudioChunkWindow,
  CapabilityState,
  DecodedAudioSummary,
  LanguageModelSession,
  QualityEvaluation,
  ReferenceSegment,
  SttEnvironmentProbe,
  TranscribedCue,
} from "../../lib/stt-poc/types";

interface PerformanceWithMemory extends Performance {
  memory?: {
    usedJSHeapSize: number;
    totalJSHeapSize: number;
    jsHeapSizeLimit: number;
  };
}

function readJsHeapBytes(): number | null {
  const perf = performance as PerformanceWithMemory;
  return typeof perf.memory?.usedJSHeapSize === "number"
    ? perf.memory.usedJSHeapSize
    : null;
}

function formatMs(ms: number): string {
  return `${ms.toFixed(1)} ms`;
}

function formatBytes(bytes: number | null): string {
  if (bytes === null) return "n/a";
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export function App() {
  const [onLine, setOnLine] = useState<boolean>(() => navigator.onLine);
  const [probe, setProbe] = useState<SttEnvironmentProbe | null>(null);
  const [probeBusy, setProbeBusy] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);

  const [audioLabel, setAudioLabel] = useState<string>("No audio loaded");
  const [decodeSummary, setDecodeSummary] =
    useState<DecodedAudioSummary | null>(null);
  const [chunks, setChunks] = useState<AudioChunkWindow[]>([]);
  const [decodeHeapDelta, setDecodeHeapDelta] = useState<number | null>(null);
  const [decodeError, setDecodeError] = useState<string | null>(null);
  const [decodeBusy, setDecodeBusy] = useState(false);
  const [decodeStage, setDecodeStage] = useState("idle");
  const [decodeRunId, setDecodeRunId] = useState(0);
  const [decodeFailedStage, setDecodeFailedStage] = useState<string | null>(
    null,
  );
  const [audioSource, setAudioSource] = useState("none");
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const previewRef = useRef<string | null>(null);

  const [targetChunkMs, setTargetChunkMs] = useState<number>(15_000);
  const [silenceThreshold, setSilenceThreshold] = useState(0.008);
  const [language, setLanguage] = useState<string>("en");
  const [skipSilence, setSkipSilence] = useState<boolean>(true);
  const [requestModelTimestamps, setRequestModelTimestamps] =
    useState<boolean>(false);
  const [injectFailureChunk, setInjectFailureChunk] = useState<string>("");

  const [sessionState, setSessionState] = useState<
    CapabilityState | "not-prepared"
  >("not-prepared");
  const [sessionDetail, setSessionDetail] = useState<string>(
    "Idle — click Prepare Prompt API Audio Session to test explicit user-gesture setup.",
  );
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);
  const [sessionBusy, setSessionBusy] = useState(false);
  const sessionRef = useRef<LanguageModelSession | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [cues, setCues] = useState<TranscribedCue[]>([]);
  const [transcribeBusy, setTranscribeBusy] = useState(false);
  const [transcribeError, setTranscribeError] = useState<string | null>(null);
  const [transcribeElapsedMs, setTranscribeElapsedMs] = useState<number | null>(
    null,
  );
  const [referenceJson, setReferenceJson] = useState<string>("");
  const [quality, setQuality] = useState<QualityEvaluation | null>(null);
  const [eventLog, setEventLog] = useState<string[]>([]);

  const appendLog = (entry: string) => {
    const stamp = new Date().toISOString().slice(11, 23);
    setEventLog((prev) => [`[${stamp}] ${entry}`, ...prev].slice(0, 60));
  };

  useEffect(() => {
    const onOnline = () => setOnLine(true);
    const onOffline = () => setOnLine(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      abortRef.current?.abort();
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
      previewRef.current = null;
      safeDestroySession(sessionRef.current);
      sessionRef.current = null;
    };
  }, []);

  const handleProbe = async () => {
    setProbeBusy(true);
    setProbeError(null);
    try {
      const result = await probeSttEnvironment();
      setProbe(result);
      appendLog(
        `probe complete: LanguageModel=${result.hasLanguageModel} audio_en=${
          result.promptApiMatrix.find((m) => m.id === "audio_en")?.state ??
          "n/a"
        } WebGPU=${result.webGpu.available}`,
      );
    } catch (error) {
      setProbe(null);
      setProbeError(error instanceof Error ? error.name : "Error");
      appendLog("capability probe failed");
    } finally {
      setProbeBusy(false);
    }
  };

  const clearAudio = () => {
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    previewRef.current = null;
    setPreviewUrl(null);
    setDecodeSummary(null);
    setChunks([]);
    setDecodeHeapDelta(null);
    setCues([]);
    setQuality(null);
    setTranscribeError(null);
    setTranscribeElapsedMs(null);
    setReferenceJson("");
  };

  const loadAudio = async (
    label: string,
    source: "local-file" | "speech-fixture" | "tone-fixture",
    read: () => Promise<ArrayBuffer>,
  ) => {
    clearAudio();
    setAudioLabel(label);
    setAudioSource(source);
    setDecodeBusy(true);
    setDecodeRunId((previous) => previous + 1);
    setDecodeFailedStage(null);
    setDecodeError(null);
    let stage = "read";
    setDecodeStage(stage);
    const heapBefore = readJsHeapBytes();
    try {
      const buffer = await read();
      const result = await decodeAndSegmentAudio(buffer, {
        chunking: { targetChunkMs, silenceThresholdRms: silenceThreshold },
        onStage: (nextStage) => {
          stage = nextStage;
          setDecodeStage(stage);
        },
      });
      stage = "preview";
      const wav = encodeWavPcm16(
        result.monoSamples,
        result.summary.targetSampleRate,
      );
      const url = URL.createObjectURL(new Blob([wav], { type: "audio/wav" }));
      previewRef.current = url;
      setPreviewUrl(url);
      const heapAfter = readJsHeapBytes();
      setDecodeSummary(result.summary);
      setChunks(result.chunks);
      setDecodeHeapDelta(
        heapBefore !== null && heapAfter !== null
          ? heapAfter - heapBefore
          : null,
      );
      setDecodeStage("ready");
      const active = result.chunks.filter((c) => !c.isSilence).length;
      appendLog(
        `decoded ${source}: ${result.summary.durationMs} ms -> ${active} active / ${result.chunks.length - active} silence chunks`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      setDecodeError(`${stage}: ${message}`);
      setDecodeStage("failure");
      setDecodeFailedStage(stage);
      // Do not include filenames, URLs, or arbitrary error messages in reports.
      appendLog(
        `audio ${stage} failed (${error instanceof Error ? error.name : "Error"})`,
      );
    } finally {
      setDecodeBusy(false);
    }
  };

  const runDecodeBuffer = (label: string, buffer: ArrayBuffer) =>
    loadAudio(label, "tone-fixture", async () => buffer);

  const handleFileChange = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    // Permit selecting the same file again after an error or threshold change.
    event.target.value = "";
    if (!file) return;
    await loadAudio(file.name, "local-file", async () => {
      if (!file.size) throw new Error("Audio input file is empty");
      if (file.size > MAX_AUDIO_INPUT_BYTES) {
        throw new Error(
          `Audio input exceeds ${Math.round(MAX_AUDIO_INPUT_BYTES / (1024 * 1024))} MiB spike limit`,
        );
      }
      return file.arrayBuffer();
    });
  };

  const handleSpeechFixture = async (fixture: {
    label: string;
    url: URL;
    language: string;
  }) => {
    if (fixture.language !== language) changeLanguage(fixture.language);
    await loadAudio(fixture.label, "speech-fixture", async () => {
      const response = await fetch(fixture.url);
      if (!response.ok)
        throw new Error("Bundled speech fixture could not be read");
      return response.arrayBuffer();
    });
  };

  const handleSyntheticFixture = async (
    kind: "silence-4s" | "multi-24s" | "stress-60s",
  ) => {
    if (kind === "silence-4s") {
      const synth = createSyntheticToneFixture({
        durationSec: 4,
        segments: [],
      });
      await runDecodeBuffer("synthetic-silence-4s.wav", synth.wavBuffer);
      return;
    }
    if (kind === "multi-24s") {
      const synth = createSyntheticToneFixture({
        durationSec: 24,
        segments: [
          { startSec: 2, endSec: 5.5, frequencyHz: 330 },
          { startSec: 8.5, endSec: 12, frequencyHz: 440 },
          { startSec: 13.2, endSec: 22, frequencyHz: 520 },
        ],
      });
      await runDecodeBuffer("synthetic-multi-24s.wav", synth.wavBuffer);
      return;
    }
    const segments: Array<{
      startSec: number;
      endSec: number;
      frequencyHz: number;
    }> = [];
    for (let s = 1; s < 58; s += 6) {
      segments.push({
        startSec: s,
        endSec: Math.min(59, s + 4.5),
        frequencyHz: 360 + (s % 120),
      });
    }
    const synth = createSyntheticToneFixture({ durationSec: 60, segments });
    await runDecodeBuffer("synthetic-stress-60s.wav", synth.wavBuffer);
  };

  const handlePrepareSession = async () => {
    abortRef.current?.abort();
    safeDestroySession(sessionRef.current);
    sessionRef.current = null;

    const controller = new AbortController();
    abortRef.current = controller;
    setSessionBusy(true);
    setDownloadProgress(null);
    setSessionState("downloading");
    setTranscribeError(null);
    setSessionDetail("Requesting Prompt API audio session from user click...");

    const result = await preparePromptAudioSession({
      language,
      signal: controller.signal,
      onProgress: (ratio) => setDownloadProgress(ratio),
    });

    sessionRef.current = result.session;
    setSessionState(
      result.session
        ? "ready"
        : result.state === "ready"
          ? "not-prepared"
          : result.state,
    );
    setSessionDetail(
      result.session
        ? `Session ready for language="${language}" in ${formatMs(result.elapsedMs)} (online=${navigator.onLine}).`
        : `${result.errorCode ?? result.state}: ${result.errorMessage ?? "Unavailable"}`,
    );
    setSessionBusy(false);
    appendLog(
      `preparePromptAudioSession(${language}) -> ${result.state} (${result.errorCode ?? "ok"}) in ${result.elapsedMs.toFixed(1)} ms`,
    );
  };

  const handleCancel = () => {
    abortRef.current?.abort();
    appendLog("cancel requested");
  };

  const handleDestroySession = () => {
    safeDestroySession(sessionRef.current);
    sessionRef.current = null;
    setSessionState("not-prepared");
    setDownloadProgress(null);
    setSessionDetail(
      "Session destroyed. Prepare a session before transcription.",
    );
    appendLog("session destroyed");
  };

  const changeLanguage = (nextLanguage: string) => {
    if (nextLanguage === language) return;
    safeDestroySession(sessionRef.current);
    sessionRef.current = null;
    setLanguage(nextLanguage);
    setSessionState("not-prepared");
    setDownloadProgress(null);
    setSessionDetail("Language changed. Prepare a new audio session.");
    setCues([]);
    setTranscribeElapsedMs(null);
    setTranscribeError(null);
    setQuality(null);
  };

  const handleTranscribe = async () => {
    if (!sessionRef.current || chunks.length === 0) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setTranscribeBusy(true);
    setTranscribeError(null);
    setTranscribeElapsedMs(null);
    setCues([]);
    setQuality(null);
    const start = performance.now();

    const parsedFail =
      injectFailureChunk.trim() === ""
        ? undefined
        : Number.parseInt(injectFailureChunk.trim(), 10);

    const transcribeOpts = {
      session: sessionRef.current,
      language,
      skipSilenceChunks: skipSilence,
      requestModelEstimatedTimestamps: requestModelTimestamps,
      signal: controller.signal,
      onChunkComplete: (cue: TranscribedCue) => {
        setCues((prev) => [...prev, cue]);
      },
      ...(typeof parsedFail === "number" && Number.isFinite(parsedFail)
        ? { failChunkIndex: parsedFail }
        : {}),
    };

    try {
      const completed = await transcribeAudioChunks(chunks, transcribeOpts);
      const elapsed = Math.max(0, performance.now() - start);
      setTranscribeElapsedMs(elapsed);
      const successful = completed.filter(
        (cue) => cue.status === "ok" && cue.text.trim(),
      ).length;
      if (controller.signal.aborted) {
        setTranscribeError(
          "Transcription cancelled; output may be incomplete.",
        );
      } else if (!successful) {
        setTranscribeError(
          "No subtitle text generated. Inspect the per-chunk results below.",
        );
      }
      if (referenceJson.trim()) {
        try {
          const parsed = JSON.parse(referenceJson) as ReferenceSegment[];
          if (Array.isArray(parsed)) {
            setQuality(evaluateTranscriptQuality(parsed, completed));
          }
        } catch {
          appendLog("Reference JSON could not be evaluated");
        }
      }
      appendLog(
        `batch transcription finished: ${successful} text cues / ${completed.length} processed chunks in ${elapsed.toFixed(1)} ms`,
      );
    } catch (error) {
      setTranscribeError(
        error instanceof Error ? error.message : "Transcription failed",
      );
      appendLog("batch transcription failed");
    } finally {
      setTranscribeBusy(false);
    }
  };

  const operationBusy = decodeBusy || sessionBusy || transcribeBusy;
  const selectedAudioCapability = probe?.promptApiMatrix.find(
    (entry) => entry.id === `audio_${language}`,
  );
  const textCueCount = cues.filter(
    (cue) => cue.status === "ok" && cue.text.trim(),
  ).length;
  const transcribeBlockedReason = decodeBusy
    ? "Audio decoding is in progress."
    : !decodeSummary
      ? "Load and decode an audio file first."
      : sessionBusy
        ? "Model preparation is in progress."
        : !sessionRef.current
          ? sessionState === "unavailable" ||
            sessionState === "unsupported" ||
            selectedAudioCapability?.state === "unavailable" ||
            selectedAudioCapability?.state === "unsupported"
            ? "Chrome's native audio model is unavailable for this language; audio decoding works independently, but subtitles cannot be generated."
            : "Click Prepare Prompt API Audio Session first. A capability probe alone does not prepare a session."
          : skipSilence && chunks.every((chunk) => chunk.isSilence)
            ? "No active audio above the silence threshold. Try a speech fixture or lower the threshold and reload."
            : null;

  const sanitizedSummary = {
    probe,
    audio: decodeSummary
      ? {
          source: audioSource,
          ...decodeSummary,
          decodeAndChunkTotalMs:
            decodeSummary.decodeElapsedMs +
            decodeSummary.resampleElapsedMs +
            decodeSummary.chunkingElapsedMs,
          decodeRealTimeFactor:
            decodeSummary.durationMs > 0
              ? (decodeSummary.decodeElapsedMs +
                  decodeSummary.resampleElapsedMs +
                  decodeSummary.chunkingElapsedMs) /
                decodeSummary.durationMs
              : 0,
          chunkCount: chunks.length,
          spokenChunkCount: chunks.filter((c) => !c.isSilence).length,
          silenceChunkCount: chunks.filter((c) => c.isSilence).length,
          heapDeltaBytes: decodeHeapDelta,
        }
      : null,
    decodeStage,
    decodeRunId,
    decodeFailedStage,
    transcription: {
      language,
      audioCapability: selectedAudioCapability?.state ?? "not-checked",
      textCueCount,
      sessionState,
      transcribeElapsedMs,
      cueCount: cues.length,
      failedCount: cues.filter((c) => c.status === "failed").length,
      abortedCount: cues.filter((c) => c.status === "aborted").length,
      emptyResultCount: cues.filter((c) => c.status === "ok" && !c.text.trim())
        .length,
      skippedSilenceCount: cues.filter((c) => c.status === "skipped-silence")
        .length,
      timestampPrecisions: [...new Set(cues.map((c) => c.timestampPrecision))],
      quality,
    },
  };

  return (
    <main className="poc-shell">
      <header className="poc-header">
        <div>
          <h1>FrilSub #70 Local Batch STT Feasibility Harness</h1>
          <p className="poc-subtitle">
            Non-shipping dev PoC — prerecorded WAV/MP3 &amp; decoded AudioBuffer
            batch benchmark. No live capture, microphone, or remote inference.
          </p>
        </div>
        <div className="poc-row">
          <span className="poc-badge">online: {onLine ? "true" : "false"}</span>
          <span className="poc-badge">
            secure: {self.isSecureContext ? "true" : "false"}
          </span>
        </div>
      </header>

      <section className="poc-card" aria-labelledby="sec-probe">
        <div className="poc-row" style={{ justifyContent: "space-between" }}>
          <h2 id="sec-probe">
            1. Passive Runtime &amp; Prompt API Audio Probe
          </h2>
          <button
            type="button"
            className="poc-btn poc-btn-primary"
            onClick={handleProbe}
            disabled={probeBusy || operationBusy}
          >
            {probeBusy ? "Probing..." : "Run capability probe"}
          </button>
        </div>
        <p className="poc-muted">
          Read-only check (`LanguageModel.availability()` only). Starts zero
          downloads on load or probe.
        </p>
        {probeError && (
          <p role="alert">Capability probe failed: {probeError}</p>
        )}
        {probe && (
          <>
            <div className="poc-row">
              <span className="poc-badge">context: {probe.context}</span>
              <span className="poc-badge">
                RAM hint: {probe.deviceMemoryGb ?? "n/a"} GB
              </span>
              <span className="poc-badge">
                cores: {probe.hardwareConcurrency ?? "n/a"}
              </span>
              <span className="poc-badge">
                WebGPU:{" "}
                {probe.webGpu.available
                  ? `${probe.webGpu.vendor ?? "yes"}/${probe.webGpu.architecture ?? ""}`
                  : "no"}
              </span>
              <span className="poc-badge">
                OfflineAudioContext:{" "}
                {probe.hasOfflineAudioContext ? "yes" : "no"}
              </span>
              <span className="poc-badge">
                AudioDecoder MP3/AAC/Opus:{" "}
                {probe.webCodecsAudio.available
                  ? `${probe.webCodecsAudio.mp3}/${probe.webCodecsAudio.aac}/${probe.webCodecsAudio.opus}`
                  : "no"}
              </span>
            </div>
            <table className="poc-table">
              <thead>
                <tr>
                  <th>Modality / Language Probe</th>
                  <th>Raw Chrome Value</th>
                  <th>Normalized State</th>
                </tr>
              </thead>
              <tbody>
                {probe.promptApiMatrix.map((row) => (
                  <tr key={row.id}>
                    <td>{row.label}</td>
                    <td>{row.rawAvailability ?? "n/a"}</td>
                    <td>
                      <span className={`poc-badge poc-badge-${row.state}`}>
                        {row.state}
                      </span>
                      {row.errorMessage ? ` (${row.errorMessage})` : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="poc-muted">
              <strong>Web Speech API batch check:</strong>{" "}
              {probe.speechRecognition.present
                ? `local availability=${JSON.stringify(probe.speechRecognition.localAvailabilityByLang)}; OfflineAudioContext.createMediaStreamDestination=${probe.speechRecognition.offlineAudioContextHasMediaStreamDest}. ${probe.speechRecognition.batchIneligibilityReason}`
                : "SpeechRecognition not exposed."}
            </p>
          </>
        )}
      </section>

      <section className="poc-card" aria-labelledby="sec-decode">
        <h2 id="sec-decode">
          2. Offline Batch Audio Decode &amp; Segmentation (No Playback)
        </h2>
        <div className="poc-row">
          <label>
            Authorized WAV/MP3 file:{" "}
            <input
              type="file"
              accept="audio/wav,audio/mpeg,audio/mp3,audio/*"
              onChange={handleFileChange}
              disabled={operationBusy}
            />
          </label>
          <label>
            Target chunk (ms):{" "}
            <input
              type="number"
              className="poc-input"
              style={{ width: 90 }}
              min={3000}
              max={20000}
              step={1000}
              value={targetChunkMs}
              disabled={operationBusy}
              onChange={(e) =>
                setTargetChunkMs(
                  Math.min(
                    20_000,
                    Math.max(
                      3_000,
                      Number.parseInt(e.target.value, 10) || 15_000,
                    ),
                  ),
                )
              }
            />
          </label>
        </div>
        <p className="poc-muted">
          Choose a bundled speech sample to test transcription. Tone/silence
          fixtures only test signal processing. Files must be complete audio
          files (up to 50 MiB / 30 min).
        </p>
        <div className="poc-row">
          <button
            type="button"
            className="poc-btn poc-btn-primary"
            disabled={operationBusy}
            onClick={() =>
              handleSpeechFixture({
                label: "English speech WAV",
                language: "en",
                url: new URL(
                  "../../tests/fixtures/stt/en-short.wav",
                  import.meta.url,
                ),
              })
            }
          >
            English speech (WAV)
          </button>
          <button
            type="button"
            className="poc-btn"
            disabled={operationBusy}
            onClick={() =>
              handleSpeechFixture({
                label: "English speech MP3",
                language: "en",
                url: new URL(
                  "../../tests/fixtures/stt/en-short.mp3",
                  import.meta.url,
                ),
              })
            }
          >
            English speech (MP3)
          </button>
          <button
            type="button"
            className="poc-btn"
            disabled={operationBusy}
            onClick={() =>
              handleSpeechFixture({
                label: "Korean speech MP3",
                language: "ko",
                url: new URL(
                  "../../tests/fixtures/stt/ko-short.mp3",
                  import.meta.url,
                ),
              })
            }
          >
            Korean speech (MP3)
          </button>
          <button
            type="button"
            className="poc-btn"
            disabled={operationBusy}
            onClick={() =>
              handleSpeechFixture({
                label: "Japanese speech MP3",
                language: "ja",
                url: new URL(
                  "../../tests/fixtures/stt/ja-short.mp3",
                  import.meta.url,
                ),
              })
            }
          >
            Japanese speech (MP3)
          </button>
        </div>
        <div className="poc-row">
          <label>
            Silence threshold (RMS):{" "}
            <select
              className="poc-select"
              disabled={operationBusy}
              value={silenceThreshold}
              onChange={(e) => setSilenceThreshold(Number(e.target.value))}
            >
              <option value={0.002}>0.002 (quiet audio)</option>
              <option value={0.008}>0.008 (default)</option>
              <option value={0.02}>0.020 (noisy audio)</option>
            </select>
          </label>
          <span className="poc-muted">
            Reload audio to apply. Energy detection is not speech recognition.
          </span>
        </div>
        <div className="poc-row">
          <button
            type="button"
            className="poc-btn"
            onClick={() => handleSyntheticFixture("silence-4s")}
            disabled={operationBusy}
          >
            Run 4s silence WAV
          </button>
          <button
            type="button"
            className="poc-btn"
            onClick={() => handleSyntheticFixture("multi-24s")}
            disabled={operationBusy}
          >
            Run 24s multi-segment WAV
          </button>
          <button
            type="button"
            className="poc-btn"
            onClick={() => handleSyntheticFixture("stress-60s")}
            disabled={operationBusy}
          >
            Run 60s stress WAV
          </button>
        </div>
        <p role="status" className="poc-muted">
          Audio: {audioLabel} — {decodeStage}
        </p>
        <button
          type="button"
          className="poc-btn"
          disabled={operationBusy || decodeStage === "idle"}
          onClick={() => {
            clearAudio();
            setAudioLabel("No audio loaded");
            setAudioSource("none");
            setDecodeStage("idle");
            setDecodeError(null);
            setDecodeFailedStage(null);
          }}
        >
          Clear audio
        </button>
        {decodeError && (
          <p role="alert" className="poc-badge poc-badge-failure">
            {decodeError}
          </p>
        )}
        {decodeSummary && (
          <>
            <p className="poc-muted">
              <strong>{audioLabel}</strong> — duration:{" "}
              {decodeSummary.durationMs} ms (decoded:{" "}
              {decodeSummary.decodedSampleRate} Hz,{" "}
              {decodeSummary.originalChannels} ch -&gt;{" "}
              {decodeSummary.targetSampleRate} Hz mono) | decode:{" "}
              {formatMs(decodeSummary.decodeElapsedMs)} | resample:{" "}
              {formatMs(decodeSummary.resampleElapsedMs)} | chunk:{" "}
              {formatMs(decodeSummary.chunkingElapsedMs)} | RTF:{" "}
              {(
                (decodeSummary.decodeElapsedMs +
                  decodeSummary.resampleElapsedMs +
                  decodeSummary.chunkingElapsedMs) /
                Math.max(1, decodeSummary.durationMs)
              ).toFixed(4)}
              x | silence ratio: {(decodeSummary.silenceRatio * 100).toFixed(1)}
              % | heap delta: {formatBytes(decodeHeapDelta)}
            </p>
            {previewUrl && (
              <div className="poc-row">
                {/* biome-ignore lint/a11y/useMediaCaption: diagnostic preview of audio before experimental captions exist */}
                <audio
                  controls
                  preload="none"
                  src={previewUrl}
                  aria-label="Decoded mono audio preview"
                />
                <a
                  className="poc-btn"
                  href={previewUrl}
                  download="frilsub-decoded.wav"
                >
                  Download decoded WAV
                </a>
              </div>
            )}
            <table className="poc-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Source Interval (ms)</th>
                  <th>Duration</th>
                  <th>RMS</th>
                  <th>Classification</th>
                </tr>
              </thead>
              <tbody>
                {chunks.map((c) => (
                  <tr key={c.index}>
                    <td>{c.index}</td>
                    <td>
                      {c.sourceStartMs} – {c.sourceEndMs}
                    </td>
                    <td>{c.durationMs} ms</td>
                    <td>{c.rms.toFixed(4)}</td>
                    <td>{c.isSilence ? "silence" : "active"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>

      <section className="poc-card" aria-labelledby="sec-stt">
        <h2 id="sec-stt">
          3. Explicit Prompt API Audio Setup &amp; Batch Transcription
        </h2>
        <div className="poc-row">
          <label>
            Language:{" "}
            <select
              id="stt-language"
              className="poc-select"
              value={language}
              disabled={operationBusy}
              onChange={(e) => changeLanguage(e.target.value)}
            >
              <option value="en">en (English)</option>
              <option value="ko">ko (Korean)</option>
              <option value="ja">ja (Japanese)</option>
            </select>
          </label>
          <button
            type="button"
            className="poc-btn poc-btn-primary"
            onClick={handlePrepareSession}
            disabled={operationBusy || probeBusy}
          >
            Prepare Prompt API Audio Session
          </button>
          <button
            type="button"
            className="poc-btn"
            onClick={handleCancel}
            disabled={!sessionBusy && !transcribeBusy}
          >
            Cancel
          </button>
          <button
            type="button"
            className="poc-btn"
            onClick={handleDestroySession}
            disabled={operationBusy || !sessionRef.current}
          >
            Destroy session
          </button>
          <span className={`poc-badge poc-badge-${sessionState}`}>
            {sessionState}
          </span>
        </div>
        <p role="status" className="poc-muted">
          Audio model capability ({language}):{" "}
          {selectedAudioCapability?.state ?? "not checked"}. Session:{" "}
          {sessionState}.
        </p>
        <p className="poc-muted">
          {sessionDetail}
          {downloadProgress !== null
            ? ` (download progress: ${Math.round(downloadProgress * 100)}%)`
            : ""}
        </p>

        <div className="poc-row">
          <label>
            <input
              type="checkbox"
              disabled={operationBusy}
              checked={skipSilence}
              onChange={(e) => setSkipSilence(e.target.checked)}
            />{" "}
            Skip pure-silence chunks
          </label>
          <label>
            <input
              type="checkbox"
              disabled={operationBusy}
              checked={requestModelTimestamps}
              onChange={(e) => setRequestModelTimestamps(e.target.checked)}
            />{" "}
            Request model-estimated [MM:SS] markers (unverified)
          </label>
          <label>
            Fault-inject chunk #:{" "}
            <input
              type="text"
              className="poc-input"
              style={{ width: 64 }}
              placeholder="none"
              disabled={operationBusy}
              value={injectFailureChunk}
              onChange={(e) => setInjectFailureChunk(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="poc-btn poc-btn-primary"
            onClick={handleTranscribe}
            disabled={operationBusy || transcribeBlockedReason !== null}
          >
            {transcribeBusy ? "Transcribing..." : "Transcribe decoded chunks"}
          </button>
        </div>

        {transcribeBlockedReason && (
          <p className="poc-muted">{transcribeBlockedReason}</p>
        )}
        {transcribeError && (
          <p role="alert" className="poc-badge poc-badge-failure">
            {transcribeError}
          </p>
        )}
        <label className="poc-muted">
          Optional reference segments JSON (from{" "}
          <code>tests/fixtures/stt/manifest.json</code>) for WER/CER &amp;
          timestamp error:
          <textarea
            className="poc-input"
            style={{ width: "100%", minHeight: 54, marginTop: 4 }}
            value={referenceJson}
            onChange={(e) => setReferenceJson(e.target.value)}
            placeholder='[{"id":"seg-1","startMs":400,"endMs":3500,"text":"...","language":"en"}]'
          />
        </label>

        {cues.length > 0 && (
          <>
            <p className="poc-muted">
              Elapsed:{" "}
              {transcribeElapsedMs !== null
                ? formatMs(transcribeElapsedMs)
                : "running"}{" "}
              | Text cues: {textCueCount} / processed: {cues.length} / total:{" "}
              {chunks.length}
            </p>
            <table className="poc-table">
              <thead>
                <tr>
                  <th>Chunk</th>
                  <th>Result</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {cues.map((cue) => (
                  <tr key={cue.index}>
                    <td>{cue.chunkIndex}</td>
                    <td>
                      {cue.status === "ok" && !cue.text.trim()
                        ? "empty"
                        : cue.status}
                    </td>
                    <td>
                      {cue.errorCode ?? ""} {cue.errorMessage ?? ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {textCueCount > 0 && (
              <>
                <p className="poc-muted">
                  Experimental text; timestamps are approximate, not verified
                  acoustic alignment. Failed or skipped chunks are omitted.
                </p>
                <pre className="poc-pre">{formatCuesAsVtt(cues)}</pre>
                {!transcribeBusy && (
                  <button
                    type="button"
                    className="poc-btn"
                    onClick={() => {
                      const url = URL.createObjectURL(
                        new Blob([formatCuesAsVtt(cues)], {
                          type: "text/vtt;charset=utf-8",
                        }),
                      );
                      const anchor = document.createElement("a");
                      anchor.href = url;
                      anchor.download = "frilsub-experimental.vtt";
                      anchor.click();
                      setTimeout(() => URL.revokeObjectURL(url), 1000);
                    }}
                  >
                    Download experimental VTT
                  </button>
                )}
              </>
            )}
          </>
        )}
      </section>

      <section className="poc-card" aria-labelledby="sec-evidence">
        <h2 id="sec-evidence">4. Sanitized Benchmark Report &amp; Event Log</h2>
        <p className="poc-muted">
          Contains timing, capability, and metric telemetry only (no raw audio
          or private subtitle text).
        </p>
        <pre className="poc-pre" data-testid="sanitized-report">
          {JSON.stringify(sanitizedSummary, null, 2)}
        </pre>
        {eventLog.length > 0 && (
          <pre className="poc-pre">{eventLog.join("\n")}</pre>
        )}
      </section>
    </main>
  );
}
