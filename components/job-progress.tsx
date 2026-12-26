import { CircleAlert, X } from "lucide-react";
import { uiMessage } from "../lib/ui-locale";
import { Button } from "./ui/button";
import { Spinner } from "./ui/spinner";

/** Thin progress indicator shown only for model downloads or requested complete exports. */
export function JobProgress({
  label,
  percent,
  notice,
  onCancel,
  cancelLabel,
}: {
  label: string;
  percent?: number | null | undefined;
  /** What the user must do for the job to go on; nothing runs meanwhile. */
  notice?: string | null;
  onCancel?: () => void;
  cancelLabel?: string;
}) {
  const known = typeof percent === "number";
  return (
    <div className="progress-block" role="status">
      <div className="progress-meta">
        <div className="flex min-w-0 items-center gap-1.5">
          {notice ? (
            <CircleAlert size={12} className="shrink-0" aria-hidden="true" />
          ) : (
            <Spinner />
          )}
          <span className={notice ? undefined : "truncate"}>
            {notice ?? label}
          </span>
        </div>
        {onCancel && (
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 shrink-0"
            aria-label={cancelLabel ?? uiMessage("cancelAi")}
            title={cancelLabel ?? uiMessage("cancelAi")}
            onClick={onCancel}
          >
            <X size={13} aria-hidden="true" />
          </Button>
        )}
      </div>
      {(known || !notice) && (
        <div
          className="progress-track"
          role="progressbar"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={known ? percent : undefined}
        >
          <div
            className={`progress-fill ${known ? "" : "indeterminate"}`}
            style={known ? { width: `${percent}%` } : undefined}
          />
        </div>
      )}
    </div>
  );
}
