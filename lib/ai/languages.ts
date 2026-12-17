import { normalizeLanguageTag, primaryLanguageSubtag } from "./capability";

export const DEFAULT_TARGET_LANGUAGE = "ko" as const;
export const DEFAULT_KOREAN_TARGET_LANGUAGE = "en" as const;
const TARGET_LANGUAGE_STORAGE_KEY = "preferredTargetLanguage";
const PREFERENCES_BY_SOURCE_KEY = "translationPreferencesBySource";

export interface TranslationLanguagePreferences {
  readonly globalTarget: string;
  readonly bySource: Readonly<Record<string, string>>;
}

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

/**
 * Resolves the effective source language in strict priority order:
 * 1. Explicit user-selected source language.
 * 2. Reliable subtitle track language metadata.
 * 3. Automatically detected subtitle or speech language.
 * 4. Empty string ("") when unknown.
 */
export function resolveSourceLanguage(params: {
  readonly explicitSourceLanguage?: string | null | undefined;
  readonly trackLanguage?: string | null | undefined;
  readonly detectedSourceLanguage?: string | null | undefined;
}): string {
  for (const candidate of [
    params.explicitSourceLanguage,
    params.trackLanguage,
    params.detectedSourceLanguage,
  ]) {
    if (typeof candidate === "string" && candidate.trim()) {
      const normalized = normalizeTranslationLanguageTag(candidate);
      if (normalized) return normalized;
    }
  }
  return "";
}

/**
 * Resolves the effective target language in strict priority order:
 * 1. Explicit user selection for the current track.
 * 2. Previously saved translation preference for the resolved source language.
 * 3. Global preferred target language, when different from the source.
 * 4. Korean ("ko") as the default target for non-Korean sources.
 * 5. English ("en") as the default target for Korean sources.
 */
export function resolveDefaultTargetLanguage(params: {
  readonly explicitTargetLanguage?: string | null | undefined;
  readonly resolvedSourceLanguage?: string | null | undefined;
  readonly preferencesBySource?:
    | Readonly<Record<string, string>>
    | null
    | undefined;
  readonly globalPreferredTarget?: string | null | undefined;
}): string {
  const normSource = params.resolvedSourceLanguage
    ? (normalizeTranslationLanguageTag(params.resolvedSourceLanguage) ?? "")
    : "";

  if (params.explicitTargetLanguage?.trim()) {
    const normExplicit = normalizeTranslationLanguageTag(
      params.explicitTargetLanguage,
    );
    if (normExplicit) return normExplicit;
  }

  if (normSource && params.preferencesBySource) {
    const savedForSource = params.preferencesBySource[normSource];
    if (savedForSource) {
      const normSaved = normalizeTranslationLanguageTag(savedForSource);
      if (normSaved && !areSameTranslationLanguage(normSource, normSaved)) {
        return normSaved;
      }
    }
  }

  if (params.globalPreferredTarget?.trim()) {
    const normGlobal = normalizeTranslationLanguageTag(
      params.globalPreferredTarget,
    );
    if (
      normGlobal &&
      (!normSource || !areSameTranslationLanguage(normSource, normGlobal))
    ) {
      return normGlobal;
    }
  }

  if (normSource && areSameTranslationLanguage(normSource, "ko")) {
    return DEFAULT_KOREAN_TARGET_LANGUAGE;
  }
  return DEFAULT_TARGET_LANGUAGE;
}

function sanitizePreferencesBySource(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== "string") continue;
    const normSrc = normalizeTranslationLanguageTag(k);
    const normTgt = normalizeTranslationLanguageTag(v);
    if (normSrc && normTgt && !areSameTranslationLanguage(normSrc, normTgt)) {
      out[normSrc] = normTgt;
    }
  }
  return out;
}

export async function getTranslationPreferences(): Promise<TranslationLanguagePreferences> {
  let globalTarget = "";
  let bySource: Record<string, string> = {};
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      const localData = await chrome.storage.local.get([
        TARGET_LANGUAGE_STORAGE_KEY,
        PREFERENCES_BY_SOURCE_KEY,
      ]);
      const localSaved = localData[TARGET_LANGUAGE_STORAGE_KEY];
      if (typeof localSaved === "string") {
        globalTarget = normalizeTranslationLanguageTag(localSaved) ?? "";
      }
      bySource = sanitizePreferencesBySource(
        localData[PREFERENCES_BY_SOURCE_KEY],
      );
    }
    if (
      !globalTarget &&
      typeof chrome !== "undefined" &&
      chrome.storage?.session
    ) {
      const data = await chrome.storage.session.get(
        TARGET_LANGUAGE_STORAGE_KEY,
      );
      const saved = data[TARGET_LANGUAGE_STORAGE_KEY];
      if (typeof saved === "string") {
        globalTarget = normalizeTranslationLanguageTag(saved) ?? "";
      }
    }
  } catch {
    // Fall back to defaults.
  }
  return {
    globalTarget: globalTarget || DEFAULT_TARGET_LANGUAGE,
    bySource,
  };
}

export async function saveSourceTargetPreference(
  sourceLanguage: string | null | undefined,
  targetLanguage: string,
): Promise<TranslationLanguagePreferences> {
  const normTarget = normalizeTranslationLanguageTag(targetLanguage);
  const current = await getTranslationPreferences();
  if (!normTarget) return current;
  const normSource = sourceLanguage
    ? (normalizeTranslationLanguageTag(sourceLanguage) ?? "")
    : "";
  const nextBySource: Record<string, string> = { ...current.bySource };
  if (normSource && !areSameTranslationLanguage(normSource, normTarget)) {
    nextBySource[normSource] = normTarget;
  }
  const next: TranslationLanguagePreferences = {
    globalTarget: normTarget,
    bySource: nextBySource,
  };
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      await chrome.storage.local.set({
        [TARGET_LANGUAGE_STORAGE_KEY]: normTarget,
        [PREFERENCES_BY_SOURCE_KEY]: nextBySource,
      });
    }
    if (typeof chrome !== "undefined" && chrome.storage?.session) {
      await chrome.storage.session.set({
        [TARGET_LANGUAGE_STORAGE_KEY]: normTarget,
      });
    }
  } catch {
    // Ignore storage failures in non-extension test environments.
  }
  return next;
}

export async function getSessionTargetLanguage(): Promise<string> {
  const prefs = await getTranslationPreferences();
  return prefs.globalTarget;
}

export async function saveSessionTargetLanguage(tag: string): Promise<void> {
  await saveSourceTargetPreference(null, tag);
}
