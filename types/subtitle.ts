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
}

export type ExtensionMessage =
  | { type: "GET_STATE"; tabId: number }
  | { type: "GET_CONTENT"; tabId: number; id: string }
  | { type: "SET_ENABLED"; tabId: number; enabled: boolean }
  | { type: "ENABLE_SITE"; tabId: number; origin: string };

export interface SubtitleContent {
  text: string;
  base64: string;
  contentType: string;
  filename: string;
}
