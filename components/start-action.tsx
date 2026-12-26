import { Captions } from "lucide-react";
import { Button } from "./ui/button";

/** Compact header action; its required disclosure remains visible in the header. */
export function StartAction({
  action,
  disabled,
  active,
  describedBy,
  onAction,
}: {
  action: string;
  disabled: boolean;
  active: boolean;
  describedBy?: string | undefined;
  onAction: () => void;
}) {
  return (
    <Button
      variant="ghost"
      size="icon"
      className={`panel-toggle-btn ${active ? "active" : ""}`}
      aria-label={action}
      title={action}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={onAction}
    >
      <Captions size={16} aria-hidden="true" />
    </Button>
  );
}
