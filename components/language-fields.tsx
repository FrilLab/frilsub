import {
  formatTranslationLanguageLabel,
  TRANSLATION_CATALOG_LANGUAGES,
} from "../lib/ai/languages";

const message = (key: string) => chrome.i18n.getMessage(key);

export interface LanguageFieldsProps {
  sourceLanguage: string;
  detectedSourceLanguage: string;
  targetLanguage: string;
  onChangeSourceLanguage: (lang: string) => void;
  onChangeTargetLanguage: (lang: string) => void;
}

const withCurrent = (current: string) =>
  current && !TRANSLATION_CATALOG_LANGUAGES.includes(current)
    ? [...TRANSLATION_CATALOG_LANGUAGES, current]
    : TRANSLATION_CATALOG_LANGUAGES;

/** Spoken and translated language of the subtitles. */
export function LanguageFields({
  sourceLanguage,
  detectedSourceLanguage,
  targetLanguage,
  onChangeSourceLanguage,
  onChangeTargetLanguage,
}: LanguageFieldsProps) {
  const auto = message("languageAuto");
  return (
    <>
      <label className="popover-field">
        <span>{message("sourceLanguage")}</span>
        <select
          value={sourceLanguage}
          onChange={(event) => onChangeSourceLanguage(event.target.value)}
        >
          <option value="">
            {detectedSourceLanguage
              ? `${auto} (${formatTranslationLanguageLabel(detectedSourceLanguage)})`
              : auto}
          </option>
          {withCurrent(sourceLanguage).map((tag) => (
            <option key={tag} value={tag}>
              {formatTranslationLanguageLabel(tag)}
            </option>
          ))}
        </select>
      </label>
      <label className="popover-field">
        <span>{message("targetLanguage")}</span>
        <select
          value={targetLanguage}
          onChange={(event) => onChangeTargetLanguage(event.target.value)}
        >
          {withCurrent(targetLanguage).map((tag) => (
            <option key={tag} value={tag}>
              {formatTranslationLanguageLabel(tag)}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}
