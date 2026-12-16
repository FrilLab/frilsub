import { Check, Trash2 } from "lucide-react";
import type { GeneratedTranscriptRecord } from "../lib/stt/history";
import { Button } from "./ui/button";

const message = (key: string, substitution?: string) =>
  chrome.i18n.getMessage(key, substitution);

export function GeneratedList({
  records,
  selectedId,
  onSelect,
  onRemove,
}: {
  records: readonly GeneratedTranscriptRecord[];
  selectedId: string | null;
  onSelect: (record: GeneratedTranscriptRecord) => void;
  onRemove: (id: string) => void;
}) {
  if (records.length === 0) return null;

  return (
    <section
      className="audio-panel"
      aria-label={message("generatedHistoryLabel")}
    >
      <span className="text-xs text-muted">
        {message(
          "generatedCount",
          new Intl.NumberFormat().format(records.length),
        )}
      </span>
      <ul className="audio-list">
        {records.map((record) => {
          const active = selectedId === record.id;
          const provenance =
            record.editedTrack?.generated?.timingProvenance ??
            record.recognizedTrack.generated?.timingProvenance ??
            "unavailable";
          const label =
            record.recognizedTrack.generated?.sourceAudioName ??
            record.filename;
          return (
            <li
              key={record.id}
              className={`audio-row ${active ? "selected" : ""}`}
            >
              <button
                type="button"
                className="subtitle-select"
                aria-pressed={active}
                title={label}
                onClick={() => onSelect(record)}
              >
                <span className="check-slot">
                  {active && <Check size={14} aria-hidden="true" />}
                </span>
                <span className="audio-row-meta">
                  <span className="audio-name">{label}</span>
                  <span className="audio-kind-badge">
                    {message(
                      record.editedTrack
                        ? "provenanceGeneratedEdited"
                        : "provenanceGenerated",
                    )}{" "}
                    · {message(`timingProvenance_${provenance}`)}
                  </span>
                </span>
              </button>
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6"
                aria-label={message("removeGeneratedTranscript", label)}
                title={message("removeGeneratedTranscript", label)}
                onClick={() => onRemove(record.id)}
              >
                <Trash2 size={12} aria-hidden="true" />
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
