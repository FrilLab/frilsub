import {
  AudioLines,
  Download,
  ExternalLink,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useRef } from "react";
import {
  formatWhisperLanguageLabel,
  WHISPER_AUTO_LANGUAGE,
  WHISPER_CATALOG_LANGUAGES,
} from "../lib/stt/languages";
import type { ProgressiveJobSnapshot } from "../lib/stt/progressive-pipeline";
import type {
  AudioExtractionStage,
  AudioResourceSummary,
  ExtractedAudioSource,
} from "../types/audio";
import type {
  BatchTranscriptionProgress,
  LocalSttCapability,
  LocalSttLanguageDetectionResult,
} from "../types/stt";
import { Button } from "./ui/button";
import { Spinner } from "./ui/spinner";

const message = (key: string, substitution?: string) =>
  chrome.i18n.getMessage(key, substitution);

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(totalSec / 60);
  const seconds = totalSec % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function formatBytes(bytes: number | null): string | null {
  if (bytes === null || bytes <= 0) return null;
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function AudioPanel({
  active,
  resources,
  extracted,
  extractingId,
  stage,
  sttLanguage,
  sttDetectedLanguage,
  sttLanguageStale,
  targetLanguage,
  progressiveSnapshot,
  cachedStatus,
  transcribing,
  downloadingModel,
  sttCapability,
  sttProgress,
  sttError,
  isWorkspaceTab,
  onExtractResource,
  onImportFile,
  onCancel,
  onClearExtracted,
  onChangeSttLanguage,
  onDownloadModel,
  onDeleteModel,
  onGenerateSubtitles,
  onGenerateAndTranslate,
  onForceRegenerate,
  onCancelTranscription,
  onOpenWorkspaceTab,
}: {
  active: boolean;
  resources: readonly AudioResourceSummary[];
  extracted: ExtractedAudioSource | null;
  extractingId: string | null;
  stage: AudioExtractionStage | null;
  sttLanguage: string;
  sttDetectedLanguage: LocalSttLanguageDetectionResult | null;
  sttLanguageStale: boolean;
  targetLanguage: string;
  progressiveSnapshot: ProgressiveJobSnapshot | null;
  cachedStatus: {
    readonly kind: "complete" | "partial";
    readonly coveredThroughMs: number;
  } | null;
  transcribing: boolean;
  downloadingModel: boolean;
  sttCapability: LocalSttCapability | null;
  sttProgress: BatchTranscriptionProgress | null;
  sttError: string | null;
  isWorkspaceTab: boolean;
  onExtractResource: (resource: AudioResourceSummary) => void;
  onImportFile: (file: File) => void;
  onCancel: () => void;
  onClearExtracted: () => void;
  onChangeSttLanguage: (language: string) => void;
  onDownloadModel: () => void;
  onDeleteModel: () => void;
  onGenerateSubtitles: () => void;
  onGenerateAndTranslate: () => void;
  onForceRegenerate: () => void;
  onCancelTranscription: () => void;
  onOpenWorkspaceTab: () => void;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const busy = extractingId !== null;
  const uiLocale =
    typeof chrome !== "undefined" &&
    typeof chrome.i18n?.getUILanguage === "function"
      ? chrome.i18n.getUILanguage()
      : "en";
  const catalogCodes =
    sttLanguage !== WHISPER_AUTO_LANGUAGE &&
    !(WHISPER_CATALOG_LANGUAGES as readonly string[]).includes(sttLanguage)
      ? [sttLanguage, ...WHISPER_CATALOG_LANGUAGES]
      : WHISPER_CATALOG_LANGUAGES;

  return (
    <section className="audio-panel" aria-label={message("audioSectionLabel")}>
      <div className="audio-panel-header">
        <span className="inline-flex items-center gap-1 text-xs text-muted">
          <AudioLines size={13} aria-hidden="true" />
          {active && resources.length > 0
            ? message(
                "audioCount",
                new Intl.NumberFormat().format(resources.length),
              )
            : message("audioSectionLabel")}
        </span>
        <div className="flex items-center gap-1">
          <input
            ref={fileInputRef}
            type="file"
            className="sr-only"
            accept="audio/*,video/mp4,video/webm,.wav,.mp3,.m4a,.aac,.ogg,.opus,.flac,.webm,.mp4"
            aria-label={message("importLocalAudio")}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) onImportFile(file);
            }}
          />
          {busy ? (
            <Button variant="ghost" size="sm" onClick={onCancel}>
              {message("cancelAi")}
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 gap-1 px-2 text-xs"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={12} aria-hidden="true" />
              {message("importLocalAudio")}
            </Button>
          )}
          {!isWorkspaceTab && (
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6"
              aria-label={message("openWorkspaceTab")}
              title={message("openWorkspaceTab")}
              onClick={onOpenWorkspaceTab}
            >
              <ExternalLink size={12} aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>

      {busy && stage && (
        <div className="audio-status" role="status">
          <Spinner />
          <span>{message(`audioStage_${stage}`)}</span>
        </div>
      )}

      {active && resources.length > 0 && (
        <ul className="audio-list">
          {resources.map((resource) => {
            const unsupported =
              resource.kind === "unsupported-stream" ||
              resource.unsupportedReason !== undefined;
            const sizeText = formatBytes(resource.contentLength);
            const selected = extracted?.id === resource.id;
            return (
              <li
                key={resource.id}
                className={`audio-row ${selected ? "selected" : ""}`}
              >
                <div className="audio-row-meta">
                  <span className="audio-name" title={resource.name}>
                    {resource.name}
                  </span>
                  <span className="audio-kind-badge">
                    {message(`audioKind_${resource.kind.replace(/-/g, "_")}`)} ·{" "}
                    {resource.format.toUpperCase()}
                    {sizeText ? ` · ${sizeText}` : ""}
                  </span>
                  {resource.unsupportedReason && (
                    <span className="audio-unsupported-note">
                      {message(
                        `audioUnsupported_${resource.unsupportedReason}`,
                      )}
                    </span>
                  )}
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-xs"
                  disabled={busy || unsupported}
                  onClick={() => onExtractResource(resource)}
                >
                  {message("extractAudio")}
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      {extracted && (
        <div className="audio-summary" role="status">
          <div className="audio-summary-top">
            <span className="audio-name" title={extracted.name}>
              {extracted.name}
            </span>
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6"
              aria-label={message("clearAudio")}
              title={message("clearAudio")}
              onClick={onClearExtracted}
            >
              <X size={12} aria-hidden="true" />
            </Button>
          </div>
          <div className="audio-summary-details">
            <span>
              {message(
                extracted.sourceType === "local-file"
                  ? "audioSourceLocal"
                  : "audioSourceDetected",
              )}
            </span>
            <span>{formatDuration(extracted.durationMs)}</span>
            <span>{`${Math.round(extracted.sampleRate / 1000)} kHz`}</span>
            <span>
              {message(
                "audioIntervalsSummary",
                `${extracted.speechIntervalCount} / ${extracted.silenceIntervalCount}`,
              )}
            </span>
            {extracted.timelineOffsetMs > 0 && (
              <span>
                {message(
                  "audioTimelineOffset",
                  formatDuration(extracted.timelineOffsetMs),
                )}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
            <label className="flex items-center gap-1">
              {message("sttLanguage")}
              <select
                className="rounded-md border border-border bg-background px-2 py-1"
                value={sttLanguage}
                disabled={downloadingModel}
                onChange={(event) => onChangeSttLanguage(event.target.value)}
              >
                <option value={WHISPER_AUTO_LANGUAGE}>
                  {message("sttLanguageAuto")}
                </option>
                {catalogCodes.map((code) => (
                  <option key={code} value={code}>
                    {formatWhisperLanguageLabel(code, uiLocale)} ({code})
                  </option>
                ))}
              </select>
            </label>
            {(sttCapability?.state === "downloadable" ||
              sttCapability?.state === "failure") &&
              !transcribing &&
              !downloadingModel && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 gap-1 px-2 text-xs"
                  disabled={busy}
                  onClick={onDownloadModel}
                >
                  <Download size={12} aria-hidden="true" />
                  {message(
                    sttCapability.state === "failure"
                      ? "sttRetryDownload"
                      : "sttDownloadModel",
                    sttCapability.modelSizeBytes
                      ? `${Math.round(sttCapability.modelSizeBytes / (1024 * 1024))} MB`
                      : "76 MB",
                  )}
                </Button>
              )}
            {!transcribing && !downloadingModel && (
              <Button
                size="sm"
                disabled={busy || sttCapability?.state !== "ready"}
                onClick={onGenerateAndTranslate}
                title={`${message("generateAndTranslateSubtitles")} (${targetLanguage})`}
              >
                {message(
                  sttLanguageStale
                    ? "regenerateAndTranslateSubtitles"
                    : "generateAndTranslateSubtitles",
                )}
              </Button>
            )}
            <Button
              variant={transcribing || downloadingModel ? "default" : "ghost"}
              size="sm"
              disabled={
                busy ||
                (!transcribing &&
                  !downloadingModel &&
                  sttCapability?.state !== "ready")
              }
              onClick={() =>
                transcribing || downloadingModel
                  ? onCancelTranscription()
                  : onGenerateSubtitles()
              }
            >
              {message(
                transcribing || downloadingModel
                  ? "cancelAi"
                  : cachedStatus?.kind === "partial"
                    ? "resumeRemaining"
                    : sttLanguageStale
                      ? "regenerateSubtitles"
                      : "generateSubtitles",
              )}
            </Button>
            {cachedStatus && !transcribing && !downloadingModel && (
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs"
                disabled={busy || sttCapability?.state !== "ready"}
                onClick={onForceRegenerate}
              >
                {message("regenerateSubtitles")}
              </Button>
            )}
            {sttCapability?.state === "ready" &&
              !transcribing &&
              !downloadingModel && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6"
                  aria-label={message("sttDeleteModel")}
                  title={message("sttDeleteModel")}
                  onClick={onDeleteModel}
                >
                  <Trash2 size={12} aria-hidden="true" />
                </Button>
              )}
          </div>
          {sttDetectedLanguage?.language && (
            <p className="m-0 text-xs text-muted" role="status">
              {message(
                "sttDetectedLanguage",
                `${formatWhisperLanguageLabel(sttDetectedLanguage.language, uiLocale)} (${sttDetectedLanguage.language})${
                  sttDetectedLanguage.probability !== null
                    ? ` · ${Math.round(sttDetectedLanguage.probability * 100)}%`
                    : ""
                }`,
              )}
            </p>
          )}
          {sttDetectedLanguage?.mixedOrUncertain && (
            <p className="m-0 text-xs text-muted" role="status">
              {message("sttLanguageUncertain")}
            </p>
          )}
          {cachedStatus && !transcribing && !downloadingModel && (
            <p className="m-0 text-xs text-muted" role="status">
              {cachedStatus.kind === "complete"
                ? message("cacheReusedNotice")
                : message(
                    "cachePartialNotice",
                    `${formatDuration(cachedStatus.coveredThroughMs)} / ${formatDuration(extracted.durationMs)}`,
                  )}
            </p>
          )}
          {sttLanguageStale && !transcribing && !downloadingModel && (
            <p className="m-0 text-xs text-muted" role="status">
              {message("sttLanguageStaleNotice")}
            </p>
          )}
          {downloadingModel && (
            <div className="audio-status" role="status">
              <Spinner />
              <span>
                {`${message("aiState_downloading")} ${Math.round((sttCapability?.progress ?? 0) * 100)}%`}
              </span>
            </div>
          )}
          {transcribing && (
            <div className="audio-status flex-wrap" role="status">
              <Spinner />
              <span>
                {progressiveSnapshot
                  ? `${message(
                      "progressiveGeneratedCoverage",
                      `${formatDuration(progressiveSnapshot.generatedThroughMs)} / ${formatDuration(progressiveSnapshot.totalDurationMs)}`,
                    )} (${progressiveSnapshot.completedChunks}/${progressiveSnapshot.totalChunks})`
                  : sttProgress
                    ? message(
                        "sttProgressChunks",
                        `${sttProgress.completedChunks}/${sttProgress.totalChunks}`,
                      )
                    : message("loading")}
              </span>
              {progressiveSnapshot &&
                progressiveSnapshot.mode === "generate-and-translate" &&
                progressiveSnapshot.routeKind && (
                  <span>
                    ·{" "}
                    {`${message(
                      "progressiveTranslatedCoverage",
                      `${formatDuration(progressiveSnapshot.translatedThroughMs)} / ${formatDuration(progressiveSnapshot.totalDurationMs)}`,
                    )} (${progressiveSnapshot.completedTranslatedCues}/${progressiveSnapshot.completedOriginalCues})`}
                  </span>
                )}
            </div>
          )}
          {!transcribing &&
            !downloadingModel &&
            progressiveSnapshot?.isPartial && (
              <p className="m-0 text-xs text-muted" role="status">
                {message(
                  "progressivePartialNotice",
                  `${formatDuration(progressiveSnapshot.generatedThroughMs)} / ${formatDuration(progressiveSnapshot.totalDurationMs)}`,
                )}
              </p>
            )}
          {!transcribing && !downloadingModel && sttCapability && (
            <p className="m-0 text-xs text-muted" role="status">
              {sttCapability.reasonCode === "engine_decision_pending"
                ? message("sttEnginePending")
                : sttCapability.reasonCode === "model_integrity_failed"
                  ? message("sttIntegrityFailed")
                  : `${message(`aiState_${sttCapability.state}`)}${sttCapability.backend ? ` (${sttCapability.backend.toUpperCase()})` : ""}`}
            </p>
          )}
          {!transcribing && !downloadingModel && sttError && (
            <p className="m-0 text-xs text-muted" role="alert">
              {sttError}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
