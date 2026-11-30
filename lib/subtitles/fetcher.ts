import type { SubtitleContent, SubtitleFormat } from "../../types/subtitle";
import { isSafeSubtitleMime, webOrigin } from "../permissions";
import { detectSubtitle, filenameFor } from "./detector";

export const MAX_BYTES = 2 * 1024 * 1024;
export const TIMEOUT_MS = 10_000;

export async function fetchSubtitle(
  url: string,
  name: string,
  format: SubtitleFormat,
  externalSignal?: AbortSignal,
): Promise<SubtitleContent> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("invalidUrl");
  }
  if (!webOrigin(parsed.href))
    throw new Error("invalidUrl");
  const controller = new AbortController();
  const cancel = () => controller.abort();
  externalSignal?.addEventListener("abort", cancel, { once: true });
  if (externalSignal?.aborted) cancel();
  const timer = setTimeout(cancel, TIMEOUT_MS);
  try {
    if (controller.signal.aborted) throw new Error("subtitleUnavailable");
    const response = await fetch(parsed.href, {
      method: "GET",
      referrerPolicy: "no-referrer",
      credentials: "omit",
      redirect: "error",
      signal: controller.signal,
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`http${response.status}`);
    if (response.status !== 200) throw new Error("requestFailed");
    const contentType = response.headers.get("content-type") ?? "";
    if (
      !isSafeSubtitleMime(contentType) ||
      !detectSubtitle(parsed.href, contentType)
    ) {
      await response.body?.cancel();
      throw new Error("requestFailed");
    }
    const contentLength = Number(response.headers.get("content-length") ?? 0);
    if (contentLength > MAX_BYTES) throw new Error("responseTooLarge");
    if (!response.body) throw new Error("requestFailed");
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > MAX_BYTES) {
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
    let binary = "";
    for (let index = 0; index < bytes.length; index += 0x8000)
      binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    const text = new TextDecoder().decode(bytes);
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
