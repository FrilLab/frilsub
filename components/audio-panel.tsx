import { AudioLines, Upload, X } from "lucide-react";
import { useRef } from "react";
import type {
  AudioExtractionStage,
  AudioResourceSummary,
  ExtractedAudioSource,
} from "../types/audio";
import type {
  BatchTranscriptionProgress,
  LocalSttCapability,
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
  transcribing,
  sttCapability,
  sttProgress,
  sttError,
  onExtractResource,
  onImportFile,
  onCancel,
  onClearExtracted,
  onChangeSttLanguage,
  onGenerateSubtitles,
  onCancelTranscription,
}: {
  active: boolean;
  resources: readonly AudioResourceSummary[];
  extracted: ExtractedAudioSource | null;
  extractingId: string | null;
  stage: AudioExtractionStage | null;
  sttLanguage: string;
  transcribing: boolean;
  sttCapability: LocalSttCapability | null;
  sttProgress: BatchTranscriptionProgress | null;
  sttError: string | null;
  onExtractResource: (resource: AudioResourceSummary) => void;
  onImportFile: (file: File) => void;
  onCancel: () => void;
  onClearExtracted: () => void;
  onChangeSttLanguage: (language: string) => void;
  onGenerateSubtitles: () => void;
  onCancelTranscription: () => void;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const busy = extractingId !== null;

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
                disabled={transcribing}
                onChange={(event) => onChangeSttLanguage(event.target.value)}
              >
                <option value="en">{message("languageEnglish")}</option>
                <option value="ko">{message("languageKorean")}</option>
                <option value="ja">{message("languageJapanese")}</option>
              </select>
            </label>
            <Button
              size="sm"
              disabled={busy}
              onClick={() =>
                transcribing ? onCancelTranscription() : onGenerateSubtitles()
              }
            >
              {message(transcribing ? "cancelAi" : "generateSubtitles")}
            </Button>
          </div>
          {transcribing && sttProgress && (
            <div className="audio-status" role="status">
              <Spinner />
              <span>
                {message(
                  "sttProgressChunks",
                  `${sttProgress.completedChunks}/${sttProgress.totalChunks}`,
                )}
              </span>
            </div>
          )}
          {!transcribing && sttCapability && (
            <p className="m-0 text-xs text-muted" role="status">
              {sttCapability.reasonCode === "engine_decision_pending"
                ? message("sttEnginePending")
                : message(`aiState_${sttCapability.state}`)}
            </p>
          )}
          {!transcribing && sttError && (
            <p className="m-0 text-xs text-muted" role="alert">
              {sttError}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
