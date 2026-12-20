import {
  Clock,
  Copy,
  Download,
  Globe,
  Languages,
  RotateCcw,
  X,
} from "lucide-react";
import { useCallback, useRef, useState } from "react";
import type { SubtitleViewMode } from "../lib/video/panel-state";
import {
  filterMeaningfulVideoPlayers,
  type VideoPlayer,
} from "../lib/video/players";
import type { SubtitleExportFormat } from "../types/subtitle";
import { LanguageFields } from "./language-fields";
import { Button } from "./ui/button";
import { useDismiss } from "./use-dismiss";

const message = (key: string, substitution?: string) =>
  chrome.i18n.getMessage(key, substitution);

export function SubtitleToolbar({
  view,
  onChangeView,
  hasTranslation,
  sourceLanguage,
  detectedSourceLanguage,
  targetLanguage,
  onChangeSourceLanguage,
  onChangeTargetLanguage,
  translating,
  canTranslate,
  onTranslate,
  onCancelTranslate,
  canCopy,
  onCopy,
  canExport,
  canExportTimed,
  onExport,
  exportNote,
  canFinishExport = false,
  hasTimedCues,
  editorMode,
  onToggleEditorMode,
  isEdited,
  onRevertEdits,
  players,
  selectedPlayerId,
  onSelectPlayer,
}: {
  view: SubtitleViewMode;
  onChangeView: (view: SubtitleViewMode) => void;
  hasTranslation: boolean;
  sourceLanguage: string;
  detectedSourceLanguage: string;
  targetLanguage: string;
  onChangeSourceLanguage: (lang: string) => void;
  onChangeTargetLanguage: (lang: string) => void;
  translating: boolean;
  canTranslate: boolean;
  onTranslate: () => void;
  onCancelTranslate: () => void;
  canCopy: boolean;
  onCopy: () => void;
  canExport: boolean;
  canExportTimed: boolean;
  onExport: (format: SubtitleExportFormat, finishFirst: boolean) => void;
  /** Set while the export would leave something out. */
  exportNote?: string;
  /** The missing parts can be made first. */
  canFinishExport?: boolean;
  hasTimedCues: boolean;
  editorMode: "text" | "cues";
  onToggleEditorMode: () => void;
  isEdited: boolean;
  onRevertEdits: () => void;
  players: readonly VideoPlayer[];
  selectedPlayerId: string | null;
  onSelectPlayer: (playerId: string) => void;
}) {
  const [openMenu, setOpenMenu] = useState<"language" | "export" | null>(null);
  const [finishFirst, setFinishFirst] = useState(false);
  const toolbarRef = useRef<HTMLDivElement | null>(null);

  const closeMenu = useCallback(() => setOpenMenu(null), []);
  useDismiss(toolbarRef, openMenu !== null, closeMenu);

  const meaningfulPlayers = filterMeaningfulVideoPlayers(players);
  return (
    <div className="subtitle-toolbar-wrap" ref={toolbarRef}>
      <div className="subtitle-toolbar">
        <div
          className="subtitle-tabs"
          role="tablist"
          aria-label={message("subtitleView")}
        >
          <button
            type="button"
            role="tab"
            className="subtitle-tab"
            aria-selected={view === "original"}
            onClick={() => onChangeView("original")}
          >
            {message("viewOriginal")}
          </button>
          <button
            type="button"
            role="tab"
            className="subtitle-tab"
            aria-selected={view === "translated"}
            onClick={() => onChangeView("translated")}
          >
            {message("viewTranslated")}
            {!hasTranslation && translating ? "…" : ""}
          </button>
        </div>

        <div className="subtitle-toolbar-actions">
          {view === "original" && hasTimedCues && (
            <Button
              variant="ghost"
              size="icon"
              className={`toolbar-icon-btn ${editorMode === "cues" ? "active" : ""}`}
              aria-label={message("editTimestamps")}
              aria-pressed={editorMode === "cues"}
              title={message("editTimestamps")}
              onClick={onToggleEditorMode}
            >
              <Clock size={14} aria-hidden="true" />
            </Button>
          )}

          {view === "original" && isEdited && (
            <Button
              variant="ghost"
              size="icon"
              className="toolbar-icon-btn"
              aria-label={message("revertEdits")}
              title={message("revertEdits")}
              onClick={onRevertEdits}
            >
              <RotateCcw size={14} aria-hidden="true" />
            </Button>
          )}

          <Button
            variant="ghost"
            size="icon"
            className={`toolbar-icon-btn ${openMenu === "language" ? "active" : ""}`}
            aria-label={message("languageSettings")}
            aria-expanded={openMenu === "language"}
            aria-haspopup="dialog"
            title={message("languageSettings")}
            onClick={() =>
              setOpenMenu((prev) => (prev === "language" ? null : "language"))
            }
          >
            <Globe size={14} aria-hidden="true" />
          </Button>

          <Button
            variant="ghost"
            size="icon"
            className={`toolbar-icon-btn ${translating ? "active" : ""}`}
            aria-label={message(
              translating ? "cancelAi" : "translateSubtitles",
            )}
            title={message(translating ? "cancelAi" : "translateSubtitles")}
            disabled={!translating && !canTranslate}
            onClick={() => (translating ? onCancelTranslate() : onTranslate())}
          >
            {translating ? (
              <X size={14} aria-hidden="true" />
            ) : (
              <Languages size={14} aria-hidden="true" />
            )}
          </Button>

          <Button
            variant="ghost"
            size="icon"
            className="toolbar-icon-btn"
            aria-label={message("copy")}
            title={message("copy")}
            disabled={!canCopy}
            onClick={onCopy}
          >
            <Copy size={14} aria-hidden="true" />
          </Button>

          <Button
            variant="ghost"
            size="icon"
            className={`toolbar-icon-btn ${openMenu === "export" ? "active" : ""}`}
            aria-label={message("exportSubtitles")}
            aria-expanded={openMenu === "export"}
            aria-haspopup="dialog"
            title={message("exportSubtitles")}
            disabled={!canExport}
            onClick={() =>
              setOpenMenu((prev) => (prev === "export" ? null : "export"))
            }
          >
            <Download size={14} aria-hidden="true" />
          </Button>
        </div>
      </div>

      {openMenu === "language" && (
        <div
          className="toolbar-popover"
          role="dialog"
          aria-label={message("languageSettings")}
        >
          <LanguageFields
            sourceLanguage={sourceLanguage}
            detectedSourceLanguage={detectedSourceLanguage}
            targetLanguage={targetLanguage}
            onChangeSourceLanguage={onChangeSourceLanguage}
            onChangeTargetLanguage={onChangeTargetLanguage}
          />
          {meaningfulPlayers.length > 1 && (
            <label className="popover-field">
              <span>{message("videoPlayer")}</span>
              <select
                value={selectedPlayerId ?? ""}
                onChange={(event) => onSelectPlayer(event.target.value)}
              >
                {meaningfulPlayers.map((player, index) => (
                  <option key={player.id} value={player.id}>
                    {`${index + 1}. ${player.width}×${player.height}${player.duration !== null ? ` (${Math.round(player.duration)}s)` : ""}`}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}

      {openMenu === "export" && (
        <div
          className="toolbar-popover export-popover"
          role="dialog"
          aria-label={message("exportSubtitles")}
        >
          {exportNote && <p className="export-note">{exportNote}</p>}
          {exportNote && canFinishExport && (
            <label className="export-note export-finish">
              <input
                type="checkbox"
                checked={finishFirst}
                onChange={(event) => setFinishFirst(event.target.checked)}
              />
              {message("exportFinishFirst")}
            </label>
          )}
          {(["txt", "srt", "vtt"] as const).map((format) => {
            const disabled =
              !canExport || (format !== "txt" && !canExportTimed);
            return (
              <button
                key={format}
                type="button"
                className="export-menu-item"
                disabled={disabled}
                title={
                  disabled && format !== "txt"
                    ? message("timingUnavailable")
                    : undefined
                }
                onClick={() => {
                  setOpenMenu(null);
                  onExport(
                    format,
                    Boolean(exportNote) && canFinishExport && finishFirst,
                  );
                }}
              >
                {format.toUpperCase()}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
