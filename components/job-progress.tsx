import { CircleAlert } from "lucide-react";
import { Button } from "./ui/button";
import { Spinner } from "./ui/spinner";

/** One running job: what it does, how far it is, and how to stop it. */
export function JobProgress({
  label,
  percent,
  notice,
  onCancel,
}: {
  label: string;
  percent?: number | null | undefined;
  /** What the user must do for the job to go on; nothing runs meanwhile. */
  notice?: string | null;
  onCancel: () => void;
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
        <Button
          variant="ghost"
          size="sm"
          className="h-6 shrink-0 px-2 text-xs"
          onClick={onCancel}
        >
          {chrome.i18n.getMessage("cancelAi")}
        </Button>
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
