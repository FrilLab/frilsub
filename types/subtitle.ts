export type SubtitleFormat =
  | "srt"
  | "vtt"
  | "ttml"
  | "dfxp"
  | "ass"
  | "ssa"
  | "json"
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
