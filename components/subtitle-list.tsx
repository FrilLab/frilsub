import { Check, Download } from "lucide-react";
import type { SubtitleEntry } from "../types/subtitle";
import { Button } from "./ui/button";
import { Spinner } from "./ui/spinner";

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
          className={`subtitle-row ${selectedId === item.id ? "selected" : ""}`}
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
          </button>
          <Button
            variant="ghost"
            size="sm"
            className="download-button"
            aria-label={`${item.name} ${item.format.toUpperCase()} ${chrome.i18n.getMessage("download")}`}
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
            aria-label={`${item.name} TXT ${chrome.i18n.getMessage("download")}`}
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
