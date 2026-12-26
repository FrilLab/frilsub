import { ArrowRight, Download, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  areSameTranslationLanguage,
  formatTranslationLanguageLabel,
  relevantTranslationPairs,
  type TranslationLanguagePreferences,
  type TranslationPair,
  translationLanguageOptions,
} from "../lib/ai/languages";
import {
  resolveTranslationRoute,
  type TranslationRoutePlan,
} from "../lib/ai/translation-route";
import { uiMessage } from "../lib/ui-locale";
import { Button } from "./ui/button";

export interface PreparePairOptions {
  readonly signal: AbortSignal;
  readonly onProgress: (share: number) => void;
}

const keyOf = ({ source, target }: TranslationPair) => `${source}>${target}`;

/** What Chrome says about a pair right now, never what FrilSub remembers. */
export function pairStatusKey(plan: TranslationRoutePlan): string {
  if (plan.kind === "same-language") return "settingsPairSame";
  if (plan.kind === "direct" || plan.kind === "pivot-en") {
    if (plan.state === "ready") return "settingsPairReady";
    if (plan.state === "downloading") return "settingsPairDownloading";
    if (plan.state === "downloadable") return "settingsPairDownloadable";
  }
  return "settingsPairUnavailable";
}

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
  const [plans, setPlans] = useState<ReadonlyMap<string, TranslationRoutePlan>>(
    new Map(),
  );
  const [preparing, setPreparing] = useState<{
    readonly key: string;
    readonly percent: number | null;
    readonly controller: AbortController;
  } | null>(null);
  /** Counts finished downloads: each may also have completed another pair. */
  const [checks, setChecks] = useState(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const others = relevantTranslationPairs(preferences, current).filter(
    (pair) => keyOf(pair) !== keyOf(selected),
  );
  const checkedPairs = [selected, ...others].map(keyOf).join(" ");

  // biome-ignore lint/correctness/useExhaustiveDependencies: a finished download asks for a new check.
  useEffect(() => {
    let stale = false;
    for (const key of checkedPairs.split(" ")) {
      const [source = "", target = ""] = key.split(">");
      void resolveTranslationRoute({
        sourceLanguage: source,
        targetLanguage: target,
      }).then((plan) => {
        if (!stale) setPlans((known) => new Map(known).set(key, plan));
      });
    }
    return () => {
      stale = true;
    };
  }, [checkedPairs, checks]);

  const prepare = async (pair: TranslationPair) => {
    const controller = new AbortController();
    const key = keyOf(pair);
    setPreparing({ key, percent: null, controller });
    await onPreparePair(pair, {
      signal: controller.signal,
      onProgress: (share) => {
        if (mountedRef.current && !controller.signal.aborted) {
          setPreparing({ key, percent: Math.round(share * 100), controller });
        }
      },
    });
    if (!mountedRef.current) return;
    setPreparing(null);
    setChecks((count) => count + 1);
  };

  const pairLabel = ({ source, target }: TranslationPair) =>
    `${formatTranslationLanguageLabel(source)} → ${formatTranslationLanguageLabel(target)}`;

  const renderStatus = (pair: TranslationPair) => {
    const key = keyOf(pair);
    if (preparing?.key === key) {
      const cancel = `${uiMessage("cancelAi")}: ${pairLabel(pair)}`;
      return (
        <span className="settings-row-end">
          <span className="settings-value" role="status">
            {uiMessage("settingsPairDownloading")}
            {preparing.percent !== null && ` ${preparing.percent}%`}
          </span>
          <Button
            variant="ghost"
            size="icon"
            className="settings-icon-btn"
            aria-label={cancel}
            title={cancel}
            onClick={() => preparing.controller.abort()}
          >
            <X size={14} aria-hidden="true" />
          </Button>
        </span>
      );
    }
    const plan = plans.get(key);
    const viaEnglish = plan?.kind === "pivot-en";
    const download = `${uiMessage("download")}: ${pairLabel(pair)}`;
    return (
      <span className="settings-row-end">
        <span
          className="settings-value"
          title={viaEnglish ? uiMessage("settingsPairViaEnglish") : undefined}
        >
          {plan ? uiMessage(pairStatusKey(plan)) : "…"}
        </span>
        {plan?.requiresDownload && (
          <Button
            variant="ghost"
            size="icon"
            className="settings-icon-btn"
            aria-label={download}
            title={download}
            disabled={preparing !== null}
            onClick={() => void prepare(pair)}
          >
            <Download size={14} aria-hidden="true" />
          </Button>
        )}
      </span>
    );
  };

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
        {renderStatus(selected)}
      </div>
      {others.length > 0 && (
        <ul className="settings-pair-list">
          {others.map((pair) => (
            <li key={keyOf(pair)} className="settings-pair-row">
              <span className="truncate" title={pairLabel(pair)}>
                {pairLabel(pair)}
              </span>
              {renderStatus(pair)}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
