import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { Textarea } from "../../components/ui/textarea";
import {
  checkLanguageDetectorCapability,
  checkLanguagePairsCapability,
  checkPromptAudioCapabilityNote,
  checkTranslatorCapability,
  classifyAIError,
  inspectAIEnvironment,
} from "../../lib/ai/capability";
import {
  detectTextLanguage,
  prepareLanguageDetector,
  prepareTranslator,
  safeDestroy,
  translateText,
} from "../../lib/ai/lifecycle";
import {
  type AIEnvironmentSummary,
  type CapabilityStatus,
  type ChromeLanguageDetectorInstance,
  type ChromeTranslatorInstance,
  CORE_TRANSLATION_PAIRS,
  type DetectedLanguageCandidate,
  type LanguagePairCapability,
} from "../../lib/ai/types";

const SYNTHETIC_SAMPLES = {
  en: "Good evening. Welcome to the recorded lecture on local subtitles.",
  ko: "안녕하세요. 로컬 자막 처리를 확인하는 테스트 문장입니다.",
  ja: "こんにちは。ローカル字幕の処理を確認するためのテスト文です。",
} as const;

const LANGUAGE_OPTIONS = [
  { code: "en", label: "en (English)" },
  { code: "ko", label: "ko (Korean)" },
  { code: "ja", label: "ja (Japanese)" },
  { code: "zz", label: "zz (Unsupported test tag)" },
] as const;

interface LogEntry {
  at: string;
  event: string;
  detail: string;
}

function formatProgress(progress: number | undefined): string {
  if (progress === undefined) return "";
  return `${Math.round(progress * 100)}%`;
}

function StatusSummary({ status }: { status: CapabilityStatus | null }) {
  if (!status) {
    return <span className="poc-meta">Not checked yet</span>;
  }
  return (
    <span className="poc-row">
      <span className="poc-badge">{status.state}</span>
      {status.rawAvailability && (
        <span className="poc-meta">raw: {status.rawAvailability}</span>
      )}
      {status.state === "downloading" && status.progress !== undefined && (
        <>
          <progress
            className="poc-progress"
            max={1}
            value={status.progress}
            aria-label="Model download progress"
          />
          <span className="poc-meta">{formatProgress(status.progress)}</span>
        </>
      )}
      {status.errorCode && (
        <span className="poc-meta">
          {status.errorCode}
          {status.errorMessage ? ` — ${status.errorMessage}` : ""}
        </span>
      )}
    </span>
  );
}

export default function App() {
  const [env, setEnv] = useState<AIEnvironmentSummary>(() =>
    inspectAIEnvironment(),
  );
  const [pairMatrix, setPairMatrix] = useState<LanguagePairCapability[]>([]);
  const [promptAudioNote, setPromptAudioNote] =
    useState<CapabilityStatus | null>(null);
  const [probingAll, setProbingAll] = useState(false);

  // LanguageDetector PoC state
  const [detectorStatus, setDetectorStatus] = useState<CapabilityStatus | null>(
    null,
  );
  const [detectorBusy, setDetectorBusy] = useState(false);
  const [detectorReady, setDetectorReady] = useState(false);
  const [detectInput, setDetectInput] = useState<string>(SYNTHETIC_SAMPLES.ko);
  const [detectResults, setDetectResults] = useState<
    DetectedLanguageCandidate[]
  >([]);
  const [detectMeta, setDetectMeta] = useState<string>("");
  const detectorRef = useRef<ChromeLanguageDetectorInstance | null>(null);
  const detectorAbortRef = useRef<AbortController | null>(null);

  // Translator PoC state
  const [sourceLanguage, setSourceLanguage] = useState<string>("en");
  const [targetLanguage, setTargetLanguage] = useState<string>("ko");
  const [translatorStatus, setTranslatorStatus] =
    useState<CapabilityStatus | null>(null);
  const [translatorBusy, setTranslatorBusy] = useState(false);
  const [translatorReadyPair, setTranslatorReadyPair] = useState<string | null>(
    null,
  );
  const [translateInput, setTranslateInput] = useState<string>(
    SYNTHETIC_SAMPLES.en,
  );
  const [translateOutput, setTranslateOutput] = useState<string>("");
  const [translateMeta, setTranslateMeta] = useState<string>("");
  const translatorRef = useRef<ChromeTranslatorInstance | null>(null);
  const translatorAbortRef = useRef<AbortController | null>(null);

  // Sanitized diagnostic log (metadata only, never subtitle/sample text)
  const [logs, setLogs] = useState<LogEntry[]>([]);

  const appendLog = useCallback((event: string, detail: string) => {
    const at = new Date().toISOString().slice(11, 19);
    setLogs((prev) => [{ at, event, detail }, ...prev].slice(0, 60));
  }, []);

  useEffect(() => {
    const refreshEnv = () => setEnv(inspectAIEnvironment());
    window.addEventListener("online", refreshEnv);
    window.addEventListener("offline", refreshEnv);
    return () => {
      window.removeEventListener("online", refreshEnv);
      window.removeEventListener("offline", refreshEnv);
      detectorAbortRef.current?.abort();
      translatorAbortRef.current?.abort();
      safeDestroy(detectorRef.current);
      safeDestroy(translatorRef.current);
    };
  }, []);

  const currentPairKey = `${sourceLanguage}->${targetLanguage}`;
  const hasMatchingTranslator =
    translatorRef.current !== null && translatorReadyPair === currentPairKey;

  const checkAllCapabilities = async () => {
    setProbingAll(true);
    setEnv(inspectAIEnvironment());
    try {
      const [det, pairs, audioNote] = await Promise.all([
        checkLanguageDetectorCapability(),
        checkLanguagePairsCapability(CORE_TRANSLATION_PAIRS),
        checkPromptAudioCapabilityNote(),
      ]);
      setDetectorStatus(det);
      setPairMatrix(pairs);
      setPromptAudioNote(audioNote);
      const selectedPair = pairs.find(
        (entry) =>
          entry.pair.sourceLanguage === sourceLanguage &&
          entry.pair.targetLanguage === targetLanguage,
      );
      if (selectedPair) {
        setTranslatorStatus(selectedPair.status);
      }
      appendLog(
        "probe_all",
        `detector=${det.state}; pairs=${pairs
          .map(
            (p) =>
              `${p.pair.sourceLanguage}->${p.pair.targetLanguage}:${p.status.state}`,
          )
          .join(
            ", ",
          )}; promptAudioNote=${audioNote.state}; online=${String(navigator.onLine)}`,
      );
    } finally {
      setProbingAll(false);
    }
  };

  const checkSelectedPair = async () => {
    setEnv(inspectAIEnvironment());
    const status = await checkTranslatorCapability({
      sourceLanguage,
      targetLanguage,
    });
    setTranslatorStatus(status);
    appendLog(
      "probe_pair",
      `${currentPairKey}: state=${status.state} raw=${status.rawAvailability ?? "none"} error=${status.errorCode ?? "none"}`,
    );
  };

  const handlePrepareDetector = async () => {
    detectorAbortRef.current?.abort();
    safeDestroy(detectorRef.current);
    detectorRef.current = null;
    setDetectorReady(false);

    const controller = new AbortController();
    detectorAbortRef.current = controller;
    setDetectorBusy(true);
    setEnv(inspectAIEnvironment());
    appendLog("detector_prepare_start", `online=${String(navigator.onLine)}`);

    try {
      const result = await prepareLanguageDetector(undefined, {
        signal: controller.signal,
        onStateChange: (status) => {
          setDetectorStatus(status);
        },
      });
      if (result.ok) {
        detectorRef.current = result.instance;
        setDetectorReady(true);
        appendLog("detector_ready", `state=${result.status.state}`);
      } else {
        appendLog(
          result.cancelled ? "detector_cancelled" : "detector_failed",
          `state=${result.status.state} error=${result.status.errorCode ?? "none"}`,
        );
      }
    } finally {
      if (detectorAbortRef.current === controller) {
        detectorAbortRef.current = null;
      }
      setDetectorBusy(false);
    }
  };

  const handleCancelDetector = () => {
    detectorAbortRef.current?.abort();
  };

  const handleDestroyDetector = () => {
    detectorAbortRef.current?.abort();
    safeDestroy(detectorRef.current);
    detectorRef.current = null;
    setDetectorReady(false);
    appendLog("detector_destroyed", "instance released");
  };

  const handleRunDetect = async () => {
    const detector = detectorRef.current;
    if (!detector) return;
    setDetectorBusy(true);
    const controller = new AbortController();
    detectorAbortRef.current = controller;
    const started = performance.now();
    try {
      const candidates = await detectTextLanguage(detector, detectInput, {
        signal: controller.signal,
      });
      const elapsedMs = Math.round(performance.now() - started);
      setDetectResults(candidates);
      setDetectMeta(
        `Detected ${candidates.length} candidate(s) in ${elapsedMs} ms (online=${String(navigator.onLine)})`,
      );
      const top = candidates[0];
      appendLog(
        "detect_ok",
        `chars=${detectInput.trim().length} top=${top ? `${top.language}(${top.confidence.toFixed(2)})` : "none"} ms=${elapsedMs} online=${String(navigator.onLine)}`,
      );
    } catch (error) {
      const classified = classifyAIError(error, "operate");
      setDetectMeta(`${classified.errorCode}: ${classified.errorMessage}`);
      appendLog("detect_error", `code=${classified.errorCode}`);
    } finally {
      if (detectorAbortRef.current === controller) {
        detectorAbortRef.current = null;
      }
      setDetectorBusy(false);
    }
  };

  const handlePrepareTranslator = async () => {
    translatorAbortRef.current?.abort();
    safeDestroy(translatorRef.current);
    translatorRef.current = null;
    setTranslatorReadyPair(null);

    const controller = new AbortController();
    translatorAbortRef.current = controller;
    setTranslatorBusy(true);
    setEnv(inspectAIEnvironment());
    appendLog(
      "translator_prepare_start",
      `${currentPairKey} online=${String(navigator.onLine)}`,
    );

    try {
      const result = await prepareTranslator(
        { sourceLanguage, targetLanguage },
        {
          signal: controller.signal,
          onStateChange: (status) => {
            setTranslatorStatus(status);
          },
        },
      );
      if (result.ok) {
        translatorRef.current = result.instance;
        setTranslatorReadyPair(currentPairKey);
        appendLog(
          "translator_ready",
          `${currentPairKey} state=${result.status.state}`,
        );
      } else {
        appendLog(
          result.cancelled ? "translator_cancelled" : "translator_failed",
          `${currentPairKey} state=${result.status.state} error=${result.status.errorCode ?? "none"}`,
        );
      }
    } finally {
      if (translatorAbortRef.current === controller) {
        translatorAbortRef.current = null;
      }
      setTranslatorBusy(false);
    }
  };

  const handleCancelTranslator = () => {
    translatorAbortRef.current?.abort();
  };

  const handleDestroyTranslator = () => {
    translatorAbortRef.current?.abort();
    safeDestroy(translatorRef.current);
    translatorRef.current = null;
    setTranslatorReadyPair(null);
    appendLog("translator_destroyed", "instance released");
  };

  const handleRunTranslate = async () => {
    const translator = translatorRef.current;
    if (!translator || translatorReadyPair !== currentPairKey) return;
    setTranslatorBusy(true);
    const controller = new AbortController();
    translatorAbortRef.current = controller;
    const started = performance.now();
    try {
      const output = await translateText(translator, translateInput, {
        signal: controller.signal,
      });
      const elapsedMs = Math.round(performance.now() - started);
      setTranslateOutput(output);
      setTranslateMeta(
        `Translated ${translateInput.trim().length} -> ${output.length} chars in ${elapsedMs} ms (online=${String(navigator.onLine)})`,
      );
      appendLog(
        "translate_ok",
        `${currentPairKey} inChars=${translateInput.trim().length} outChars=${output.length} ms=${elapsedMs} online=${String(navigator.onLine)}`,
      );
    } catch (error) {
      const classified = classifyAIError(error, "operate");
      setTranslateMeta(`${classified.errorCode}: ${classified.errorMessage}`);
      appendLog(
        "translate_error",
        `${currentPairKey} code=${classified.errorCode}`,
      );
    } finally {
      if (translatorAbortRef.current === controller) {
        translatorAbortRef.current = null;
      }
      setTranslatorBusy(false);
    }
  };

  const handleCopySanitizedReport = async () => {
    const report = {
      capturedAt: new Date().toISOString(),
      userAgent: navigator.userAgent,
      locale: navigator.language,
      environment: inspectAIEnvironment(),
      detectorStatus,
      pairMatrix,
      promptAudioNote,
      logs,
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      appendLog("copy_report", "Sanitized diagnostic JSON copied");
    } catch {
      appendLog("copy_report_error", "Clipboard write failed");
    }
  };

  const handlePairChange = (nextSource: string, nextTarget: string) => {
    setSourceLanguage(nextSource);
    setTargetLanguage(nextTarget);
    setTranslatorStatus(null);
    setTranslateOutput("");
    setTranslateMeta("");
    if (translatorReadyPair !== `${nextSource}->${nextTarget}`) {
      translatorAbortRef.current?.abort();
      safeDestroy(translatorRef.current);
      translatorRef.current = null;
      setTranslatorReadyPair(null);
    }
  };

  return (
    <main className="poc-shell">
      <header>
        <h1 className="text-base font-semibold m-0">
          FrilSub Built-in AI Capability PoC (#54 — Dev Only)
        </h1>
        <p className="poc-meta m-0 mt-1">
          Development-only extension document harness. Excluded from standard
          production builds and ZIP packages. No models are downloaded on load;
          every probe and download requires explicit action.
        </p>
      </header>

      <section className="poc-section" aria-labelledby="env-heading">
        <div className="poc-row justify-between">
          <h2 id="env-heading" className="text-sm font-semibold m-0">
            1. Runtime Environment & Availability Matrix
          </h2>
          <Button
            size="sm"
            disabled={probingAll}
            onClick={() => void checkAllCapabilities()}
          >
            {probingAll ? "Checking…" : "Check all capabilities"}
          </Button>
        </div>

        <div className="poc-row">
          <span className="poc-badge">context: {env.context}</span>
          <span className="poc-badge">
            secure: {String(env.isSecureContext)}
          </span>
          <span className="poc-badge">online: {String(env.online)}</span>
          <span className="poc-badge">
            Translator: {String(env.hasTranslator)}
          </span>
          <span className="poc-badge">
            LanguageDetector: {String(env.hasLanguageDetector)}
          </span>
          <span className="poc-badge">
            LanguageModel: {String(env.hasLanguageModel)}
          </span>
        </div>

        {pairMatrix.length > 0 && (
          <table className="poc-table">
            <thead>
              <tr>
                <th>Pair</th>
                <th>State</th>
                <th>Raw availability</th>
                <th>Error</th>
              </tr>
            </thead>
            <tbody>
              {pairMatrix.map(({ pair, status }) => (
                <tr key={`${pair.sourceLanguage}-${pair.targetLanguage}`}>
                  <td>
                    {pair.sourceLanguage} → {pair.targetLanguage}
                  </td>
                  <td>
                    <span className="poc-badge">{status.state}</span>
                  </td>
                  <td>{status.rawAvailability ?? "—"}</td>
                  <td>{status.errorCode ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <div className="poc-row">
          <span className="text-xs font-medium">
            Prompt API audio input note (read-only for #70, no download):
          </span>
          <StatusSummary status={promptAudioNote} />
        </div>
      </section>

      <section className="poc-section" aria-labelledby="detector-heading">
        <h2 id="detector-heading" className="text-sm font-semibold m-0">
          2. LanguageDetector Lifecycle & Test
        </h2>
        <StatusSummary status={detectorStatus} />

        <div className="poc-row">
          <Button
            size="sm"
            variant="ghost"
            disabled={detectorBusy}
            onClick={async () => {
              const status = await checkLanguageDetectorCapability();
              setDetectorStatus(status);
              appendLog("probe_detector", `state=${status.state}`);
            }}
          >
            Check availability
          </Button>
          <Button
            size="sm"
            disabled={detectorBusy}
            onClick={() => void handlePrepareDetector()}
          >
            {detectorStatus?.state === "failure"
              ? "Retry prepare"
              : "Prepare / Download"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!detectorBusy}
            onClick={handleCancelDetector}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!detectorReady || detectorBusy}
            onClick={handleDestroyDetector}
          >
            Destroy
          </Button>
        </div>

        <div className="poc-row">
          <span className="poc-meta">Synthetic samples:</span>
          {(["en", "ko", "ja"] as const).map((code) => (
            <Button
              key={code}
              size="sm"
              variant="ghost"
              onClick={() => setDetectInput(SYNTHETIC_SAMPLES[code])}
            >
              {code.toUpperCase()}
            </Button>
          ))}
        </div>

        <Textarea
          aria-label="Language detection sample input"
          rows={2}
          value={detectInput}
          onChange={(event) => setDetectInput(event.target.value)}
        />

        <div className="poc-row">
          <Button
            size="sm"
            disabled={!detectorReady || detectorBusy || !detectInput.trim()}
            onClick={() => void handleRunDetect()}
          >
            Detect language
          </Button>
          {detectMeta && <span className="poc-meta">{detectMeta}</span>}
        </div>

        {detectResults.length > 0 && (
          <pre className="poc-output">
            {detectResults
              .slice(0, 5)
              .map(
                (item) =>
                  `${item.language}: ${(item.confidence * 100).toFixed(1)}%`,
              )
              .join("\n")}
          </pre>
        )}
      </section>

      <section className="poc-section" aria-labelledby="translator-heading">
        <h2 id="translator-heading" className="text-sm font-semibold m-0">
          3. Translator Lifecycle & Offline Verification
        </h2>

        <div className="poc-row">
          <label className="poc-row">
            <span className="text-xs">Source</span>
            <select
              className="poc-select"
              value={sourceLanguage}
              onChange={(event) =>
                handlePairChange(event.target.value, targetLanguage)
              }
            >
              {LANGUAGE_OPTIONS.map((opt) => (
                <option key={opt.code} value={opt.code}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <label className="poc-row">
            <span className="text-xs">Target</span>
            <select
              className="poc-select"
              value={targetLanguage}
              onChange={(event) =>
                handlePairChange(sourceLanguage, event.target.value)
              }
            >
              {LANGUAGE_OPTIONS.map((opt) => (
                <option key={opt.code} value={opt.code}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <Button
            size="sm"
            variant="ghost"
            disabled={translatorBusy}
            onClick={() => void checkSelectedPair()}
          >
            Check pair
          </Button>
        </div>

        <StatusSummary status={translatorStatus} />

        <div className="poc-row">
          <Button
            size="sm"
            disabled={translatorBusy}
            onClick={() => void handlePrepareTranslator()}
          >
            {translatorStatus?.state === "failure"
              ? "Retry prepare"
              : "Prepare / Download"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!translatorBusy}
            onClick={handleCancelTranslator}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!hasMatchingTranslator || translatorBusy}
            onClick={handleDestroyTranslator}
          >
            Destroy
          </Button>
        </div>

        <div className="poc-row">
          <span className="poc-meta">Synthetic samples:</span>
          {(["en", "ko", "ja"] as const).map((code) => (
            <Button
              key={code}
              size="sm"
              variant="ghost"
              onClick={() => setTranslateInput(SYNTHETIC_SAMPLES[code])}
            >
              {code.toUpperCase()}
            </Button>
          ))}
        </div>

        <Textarea
          aria-label="Translation sample input"
          rows={2}
          value={translateInput}
          onChange={(event) => setTranslateInput(event.target.value)}
        />

        <div className="poc-row">
          <Button
            size="sm"
            disabled={
              !hasMatchingTranslator || translatorBusy || !translateInput.trim()
            }
            onClick={() => void handleRunTranslate()}
          >
            Translate
          </Button>
          {translateMeta && <span className="poc-meta">{translateMeta}</span>}
        </div>

        {translateOutput && <pre className="poc-output">{translateOutput}</pre>}
      </section>

      <section className="poc-section" aria-labelledby="logs-heading">
        <div className="poc-row justify-between">
          <h2 id="logs-heading" className="text-sm font-semibold m-0">
            4. Sanitized Event Log (No Text Content Logged)
          </h2>
          <div className="poc-row">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void handleCopySanitizedReport()}
            >
              Copy JSON summary
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setLogs([])}>
              Clear
            </Button>
          </div>
        </div>
        <pre className="poc-output">
          {logs.length === 0
            ? "No events recorded yet."
            : logs
                .map((entry) => `[${entry.at}] ${entry.event}: ${entry.detail}`)
                .join("\n")}
        </pre>
      </section>
    </main>
  );
}
