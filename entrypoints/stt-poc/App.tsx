import { useEffect, useRef, useState } from "react";
import {
  createSyntheticToneFixture,
  decodeAndSegmentAudio,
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

  const [audioLabel, setAudioLabel] = useState<string>("No audio loaded");
  const [decodeSummary, setDecodeSummary] =
    useState<DecodedAudioSummary | null>(null);
  const [chunks, setChunks] = useState<AudioChunkWindow[]>([]);
  const [decodeHeapDelta, setDecodeHeapDelta] = useState<number | null>(null);
  const [decodeError, setDecodeError] = useState<string | null>(null);
  const [decodeBusy, setDecodeBusy] = useState(false);

  const [targetChunkMs, setTargetChunkMs] = useState<number>(15_000);
  const [language, setLanguage] = useState<string>("en");
  const [skipSilence, setSkipSilence] = useState<boolean>(true);
  const [requestModelTimestamps, setRequestModelTimestamps] =
    useState<boolean>(false);
  const [injectFailureChunk, setInjectFailureChunk] = useState<string>("");

  const [sessionState, setSessionState] =
    useState<CapabilityState>("unsupported");
  const [sessionDetail, setSessionDetail] = useState<string>(
    "Idle — click Prepare Prompt API Audio Session to test explicit user-gesture setup.",
  );
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);
  const [sessionBusy, setSessionBusy] = useState(false);
  const sessionRef = useRef<LanguageModelSession | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [cues, setCues] = useState<TranscribedCue[]>([]);
  const [transcribeBusy, setTranscribeBusy] = useState(false);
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
      safeDestroySession(sessionRef.current);
      sessionRef.current = null;
    };
  }, []);

  const handleProbe = async () => {
    setProbeBusy(true);
    try {
      const result = await probeSttEnvironment();
      setProbe(result);
      const audioRow = result.promptApiMatrix.find(
        (m) => m.id === `audio_${language}`,
      );
      if (audioRow) {
        setSessionState(audioRow.state);
      }
      appendLog(
        `probe complete: LanguageModel=${result.hasLanguageModel} audio_en=${
          result.promptApiMatrix.find((m) => m.id === "audio_en")?.state ??
          "n/a"
        } WebGPU=${result.webGpu.available}`,
      );
    } finally {
      setProbeBusy(false);
    }
  };

  const runDecodeBuffer = async (label: string, buffer: ArrayBuffer) => {
    setDecodeBusy(true);
    setDecodeError(null);
    setCues([]);
    setQuality(null);
    const heapBefore = readJsHeapBytes();
    try {
      const result = await decodeAndSegmentAudio(buffer, {
        chunking: { targetChunkMs },
      });
      const heapAfter = readJsHeapBytes();
      setAudioLabel(label);
      setDecodeSummary(result.summary);
      setChunks(result.chunks);
      setDecodeHeapDelta(
        heapBefore !== null && heapAfter !== null
          ? heapAfter - heapBefore
          : null,
      );
      const spoken = result.chunks.filter((c) => !c.isSilence).length;
      const silent = result.chunks.length - spoken;
      appendLog(
        `decoded "${label}": ${result.summary.durationMs} ms -> ${result.chunks.length} chunks (${spoken} spoken, ${silent} silence) in ${(result.summary.decodeElapsedMs + result.summary.resampleElapsedMs + result.summary.chunkingElapsedMs).toFixed(1)} ms`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setDecodeError(message);
      appendLog(`decode error for "${label}": ${message}`);
    } finally {
      setDecodeBusy(false);
    }
  };

  const handleFileChange = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size === 0) {
      const message = "Audio input file is empty";
      setDecodeError(message);
      appendLog(`decode rejected for "${file.name}": ${message}`);
      return;
    }
    if (file.size > MAX_AUDIO_INPUT_BYTES) {
      const message = `Audio input exceeds ${Math.round(MAX_AUDIO_INPUT_BYTES / (1024 * 1024))} MiB spike limit`;
      setDecodeError(message);
      appendLog(`decode rejected for "${file.name}": ${message}`);
      return;
    }
    const buffer = await file.arrayBuffer();
    await runDecodeBuffer(file.name, buffer);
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
    setSessionDetail("Requesting Prompt API audio session from user click...");

    const result = await preparePromptAudioSession({
      language,
      signal: controller.signal,
      onProgress: (ratio) => setDownloadProgress(ratio),
    });

    sessionRef.current = result.session;
    setSessionState(result.state);
    setSessionDetail(
      result.state === "ready"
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
    setSessionDetail("Session destroyed.");
    appendLog("session destroyed");
  };

  const handleTranscribe = async () => {
    if (!sessionRef.current || chunks.length === 0) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setTranscribeBusy(true);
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

    const completed = await transcribeAudioChunks(chunks, transcribeOpts);
    const elapsed = Math.max(0, performance.now() - start);
    setTranscribeElapsedMs(elapsed);
    setTranscribeBusy(false);

    if (referenceJson.trim()) {
      try {
        const parsed = JSON.parse(referenceJson) as ReferenceSegment[];
        if (Array.isArray(parsed)) {
          setQuality(evaluateTranscriptQuality(parsed, completed));
        }
      } catch (error) {
        appendLog(
          `reference JSON parse error: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    appendLog(
      `batch transcription finished: ${completed.length} chunks in ${elapsed.toFixed(1)} ms (online=${navigator.onLine})`,
    );
  };

  const sanitizedSummary = {
    probe,
    audio: decodeSummary
      ? {
          label: audioLabel,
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
    transcription: {
      language,
      sessionState,
      transcribeElapsedMs,
      cueCount: cues.length,
      failedCount: cues.filter((c) => c.status === "failed").length,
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
            disabled={probeBusy}
          >
            {probeBusy ? "Probing..." : "Run capability probe"}
          </button>
        </div>
        <p className="poc-muted">
          Read-only check (`LanguageModel.availability()` only). Starts zero
          downloads on load or probe.
        </p>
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
              disabled={decodeBusy}
            />
          </label>
          <label>
            Target chunk (ms):{" "}
            <input
              type="number"
              className="poc-input"
              style={{ width: 90 }}
              min={3000}
              max={60000}
              step={1000}
              value={targetChunkMs}
              onChange={(e) =>
                setTargetChunkMs(Number.parseInt(e.target.value, 10) || 15_000)
              }
            />
          </label>
        </div>
        <div className="poc-row">
          <button
            type="button"
            className="poc-btn"
            onClick={() => handleSyntheticFixture("silence-4s")}
            disabled={decodeBusy}
          >
            Run 4s silence WAV
          </button>
          <button
            type="button"
            className="poc-btn"
            onClick={() => handleSyntheticFixture("multi-24s")}
            disabled={decodeBusy}
          >
            Run 24s multi-segment WAV
          </button>
          <button
            type="button"
            className="poc-btn"
            onClick={() => handleSyntheticFixture("stress-60s")}
            disabled={decodeBusy}
          >
            Run 60s stress WAV
          </button>
        </div>
        {decodeError && (
          <p className="poc-badge poc-badge-failure">{decodeError}</p>
        )}
        {decodeSummary && (
          <>
            <p className="poc-muted">
              <strong>{audioLabel}</strong> — duration:{" "}
              {decodeSummary.durationMs} ms ({decodeSummary.originalSampleRate}{" "}
              Hz, {decodeSummary.originalChannels} ch -&gt;{" "}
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
              className="poc-select"
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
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
            disabled={sessionBusy}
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
            disabled={!sessionRef.current}
          >
            Destroy session
          </button>
          <span className={`poc-badge poc-badge-${sessionState}`}>
            {sessionState}
          </span>
        </div>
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
              checked={skipSilence}
              onChange={(e) => setSkipSilence(e.target.checked)}
            />{" "}
            Skip pure-silence chunks
          </label>
          <label>
            <input
              type="checkbox"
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
              value={injectFailureChunk}
              onChange={(e) => setInjectFailureChunk(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="poc-btn poc-btn-primary"
            onClick={handleTranscribe}
            disabled={
              transcribeBusy || !sessionRef.current || chunks.length === 0
            }
          >
            {transcribeBusy ? "Transcribing..." : "Transcribe decoded chunks"}
          </button>
        </div>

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
              | Cues: {cues.length}
            </p>
            <pre className="poc-pre">{formatCuesAsVtt(cues)}</pre>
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
