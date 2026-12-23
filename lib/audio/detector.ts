import type {
  AudioContainerFormat,
  AudioResourceKind,
  AudioUnsupportedReason,
} from "../../types/audio";
import { webOrigin } from "../permissions";
import { mimeType } from "../subtitles/formats";

export const MAX_AUDIO_URL_LENGTH = 8192;

const STANDALONE_AUDIO_EXT: Readonly<Record<string, AudioContainerFormat>> = {
  mp3: "mp3",
  wav: "wav",
  aac: "aac",
  m4a: "m4a",
  m4b: "m4a",
  mka: "mkv",
  ogg: "ogg",
  oga: "ogg",
  opus: "opus",
  flac: "flac",
  weba: "webm",
};

const MUXED_MEDIA_EXT: Readonly<Record<string, AudioContainerFormat>> = {
  mp4: "mp4",
  m4v: "mp4",
  mov: "mov",
  mkv: "mkv",
  ogv: "ogg",
  webm: "webm",
};

const VOD_MANIFEST_EXT: Readonly<Record<string, AudioContainerFormat>> = {
  m3u8: "m3u8",
  mpd: "mpd",
};

const UNSUPPORTED_STREAM_EXT: Readonly<Record<string, AudioContainerFormat>> = {
  m4s: "mp4",
  cmfa: "mp4",
  cmfv: "mp4",
  cmft: "mp4",
  ts: "unknown",
};

const STANDALONE_AUDIO_MIME: Readonly<Record<string, AudioContainerFormat>> = {
  "audio/mpeg": "mp3",
  "audio/x-mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/vnd.wave": "wav",
  "audio/aac": "aac",
  "audio/x-aac": "aac",
  "audio/mp4a-latm": "aac",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/x-m4b": "m4a",
  "audio/x-matroska": "mkv",
  "audio/ogg": "ogg",
  "audio/opus": "opus",
  "audio/flac": "flac",
  "audio/x-flac": "flac",
  "audio/webm": "webm",
};

const MUXED_MEDIA_MIME: Readonly<Record<string, AudioContainerFormat>> = {
  "video/mp4": "mp4",
  "application/mp4": "mp4",
  "video/x-m4v": "mp4",
  "video/quicktime": "mov",
  "video/x-matroska": "mkv",
  "video/ogg": "ogg",
  "application/ogg": "ogg",
  "video/webm": "webm",
};

const VOD_MANIFEST_MIME: Readonly<Record<string, AudioContainerFormat>> = {
  "application/vnd.apple.mpegurl": "m3u8",
  "application/x-mpegurl": "m3u8",
  "audio/mpegurl": "m3u8",
  "audio/x-mpegurl": "m3u8",
  "application/dash+xml": "mpd",
};

const UNSUPPORTED_STREAM_MIME: Readonly<Record<string, AudioContainerFormat>> =
  {
    "video/mp2t": "unknown",
    "audio/iso.segment": "mp4",
    "video/iso.segment": "mp4",
    "application/vnd.yt-ump": "unknown",
  };

const NON_AUDIO_EXT =
  /^(?:srt|vtt|ttml|dfxp|ass|ssa|json3?|srv[123]|smi|sami|sbv|itt|scc|mpsub|xml|txt|png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|css|m?js|cjs|woff2?|ttf|otf|eot|pdf|zip|html?)$/;

export interface DetectedAudioCandidate {
  readonly format: AudioContainerFormat;
  readonly kind: AudioResourceKind;
  readonly name: string;
  readonly urlHash: string;
  readonly canonicalPath: string;
  readonly contentLength: number | null;
  readonly timelineOffsetMs: number;
  readonly unsupportedReason?: AudioUnsupportedReason;
}

/**
 * Computes a deterministic, non-reversible 64-bit FNV-1a hex digest of a media
 * URL so player elements and detected audio entries can be matched strictly
 * without exposing raw signed URLs or query tokens to UI components.
 */
export function hashMediaUrl(urlString: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < urlString.length; i += 1) {
    const code = urlString.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return (
    (h1 >>> 0).toString(16).padStart(8, "0") +
    (h2 >>> 0).toString(16).padStart(8, "0")
  );
}

/**
 * Strips query parameters and fragments from an HTTP(S) URL for safe canonical
 * path comparison without leaking tokens.
 */
export function canonicalMediaPath(urlString: string): string | null {
  try {
    const url = new URL(urlString);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return `${url.origin}${url.pathname}`;
  } catch {
    return null;
  }
}

/**
 * Detects adaptive/segmented chunk requests (such as YouTube/GoogleVideo
 * `/videoplayback?...&range=...` MSE segments or explicit query-based byte
 * range chunks) that cannot be safely decoded as a single standalone file.
 */
export function isSegmentedMediaRequestUrl(url: URL): boolean {
  const pathLower = url.pathname.toLowerCase();
  const params = url.searchParams;
  if (/(?:^|\/)videoplayback$/i.test(pathLower)) {
    return true;
  }
  const rangeParam = params.get("range");
  if (rangeParam && /^\d+-\d+$/.test(rangeParam.trim())) {
    return true;
  }
  if (params.has("bytestart") && params.has("byteend")) {
    return true;
  }
  if (
    params.has("sq") &&
    (params.has("itag") || params.has("mime") || params.has("rbuf"))
  ) {
    return true;
  }
  return false;
}

function lookup<T>(
  map: Readonly<Record<string, T>>,
  key: string,
): T | undefined {
  return Object.hasOwn(map, key) ? map[key] : undefined;
}

export function isReplayableAudio(
  method: string,
  statusCode: number,
  type: string,
): boolean {
  return (
    method === "GET" &&
    (statusCode === 200 || statusCode === 206) &&
    ["media", "xmlhttprequest", "other"].includes(type)
  );
}

export function parseAudioContentLength(
  contentLengthHeader?: string,
  contentRangeHeader?: string,
): number | null {
  if (contentRangeHeader) {
    const match = /\/\s*(\d+)\s*$/.exec(contentRangeHeader.trim());
    if (match?.[1]) {
      const total = Number(match[1]);
      if (Number.isSafeInteger(total) && total > 0) return total;
    }
  }
  if (contentLengthHeader) {
    const parsed = Number(contentLengthHeader.trim());
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return null;
}

/**
 * Extracts a W3C Media Fragments start time (`#t=12.5` or `#t=00:01:15`) if
 * present in the resource URL so absolute media-time offsets are preserved.
 */
export function parseMediaFragmentOffsetMs(url: URL): number {
  const hash = url.hash.replace(/^#/, "");
  if (!hash) return 0;
  for (const part of hash.split("&")) {
    const [key, rawVal] = part.split("=", 2);
    if (key !== "t" || !rawVal) continue;
    const startToken = rawVal.split(",", 1)[0]?.trim() ?? "";
    if (!startToken) return 0;
    if (/^\d+(?:\.\d+)?$/.test(startToken)) {
      const sec = Number(startToken);
      return Number.isFinite(sec) && sec >= 0 ? Math.round(sec * 1000) : 0;
    }
    const clock = /^(?:(\d+):)?(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/.exec(
      startToken,
    );
    if (clock) {
      const hours = clock[1] ? Number(clock[1]) : 0;
      const minutes = Number(clock[2]);
      const seconds = Number(clock[3]);
      const millis = clock[4] ? Number(clock[4].padEnd(3, "0")) : 0;
      if (minutes < 60 && seconds < 60) {
        const ms =
          hours * 3_600_000 + minutes * 60_000 + seconds * 1_000 + millis;
        return Number.isSafeInteger(ms) && ms >= 0 ? ms : 0;
      }
    }
  }
  return 0;
}

export function inferAudioFormatFromFilename(
  filename: string,
  contentType = "",
): AudioContainerFormat {
  const mime = mimeType(contentType);
  const byMime =
    lookup(STANDALONE_AUDIO_MIME, mime) ??
    lookup(MUXED_MEDIA_MIME, mime) ??
    lookup(VOD_MANIFEST_MIME, mime) ??
    lookup(UNSUPPORTED_STREAM_MIME, mime);
  if (byMime) return byMime;
  const ext = filename.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  return (
    lookup(STANDALONE_AUDIO_EXT, ext) ??
    lookup(MUXED_MEDIA_EXT, ext) ??
    lookup(VOD_MANIFEST_EXT, ext) ??
    lookup(UNSUPPORTED_STREAM_EXT, ext) ??
    "unknown"
  );
}

export function isSupportedAudioResponseMime(contentType: string): boolean {
  const mime = mimeType(contentType);
  return (
    mime === "" ||
    mime === "application/octet-stream" ||
    Object.hasOwn(STANDALONE_AUDIO_MIME, mime) ||
    Object.hasOwn(MUXED_MEDIA_MIME, mime)
  );
}

export function detectAudioResource(
  urlString: string,
  contentType = "",
  contentLengthHeader?: string,
  contentRangeHeader?: string,
  options: { readonly initiatorType?: string } = {},
): DetectedAudioCandidate | null {
  if (urlString.length > MAX_AUDIO_URL_LENGTH || !webOrigin(urlString)) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(urlString);
  } catch {
    return null;
  }

  const ext = url.pathname.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  if (ext && NON_AUDIO_EXT.test(ext)) return null;

  const mime = mimeType(contentType);
  // Resource Timing shortens DASH's own type to plain XML. Only an address that
  // also names a manifest counts, so that XML feeds stay out.
  const isXmlManifest =
    (mime === "application/xml" || mime === "text/xml") &&
    !ext &&
    /(?:^|[/_.-])(?:dash|mpd|manifest)(?:$|[/_.-])/i.test(url.pathname);
  if (
    mime &&
    !isXmlManifest &&
    (mime.startsWith("image/") ||
      mime.startsWith("font/") ||
      mime === "application/json" ||
      mime === "application/javascript" ||
      (mime.startsWith("text/") && ext !== "m3u8" && ext !== "mpd") ||
      (mime === "application/xml" && ext !== "mpd"))
  ) {
    return null;
  }

  const contentLength = parseAudioContentLength(
    contentLengthHeader,
    contentRangeHeader,
  );
  const timelineOffsetMs = parseMediaFragmentOffsetMs(url);
  const urlHash = hashMediaUrl(url.href);
  const canonicalPath = `${url.origin}${url.pathname}`;
  const lastSegment = url.pathname.split("/").filter(Boolean).at(-1);
  const name =
    lastSegment && lastSegment.length <= 120
      ? lastSegment
      : url.hostname.slice(0, 80) || "audio";

  const vodManifestFormat =
    (isXmlManifest ? ("mpd" as const) : undefined) ??
    lookup(VOD_MANIFEST_MIME, mime) ??
    (ext ? lookup(VOD_MANIFEST_EXT, ext) : undefined);
  if (vodManifestFormat) {
    return {
      format: vodManifestFormat,
      kind: vodManifestFormat === "m3u8" ? "hls-manifest" : "dash-manifest",
      name,
      urlHash,
      canonicalPath,
      contentLength,
      timelineOffsetMs,
    };
  }

  const streamFormat =
    lookup(UNSUPPORTED_STREAM_MIME, mime) ??
    (ext ? lookup(UNSUPPORTED_STREAM_EXT, ext) : undefined);
  if (streamFormat) {
    return {
      format: streamFormat,
      kind: "unsupported-stream",
      name,
      urlHash,
      canonicalPath,
      contentLength,
      timelineOffsetMs,
      unsupportedReason: "segmented_stream",
    };
  }

  const standaloneFormat =
    lookup(STANDALONE_AUDIO_MIME, mime) ??
    (ext ? lookup(STANDALONE_AUDIO_EXT, ext) : undefined);
  const muxedFormat =
    lookup(MUXED_MEDIA_MIME, mime) ??
    (ext ? lookup(MUXED_MEDIA_EXT, ext) : undefined);

  if (
    (standaloneFormat ||
      muxedFormat ||
      mime === "application/octet-stream" ||
      mime === "") &&
    isSegmentedMediaRequestUrl(url)
  ) {
    return {
      format: standaloneFormat ?? muxedFormat ?? "unknown",
      kind: "unsupported-stream",
      name,
      urlHash,
      canonicalPath,
      contentLength,
      timelineOffsetMs,
      unsupportedReason: "segmented_stream",
    };
  }

  if (standaloneFormat) {
    return {
      format: standaloneFormat,
      kind: "standalone",
      name,
      urlHash,
      canonicalPath,
      contentLength,
      timelineOffsetMs,
    };
  }

  if (muxedFormat) {
    return {
      format: muxedFormat,
      kind: "muxed",
      name,
      urlHash,
      canonicalPath,
      contentLength,
      timelineOffsetMs,
    };
  }

  // Extensionless requests explicitly initiated by a `<video>` or `<audio>`
  // media element (webRequest type === "media" or Resource Timing initiatorType
  // "video" / "audio") with octet-stream or missing Content-Type are valid
  // candidates for direct inspection, unless they look like chunked MSE parts.
  const mediaInitiator =
    options.initiatorType === "media" ||
    options.initiatorType === "video" ||
    options.initiatorType === "audio";
  if (
    mediaInitiator &&
    !ext &&
    (mime === "" || mime === "application/octet-stream")
  ) {
    return {
      format: "unknown",
      kind: options.initiatorType === "audio" ? "standalone" : "muxed",
      name,
      urlHash,
      canonicalPath,
      contentLength,
      timelineOffsetMs,
    };
  }

  return null;
}

/**
 * Describes a media element's own HTTP(S) source. The element already plays
 * it as one file, so a URL without a known extension is still usable media, and
 * so is one that looks like a request for a part of a stream.
 */
export function describeVideoElementMedia(
  urlString: string,
): DetectedAudioCandidate | null {
  const detected = detectAudioResource(urlString);
  if (detected && detected.kind !== "unsupported-stream") return detected;
  if (urlString.length > MAX_AUDIO_URL_LENGTH || !webOrigin(urlString)) {
    return null;
  }
  const url = new URL(urlString);
  return {
    format: detected?.format ?? "unknown",
    kind: "muxed",
    name:
      url.pathname.split("/").filter(Boolean).at(-1)?.slice(0, 120) ||
      url.hostname.slice(0, 80),
    urlHash: hashMediaUrl(url.href),
    canonicalPath: `${url.origin}${url.pathname}`,
    contentLength: null,
    timelineOffsetMs: parseMediaFragmentOffsetMs(url),
  };
}
