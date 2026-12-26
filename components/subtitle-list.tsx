import { Check, Download } from "lucide-react";
import { uiMessage } from "../lib/ui-locale";
import type { SubtitleCandidateStatus, SubtitleEntry } from "../types/subtitle";
import { Button } from "./ui/button";
import { Spinner } from "./ui/spinner";

const STATUS_LABEL_KEYS: Readonly<
  Record<Exclude<SubtitleCandidateStatus, "valid">, string>
> = {
  chapters: "subtitleStatus_chapters",
  metadata: "subtitleStatus_metadata",
  empty: "subtitleStatus_empty",
  inaccessible: "subtitleStatus_inaccessible",
  invalid: "subtitleStatus_metadata",
  unrelated: "subtitleStatus_unrelated",
};

export function SubtitleList({
  items,
  selectedId,
  busyId,
  onSelect,
  onDownload,
}: {
  items: SubtitleEntry[];
  selectedId: string | null;
  busyId: string | null;
  onSelect: (item: SubtitleEntry) => void;
  onDownload: (item: SubtitleEntry, mode: "original" | "text") => void;
}) {
  return (
    <ul className="subtitle-list">
      {items.map((item) => (
        <li
          className={`subtitle-row ${selectedId === item.id ? "selected" : ""} ${item.status && item.status !== "valid" ? "unusable" : ""}`}
          key={item.id}
        >
          <button
            className="subtitle-select"
            type="button"
            onClick={() => onSelect(item)}
            aria-pressed={selectedId === item.id}
            title={item.name}
          >
            <span className="check-slot">
              {selectedId === item.id && <Check size={14} aria-hidden="true" />}
            </span>
            <span className="subtitle-name">{item.name}</span>
            {item.status && item.status !== "valid" && (
              <span className="subtitle-status">
                {uiMessage(STATUS_LABEL_KEYS[item.status])}
              </span>
            )}
          </button>
          <Button
            variant="ghost"
            size="sm"
            className="download-button"
            aria-label={`${item.name} ${item.format.toUpperCase()} ${uiMessage("download")}`}
            title={`${item.name} ${item.format.toUpperCase()} ${uiMessage("download")}`}
            disabled={busyId !== null}
            onClick={(event) => {
              event.stopPropagation();
              onDownload(item, "original");
            }}
          >
            {busyId === item.id ? (
              <Spinner />
            ) : (
              <>
                <Download size={13} aria-hidden="true" />
                {item.format.toUpperCase()}
              </>
            )}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="download-button"
            aria-label={`${item.name} TXT ${uiMessage("download")}`}
            title={`${item.name} TXT ${uiMessage("download")}`}
            disabled={busyId !== null || item.format === "scc"}
            onClick={() => onDownload(item, "text")}
          >
            <Download size={13} aria-hidden="true" />
            TXT
          </Button>
        </li>
      ))}
    </ul>
  );
}
