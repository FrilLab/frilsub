import { CircleHelp, Ear, Globe, Sparkles } from "lucide-react";
import { type ReactNode, useCallback, useId, useRef, useState } from "react";
import { LanguageFields, type LanguageFieldsProps } from "./language-fields";
import { Button } from "./ui/button";
import { useDismiss } from "./use-dismiss";

const message = (key: string) => chrome.i18n.getMessage(key);

/** The one way to get subtitles from a video's sound: read it, or listen. */
export function AudioActionRow({
  icon,
  note,
  help,
  action,
  quiet,
  disabled,
  onAction,
  languages,
  children,
}: {
  icon: "generate" | "listen";
  /** Short text that stays visible. */
  note?: string;
  /** Details behind the "?" button. */
  help?: string;
  action: string;
  /** Subtitles are already available, so this is the second choice. */
  quiet?: boolean;
  disabled: boolean;
  onAction: () => void;
  /** Left out while the subtitle toolbar shows the same control. */
  languages?: LanguageFieldsProps | undefined;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState<"help" | "language" | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const popoverId = useId();
  const close = useCallback(() => setOpen(null), []);
  useDismiss(rowRef, open !== null, close);
  const toggle = (menu: "help" | "language") =>
    setOpen((prev) => (prev === menu ? null : menu));
  const Icon = icon === "listen" ? Ear : Sparkles;

  return (
    <div className="contextual-stack" ref={rowRef}>
      <div className="contextual-row">
        {children ?? <p className="m-0 text-xs text-muted">{note}</p>}
        <div className="flex shrink-0 items-center gap-1">
          {help && (
            <Button
              variant="ghost"
              size="icon"
              className={`toolbar-icon-btn ${open === "help" ? "active" : ""}`}
              aria-label={message("help")}
              aria-expanded={open === "help"}
              aria-controls={popoverId}
              title={message("help")}
              onClick={() => toggle("help")}
            >
              <CircleHelp size={14} aria-hidden="true" />
            </Button>
          )}
          {languages && (
            <Button
              variant="ghost"
              size="icon"
              className={`toolbar-icon-btn ${open === "language" ? "active" : ""}`}
              aria-label={message("languageSettings")}
              aria-expanded={open === "language"}
              aria-controls={popoverId}
              title={message("languageSettings")}
              onClick={() => toggle("language")}
            >
              <Globe size={14} aria-hidden="true" />
            </Button>
          )}
          <Button
            variant={quiet ? "ghost" : "default"}
            size="sm"
            className="h-7 shrink-0 gap-1.5 px-2.5 text-xs"
            disabled={disabled}
            onClick={() => {
              close();
              onAction();
            }}
          >
            <Icon size={12} aria-hidden="true" />
            {action}
          </Button>
        </div>
      </div>
      {open === "help" && help && (
        <p id={popoverId} role="status" className="toolbar-popover help-text">
          {help}
        </p>
      )}
      {open === "language" && languages && (
        <div
          id={popoverId}
          className="toolbar-popover"
          role="dialog"
          aria-label={message("languageSettings")}
        >
          <LanguageFields {...languages} />
        </div>
      )}
    </div>
  );
}
