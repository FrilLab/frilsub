import { webOrigin } from "../permissions";
import { MAX_AUDIO_INPUT_BYTES } from "../stt-poc/audio";
import { detectAudioResource, isSupportedAudioResponseMime } from "./detector";

export const AUDIO_FETCH_TIMEOUT_MS = 30_000;

export interface FetchedAudioBuffer {
  readonly buffer: ArrayBuffer;
  readonly contentType: string;
  readonly byteLength: number;
}

/**
 * Fetches a user-selected authorized audio resource with strict origin,
 * credential-omission, redirect-rejection, timeout, and byte-limit controls.
 * Never logs URLs or signed query parameters.
 */
export async function fetchAudioResource(
  url: string,
  externalSignal?: AbortSignal,
  maxBytes = MAX_AUDIO_INPUT_BYTES,
): Promise<FetchedAudioBuffer> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("invalidUrl");
  }
  if (!webOrigin(parsed.href)) throw new Error("invalidUrl");

  const controller = new AbortController();
  let timedOut = false;
  const cancelExternal = () => controller.abort();
  externalSignal?.addEventListener("abort", cancelExternal, { once: true });
  if (externalSignal?.aborted) cancelExternal();

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, AUDIO_FETCH_TIMEOUT_MS);

  try {
    if (controller.signal.aborted) {
      throw new Error(timedOut ? "timeout" : "audioCancelled");
    }
    const response = await fetch(parsed.href, {
      method: "GET",
      referrerPolicy: "no-referrer",
      credentials: "omit",
      redirect: "error",
      signal: controller.signal,
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`http${response.status}`);
    if (response.status !== 200 && response.status !== 206) {
      throw new Error("requestFailed");
    }

    const contentType = response.headers.get("content-type") ?? "";
    const contentRange = response.headers.get("content-range") ?? undefined;
    const contentLengthHeader =
      response.headers.get("content-length") ?? undefined;
    const detected = detectAudioResource(
      parsed.href,
      contentType,
      contentLengthHeader,
      contentRange,
    );
    if (
      detected?.kind === "unsupported-stream" ||
      detected?.kind === "hls-manifest" ||
      detected?.kind === "dash-manifest"
    ) {
      await response.body?.cancel();
      throw new Error("audioUnsupportedStream");
    }
    if (!isSupportedAudioResponseMime(contentType)) {
      await response.body?.cancel();
      throw new Error("audioUnsupportedCodec");
    }

    // Reject incomplete or unverified byte-range 206 responses rather than
    // feeding partial chunks to offline audio decoding as complete files.
    let expectedTotalBytes: number | null = null;
    if (response.status === 206) {
      if (!contentRange) {
        await response.body?.cancel();
        throw new Error("audioUnsupportedStream");
      }
      const rangeMatch = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(
        contentRange.trim(),
      );
      if (!rangeMatch) {
        await response.body?.cancel();
        throw new Error("audioUnsupportedStream");
      }
      const rangeStart = Number(rangeMatch[1]);
      const rangeEnd = Number(rangeMatch[2]);
      const totalBytes = rangeMatch[3] === "*" ? null : Number(rangeMatch[3]);
      if (totalBytes !== null && totalBytes > maxBytes) {
        await response.body?.cancel();
        throw new Error("audioTooLarge");
      }
      if (rangeStart > 0 || totalBytes === null || rangeEnd + 1 < totalBytes) {
        await response.body?.cancel();
        throw new Error("audioUnsupportedStream");
      }
      expectedTotalBytes = totalBytes;
    }

    const headerLength = Number(contentLengthHeader ?? 0);
    if (Number.isFinite(headerLength) && headerLength > maxBytes) {
      await response.body?.cancel();
      throw new Error("audioTooLarge");
    }
    if (
      expectedTotalBytes === null &&
      Number.isSafeInteger(headerLength) &&
      headerLength > 0
    ) {
      expectedTotalBytes = headerLength;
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
        throw new Error("audioTooLarge");
      }
      chunks.push(value);
    }

    if (received === 0) throw new Error("audioEmpty");
    if (expectedTotalBytes !== null && received !== expectedTotalBytes) {
      throw new Error("audioUnsupportedStream");
    }

    const bytes = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }

    return {
      buffer: bytes.buffer,
      contentType,
      byteLength: received,
    };
  } catch (error) {
    if (externalSignal?.aborted) throw new Error("audioCancelled");
    if (
      timedOut ||
      (error instanceof DOMException && error.name === "AbortError")
    ) {
      throw new Error("timeout");
    }
    throw error;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", cancelExternal);
  }
}
