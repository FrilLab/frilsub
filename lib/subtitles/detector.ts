import type { SubtitleFormat } from "../../types/subtitle";
import {
  contentFormat,
  extensionFormat,
  isSafeSubtitleMime,
  lookupFormat,
  mimeType,
} from "./formats";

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
  const type = mimeType(contentType);
  // A caption-related name is only a hint, never evidence of a subtitle.
  if (!isSafeSubtitleMime(contentType)) return null;
  if (
    ext &&
    /^(?:png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|css|m?js|cjs|woff2?|ttf|otf|eot|mp[34]|webm|m4[avs]|m3u8|mpd|wav|ogg|pdf|zip|html?)$/.test(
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
  const endpointEvidence = knownEndpoint || youtubeTimedText;
  const byExtension = ext ? lookupFormat(extensionFormat, ext) : undefined;
  const byMime = lookupFormat(contentFormat, type);
  const generic = (format?: SubtitleFormat) =>
    format === "json" || format === "xml";

  // Only interpret format parameters on caption-related paths.
  const parameter = (
    url.searchParams.get("fmt") ??
    url.searchParams.get("format") ??
    ""
  ).toLowerCase();
  const byParameter = lookupFormat(extensionFormat, parameter);
  let format =
    byExtension && (!generic(byExtension) || endpointEvidence)
      ? byExtension
      : undefined;
  if (!format && endpointEvidence) {
    if (parameter === "webvtt") format = "vtt";
    else if (parameter === "srv") format = "xml";
    else if (byParameter) format = byParameter;
  }
  if (!format && byMime && (!generic(byMime) || endpointEvidence))
    format = byMime;
  if (!format && timedTextEndpoint) format = "unknown";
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
  const byType = lookupFormat(contentFormat, mimeType(contentType));
  const ext = format === "unknown" ? byType : format;
  return `${safe}.${ext === "unknown" ? "txt" : (ext ?? "bin")}`;
}

export function countCodePoints(text: string): number {
  return [...text].length;
}
