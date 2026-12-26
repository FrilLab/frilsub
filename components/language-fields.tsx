import { ArrowRight } from "lucide-react";
import {
  formatTranslationLanguageLabel,
  TRANSLATION_CATALOG_LANGUAGES,
} from "../lib/ai/languages";
import { uiMessage } from "../lib/ui-locale";

const message = (key: string) => uiMessage(key);

export interface LanguageFieldsProps {
  sourceLanguage: string;
  detectedSourceLanguage: string;
  targetLanguage: string;
  onChangeSourceLanguage: (lang: string) => void;
  onChangeTargetLanguage: (lang: string) => void;
  /** Called immediately when the user commits a source or target change. */
  onCommit?: () => void;
}

const withCurrent = (current: string) =>
  current && !TRANSLATION_CATALOG_LANGUAGES.includes(current)
    ? [...TRANSLATION_CATALOG_LANGUAGES, current]
    : TRANSLATION_CATALOG_LANGUAGES;

const shortCode = (tag: string) => (tag.split("-")[0] ?? tag).toUpperCase();

/** Compact single-row spoken → translated language pair selector. */
export function LanguageFields({
  sourceLanguage,
  detectedSourceLanguage,
  targetLanguage,
  onChangeSourceLanguage,
  onChangeTargetLanguage,
  onCommit,
}: LanguageFieldsProps) {
  const auto = message("languageAuto");
  return (
    <fieldset
      className="language-pair-row"
      aria-label={message("languageSettings")}
    >
      <select
        className="language-pair-select"
        aria-label={message("sourceLanguage")}
        value={sourceLanguage}
        onChange={(event) => {
          onChangeSourceLanguage(event.target.value);
          onCommit?.();
        }}
      >
        <option value="">
          {detectedSourceLanguage
            ? `${auto} (${shortCode(detectedSourceLanguage)})`
            : auto}
        </option>
        {withCurrent(sourceLanguage).map((tag) => (
          <option key={tag} value={tag}>
            {formatTranslationLanguageLabel(tag)}
          </option>
        ))}
      </select>
      <ArrowRight
        size={12}
        className="language-pair-arrow"
        aria-hidden="true"
      />
      <select
        className="language-pair-select"
        aria-label={message("targetLanguage")}
        value={targetLanguage}
        onChange={(event) => {
          onChangeTargetLanguage(event.target.value);
          onCommit?.();
        }}
      >
        {withCurrent(targetLanguage).map((tag) => (
          <option key={tag} value={tag}>
            {formatTranslationLanguageLabel(tag)}
          </option>
        ))}
      </select>
    </fieldset>
  );
}
