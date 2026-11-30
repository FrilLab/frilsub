import type { SubtitleContent, SubtitleFormat } from "../../types/subtitle";
import { filenameFor } from "./detector";

export const MAX_BYTES = 2 * 1024 * 1024;
export const TIMEOUT_MS = 10_000;

export async function fetchSubtitle(
  url: string,
  name: string,
  format: SubtitleFormat,
): Promise<SubtitleContent> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("invalidUrl");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:")
    throw new Error("invalidUrl");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(parsed.href, {
      credentials: "omit",
      redirect: "error",
      signal: controller.signal,
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`http${response.status}`);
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
    const contentType = response.headers.get("content-type") ?? "";
    const text = new TextDecoder().decode(bytes);
    return {
      text,
      base64: btoa(binary),
      contentType,
      filename: filenameFor(name, format, contentType),
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError")
      throw new Error("timeout");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
