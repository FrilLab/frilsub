import { ArrowLeftRight, ArrowRight, ChevronDown } from "lucide-react";
import {
  formatTranslationLanguageLabel,
  shortLanguageCode,
  type TranslationLanguageOption,
  translationLanguageOptions,
} from "../lib/ai/languages";
import { uiMessage } from "../lib/ui-locale";

/** Shows a short code; the native list under it holds the full names. */
function CompactSelect({
  label,
  shown,
  value,
  automatic,
  options,
  onChange,
}: {
  label: string;
  shown: string;
  value: string;
  /** Text of the empty choice, where there is one. */
  automatic?: string;
  options: readonly TranslationLanguageOption[];
  onChange: (value: string) => void;
}) {
  const name =
    options.find(({ code }) => code === value)?.label ?? automatic ?? shown;
  return (
    <span className="language-chip">
      <span aria-hidden="true">{shown}</span>
      <ChevronDown size={10} aria-hidden="true" />
      <select
        aria-label={label}
        title={`${label}: ${name}`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {automatic !== undefined && <option value="">{automatic}</option>}
        {options.map((option) => (
          <option key={option.code} value={option.code}>
            {option.label}
          </option>
        ))}
      </select>
    </span>
  );
}

/**
 * The popup's one source → target control, the same pair of selectors as in the
 * floating panel. A change applies at once.
 */
export function LanguageControl({
  sourceLanguage,
  detectedSourceLanguage,
  targetLanguage,
  onChangeSourceLanguage,
  onChangeTargetLanguage,
  onSwap,
}: {
  sourceLanguage: string;
  detectedSourceLanguage: string;
  targetLanguage: string;
  onChangeSourceLanguage: (lang: string) => void;
  onChangeTargetLanguage: (lang: string) => void;
  /** Not for a video, whose spoken language is a fact. */
  onSwap?: (() => void) | undefined;
}) {
  const auto = uiMessage("languageAuto");
  const withDetected = (name: string) =>
    detectedSourceLanguage ? `${auto} (${name})` : auto;
  const options = translationLanguageOptions([sourceLanguage, targetLanguage]);
  return (
    <fieldset
      className="language-control"
      aria-label={uiMessage("languageSettings")}
    >
      <CompactSelect
        label={uiMessage("sourceLanguage")}
        shown={
          sourceLanguage
            ? shortLanguageCode(sourceLanguage)
            : withDetected(shortLanguageCode(detectedSourceLanguage))
        }
        value={sourceLanguage}
        automatic={withDetected(
          formatTranslationLanguageLabel(detectedSourceLanguage),
        )}
        options={options}
        onChange={onChangeSourceLanguage}
      />
      {onSwap && (sourceLanguage || detectedSourceLanguage) ? (
        <button
          type="button"
          className="language-swap"
          aria-label={uiMessage("languageSwap")}
          title={uiMessage("languageSwap")}
          onClick={onSwap}
        >
          <ArrowRight className="swap-idle" size={12} aria-hidden="true" />
          <ArrowLeftRight className="swap-hint" size={12} aria-hidden="true" />
        </button>
      ) : (
        <ArrowRight className="mx-1" size={12} aria-hidden="true" />
      )}
      <CompactSelect
        label={uiMessage("targetLanguage")}
        shown={shortLanguageCode(targetLanguage)}
        value={targetLanguage}
        options={options}
        onChange={onChangeTargetLanguage}
      />
    </fieldset>
  );
}
