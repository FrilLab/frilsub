import type { SubtitleContent, SubtitleFormat } from "../../types/subtitle";
import { isSafeSubtitleMime, webOrigin } from "../permissions";
import { detectSubtitle, filenameFor } from "./detector";
import { mimeType } from "./formats";
import {
  isHlsPlaylist,
  joinHlsSubtitleSegments,
  parseHlsSubtitlePlaylist,
} from "./hls-subtitles";
import { decodeSubtitleBytes } from "./text-encoding";

export const MAX_BYTES = 2 * 1024 * 1024;
export const TIMEOUT_MS = 10_000;
/** All parts of one subtitle stream together. */
const STREAM_TIMEOUT_MS = 90_000;
const PARALLEL_SEGMENTS = 6;
const PLAYLIST_MIME =
  /^(?:application\/(?:vnd\.apple\.mpegurl|x-mpegurl|mpegurl)|audio\/(?:x-)?mpegurl)$/;

export interface FetchSubtitleOptions {
  /** Asked for every address that a file or a redirect leads to. */
  readonly authorizeUrl?: (url: string) => Promise<boolean>;
  /** Helps to read files older than UTF-8. */
  readonly language?: string;
  /** Verified segment URLs discovered after parsing an HLS subtitle playlist. */
  readonly onPlaylistSegments?: (
    urls: readonly string[],
  ) => void | Promise<void>;
}

interface Part {
  readonly url: string;
  readonly contentType: string;
  readonly bytes: Uint8Array;
}

/**
 * Whether trying the same file again is pointless. A slow or overloaded server
 * and a lost connection say nothing about the file.
 */
export function isPermanentFetchFailure(error: unknown): boolean {
  const key = error instanceof Error ? error.message : "";
  return /^http4\d\d$/.test(key)
    ? !["http408", "http425", "http429"].includes(key)
    : ["invalidUrl", "requestFailed", "responseTooLarge"].includes(key);
}

async function readPart(
  url: string,
  signal: AbortSignal,
  options: FetchSubtitleOptions,
  accepts: (contentType: string, url: string) => boolean,
  maxBytes: number,
): Promise<Part> {
  if (!webOrigin(url)) throw new Error("invalidUrl");
  const timeout = new AbortController();
  const cancel = () => timeout.abort();
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) cancel();
  const timer = setTimeout(cancel, TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: "GET",
      referrerPolicy: "no-referrer",
      credentials: "omit",
      redirect: "follow",
      signal: timeout.signal,
      cache: "no-store",
    });
    const finalUrl = response.url || url;
    if (finalUrl !== url) {
      const refusal = !webOrigin(finalUrl)
        ? "invalidUrl"
        : options.authorizeUrl && !(await options.authorizeUrl(finalUrl))
          ? "permissionDenied"
          : null;
      if (refusal) {
        await response.body?.cancel();
        throw new Error(refusal);
      }
    }
    if (!response.ok) throw new Error(`http${response.status}`);
    if (response.status !== 200) throw new Error("requestFailed");
    const contentType = response.headers.get("content-type") ?? "";
    if (!accepts(contentType, finalUrl)) {
      await response.body?.cancel();
      throw new Error("requestFailed");
    }
    const contentLength = Number(response.headers.get("content-length") ?? 0);
    if (contentLength > maxBytes) {
      await response.body?.cancel();
      throw new Error("responseTooLarge");
    }
    if (!response.body) throw new Error("requestFailed");
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes) {
        await reader.cancel();
        throw new Error("responseTooLarge");
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { url: finalUrl, contentType, bytes };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

/** Reads all parts of a recorded HLS subtitle stream as one WebVTT file. */
async function readSubtitleStream(
  playlist: string,
  playlistUrl: string,
  signal: AbortSignal,
  options: FetchSubtitleOptions,
): Promise<string> {
  const segments = parseHlsSubtitlePlaylist(playlist, playlistUrl);
  const origins = new Map<string, Promise<boolean>>();
  for (const { url } of segments) {
    const origin = webOrigin(url);
    if (!origin) throw new Error("invalidUrl");
    if (options.authorizeUrl && !origins.has(origin)) {
      origins.set(origin, options.authorizeUrl(url));
    }
  }
  if ((await Promise.all(origins.values())).includes(false)) {
    throw new Error("permissionDenied");
  }
  await options.onPlaylistSegments?.(segments.map(({ url }) => url));
  const texts: string[] = new Array(segments.length).fill("");
  let next = 0;
  let received = 0;
  const failed = new AbortController();
  const stop = () => failed.abort();
  signal.addEventListener("abort", stop, { once: true });
  const work = async () => {
    while (next < segments.length && !failed.signal.aborted) {
      const index = next;
      next += 1;
      const part = await readPart(
        segments[index]?.url ?? "",
        failed.signal,
        options,
        (type) => isSafeSubtitleMime(type),
        MAX_BYTES,
      );
      received += part.bytes.byteLength;
      if (received > MAX_BYTES) throw new Error("responseTooLarge");
      texts[index] = decodeSubtitleBytes(part.bytes, {
        contentType: part.contentType,
        ...(options.language ? { language: options.language } : {}),
      });
    }
  };
  try {
    await Promise.all(
      Array.from({ length: PARALLEL_SEGMENTS }, () =>
        work().catch((error: unknown) => {
          stop();
          throw error;
        }),
      ),
    );
  } finally {
    signal.removeEventListener("abort", stop);
  }
  if (signal.aborted) throw new DOMException("Aborted", "AbortError");
  return joinHlsSubtitleSegments(segments, texts);
}

export async function fetchSubtitle(
  url: string,
  name: string,
  format: SubtitleFormat,
  externalSignal?: AbortSignal,
  options: FetchSubtitleOptions = {},
): Promise<SubtitleContent> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("invalidUrl");
  }
  if (!webOrigin(parsed.href)) throw new Error("invalidUrl");
  if (externalSignal?.aborted) throw new Error("subtitleUnavailable");
  const controller = new AbortController();
  const cancel = () => controller.abort();
  externalSignal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, STREAM_TIMEOUT_MS);
  try {
    let {
      bytes,
      contentType,
      url: finalUrl,
    } = await readPart(
      parsed.href,
      controller.signal,
      options,
      (type, from) =>
        PLAYLIST_MIME.test(mimeType(type)) ||
        (isSafeSubtitleMime(type) &&
          // What the page or a stream declares as subtitles needs no other
          // evidence; its address often has no file extension.
          (format !== "unknown" ||
            detectSubtitle(parsed.href, type) !== null ||
            detectSubtitle(from, type) !== null)),
      MAX_BYTES,
    );
    let text = decodeSubtitleBytes(bytes, {
      contentType,
      ...(options.language ? { language: options.language } : {}),
    });
    if (isHlsPlaylist(text)) {
      text = await readSubtitleStream(
        text,
        finalUrl,
        controller.signal,
        options,
      );
      // There is no single original; this is what all of its parts contain.
      bytes = new TextEncoder().encode(text);
      contentType = "text/vtt";
    } else if (PLAYLIST_MIME.test(mimeType(contentType))) {
      throw new Error("requestFailed");
    }
    let binary = "";
    for (let index = 0; index < bytes.length; index += 0x8000)
      binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    return {
      text,
      base64: btoa(binary),
      contentType,
      filename: filenameFor(name, format, contentType),
    };
  } catch (error) {
    if (externalSignal?.aborted) throw new Error("subtitleUnavailable");
    if (error instanceof DOMException && error.name === "AbortError")
      throw new Error("timeout");
    throw error;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", cancel);
  }
}
