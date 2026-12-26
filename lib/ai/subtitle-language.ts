import { checkLanguageDetectorCapability } from "./capability";
import { normalizeTranslationLanguageTag } from "./languages";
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

/**
 * Tells the language with the detector that is part of every Chrome. Needs no
 * model and no click. Not available in offscreen documents.
 */
export async function detectLanguageWithoutModel(
  text: string,
): Promise<string | null> {
  const result = await new Promise<chrome.i18n.LanguageDetectionResult | null>(
    (resolve) => {
      try {
        chrome.i18n.detectLanguage(text, (found) => {
          resolve(chrome.runtime.lastError ? null : found);
        });
      } catch {
        resolve(null);
      }
    },
  );
  const best = result?.languages.reduce<{
    language: string;
    percentage: number;
  } | null>(
    (top, it) => (top && top.percentage >= it.percentage ? top : it),
    null,
  );
  return best && result?.isReliable && best.percentage >= 50
    ? normalizeTranslationLanguageTag(best.language)
    : null;
}

export async function detectSubtitleLanguage(
  text: string,
  options: {
    signal: AbortSignal;
    onStateChange?: (status: CapabilityStatus) => void;
    scope?: ChromeAIGlobalScope;
    /** Used where Chrome's detector is missing or not downloaded yet. */
    withoutModel?: (sample: string) => Promise<string | null>;
  },
): Promise<string | null> {
  const sample = languageSample(text);
  if (!sample || options.signal.aborted) return null;
  // Creating a detector that is not here yet would download it, which takes a
  // click that a job in the background never has.
  const { state } = await checkLanguageDetectorCapability(
    undefined,
    options.scope,
  );
  if (state !== "ready") {
    const found = (await options.withoutModel?.(sample)) ?? null;
    return options.signal.aborted ? null : found;
  }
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
    return best && best.confidence >= 0.5
      ? normalizeTranslationLanguageTag(best.language)
      : null;
  } finally {
    safeDestroy(prepared.instance);
  }
}
