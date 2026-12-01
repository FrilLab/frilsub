export type SubtitleFormat =
  | "srt"
  | "vtt"
  | "ttml"
  | "dfxp"
  | "ass"
  | "ssa"
  | "json"
  | "json3"
  | "srv1"
  | "srv2"
  | "srv3"
  | "smi"
  | "sami"
  | "sbv"
  | "itt"
  | "scc"
  | "mpsub"
  | "xml"
  | "unknown";

export interface SubtitleEntry {
  id: string;
  url: string;
  name: string;
  format: SubtitleFormat;
  contentType: string;
  detectedAt: number;
  pageOrigin?: string;
  excluded?: true;
}

export type ExtensionMessage =
  | { type: "GET_STATE"; tabId: number }
  | { type: "GET_CONTENT"; tabId: number; id: string }
  | { type: "STOP_DETECTION"; tabId: number }
  | {
      type: "BEGIN_ACTIVATION";
      tabId: number;
      origin: string;
      id: string;
    }
  | { type: "FINISH_ACTIVATION"; tabId: number; id: string }
  | { type: "CANCEL_ACTIVATION"; tabId: number; id: string };

export interface SubtitleContent {
  text: string;
  base64: string;
  contentType: string;
  filename: string;
}

// Only parsed text and original bytes leave the worker after validation.
export type SubtitlePreviewContent = Omit<SubtitleContent, "text"> & {
  extractedText: string | null;
};
