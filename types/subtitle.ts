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
}

export type ExtensionMessage =
  | { type: "GET_SUBTITLES"; tabId: number }
  | { type: "GET_CONTENT"; tabId: number; id: string }
  | { type: "GET_PERMISSION"; tabId: number };

export interface SubtitleContent {
  text: string;
  base64: string;
  contentType: string;
  filename: string;
}
