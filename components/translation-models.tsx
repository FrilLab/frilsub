import { ArrowRight } from "lucide-react";
import { useState } from "react";
import {
  areSameTranslationLanguage,
  formatTranslationLanguageLabel,
  relevantTranslationPairs,
  type TranslationLanguagePreferences,
  type TranslationPair,
  translationLanguageOptions,
} from "../lib/ai/languages";
import { uiMessage } from "../lib/ui-locale";
import {
  keyOf,
  PairModelStatus,
  type PreparePairOptions,
  pairLabel,
  usePairModels,
} from "./pair-model";

/**
 * Lets the user look up any language pair and get its model ahead of time.
 * Looking only asks Chrome; a model is downloaded by the download button alone.
 */
export function TranslationModels({
  sourceLanguage,
  targetLanguage,
  preferences,
  onPreparePair,
}: {
  /** The pair in use, where the source is known. */
  sourceLanguage: string;
  targetLanguage: string;
  preferences: Pick<TranslationLanguagePreferences, "recentPairs" | "bySource">;
  onPreparePair: (
    pair: TranslationPair,
    options: PreparePairOptions,
  ) => Promise<unknown>;
}) {
  const current = { source: sourceLanguage, target: targetLanguage };
  const [selected, setSelected] = useState<TranslationPair>(
    () =>
      relevantTranslationPairs(preferences, current)[0] ?? {
        source: areSameTranslationLanguage(targetLanguage, "en") ? "ko" : "en",
        target: targetLanguage,
      },
  );
  const others = relevantTranslationPairs(preferences, current).filter(
    (pair) => keyOf(pair) !== keyOf(selected),
  );
  const models = usePairModels([selected, ...others], onPreparePair);

  const options = translationLanguageOptions([
    selected.source,
    selected.target,
  ]);
  return (
    <>
      <div className="settings-pair-row">
        <span className="settings-pair-select">
          {(["source", "target"] as const).map((side) => (
            <span key={side} className="contents">
              {side === "target" && <ArrowRight size={12} aria-hidden="true" />}
              <select
                className="settings-select"
                aria-label={uiMessage(`${side}Language`)}
                title={formatTranslationLanguageLabel(selected[side])}
                value={selected[side]}
                onChange={(event) =>
                  setSelected({ ...selected, [side]: event.target.value })
                }
              >
                {options.map(({ code, label }) => (
                  <option key={code} value={code}>
                    {label}
                  </option>
                ))}
              </select>
            </span>
          ))}
        </span>
        <PairModelStatus pair={selected} models={models} />
      </div>
      {others.length > 0 && (
        <ul className="settings-pair-list">
          {others.map((pair) => (
            <li key={keyOf(pair)} className="settings-pair-row">
              <span className="truncate" title={pairLabel(pair)}>
                {pairLabel(pair)}
              </span>
              <PairModelStatus pair={pair} models={models} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
