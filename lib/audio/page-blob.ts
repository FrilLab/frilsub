import type { AudioEntry } from "../../types/audio";
import type { VideoPlayer } from "../video/players";
import { type AuthorizedByteReader, assertReadableMedia } from "./range-reader";

/**
 * A `blob:` address is either a file the page holds or a stream it feeds piece
 * by piece. Both look the same; only a file answers when it is read.
 */

/** Largest part handed over at once; it travels as text between processes. */
export const MAX_PAGE_BLOB_READ_BYTES = 4 * 1024 * 1024;
const HEAD_BYTES = 256 * 1024;

export interface PageBlobPart {
  readonly size: number;
  readonly base64: string;
}

export function createPageBlobEntry(
  player: VideoPlayer,
  pageOrigin: string,
  size: number,
): AudioEntry | null {
  if (!player.srcHash) return null;
  const origin = player.frameOrigin ?? pageOrigin;
  return {
    id: crypto.randomUUID(),
    // Never requested: the page reads its own file. It only names the origin.
    url: `${origin}/#frilsub-blob-${player.frameId ?? 0}-${player.srcHash}`,
    urlHash: player.srcHash,
    name: new URL(origin).hostname,
    format: "unknown",
    kind: "page-blob",
    contentType: "",
    contentLength: size,
    timelineOffsetMs: 0,
    detectedAt: Date.now(),
    pageOrigin,
    frameId: player.frameId ?? 0,
  };
}

// Serialized by Chrome; keep this function 100% self-contained in the isolated world.
export async function readBlobInDocument(
  expectedOrigin: string,
  srcHash: string,
  start: number,
  end: number,
): Promise<PageBlobPart | null> {
  if (location.origin !== expectedOrigin) return null;
  const scope = globalThis as typeof globalThis & {
    __frilsubPlayers?: { blobs?: Map<string, string> };
  };
  const url = scope.__frilsubPlayers?.blobs?.get(srcHash);
  if (!url?.startsWith("blob:")) return null;
  try {
    const response = await fetch(url, {
      headers: { Range: `bytes=${start}-${end - 1}` },
    });
    if (response.status === 206) {
      const total = /^bytes \d+-\d+\/(\d+)$/.exec(
        response.headers.get("content-range") ?? "",
      )?.[1];
      if (!total) {
        await response.body?.cancel();
        return null;
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      let text = "";
      for (let at = 0; at < bytes.length; at += 0x8000) {
        text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
      }
      return { size: Number(total), base64: btoa(text) };
    }
    if (response.status === 200) {
      // Chrome often answers `fetch("blob:...")` with 200 OK even when Range
      // is requested. Slice the Blob locally so only [start, end) is encoded.
      const blob = await response.blob();
      if (!blob.size) return null;
      const clampedStart = Math.max(0, Math.min(start, blob.size));
      const clampedEnd = Math.max(clampedStart, Math.min(end, blob.size));
      const bytes = new Uint8Array(
        await blob.slice(clampedStart, clampedEnd).arrayBuffer(),
      );
      let text = "";
      for (let at = 0; at < bytes.length; at += 0x8000) {
        text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
      }
      return { size: blob.size, base64: btoa(text) };
    }
    await response.body?.cancel();
    return null;
  } catch {
    // A stream, or a file the page has already let go of.
    return null;
  }
}

/** Reads the file behind a player's own `blob:` address in parts. */
export async function openPageBlobReader(
  readPart: (start: number, end: number) => Promise<PageBlobPart | null>,
  signal?: AbortSignal,
): Promise<AuthorizedByteReader> {
  const request = async (start: number, end: number) => {
    if (signal?.aborted) throw new Error("audioCancelled");
    const part = await readPart(start, end);
    if (signal?.aborted) throw new Error("audioCancelled");
    if (!part) throw new Error("audioUnavailable");
    const text = atob(part.base64);
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i);
    return { size: part.size, bytes };
  };
  const first = await request(0, HEAD_BYTES);
  assertReadableMedia(first.bytes);
  let head: Uint8Array | null = first.bytes;
  return {
    size: first.size,
    ranged: first.bytes.byteLength < first.size,
    validator: "",
    async read(start, end) {
      if (!head) throw new Error("audioCancelled");
      const stop = Math.min(end, first.size);
      if (stop <= head.byteLength) return head.slice(start, stop);
      const bytes = new Uint8Array(Math.max(0, stop - start));
      for (let at = start; at < stop; at += MAX_PAGE_BLOB_READ_BYTES) {
        const to = Math.min(stop, at + MAX_PAGE_BLOB_READ_BYTES);
        const part = await request(at, to);
        if (part.size !== first.size || part.bytes.byteLength !== to - at) {
          throw new Error("audioUnavailable");
        }
        bytes.set(part.bytes, at - start);
      }
      return bytes;
    },
    release() {
      head?.fill(0);
      head = null;
    },
  };
}
