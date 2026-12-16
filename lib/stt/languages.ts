/**
 * Multilingual speech language catalog derived from the pinned
 * `onnx-community/whisper-base` model (`WHISPER_LANGUAGES` / `lang_to_id`).
 *
 * UI localization (EN/KO/JA) is intentionally separate from speech input
 * languages: users can transcribe any model-supported language while keeping
 * the extension UI in English, Korean, or Japanese.
 */

export const WHISPER_AUTO_LANGUAGE = "auto" as const;

export const WHISPER_MODEL_LANGUAGES = [
  ["en", "english"],
  ["zh", "chinese"],
  ["de", "german"],
  ["es", "spanish"],
  ["ru", "russian"],
  ["ko", "korean"],
  ["fr", "french"],
  ["ja", "japanese"],
  ["pt", "portuguese"],
  ["tr", "turkish"],
  ["pl", "polish"],
  ["ca", "catalan"],
  ["nl", "dutch"],
  ["ar", "arabic"],
  ["sv", "swedish"],
  ["it", "italian"],
  ["id", "indonesian"],
  ["hi", "hindi"],
  ["fi", "finnish"],
  ["vi", "vietnamese"],
  ["he", "hebrew"],
  ["uk", "ukrainian"],
  ["el", "greek"],
  ["ms", "malay"],
  ["cs", "czech"],
  ["ro", "romanian"],
  ["da", "danish"],
  ["hu", "hungarian"],
  ["ta", "tamil"],
  ["no", "norwegian"],
  ["th", "thai"],
  ["ur", "urdu"],
  ["hr", "croatian"],
  ["bg", "bulgarian"],
  ["lt", "lithuanian"],
  ["la", "latin"],
  ["mi", "maori"],
  ["ml", "malayalam"],
  ["cy", "welsh"],
  ["sk", "slovak"],
  ["te", "telugu"],
  ["fa", "persian"],
  ["lv", "latvian"],
  ["bn", "bengali"],
  ["sr", "serbian"],
  ["az", "azerbaijani"],
  ["sl", "slovenian"],
  ["kn", "kannada"],
  ["et", "estonian"],
  ["mk", "macedonian"],
  ["br", "breton"],
  ["eu", "basque"],
  ["is", "icelandic"],
  ["hy", "armenian"],
  ["ne", "nepali"],
  ["mn", "mongolian"],
  ["bs", "bosnian"],
  ["kk", "kazakh"],
  ["sq", "albanian"],
  ["sw", "swahili"],
  ["gl", "galician"],
  ["mr", "marathi"],
  ["pa", "punjabi"],
  ["si", "sinhala"],
  ["km", "khmer"],
  ["sn", "shona"],
  ["yo", "yoruba"],
  ["so", "somali"],
  ["af", "afrikaans"],
  ["oc", "occitan"],
  ["ka", "georgian"],
  ["be", "belarusian"],
  ["tg", "tajik"],
  ["sd", "sindhi"],
  ["gu", "gujarati"],
  ["am", "amharic"],
  ["yi", "yiddish"],
  ["lo", "lao"],
  ["uz", "uzbek"],
  ["fo", "faroese"],
  ["ht", "haitian creole"],
  ["ps", "pashto"],
  ["tk", "turkmen"],
  ["nn", "nynorsk"],
  ["mt", "maltese"],
  ["sa", "sanskrit"],
  ["lb", "luxembourgish"],
  ["my", "myanmar"],
  ["bo", "tibetan"],
  ["tl", "tagalog"],
  ["mg", "malagasy"],
  ["as", "assamese"],
  ["tt", "tatar"],
  ["haw", "hawaiian"],
  ["ln", "lingala"],
  ["ha", "hausa"],
  ["ba", "bashkir"],
  ["jw", "javanese"],
  ["su", "sundanese"],
] as const;

export type WhisperSupportedLanguage =
  (typeof WHISPER_MODEL_LANGUAGES)[number][0];

export type WhisperLanguageSelection =
  | typeof WHISPER_AUTO_LANGUAGE
  | WhisperSupportedLanguage;

export const WHISPER_SUPPORTED_LANGUAGES: readonly WhisperSupportedLanguage[] =
  WHISPER_MODEL_LANGUAGES.map(([code]) => code);

export const WHISPER_LANGUAGE_NAMES: Readonly<
  Record<WhisperSupportedLanguage, string>
> = Object.fromEntries(WHISPER_MODEL_LANGUAGES) as Readonly<
  Record<WhisperSupportedLanguage, string>
>;

/**
 * Curated high-demand subset of model-supported Whisper languages presented
 * directly in the popup selector. All 99 model codes remain accepted via
 * `normalizeWhisperLanguage`.
 */
export const WHISPER_CATALOG_LANGUAGES: readonly WhisperSupportedLanguage[] = [
  "en",
  "ko",
  "ja",
  "es",
  "fr",
  "de",
  "pt",
  "zh",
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
  "ms",
  "tl",
] as const;

const CODE_SET = new Set<string>(WHISPER_SUPPORTED_LANGUAGES);

const NAME_TO_CODE = new Map<string, WhisperSupportedLanguage>([
  ...WHISPER_MODEL_LANGUAGES.map(
    ([code, name]) => [name, code] as [string, WhisperSupportedLanguage],
  ),
  ["burmese", "my"],
  ["valencian", "ca"],
  ["flemish", "nl"],
  ["haitian", "ht"],
  ["letzeburgesch", "lb"],
  ["pushto", "ps"],
  ["panjabi", "pa"],
  ["moldavian", "ro"],
  ["moldovan", "ro"],
  ["sinhalese", "si"],
  ["castilian", "es"],
  ["mandarin", "zh"],
  ["cantonese", "zh"],
  ["filipino", "tl"],
]);

const CODE_ALIASES: Readonly<Record<string, WhisperSupportedLanguage>> = {
  iw: "he",
  in: "id",
  fil: "tl",
  nb: "no",
  cmn: "zh",
  yue: "zh",
  jv: "jw",
  mo: "ro",
};

export function isAutoSpeechLanguage(
  language: string | null | undefined,
): boolean {
  if (!language) return true;
  return language.trim().toLowerCase() === WHISPER_AUTO_LANGUAGE;
}

/**
 * Normalizes a BCP-47 tag, Whisper token (`<|es|>`), alias, or English name
 * to an exact model-supported Whisper language code, or returns `null` if
 * unsupported or `"auto"`.
 */
export function normalizeWhisperLanguage(
  language: string,
): WhisperSupportedLanguage | null {
  const trimmed = language.trim().toLowerCase();
  if (!trimmed || trimmed === WHISPER_AUTO_LANGUAGE) return null;

  const unwrapped = trimmed.replace(/^<\|/, "").replace(/\|>$/, "");
  if (CODE_SET.has(unwrapped)) {
    return unwrapped as WhisperSupportedLanguage;
  }

  const byName = NAME_TO_CODE.get(unwrapped);
  if (byName) return byName;

  const primary = unwrapped.split(/[-_]/)[0] ?? "";
  if (CODE_SET.has(primary)) {
    return primary as WhisperSupportedLanguage;
  }
  const alias = CODE_ALIASES[primary];
  if (alias) return alias;

  return null;
}

const FALLBACK_ENGLISH_LABELS: Readonly<Record<string, string>> =
  Object.fromEntries(
    WHISPER_MODEL_LANGUAGES.map(([code, name]) => [
      code,
      name.charAt(0).toUpperCase() + name.slice(1),
    ]),
  );

/**
 * Formats a Whisper language code into a localized display name for the
 * active UI locale (EN/KO/JA) without coupling UI locale to speech input.
 */
export function formatWhisperLanguageLabel(
  code: string,
  uiLocale?: string,
): string {
  const normalized = normalizeWhisperLanguage(code);
  const displayCode = normalized === "jw" ? "jv" : (normalized ?? code.trim());
  if (!displayCode) return code;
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
      const resolved = formatter.of(displayCode);
      if (resolved && resolved.toLowerCase() !== displayCode.toLowerCase()) {
        return resolved;
      }
    }
  } catch {
    // Fall back to static English label below.
  }
  return (
    (normalized ? FALLBACK_ENGLISH_LABELS[normalized] : undefined) ??
    displayCode.toUpperCase()
  );
}
