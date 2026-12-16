import { normalizeLanguageTag, primaryLanguageSubtag } from "./capability";

export const DEFAULT_TARGET_LANGUAGE = "ko" as const;
const TARGET_LANGUAGE_STORAGE_KEY = "preferredTargetLanguage";

/**
 * Curated Chrome Translator API language catalog, distinct from the Whisper
 * speech catalog and the extension's EN/KO/JA UI locales.
 *
 * Includes explicit script variants (`zh-Hans`, `zh-Hant`) so script distinctions
 * are preserved instead of blindly stripped.
 */
export const TRANSLATION_CATALOG_LANGUAGES: readonly string[] = [
  "ko",
  "en",
  "ja",
  "es",
  "fr",
  "de",
  "pt",
  "zh-Hans",
  "zh-Hant",
  "it",
  "ru",
  "ar",
  "hi",
  "vi",
  "th",
  "id",
  "tr",
  "pl",
  "nl",
  "uk",
  "sv",
  "cs",
  "ro",
  "da",
  "fi",
  "el",
  "he",
  "hu",
  "no",
  "bg",
  "hr",
  "sk",
  "sl",
  "bn",
  "ta",
  "te",
  "ur",
  "mr",
  "kn",
  "ml",
  "gu",
  "pa",
] as const;

const REGION_TO_SCRIPT: Readonly<Record<string, string>> = {
  "zh-cn": "zh-Hans",
  "zh-sg": "zh-Hans",
  "zh-hans": "zh-Hans",
  "zh-tw": "zh-Hant",
  "zh-hk": "zh-Hant",
  "zh-mo": "zh-Hant",
  "zh-hant": "zh-Hant",
};

const BCP47_SCRIPT_PATTERN = /^[a-zA-Z]{4}$/;

/**
 * Extracts an explicit BCP-47 script subtag (e.g. `Hans`, `Hant`, `Latn`, `Cyrl`)
 * or infers Chinese script from standard regional tags (`zh-CN`, `zh-TW`, `zh-HK`).
 */
export function extractLanguageScript(tag: string): string | null {
  const canonical = normalizeLanguageTag(tag);
  if (!canonical) return null;
  const parts = canonical.split("-");
  const primary = (parts[0] ?? "").toLowerCase();
  for (let i = 1; i < parts.length; i += 1) {
    const part = parts[i] ?? "";
    if (BCP47_SCRIPT_PATTERN.test(part)) {
      return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
    }
  }
  if (primary === "zh" && parts[1]) {
    const mapped = REGION_TO_SCRIPT[`zh-${parts[1].toLowerCase()}`];
    if (mapped) return mapped.split("-")[1] ?? null;
  }
  return null;
}

/**
 * Normalizes a BCP-47 tag for translation selection while preserving meaningful
 * script subtags (e.g. `zh-Hant`, `zh-Hans`, `sr-Latn`) instead of blindly
 * stripping them down to the primary language subtag.
 */
export function normalizeTranslationLanguageTag(raw: string): string | null {
  const canonical = normalizeLanguageTag(raw);
  if (!canonical) return null;
  const lower = canonical.toLowerCase();
  const mappedRegion = REGION_TO_SCRIPT[lower];
  if (mappedRegion) return mappedRegion;
  const primary = primaryLanguageSubtag(canonical);
  const script = extractLanguageScript(canonical);
  if (script) {
    return `${primary}-${script}`;
  }
  return primary;
}

/**
 * Checks whether two BCP-47 language tags represent the same translation
 * language. Preserves script distinctions (`zh-Hans` vs `zh-Hant` are NOT the
 * same language, whereas `en-US` and `en` ARE the same language).
 */
export function areSameTranslationLanguage(a: string, b: string): boolean {
  const normA = normalizeLanguageTag(a);
  const normB = normalizeLanguageTag(b);
  if (!normA || !normB) return false;
  const primaryA = primaryLanguageSubtag(normA);
  const primaryB = primaryLanguageSubtag(normB);
  if (primaryA !== primaryB) return false;

  const scriptA = extractLanguageScript(normA);
  const scriptB = extractLanguageScript(normB);
  if (scriptA && scriptB) {
    return scriptA === scriptB;
  }
  // If one specifies an explicit script and the other doesn't (e.g. `zh` vs `zh-Hant`),
  // treat them as distinct only when the explicit script is non-default (`Hant` for `zh`).
  if (scriptA || scriptB) {
    const present = scriptA ?? scriptB;
    if (primaryA === "zh" && present === "Hant") return false;
  }
  return true;
}

export function formatTranslationLanguageLabel(
  tag: string,
  uiLocale?: string,
): string {
  const canonical = normalizeTranslationLanguageTag(tag) ?? tag.trim();
  if (!canonical) return tag;
  const locale =
    uiLocale ||
    (typeof chrome !== "undefined" &&
    typeof chrome.i18n?.getUILanguage === "function"
      ? chrome.i18n.getUILanguage()
      : "en");
  try {
    if (
      typeof Intl !== "undefined" &&
      typeof Intl.DisplayNames === "function"
    ) {
      const formatter = new Intl.DisplayNames([locale], { type: "language" });
      const resolved = formatter.of(canonical);
      if (resolved && resolved.toLowerCase() !== canonical.toLowerCase()) {
        return resolved;
      }
    }
  } catch {
    // Fall back to canonical tag.
  }
  return canonical;
}

export async function getSessionTargetLanguage(): Promise<string> {
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      const localData = await chrome.storage.local.get(
        TARGET_LANGUAGE_STORAGE_KEY,
      );
      const localSaved = localData[TARGET_LANGUAGE_STORAGE_KEY];
      if (typeof localSaved === "string") {
        const normalized = normalizeTranslationLanguageTag(localSaved);
        if (normalized) return normalized;
      }
    }
    if (typeof chrome !== "undefined" && chrome.storage?.session) {
      const data = await chrome.storage.session.get(
        TARGET_LANGUAGE_STORAGE_KEY,
      );
      const saved = data[TARGET_LANGUAGE_STORAGE_KEY];
      if (typeof saved === "string") {
        const normalized = normalizeTranslationLanguageTag(saved);
        if (normalized) return normalized;
      }
    }
  } catch {
    // Fall back to default target language.
  }
  return DEFAULT_TARGET_LANGUAGE;
}

export async function saveSessionTargetLanguage(tag: string): Promise<void> {
  const normalized = normalizeTranslationLanguageTag(tag);
  if (!normalized) return;
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      await chrome.storage.local.set({
        [TARGET_LANGUAGE_STORAGE_KEY]: normalized,
      });
    }
    if (typeof chrome !== "undefined" && chrome.storage?.session) {
      await chrome.storage.session.set({
        [TARGET_LANGUAGE_STORAGE_KEY]: normalized,
      });
    }
  } catch {
    // Ignore storage failures in non-extension test environments.
  }
}
