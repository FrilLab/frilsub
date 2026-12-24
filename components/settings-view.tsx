import { ArrowLeft, Download, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { inspectAIEnvironment } from "../lib/ai/capability";
import {
  areSameTranslationLanguage,
  formatTranslationLanguageLabel,
  TRANSLATION_CATALOG_LANGUAGES,
  type TranslationLanguagePreferences,
} from "../lib/ai/languages";
import {
  resolveTranslationRoute,
  type TranslationRoutePlan,
} from "../lib/ai/translation-route";
import { Button } from "./ui/button";
import { Separator } from "./ui/separator";
import { Switch } from "./ui/switch";

const message = (key: string, substitution?: string) =>
  chrome.i18n.getMessage(key, substitution);

interface PairAvailabilityRow {
  readonly source: string;
  readonly target: string;
  readonly plan: TranslationRoutePlan;
}

export function SettingsView({
  preferences,
  currentSourceLanguage,
  currentTargetLanguage,
  modelCached,
  storedModelBytes,
  isGenerating,
  onUpdatePreferences,
  onDeleteModel,
  onPreparePair,
  onClose,
}: {
  preferences: TranslationLanguagePreferences;
  currentSourceLanguage: string;
  currentTargetLanguage: string;
  modelCached: boolean | null;
  storedModelBytes: number;
  isGenerating: boolean;
  onUpdatePreferences: (patch: {
    readonly fixedTarget?: string | null;
    readonly autoDetectSource?: boolean;
    readonly defaultSourceLanguage?: string;
    readonly autoReloadRecovery?: boolean;
  }) => void;
  onDeleteModel: () => void;
  /** Gets a language pair ahead of time; runs within the user's click. */
  onPreparePair: (source: string, target: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [hasTranslatorApi, setHasTranslatorApi] = useState<boolean | null>(
    null,
  );
  const [pairRows, setPairRows] = useState<readonly PairAvailabilityRow[]>([]);
  const [preparing, setPreparing] = useState<string | null>(null);

  const effectiveTarget =
    preferences.fixedTarget ||
    currentTargetLanguage ||
    preferences.globalTarget;

  const relevantPairs = useMemo(() => {
    const sources: string[] = [];
    const addSource = (tag: string) => {
      if (
        tag &&
        !areSameTranslationLanguage(tag, effectiveTarget) &&
        !sources.includes(tag)
      ) {
        sources.push(tag);
      }
    };
    if (currentSourceLanguage) addSource(currentSourceLanguage);
    for (const common of ["en", "ko", "ja"]) addSource(common);
    return sources.slice(0, 3).map((source) => ({
      source,
      target: effectiveTarget,
    }));
  }, [currentSourceLanguage, effectiveTarget]);

  // Passive read-only capability check: never creates translators or downloads models.
  useEffect(() => {
    let mounted = true;
    const env = inspectAIEnvironment();
    setHasTranslatorApi(env.hasTranslator);
    if (!env.hasTranslator) {
      setPairRows([]);
      return;
    }
    void Promise.all(
      relevantPairs.map(async ({ source, target }) => ({
        source,
        target,
        plan: await resolveTranslationRoute({
          sourceLanguage: source,
          targetLanguage: target,
        }),
      })),
    )
      .then((rows) => {
        if (mounted) setPairRows(rows);
      })
      .catch(() => {
        if (mounted) setPairRows([]);
      });
    return () => {
      mounted = false;
    };
  }, [relevantPairs]);

  const modelSizeLabel =
    storedModelBytes > 0
      ? `${Math.max(1, Math.round(storedModelBytes / (1024 * 1024)))} MB`
      : "0 MB";

  const modelStatusText = isGenerating
    ? message("settingsModelInUse")
    : modelCached === null
      ? message("loading")
      : modelCached
        ? message("settingsModelInstalled")
        : message("settingsModelNotDownloaded");

  const routeStatusLabel = (plan: TranslationRoutePlan): string => {
    if (plan.kind === "direct" || plan.kind === "pivot-en") {
      if (plan.state === "ready") return message("settingsPairReady");
      if (plan.state === "downloading") return message("aiState_downloading");
      if (plan.state === "downloadable") {
        return message("settingsPairDownloadable");
      }
    }
    return message("settingsPairUnavailable");
  };

  return (
    <section className="settings-view" aria-label={message("settingsTitle")}>
      <div className="settings-header">
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-1.5 text-xs"
          onClick={onClose}
        >
          <ArrowLeft size={14} aria-hidden="true" />
          {message("settingsBack")}
        </Button>
        <h2 className="settings-title">{message("settingsTitle")}</h2>
      </div>

      <Separator />

      {/* Languages */}
      <div className="settings-group">
        <label className="popover-field">
          <span>{message("settingsDefaultTarget")}</span>
          <select
            aria-label={message("settingsDefaultTarget")}
            value={preferences.fixedTarget ?? ""}
            onChange={(event) =>
              onUpdatePreferences({
                fixedTarget: event.target.value || null,
              })
            }
          >
            <option value="">{message("settingsTargetAuto")}</option>
            {TRANSLATION_CATALOG_LANGUAGES.map((tag) => (
              <option key={tag} value={tag}>
                {formatTranslationLanguageLabel(tag)}
              </option>
            ))}
          </select>
        </label>

        <div className="settings-row">
          <label htmlFor="settings-auto-source" className="settings-label">
            {message("settingsAutoDetectSource")}
          </label>
          <Switch
            id="settings-auto-source"
            checked={preferences.autoDetectSource}
            onCheckedChange={(checked) =>
              onUpdatePreferences({ autoDetectSource: checked })
            }
          />
        </div>

        {!preferences.autoDetectSource && (
          <label className="popover-field">
            <span>{message("sourceLanguage")}</span>
            <select
              aria-label={message("sourceLanguage")}
              value={preferences.defaultSourceLanguage}
              onChange={(event) =>
                onUpdatePreferences({
                  defaultSourceLanguage: event.target.value,
                })
              }
            >
              <option value="">{message("languageAuto")}</option>
              {TRANSLATION_CATALOG_LANGUAGES.map((tag) => (
                <option key={tag} value={tag}>
                  {formatTranslationLanguageLabel(tag)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <Separator />

      {/* Speech model */}
      <div className="settings-group">
        <div className="settings-row">
          <span className="settings-section-label">
            {message("settingsSpeechModel")}
          </span>
          <span className="settings-value">
            {modelStatusText} · {modelSizeLabel}
          </span>
        </div>
        {storedModelBytes > 0 && (
          <div className="settings-row">
            <span className="settings-note">
              {message("modelStored", modelSizeLabel)}
            </span>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 shrink-0 gap-1 px-2 text-xs"
              disabled={isGenerating}
              onClick={onDeleteModel}
            >
              <Trash2 size={12} aria-hidden="true" />
              {message("modelDelete")}
            </Button>
          </div>
        )}
      </div>

      <Separator />

      {/* Chrome built-in translation capability */}
      <div className="settings-group">
        <div className="settings-row">
          <span className="settings-section-label">
            {message("settingsTranslation")}
          </span>
          <span className="settings-value">
            {hasTranslatorApi === null
              ? message("loading")
              : hasTranslatorApi
                ? message("settingsTranslationSupported")
                : message("settingsTranslationUnsupported")}
          </span>
        </div>
        {hasTranslatorApi && pairRows.length > 0 && (
          <ul className="settings-pair-list">
            {pairRows.map(({ source, target, plan }) => (
              <li key={`${source}->${target}`} className="settings-pair-row">
                <span>
                  {formatTranslationLanguageLabel(source)} →{" "}
                  {formatTranslationLanguageLabel(target)}
                </span>
                {plan.requiresDownload && preparing === null ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 shrink-0 gap-1 px-2 text-xs"
                    onClick={() => {
                      setPreparing(source);
                      void onPreparePair(source, target).then(async () => {
                        const refreshed = await resolveTranslationRoute({
                          sourceLanguage: source,
                          targetLanguage: target,
                        });
                        setPairRows((rows) =>
                          rows.map((row) =>
                            row.source === source && row.target === target
                              ? { ...row, plan: refreshed }
                              : row,
                          ),
                        );
                        setPreparing(null);
                      });
                    }}
                  >
                    <Download size={12} aria-hidden="true" />
                    {message("download")}
                  </Button>
                ) : (
                  <span className="settings-value">
                    {preparing === source
                      ? message("aiState_downloading")
                      : routeStatusLabel(plan)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="settings-note">{message("settingsTranslationManaged")}</p>
      </div>

      <Separator />

      {/* Bounded reload recovery */}
      <div className="settings-group">
        <div className="settings-row">
          <label htmlFor="settings-auto-reload" className="settings-label">
            {message("settingsAutoReloadRecovery")}
          </label>
          <Switch
            id="settings-auto-reload"
            checked={preferences.autoReloadRecovery}
            onCheckedChange={(checked) =>
              onUpdatePreferences({ autoReloadRecovery: checked })
            }
          />
        </div>
        <p className="settings-note">
          {message("settingsAutoReloadRecoveryNote")}
        </p>
      </div>

      <Separator />

      {/* Privacy */}
      <div className="settings-group">
        <span className="settings-section-label">
          {message("settingsPrivacy")}
        </span>
        <p className="settings-note">{message("settingsPrivacySummary")}</p>
      </div>
    </section>
  );
}
