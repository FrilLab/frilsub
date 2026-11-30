import type { SubtitleFormat } from "../../types/subtitle";
import { isSafeSubtitleMime } from "../permissions";

const extensionFormat: Record<string, SubtitleFormat> = {
  srt: "srt",
  vtt: "vtt",
  ttml: "ttml",
  dfxp: "dfxp",
  ass: "ass",
  ssa: "ssa",
  json: "json",
  xml: "xml",
};
const contentFormat: Record<string, SubtitleFormat> = {
  "application/x-subrip": "srt",
  "text/srt": "srt",
  "application/srt": "srt",
  "text/vtt": "vtt",
  "application/vtt": "vtt",
  "application/ttml+xml": "ttml",
  "application/dfxp+xml": "dfxp",
  "text/x-ssa": "ssa",
  "text/x-ass": "ass",
  "application/ass": "ass",
  "application/json": "json",
  "text/json": "json",
  "application/xml": "xml",
  "text/xml": "xml",
};

export function detectSubtitle(
  urlString: string,
  contentType = "",
): { format: SubtitleFormat; name: string } | null {
  let url: URL;
  try {
    url = new URL(urlString);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.href.length > 8192) return null;
  const path = url.pathname.toLowerCase();
  const ext = path.match(/\.([a-z0-9]+)$/)?.[1];
  const type = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  // A caption-related name is only a hint, never evidence of a subtitle.
  if (!isSafeSubtitleMime(contentType)) return null;
  if (
    ext &&
    /^(?:png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|css|m?js|cjs|woff2?|ttf|otf|eot|mp[34]|webm|m4[av]|wav|ogg|pdf|zip|html?)$/.test(
      ext,
    )
  )
    return null;
  const knownEndpoint =
    /(?:^|[._/-])(timedtext|subtitle|subtitles|captions|caption)(?:[._/-]|$)/i.test(
      url.pathname,
    );
  const timedTextEndpoint = /(?:^|\/)timedtext\/?$/i.test(url.pathname);
  const youtubeTimedText =
    /(?:^|\.)youtube\.com$/i.test(url.hostname) &&
    url.pathname.toLowerCase() === "/api/timedtext";
  const jsonOrXml = ext === "json" || ext === "xml";
  let format =
    ext &&
    Object.hasOwn(extensionFormat, ext) &&
    (!jsonOrXml || knownEndpoint || youtubeTimedText)
      ? extensionFormat[ext]
      : undefined;

  if (
    !format &&
    type &&
    Object.hasOwn(contentFormat, type) &&
    !["application/json", "text/json", "application/xml", "text/xml"].includes(
      type,
    )
  )
    format = contentFormat[type];
  if (!format && (youtubeTimedText || knownEndpoint)) {
    if (/[?&](?:fmt|format)=json3\b/i.test(url.search)) format = "json";
    else if (/[?&](?:fmt|format)=(?:srv\d?|ttml|xml)\b/i.test(url.search))
      format = "xml";
    else if (/[?&](?:fmt|format)=(?:vtt|webvtt)\b/i.test(url.search))
      format = "vtt";
    else if (type.includes("json") && knownEndpoint) format = "json";
    else if (type.includes("xml") && knownEndpoint) format = "xml";
    else if (timedTextEndpoint) format = "unknown";
  }
  if (!format) return null;
  const lastSegment = url.pathname.split("/").filter(Boolean).at(-1);
  const name =
    lastSegment && lastSegment.length <= 120 ? lastSegment : endpointName(url);
  return { format, name };
}

function endpointName(url: URL): string {
  if (/timedtext/i.test(url.pathname)) return "timedtext";
  return url.hostname.slice(0, 80) || "subtitle";
}

export function filenameFor(
  name: string,
  format: SubtitleFormat,
  contentType = "",
): string {
  const safe =
    [...name.normalize("NFKC")]
      .filter(
        (character) =>
          character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127,
      )
      .join("")
      .replace(/[\\/:*?"<>|]/g, "_")
      .replace(/\.{2,}/g, ".")
      .replace(/^\.+|\.+$/g, "")
      .trim()
      .slice(0, 100) || "subtitle";
  const existingExt = safe.match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toLowerCase();
  if (existingExt && Object.hasOwn(extensionFormat, existingExt)) return safe;
  const byType =
    contentFormat[contentType.split(";")[0]?.trim().toLowerCase() ?? ""];
  const ext = format === "unknown" ? byType : format;
  return `${safe}.${ext === "unknown" ? "txt" : (ext ?? "bin")}`;
}

export function countCodePoints(text: string): number {
  return [...text].length;
}
