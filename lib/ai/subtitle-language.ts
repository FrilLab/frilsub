import { normalizeLanguageTag, primaryLanguageSubtag } from "./capability";
import {
  detectTextLanguage,
  prepareLanguageDetector,
  safeDestroy,
} from "./lifecycle";
import type { CapabilityStatus, ChromeAIGlobalScope } from "./types";

export function languageSample(text: string, max = 3000): string {
  const chars = Array.from(text.trim());
  if (chars.length <= max) return chars.join("");
  const size = Math.floor(max / 3);
  const middle = Math.floor(chars.length / 2);
  return [
    chars.slice(0, size),
    chars.slice(middle - Math.floor(size / 2), middle + Math.ceil(size / 2)),
    chars.slice(-size),
  ]
    .map((part) => part.join(""))
    .join("\n");
}

export async function detectSubtitleLanguage(
  text: string,
  options: {
    signal: AbortSignal;
    onStateChange?: (status: CapabilityStatus) => void;
    scope?: ChromeAIGlobalScope;
  },
): Promise<string | null> {
  const sample = languageSample(text);
  if (!sample || options.signal.aborted) return null;
  const prepared = await prepareLanguageDetector(undefined, options);
  if (!prepared.ok) {
    if (prepared.cancelled) return null;
    throw new Error(prepared.status.state);
  }
  try {
    let input = sample;
    const detector = prepared.instance;
    if (detector.measureInputUsage && typeof detector.inputQuota === "number") {
      while (
        input &&
        (await detector.measureInputUsage(input, { signal: options.signal })) >
          detector.inputQuota
      ) {
        input = Array.from(input)
          .slice(0, Math.floor(Array.from(input).length / 2))
          .join("");
      }
    }
    const candidates = await detectTextLanguage(detector, input, {
      signal: options.signal,
    });
    if (options.signal.aborted) return null;
    const best = candidates[0];
    const tag =
      best && best.confidence >= 0.5
        ? normalizeLanguageTag(best.language)
        : null;
    return tag ? primaryLanguageSubtag(tag) : null;
  } finally {
    safeDestroy(prepared.instance);
  }
}
