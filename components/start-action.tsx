import { Captions, CircleHelp, Languages } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { LanguageFields, type LanguageFieldsProps } from "./language-fields";
import { Button } from "./ui/button";
import { useDismiss } from "./use-dismiss";

const message = (key: string) => chrome.i18n.getMessage(key);

/** Lightweight start button that gets subtitles on the video, and what it may do. */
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
  /** Concise required disclosures that stay visible next to the click. */
  notices: readonly string[];
  /** Optional explanatory details behind the "?" button. */
  help?: string | undefined;
  disabled: boolean;
  onAction: () => void;
  /** A quiet second choice. */
  secondary?:
    | { readonly action: string; readonly onAction: () => void }
    | undefined;
  /** Omitted whenever the subtitle toolbar owns the sole language control. */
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

  // Close obsolete language popover when toolbar takes over language control.
  useEffect(() => {
    if (!languages && open === "language") {
      setOpen(null);
    }
  }, [languages, open]);

  return (
    <div className="contextual-stack" ref={rowRef}>
      <div className="start-action-row">
        <Button
          variant="outline"
          size="sm"
          className="start-action-btn"
          disabled={disabled}
          aria-describedby={notices.length > 0 ? noticeId : undefined}
          onClick={() => {
            close();
            onAction();
          }}
        >
          <Captions size={15} aria-hidden="true" />
          <span>{action}</span>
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
            <Languages size={14} aria-hidden="true" />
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
          <LanguageFields {...languages} onCommit={close} />
        </div>
      )}
      {notices.length > 0 && (
        <div id={noticeId} className="start-notices">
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
          className="h-7 self-start px-2 text-xs text-muted"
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
