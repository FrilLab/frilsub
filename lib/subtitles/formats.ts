import type { SubtitleFormat } from "../../types/subtitle";

// Dedicated subtitle extensions. Generic JSON/XML require endpoint evidence.
export const extensionFormat: Readonly<Record<string, SubtitleFormat>> = {
  srt: "srt",
  vtt: "vtt",
  ttml: "ttml",
  dfxp: "dfxp",
  ass: "ass",
  ssa: "ssa",
  json: "json",
  xml: "xml",
  json3: "json3",
  srv1: "srv1",
  srv2: "srv2",
  srv3: "srv3",
  smi: "smi",
  sami: "sami",
  sbv: "sbv",
  itt: "itt",
  scc: "scc",
  mpsub: "mpsub",
};

// Include established types and subtitle-specific compatibility aliases.
export const contentFormat: Readonly<Record<string, SubtitleFormat>> = {
  "application/x-subrip": "srt",
  "text/x-subrip": "srt",
  "text/srt": "srt",
  "application/srt": "srt",
  "text/vtt": "vtt",
  "application/vtt": "vtt",
  "application/ttml+xml": "ttml",
  "application/vnd.dece.ttml+xml": "ttml",
  "application/dfxp+xml": "dfxp",
  "text/x-ssa": "ssa",
  "application/x-ssa": "ssa",
  "text/x-ass": "ass",
  "application/x-ass": "ass",
  "application/ass": "ass",
  "application/x-sami": "sami",
  "text/x-sami": "sami",
  "application/x-subviewer": "sbv",
  "text/x-subviewer": "sbv",
  "application/x-scc": "scc",
  "text/x-scc": "scc",
  "application/json": "json",
  "text/json": "json",
  "application/xml": "xml",
  "text/xml": "xml",
};

export function lookupFormat(
  formats: Readonly<Record<string, SubtitleFormat>>,
  key: string,
): SubtitleFormat | undefined {
  return Object.hasOwn(formats, key) ? formats[key] : undefined;
}

export function mimeType(contentType: string): string {
  return contentType.split(";")[0]?.trim().toLowerCase() ?? "";
}

export function isSafeSubtitleMime(contentType: string): boolean {
  const mime = mimeType(contentType);
  return (
    mime === "" ||
    mime === "application/octet-stream" ||
    mime === "text/plain" ||
    Object.hasOwn(contentFormat, mime)
  );
}
