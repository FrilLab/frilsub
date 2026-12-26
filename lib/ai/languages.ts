import {
  DEFAULT_MEMO_SHORTCUT,
  type MemoShortcut,
  normalizeMemoShortcut,
} from "../memo-editor";
import { getUiLanguage } from "../ui-locale";
import { normalizeLanguageTag, primaryLanguageSubtag } from "./capability";

export const DEFAULT_TARGET_LANGUAGE = "ko" as const;
export const DEFAULT_KOREAN_TARGET_LANGUAGE = "en" as const;
const TARGET_LANGUAGE_STORAGE_KEY = "preferredTargetLanguage";
const PREFERENCES_BY_SOURCE_KEY = "translationPreferencesBySource";
const FIXED_TARGET_LANGUAGE_KEY = "fixedTargetLanguage";
const AUTO_DETECT_SOURCE_KEY = "autoDetectSourceLanguage";
const DEFAULT_SOURCE_LANGUAGE_KEY = "defaultSourceLanguage";
const AUTO_RELOAD_RECOVERY_KEY = "autoReloadRecovery";
const MEMO_SHORTCUT_KEY = "memoTranslateShortcut";
const RECENT_PAIRS_KEY = "recentTranslationPairs";
/** Pairs offered in Settings; also bounds how many are checked with Chrome. */
export const MAX_RELEVANT_TRANSLATION_PAIRS = 6;

export interface TranslationPair {
  readonly source: string;
  readonly target: string;
}

export interface TranslationLanguagePreferences {
  readonly globalTarget: string;
  readonly bySource: Readonly<Record<string, string>>;
  /** Explicitly configured fixed default target language from Settings, or null for per-source/default behavior. */
  readonly fixedTarget: string | null;
  readonly autoDetectSource: boolean;
  readonly defaultSourceLanguage: string;
  readonly autoReloadRecovery: boolean;
  /** Pairs the user chose or prepared, newest first. Says nothing about whether
   *  Chrome still has their model. */
  readonly recentPairs: readonly TranslationPair[];
  readonly memoShortcut: MemoShortcut;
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
  "lt",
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

const displayNames = new Map<string, Intl.DisplayNames>();
function languageDisplayNames(locale: string): Intl.DisplayNames {
  let names = displayNames.get(locale);
  if (!names) {
    names = new Intl.DisplayNames([locale], { type: "language" });
    displayNames.set(locale, names);
  }
  return names;
}

export function formatTranslationLanguageLabel(
  tag: string,
  uiLocale?: string,
): string {
  const canonical = normalizeTranslationLanguageTag(tag) ?? tag.trim();
  if (!canonical) return tag;
  const locale = uiLocale || getUiLanguage();
  try {
    if (
      typeof Intl !== "undefined" &&
      typeof Intl.DisplayNames === "function"
    ) {
      const resolved = languageDisplayNames(locale).of(canonical);
      if (resolved && resolved.toLowerCase() !== canonical.toLowerCase()) {
        return resolved;
      }
    }
  } catch {
    // Fall back to canonical tag.
  }
  return canonical;
}

/** Compact code for a closed selector; keeps a script that tells two apart. */
export function shortLanguageCode(tag: string): string {
  const [primary = tag, ...rest] = (
    normalizeTranslationLanguageTag(tag) ?? tag
  ).split("-");
  return [primary.toUpperCase(), ...rest].join("-");
}

export interface TranslationLanguageOption {
  readonly code: string;
  /** Name in the app's display language. */
  readonly label: string;
  readonly short: string;
}

/**
 * Every selectable translation language, named and sorted in the display
 * language. The popup, Settings and the floating panel all list these.
 */
export function translationLanguageOptions(
  extraCodes: readonly string[] = [],
): TranslationLanguageOption[] {
  const codes = new Set(
    [...TRANSLATION_CATALOG_LANGUAGES, ...extraCodes].filter(Boolean),
  );
  return Array.from(codes, (code) => ({
    code,
    label: formatTranslationLanguageLabel(code),
    short: shortLanguageCode(code),
  })).sort((a, b) => a.label.localeCompare(b.label, getUiLanguage()));
}

/**
 * Whether two tags name the same spoken language. Scripts are only a matter of
 * writing: speech recognized as `zh` is what `zh-Hant` and `zh-Hans` ask for.
 */
export function isSameSpokenLanguage(a: string, b: string): boolean {
  const normA = normalizeLanguageTag(a);
  const normB = normalizeLanguageTag(b);
  return Boolean(
    normA &&
      normB &&
      primaryLanguageSubtag(normA) === primaryLanguageSubtag(normB),
  );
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
 * 2. Explicitly configured fixed target language from Settings (takes
 *    precedence over remembered per-source targets and defaults; preserves
 *    same-language match so original subtitles display without unnecessary
 *    translation).
 * 3. Previously saved translation preference for the resolved source language.
 * 4. Global preferred target language, when different from the source.
 * 5. Korean ("ko") as the default target for non-Korean sources.
 * 6. English ("en") as the default target for Korean sources.
 */
export function resolveDefaultTargetLanguage(params: {
  readonly explicitTargetLanguage?: string | null | undefined;
  readonly fixedTargetLanguage?: string | null | undefined;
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

  if (params.fixedTargetLanguage?.trim()) {
    const normFixed = normalizeTranslationLanguageTag(
      params.fixedTargetLanguage,
    );
    if (normFixed) return normFixed;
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

function sanitizePairs(
  raw: unknown,
  limit = MAX_RELEVANT_TRANSLATION_PAIRS,
): TranslationPair[] {
  const pairs: TranslationPair[] = [];
  if (!Array.isArray(raw)) return pairs;
  for (const entry of raw as unknown[]) {
    if (pairs.length === limit) break;
    const { source, target } = (entry ?? {}) as Partial<TranslationPair>;
    if (typeof source !== "string" || typeof target !== "string") continue;
    const src = normalizeTranslationLanguageTag(source);
    const tgt = normalizeTranslationLanguageTag(target);
    if (
      src &&
      tgt &&
      !areSameTranslationLanguage(src, tgt) &&
      !pairs.some((pair) => pair.source === src && pair.target === tgt)
    ) {
      pairs.push({ source: src, target: tgt });
    }
  }
  return pairs;
}

/** The few pairs worth checking with Chrome: in use, then chosen before. */
export function relevantTranslationPairs(
  preferences: Pick<TranslationLanguagePreferences, "recentPairs" | "bySource">,
  current?: TranslationPair,
): TranslationPair[] {
  return sanitizePairs([
    ...(current ? [current] : []),
    ...preferences.recentPairs,
    ...Object.entries(preferences.bySource).map(([source, target]) => ({
      source,
      target,
    })),
  ]);
}

/** Remembers a pair for Settings, without changing any language in use. */
export async function rememberTranslationPair(
  source: string,
  target: string,
): Promise<TranslationLanguagePreferences> {
  const current = await getTranslationPreferences();
  const recentPairs = sanitizePairs([
    { source, target },
    ...current.recentPairs,
  ]);
  try {
    await chrome.storage.local.set({ [RECENT_PAIRS_KEY]: recentPairs });
  } catch {
    // The pair is still usable; it is only not listed next time.
  }
  return { ...current, recentPairs };
}

export async function getTranslationPreferences(): Promise<TranslationLanguagePreferences> {
  let globalTarget = "";
  let bySource: Record<string, string> = {};
  let fixedTarget: string | null = null;
  let autoDetectSource = true;
  let defaultSourceLanguage = "";
  let autoReloadRecovery = false;
  let recentPairs: TranslationPair[] = [];
  let memoShortcut = DEFAULT_MEMO_SHORTCUT;
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      const localData = await chrome.storage.local.get([
        TARGET_LANGUAGE_STORAGE_KEY,
        PREFERENCES_BY_SOURCE_KEY,
        FIXED_TARGET_LANGUAGE_KEY,
        AUTO_DETECT_SOURCE_KEY,
        DEFAULT_SOURCE_LANGUAGE_KEY,
        AUTO_RELOAD_RECOVERY_KEY,
        RECENT_PAIRS_KEY,
        MEMO_SHORTCUT_KEY,
      ]);
      memoShortcut = normalizeMemoShortcut(localData[MEMO_SHORTCUT_KEY]);
      recentPairs = sanitizePairs(localData[RECENT_PAIRS_KEY]);
      const localSaved = localData[TARGET_LANGUAGE_STORAGE_KEY];
      if (typeof localSaved === "string") {
        globalTarget = normalizeTranslationLanguageTag(localSaved) ?? "";
      }
      bySource = sanitizePreferencesBySource(
        localData[PREFERENCES_BY_SOURCE_KEY],
      );
      const rawFixed = localData[FIXED_TARGET_LANGUAGE_KEY];
      if (typeof rawFixed === "string" && rawFixed.trim()) {
        fixedTarget = normalizeTranslationLanguageTag(rawFixed);
      }
      if (typeof localData[AUTO_DETECT_SOURCE_KEY] === "boolean") {
        autoDetectSource = localData[AUTO_DETECT_SOURCE_KEY];
      }
      const rawDefaultSrc = localData[DEFAULT_SOURCE_LANGUAGE_KEY];
      if (typeof rawDefaultSrc === "string" && rawDefaultSrc.trim()) {
        defaultSourceLanguage =
          normalizeTranslationLanguageTag(rawDefaultSrc) ?? "";
      }
      if (typeof localData[AUTO_RELOAD_RECOVERY_KEY] === "boolean") {
        autoReloadRecovery = localData[AUTO_RELOAD_RECOVERY_KEY];
      }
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
    globalTarget: fixedTarget || globalTarget || DEFAULT_TARGET_LANGUAGE,
    bySource,
    fixedTarget,
    autoDetectSource,
    defaultSourceLanguage,
    autoReloadRecovery,
    recentPairs,
    memoShortcut,
  };
}

export interface UserPreferencesPatch {
  readonly fixedTarget?: string | null;
  readonly autoDetectSource?: boolean;
  readonly defaultSourceLanguage?: string;
  readonly autoReloadRecovery?: boolean;
  readonly memoShortcut?: MemoShortcut;
}

export async function saveUserPreferences(
  patch: UserPreferencesPatch,
): Promise<TranslationLanguagePreferences> {
  const current = await getTranslationPreferences();
  const nextFixed =
    patch.fixedTarget === undefined
      ? current.fixedTarget
      : patch.fixedTarget
        ? normalizeTranslationLanguageTag(patch.fixedTarget)
        : null;
  const nextAutoDetect =
    patch.autoDetectSource === undefined
      ? current.autoDetectSource
      : Boolean(patch.autoDetectSource);
  const nextDefaultSource =
    patch.defaultSourceLanguage === undefined
      ? current.defaultSourceLanguage
      : patch.defaultSourceLanguage
        ? (normalizeTranslationLanguageTag(patch.defaultSourceLanguage) ?? "")
        : "";
  const nextAutoReload =
    patch.autoReloadRecovery === undefined
      ? current.autoReloadRecovery
      : Boolean(patch.autoReloadRecovery);
  const memoShortcut = patch.memoShortcut ?? current.memoShortcut;
  const nextGlobalTarget = nextFixed || current.globalTarget;
  const next: TranslationLanguagePreferences = {
    ...current,
    globalTarget: nextGlobalTarget,
    fixedTarget: nextFixed,
    autoDetectSource: nextAutoDetect,
    defaultSourceLanguage: nextDefaultSource,
    autoReloadRecovery: nextAutoReload,
    memoShortcut,
  };
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      await chrome.storage.local.set({
        [TARGET_LANGUAGE_STORAGE_KEY]: nextGlobalTarget,
        [FIXED_TARGET_LANGUAGE_KEY]: nextFixed ?? "",
        [AUTO_DETECT_SOURCE_KEY]: nextAutoDetect,
        [DEFAULT_SOURCE_LANGUAGE_KEY]: nextDefaultSource,
        [AUTO_RELOAD_RECOVERY_KEY]: nextAutoReload,
        [MEMO_SHORTCUT_KEY]: memoShortcut,
      });
    }
    if (typeof chrome !== "undefined" && chrome.storage?.session) {
      await chrome.storage.session.set({
        [TARGET_LANGUAGE_STORAGE_KEY]: nextGlobalTarget,
      });
    }
  } catch {
    // Ignore storage failures in non-extension test environments.
  }
  return next;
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
  const recentPairs = sanitizePairs([
    { source: normSource, target: normTarget },
    ...current.recentPairs,
  ]);
  const next: TranslationLanguagePreferences = {
    ...current,
    globalTarget: normTarget,
    bySource: nextBySource,
    recentPairs,
  };
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      await chrome.storage.local.set({
        [TARGET_LANGUAGE_STORAGE_KEY]: normTarget,
        [PREFERENCES_BY_SOURCE_KEY]: nextBySource,
        [RECENT_PAIRS_KEY]: recentPairs,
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
