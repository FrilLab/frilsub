import { webOrigin } from "../permissions";
import { MAX_AUDIO_INPUT_BYTES } from "../stt-poc/audio";
import { mimeType } from "../subtitles/formats";
import {
  hasMp4ProtectionBoxes,
  isKnownNonMediaText,
  offsetOfLateMp4Index,
} from "./media-payload";

export const RANGE_REQUEST_TIMEOUT_MS = 30_000;
const HEAD_BYTES = 256 * 1024;
const INDEX_BYTES = 512 * 1024;
const MAX_ATTEMPTS = 2;

export interface AuthorizedByteReader {
  readonly size: number;
  /** False when the server ignored Range and a small file was buffered whole. */
  readonly ranged: boolean;
  /** ETag/Last-Modified validator; identifies the representation, not the URL. */
  readonly validator: string;
  read(start: number, end: number): Promise<Uint8Array>;
  release(): void;
}

export interface ByteReaderOptions {
  readonly signal?: AbortSignal;
  readonly authorizeUrl: (url: string) => Promise<boolean>;
  readonly fetchImpl?: typeof fetch;
}

interface RangeResponse {
  readonly status: 200 | 206;
  readonly bytes: Uint8Array;
  readonly total: number;
  readonly validator: string;
}

export function parseContentRange(
  value: string | null,
): { start: number; end: number; total: number } | null {
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(value?.trim() ?? "");
  if (!match) return null;
  const [start, end, total] = [match[1], match[2], match[3]].map(Number);
  if (start === undefined || end === undefined || total === undefined) {
    return null;
  }
  return Number.isSafeInteger(total) && start <= end && end < total
    ? { start, end, total }
    : null;
}

/** Refuses content that is not media, or is encrypted, from its first bytes. */
export function assertReadableMedia(head: Uint8Array): void {
  if (isKnownNonMediaText(head)) throw new Error("mediaNotAudio");
  if (hasMp4ProtectionBoxes(head)) throw new Error("audioUnsupportedDrm");
}

async function readBody(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array> {
  if (!response.body) throw new Error("audioUnavailable");
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel();
      throw new Error("audioTooLarge");
    }
    parts.push(value);
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return bytes;
}

/**
 * Opens one authorized recorded media file for random access. Requests carry no
 * credentials or referrer. Host access is checked before each request and again
 * on the final URL after redirects, so revocation stops further reads.
 */
export async function openAuthorizedByteReader(
  url: string,
  options: ByteReaderOptions,
): Promise<AuthorizedByteReader> {
  if (!webOrigin(url)) throw new Error("invalidUrl");
  const fetchImpl = options.fetchImpl ?? fetch;

  const requestOnce = async (
    start: number,
    end: number,
  ): Promise<RangeResponse> => {
    if (!(await options.authorizeUrl(url))) throw new Error("permissionDenied");
    const controller = new AbortController();
    let timedOut = false;
    const onAbort = () => controller.abort();
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) onAbort();
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, RANGE_REQUEST_TIMEOUT_MS);
    try {
      const response = await fetchImpl(url, {
        method: "GET",
        referrerPolicy: "no-referrer",
        credentials: "omit",
        redirect: "follow",
        cache: "no-store",
        headers: { Range: `bytes=${start}-${end - 1}` },
        signal: controller.signal,
      });
      const reject = async (key: string): Promise<never> => {
        await response.body?.cancel();
        throw new Error(key);
      };
      const finalUrl = response.url || url;
      if (!webOrigin(finalUrl)) return await reject("invalidUrl");
      if (finalUrl !== url && !(await options.authorizeUrl(finalUrl))) {
        return await reject("permissionDenied");
      }
      const validator =
        response.headers.get("etag") ??
        response.headers.get("last-modified") ??
        "";

      const mime = mimeType(response.headers.get("content-type") ?? "");
      if (response.status === 206) {
        const range = parseContentRange(response.headers.get("content-range"));
        if (!range || range.start !== start || range.end >= end) {
          return await reject("audioUnsupportedStream");
        }
        const length = range.end - range.start + 1;
        const bytes = await readBody(response, length);
        if (bytes.byteLength !== length) throw new Error("audioUnavailable");
        return { status: 206, bytes, total: range.total, validator };
      }
      if (response.status !== 200) {
        return await reject(`http${response.status}`);
      }
      // An error page or an image, sent in place of the media.
      if (/^(?:text\/html|application\/json|image\/.+)$/.test(mime)) {
        return await reject("mediaNotAudio");
      }
      // Range ignored: only a small file may be buffered whole.
      const declared = Number(response.headers.get("content-length") ?? 0);
      if (declared > MAX_AUDIO_INPUT_BYTES) {
        return await reject("audioTooLarge");
      }
      const bytes = await readBody(response, MAX_AUDIO_INPUT_BYTES);
      if (bytes.byteLength === 0) throw new Error("audioEmpty");
      if (
        declared > 0 &&
        !response.headers.get("content-encoding") &&
        bytes.byteLength !== declared
      ) {
        throw new Error("audioUnavailable");
      }
      return { status: 200, bytes, total: bytes.byteLength, validator };
    } catch (error) {
      if (options.signal?.aborted) throw new Error("audioCancelled");
      if (timedOut) throw new Error("timeout");
      // fetch() reports network and CORS failures as TypeError.
      if (error instanceof TypeError) throw new Error("audioUnavailable");
      throw error;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
    }
  };

  const request = async (
    start: number,
    end: number,
  ): Promise<RangeResponse> => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await requestOnce(start, end);
      } catch (error) {
        const key = error instanceof Error ? error.message : "";
        const transient =
          key === "audioUnavailable" ||
          key === "timeout" ||
          /^http5\d\d$/.test(key);
        if (!transient || attempt >= MAX_ATTEMPTS) throw error;
      }
    }
  };

  const first = await request(0, HEAD_BYTES);
  assertReadableMedia(first.bytes);
  let head: Uint8Array | null = first.bytes;
  const ranged = first.status === 206 && first.bytes.byteLength < first.total;
  // The index names the encryption, and may only come after the media data.
  const indexAt = ranged ? offsetOfLateMp4Index(first.bytes) : null;
  if (indexAt !== null && indexAt < first.total) {
    const index = await request(
      indexAt,
      Math.min(first.total, indexAt + INDEX_BYTES),
    ).catch((error: unknown) => {
      if (options.signal?.aborted) throw error;
      return null; // Reading the file itself will say what is wrong.
    });
    if (index?.status === 206 && hasMp4ProtectionBoxes(index.bytes)) {
      throw new Error("audioUnsupportedDrm");
    }
  }

  return {
    size: first.total,
    ranged,
    validator: first.validator,
    async read(start, end) {
      if (!head) throw new Error("audioCancelled");
      const stop = Math.min(end, first.total);
      if (stop <= head.byteLength) return head.slice(start, stop);
      let bytes: Uint8Array | null = null;
      let filled = 0;
      // Some servers answer with less than asked; the rest is asked for again.
      while (filled < stop - start) {
        const next = await request(start + filled, stop);
        if (
          next.total !== first.total ||
          next.validator !== first.validator ||
          next.bytes.byteLength === 0
        ) {
          // The resource changed mid-job.
          throw new Error("audioUnavailable");
        }
        // A small file may also be sent whole.
        if (next.status === 200) return next.bytes.slice(start, stop);
        if (next.bytes.byteLength === stop - start) return next.bytes;
        bytes ??= new Uint8Array(stop - start);
        bytes.set(next.bytes, filled);
        filled += next.bytes.byteLength;
      }
      return bytes ?? new Uint8Array(0);
    },
    release() {
      head?.fill(0);
      head = null;
    },
  };
}
