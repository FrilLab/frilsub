import { Clock, Copy, Download, Languages, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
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
  showLanguageControl = true,
  canCopy,
  onCopy,
  canExport,
  canExportTimed,
  canExportPartial = false,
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
  /** False while StartAction owns the sole language trigger in the popup. */
  showLanguageControl?: boolean;
  canCopy: boolean;
  onCopy: () => void;
  canExport: boolean;
  canExportTimed: boolean;
  /** True when at least some cues are already ready for an explicit partial export. */
  canExportPartial?: boolean;
  /** `partialOnly === false` requests complete export (default); `true` exports ready cues only. */
  onExport: (format: SubtitleExportFormat, partialOnly: boolean) => void;
  /** Set while the export is incomplete (explains complete-by-default or partial tab coverage). */
  exportNote?: string;
  /** The missing parts can be completed automatically before saving. */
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
  const toolbarRef = useRef<HTMLDivElement | null>(null);

  const closeMenu = useCallback(() => setOpenMenu(null), []);
  useDismiss(toolbarRef, openMenu !== null, closeMenu);

  // Close obsolete popovers during UI transitions.
  useEffect(() => {
    if (!showLanguageControl && openMenu === "language") {
      setOpenMenu(null);
    }
  }, [openMenu, showLanguageControl]);

  useEffect(() => {
    if (!canExport && openMenu === "export") {
      setOpenMenu(null);
    }
  }, [canExport, openMenu]);

  const meaningfulPlayers = filterMeaningfulVideoPlayers(players);
  const formats: readonly SubtitleExportFormat[] = ["txt", "srt", "vtt"];
  const partialOnlyDefault = Boolean(exportNote) && !canFinishExport;
  const offerSecondaryPartial =
    Boolean(exportNote) && canFinishExport && canExportPartial;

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

          {showLanguageControl && (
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
              <Languages size={14} aria-hidden="true" />
            </Button>
          )}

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

      {openMenu === "language" && showLanguageControl && (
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
            onCommit={closeMenu}
          />
          {meaningfulPlayers.length > 1 && (
            <label className="popover-field">
              <span>{message("videoPlayer")}</span>
              <select
                value={selectedPlayerId ?? ""}
                onChange={(event) => {
                  onSelectPlayer(event.target.value);
                  closeMenu();
                }}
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
          <div className="export-format-row">
            {formats.map((format) => {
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
                    onExport(format, partialOnlyDefault);
                  }}
                >
                  {format.toUpperCase()}
                </button>
              );
            })}
          </div>
          {offerSecondaryPartial && (
            <div className="export-partial-row">
              <span className="export-partial-label">
                {message("exportPartialOption")}
              </span>
              <div className="export-format-row">
                {formats.map((format) => {
                  const disabled =
                    !canExportPartial || (format !== "txt" && !canExportTimed);
                  return (
                    <button
                      key={`partial-${format}`}
                      type="button"
                      className="export-menu-item export-menu-item-secondary"
                      disabled={disabled}
                      onClick={() => {
                        setOpenMenu(null);
                        onExport(format, true);
                      }}
                    >
                      {format.toUpperCase()}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
