import { Captions, CircleHelp, Globe } from "lucide-react";
import { type ReactNode, useCallback, useId, useRef, useState } from "react";
import { LanguageFields, type LanguageFieldsProps } from "./language-fields";
import { Button } from "./ui/button";
import { useDismiss } from "./use-dismiss";

const message = (key: string) => chrome.i18n.getMessage(key);

/** The one button that gets subtitles on the video, and what it may do. */
export function StartAction({
  action,
  notices,
  help,
  disabled,
  onAction,
  secondary,
  languages,
  children,
}: {
  action: string;
  /** What the click may do. Stays visible, because the click allows it. */
  notices: readonly string[];
  /** Details behind the "?" button. */
  help?: string | undefined;
  disabled: boolean;
  onAction: () => void;
  /** A quiet second choice. */
  secondary?:
    | { readonly action: string; readonly onAction: () => void }
    | undefined;
  /** Left out while the subtitle toolbar shows the same control. */
  languages?: LanguageFieldsProps | undefined;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState<"help" | "language" | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const popoverId = useId();
  const noticeId = useId();
  const close = useCallback(() => setOpen(null), []);
  useDismiss(rowRef, open !== null, close);
  const toggle = (menu: "help" | "language") =>
    setOpen((prev) => (prev === menu ? null : menu));

  return (
    <div className="contextual-stack" ref={rowRef}>
      <div className="flex items-center gap-1">
        <Button
          className="flex-1 gap-2"
          disabled={disabled}
          aria-describedby={notices.length > 0 ? noticeId : undefined}
          onClick={() => {
            close();
            onAction();
          }}
        >
          <Captions size={16} aria-hidden="true" />
          {action}
        </Button>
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
      {notices.length > 0 && (
        <div id={noticeId} className="text-xs text-muted">
          {notices.map((notice) => (
            <p key={notice} className="m-0">
              {notice}
            </p>
          ))}
        </div>
      )}
      {children}
      {secondary && (
        <Button
          variant="ghost"
          size="sm"
          className="h-7 self-start px-2 text-xs"
          disabled={disabled}
          onClick={() => {
            close();
            secondary.onAction();
          }}
        >
          {secondary.action}
        </Button>
      )}
    </div>
  );
}
