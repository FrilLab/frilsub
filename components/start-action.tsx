import { Captions } from "lucide-react";
import { Button } from "./ui/button";

/** Compact header action. Its tooltip always says what the click may do. */
export function StartAction({
  action,
  disabled,
  active,
  describedBy,
  notice,
  onAction,
}: {
  action: string;
  disabled: boolean;
  active: boolean;
  describedBy?: string | undefined;
  /** Listening and privacy notice, below the action's name in the tooltip. */
  notice?: string | undefined;
  onAction: () => void;
}) {
  return (
    <Button
      variant="ghost"
      size="icon"
      className={`panel-toggle-btn ${active ? "active" : ""}`}
      aria-label={action}
      title={notice ? `${action}\n${notice}` : action}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={onAction}
    >
      <Captions size={16} aria-hidden="true" />
    </Button>
  );
}
