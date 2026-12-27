import { Download, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  formatTranslationLanguageLabel,
  type TranslationPair,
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

export const keyOf = ({ source, target }: TranslationPair) =>
  `${source}>${target}`;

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

export const pairLabel = ({ source, target }: TranslationPair) =>
  `${formatTranslationLanguageLabel(source)} → ${formatTranslationLanguageLabel(target)}`;

/**
 * What Chrome has for these pairs, and the one download that may be running.
 * Looking only asks Chrome; a model is downloaded by `prepare` alone.
 */
export function usePairModels(
  pairs: readonly TranslationPair[],
  onPreparePair: (
    pair: TranslationPair,
    options: PreparePairOptions,
  ) => Promise<unknown>,
  /** Models may also arrive in other ways; a new value looks again. */
  recheck?: unknown,
) {
  const [plans, setPlans] = useState<ReadonlyMap<string, TranslationRoutePlan>>(
    new Map(),
  );
  const [preparing, setPreparing] = useState<{
    readonly pair: TranslationPair;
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

  const checkedPairs = pairs.map(keyOf).join(" ");

  // biome-ignore lint/correctness/useExhaustiveDependencies: a finished download asks for a new check.
  useEffect(() => {
    let stale = false;
    for (const key of checkedPairs.split(" ").filter(Boolean)) {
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
  }, [checkedPairs, checks, recheck]);

  const prepare = async (pair: TranslationPair) => {
    const controller = new AbortController();
    setPreparing({ pair, percent: null, controller });
    await onPreparePair(pair, {
      signal: controller.signal,
      onProgress: (share) => {
        if (mountedRef.current && !controller.signal.aborted) {
          setPreparing({ pair, percent: Math.round(share * 100), controller });
        }
      },
    });
    if (!mountedRef.current) return;
    setPreparing(null);
    setChecks((count) => count + 1);
  };

  return { plans, preparing, prepare };
}

/** The state of a pair's model, with the button that gets it or stops that. */
export function PairModelStatus({
  pair,
  models: { plans, preparing, prepare },
}: {
  pair: TranslationPair;
  models: ReturnType<typeof usePairModels>;
}) {
  const key = keyOf(pair);
  if (preparing && keyOf(preparing.pair) === key) {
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
}

/**
 * One line that is there only while the pair in use lacks its model, so that
 * the model can be had without a visit to Settings.
 */
export function MissingPairModel({
  pair,
  onPreparePair,
  recheck,
}: {
  pair: TranslationPair;
  onPreparePair: Parameters<typeof usePairModels>[1];
  recheck?: unknown;
}) {
  const models = usePairModels([pair], onPreparePair, recheck);
  // A running download stays in sight when another language is chosen.
  const shown = models.preparing?.pair ?? pair;
  if (!models.preparing && !models.plans.get(keyOf(pair))?.requiresDownload) {
    return null;
  }
  return (
    <div className="settings-pair-row">
      <span className="truncate" title={pairLabel(shown)}>
        {pairLabel(shown)}
      </span>
      <PairModelStatus pair={shown} models={models} />
    </div>
  );
}
