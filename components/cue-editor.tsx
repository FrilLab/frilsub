import { Play, RotateCcw } from "lucide-react";
import {
  type CueEditorSession,
  type CueValidationIssue,
  type CueValidationSummary,
  isCueModified,
} from "../lib/subtitles/cue-editor";
import { uiMessage } from "../lib/ui-locale";
import { Button } from "./ui/button";

const message = (key: string, substitution?: string) =>
  uiMessage(key, substitution);

function issueMessage(issue: CueValidationIssue): string {
  return message(`cueIssue_${issue.code}`);
}

export function CueEditor({
  session,
  validation,
  readOnly = false,
  canSeek = false,
  onChangeField,
  onRevertCue,
  onSeek,
}: {
  session: CueEditorSession;
  validation: CueValidationSummary;
  readOnly?: boolean;
  canSeek?: boolean;
  onChangeField: (
    cueId: string,
    field: "startText" | "endText" | "text",
    value: string,
  ) => void;
  onRevertCue: (cueId: string) => void;
  onSeek?: (startMs: number) => void;
}) {
  return (
    <section className="cue-editor" aria-label={message("cueEditorLabel")}>
      {validation.hasErrors && (
        <p className="cue-validation-banner error" role="alert">
          {message("cueValidationErrors", String(validation.errorCount))}
        </p>
      )}
      {!validation.hasErrors && validation.warningCount > 0 && (
        <p className="cue-validation-banner warning" role="status">
          {message("cueValidationWarnings", String(validation.warningCount))}
        </p>
      )}
      <ol className="cue-list">
        {session.cues.map((cue, index) => {
          const issues = validation.issuesByCueId[cue.id] ?? [];
          const hasStartError = issues.some(
            (issue) => issue.code === "invalid_start",
          );
          const hasEndError = issues.some(
            (issue) =>
              issue.code === "invalid_end" || issue.code === "end_before_start",
          );
          const modified = isCueModified(session, cue.id);
          const cueNumber = String(index + 1);
          return (
            <li
              key={cue.id}
              className={`cue-item ${modified ? "modified" : ""}`}
            >
              <div className="cue-item-header">
                <span className="cue-index">#{cueNumber}</span>
                <div className="cue-times">
                  <input
                    type="text"
                    className="cue-time-input"
                    aria-label={message("cueStartTime", cueNumber)}
                    aria-invalid={hasStartError || undefined}
                    readOnly={readOnly}
                    value={cue.startText}
                    placeholder="00:00:00.000"
                    onChange={(event) =>
                      onChangeField(cue.id, "startText", event.target.value)
                    }
                  />
                  <span className="cue-arrow" aria-hidden="true">
                    →
                  </span>
                  <input
                    type="text"
                    className="cue-time-input"
                    aria-label={message("cueEndTime", cueNumber)}
                    aria-invalid={hasEndError || undefined}
                    readOnly={readOnly}
                    value={cue.endText}
                    placeholder="00:00:00.000"
                    onChange={(event) =>
                      onChangeField(cue.id, "endText", event.target.value)
                    }
                  />
                </div>
                <div className="cue-actions">
                  {canSeek && onSeek && cue.startMs !== null && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6"
                      aria-label={message("seekToCue", cueNumber)}
                      title={message("seekToCue", cueNumber)}
                      onClick={() => {
                        if (cue.startMs !== null) onSeek(cue.startMs);
                      }}
                    >
                      <Play size={12} aria-hidden="true" />
                    </Button>
                  )}
                  {!readOnly && modified && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6"
                      aria-label={message("revertCue", cueNumber)}
                      title={message("revertCue", cueNumber)}
                      onClick={() => onRevertCue(cue.id)}
                    >
                      <RotateCcw size={12} aria-hidden="true" />
                    </Button>
                  )}
                </div>
              </div>
              <textarea
                className="cue-text-input"
                aria-label={message("cueTextLabel", cueNumber)}
                readOnly={readOnly}
                rows={2}
                value={cue.text}
                onChange={(event) =>
                  onChangeField(cue.id, "text", event.target.value)
                }
              />
              {issues.length > 0 && (
                <div className="cue-issues">
                  {issues.map((issue) => (
                    <span
                      key={issue.code}
                      role={issue.severity === "error" ? "alert" : "status"}
                      className={`cue-issue ${issue.severity}`}
                    >
                      {issueMessage(issue)}
                    </span>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
