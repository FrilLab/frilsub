import {
  Clock,
  Copy,
  Download,
  Languages,
  RotateCcw,
  Trash2,
} from "lucide-react";
import {
  type ComponentProps,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { uiMessage } from "../lib/ui-locale";
import type { SubtitleViewMode } from "../lib/video/panel-state";
import type { SubtitleExportFormat } from "../types/subtitle";
import { LanguageControl } from "./language-control";
import { MissingPairModel } from "./pair-model";
import { Button } from "./ui/button";
import { useDismiss } from "./use-dismiss";

const message = (key: string, substitution?: string) =>
  uiMessage(key, substitution);

export function SubtitleToolbar({
  view,
  onChangeView,
  canSwitchView = true,
  viewHint,
  translating,
  sourceLanguage,
  detectedSourceLanguage,
  targetLanguage,
  onChangeSourceLanguage,
  onChangeTargetLanguage,
  onSwapLanguages,
  onPreparePair,
  modelRecheck,
  canCopy,
  onCopy,
  onClear,
  canExport,
  canExportTimed,
  onExport,
  exportNote,
  hasTimedCues,
  editorMode,
  onToggleEditorMode,
  isEdited,
  onRevertEdits,
}: {
  view: SubtitleViewMode;
  onChangeView: (view: SubtitleViewMode) => void;
  hasTranslation: boolean;
  canSwitchView?: boolean;
  /** Tooltip of the translation icon, where it has a shortcut. */
  viewHint?: string;
  sourceLanguage: string;
  detectedSourceLanguage: string;
  targetLanguage: string;
  onChangeSourceLanguage: (lang: string) => void;
  onChangeTargetLanguage: (lang: string) => void;
  onSwapLanguages?: (() => void) | undefined;
  /** Left out while something else already offers or gets the model. */
  onPreparePair?: ComponentProps<typeof MissingPairModel>["onPreparePair"];
  modelRecheck?: unknown;
  translating: boolean;
  canCopy: boolean;
  onCopy: () => void;
  /** Empties the text editor. Subtitles of a video have no such button. */
  onClear?: (() => void) | undefined;
  canExport: boolean;
  canExportTimed: boolean;
  /** Immediately export currently available cues. */
  onExport: (format: SubtitleExportFormat) => void;
  /** Optional short disclosure of incomplete coverage. */
  exportNote?: string;
  hasTimedCues: boolean;
  editorMode: "text" | "cues";
  onToggleEditorMode: () => void;
  isEdited: boolean;
  onRevertEdits: () => void;
}) {
  const [openMenu, setOpenMenu] = useState<"export" | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);

  const closeMenu = useCallback(() => setOpenMenu(null), []);
  useDismiss(toolbarRef, openMenu !== null, closeMenu);

  useEffect(() => {
    if (!canExport && openMenu === "export") {
      setOpenMenu(null);
    }
  }, [canExport, openMenu]);

  const knownSource = sourceLanguage || detectedSourceLanguage;
  const formats: readonly SubtitleExportFormat[] = ["txt", "srt", "vtt"];
  return (
    <div className="subtitle-toolbar-wrap" ref={toolbarRef}>
      <div className="subtitle-toolbar">
        <LanguageControl
          sourceLanguage={sourceLanguage}
          detectedSourceLanguage={detectedSourceLanguage}
          targetLanguage={targetLanguage}
          onChangeSourceLanguage={onChangeSourceLanguage}
          onChangeTargetLanguage={onChangeTargetLanguage}
          onSwap={onSwapLanguages}
        />
        <Button
          variant="ghost"
          size="icon"
          className={`toolbar-icon-btn ${view === "translated" ? "active" : ""}`}
          aria-label={message("viewTranslated")}
          aria-pressed={view === "translated"}
          aria-busy={view === "translated" && translating}
          disabled={!canSwitchView}
          title={
            viewHint ??
            message(view === "translated" ? "viewOriginal" : "viewTranslated")
          }
          onClick={() =>
            onChangeView(view === "translated" ? "original" : "translated")
          }
        >
          <Languages size={15} aria-hidden="true" />
        </Button>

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

          {onClear && (
            <Button
              variant="ghost"
              size="icon"
              className="toolbar-icon-btn"
              aria-label={message("memoClear")}
              title={message("memoClear")}
              disabled={!canCopy}
              onClick={onClear}
            >
              <Trash2 size={14} aria-hidden="true" />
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
        </div>
      </div>

      {onPreparePair && knownSource && (
        <MissingPairModel
          pair={{ source: knownSource, target: targetLanguage }}
          onPreparePair={onPreparePair}
          recheck={modelRecheck}
        />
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
                    onExport(format);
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
  );
}
