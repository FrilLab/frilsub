import { CircleHelp, Download, Trash2 } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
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
import { type UiLocalePreference, uiMessage } from "../lib/ui-locale";
import { Button } from "./ui/button";
import { Separator } from "./ui/separator";
import { Switch } from "./ui/switch";
import { useDismiss } from "./use-dismiss";

const message = (key: string, substitution?: string) =>
  uiMessage(key, substitution);

interface PairAvailabilityRow {
  readonly source: string;
  readonly target: string;
  readonly plan: TranslationRoutePlan;
}

type HelpTopic = "translation" | "reload" | "privacy";

export function SettingsView({
  uiLocale = "system",
  onChangeUiLocale,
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
  uiLocale?: UiLocalePreference;
  onChangeUiLocale?: (locale: UiLocalePreference) => void;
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
  const [openHelp, setOpenHelp] = useState<HelpTopic | null>(null);
  const viewRef = useRef<HTMLElement | null>(null);
  const helpId = useId();
  const closeHelp = useCallback(() => setOpenHelp(null), []);
  useDismiss(viewRef, openHelp !== null, closeHelp);

  const toggleHelp = (topic: HelpTopic) =>
    setOpenHelp((prev) => (prev === topic ? null : topic));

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
    <section
      ref={viewRef}
      className="settings-view"
      aria-label={message("settingsTitle")}
    >
      <div className="settings-header">
        <h2 className="settings-title">{message("settingsTitle")}</h2>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs text-muted hover:text-foreground"
          onClick={onClose}
        >
          {message("settingsBack")}
        </Button>
      </div>

      <Separator />

      <div className="settings-group">
        <h3 className="settings-group-title">
          {message("settingsGroupAppearance")}
        </h3>
        <label className="settings-row">
          <span className="settings-label">
            {message("settingsUiLanguage")}
          </span>
          <select
            className="settings-select"
            aria-label={message("settingsUiLanguage")}
            value={uiLocale}
            onChange={(event) =>
              onChangeUiLocale?.(event.target.value as UiLocalePreference)
            }
          >
            <option value="system">
              {message("settingsUiLanguageSystem")}
            </option>
            <option value="en" lang="en">
              English
            </option>
            <option value="ja" lang="ja">
              日本語
            </option>
            <option value="ko" lang="ko">
              한국어
            </option>
          </select>
        </label>
      </div>
      <Separator />

      {/* 1. Language */}
      <div className="settings-group">
        <h3 className="settings-group-title">
          {message("settingsGroupLanguage")}
        </h3>

        <label className="settings-row">
          <span className="settings-label">
            {message("settingsDefaultTarget")}
          </span>
          <select
            className="settings-select"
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
          <label className="settings-row">
            <span className="settings-label">{message("sourceLanguage")}</span>
            <select
              className="settings-select"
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

      {/* 2. Local models */}
      <div className="settings-group">
        <h3 className="settings-group-title">
          {message("settingsGroupModels")}
        </h3>

        <div className="settings-row">
          <span className="settings-label">
            {message("settingsSpeechModel")}
          </span>
          <div className="settings-row-end">
            <span
              className="settings-value"
              title={
                storedModelBytes > 0
                  ? message("modelStored", modelSizeLabel)
                  : undefined
              }
            >
              {modelStatusText} · {modelSizeLabel}
            </span>
            {storedModelBytes > 0 && (
              <Button
                variant="ghost"
                size="icon"
                className="settings-icon-btn"
                aria-label={message("modelDelete")}
                title={message("modelDelete")}
                disabled={isGenerating}
                onClick={onDeleteModel}
              >
                <Trash2 size={14} aria-hidden="true" />
              </Button>
            )}
          </div>
        </div>

        <div className="settings-row">
          <div className="settings-label-with-help">
            <span className="settings-label">
              {message("settingsTranslation")}
            </span>
            <Button
              variant="ghost"
              size="icon"
              className={`settings-icon-btn ${openHelp === "translation" ? "active" : ""}`}
              aria-label={message("help")}
              aria-expanded={openHelp === "translation"}
              aria-controls={openHelp === "translation" ? helpId : undefined}
              title={message("help")}
              onClick={() => toggleHelp("translation")}
            >
              <CircleHelp size={13} aria-hidden="true" />
            </Button>
          </div>
          <span className="settings-value">
            {hasTranslatorApi === null
              ? message("loading")
              : hasTranslatorApi
                ? message("settingsTranslationSupported")
                : message("settingsTranslationUnsupported")}
          </span>
        </div>

        {openHelp === "translation" && (
          <p id={helpId} role="status" className="toolbar-popover help-text">
            {message("settingsTranslationManaged")}
          </p>
        )}

        {hasTranslatorApi && pairRows.length > 0 && (
          <ul className="settings-pair-list">
            {pairRows.map(({ source, target, plan }) => (
              <li key={`${source}->${target}`} className="settings-pair-row">
                <span className="truncate">
                  {formatTranslationLanguageLabel(source)} →{" "}
                  {formatTranslationLanguageLabel(target)}
                </span>
                {plan.requiresDownload && preparing === null ? (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="settings-icon-btn"
                    aria-label={`${message("download")}: ${formatTranslationLanguageLabel(source)} → ${formatTranslationLanguageLabel(target)}`}
                    title={message("download")}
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
                    <Download size={14} aria-hidden="true" />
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
      </div>

      <Separator />

      {/* 3. General */}
      <div className="settings-group">
        <h3 className="settings-group-title">
          {message("settingsGroupGeneral")}
        </h3>

        <div className="settings-row">
          <div className="settings-label-with-help">
            <label htmlFor="settings-auto-reload" className="settings-label">
              {message("settingsAutoReloadRecovery")}
            </label>
            <Button
              variant="ghost"
              size="icon"
              className={`settings-icon-btn ${openHelp === "reload" ? "active" : ""}`}
              aria-label={message("help")}
              aria-expanded={openHelp === "reload"}
              aria-controls={openHelp === "reload" ? helpId : undefined}
              title={message("help")}
              onClick={() => toggleHelp("reload")}
            >
              <CircleHelp size={13} aria-hidden="true" />
            </Button>
          </div>
          <Switch
            id="settings-auto-reload"
            checked={preferences.autoReloadRecovery}
            onCheckedChange={(checked) =>
              onUpdatePreferences({ autoReloadRecovery: checked })
            }
          />
        </div>

        {openHelp === "reload" && (
          <p id={helpId} role="status" className="toolbar-popover help-text">
            {message("settingsAutoReloadRecoveryNote")}
          </p>
        )}

        <div className="settings-row">
          <div className="settings-label-with-help">
            <span className="settings-label">{message("settingsPrivacy")}</span>
            <Button
              variant="ghost"
              size="icon"
              className={`settings-icon-btn ${openHelp === "privacy" ? "active" : ""}`}
              aria-label={message("help")}
              aria-expanded={openHelp === "privacy"}
              aria-controls={openHelp === "privacy" ? helpId : undefined}
              title={message("help")}
              onClick={() => toggleHelp("privacy")}
            >
              <CircleHelp size={13} aria-hidden="true" />
            </Button>
          </div>
          <span className="settings-value">
            {message("settingsPrivacyLocalOnly")}
          </span>
        </div>

        {openHelp === "privacy" && (
          <p id={helpId} role="status" className="toolbar-popover help-text">
            {message("settingsPrivacySummary")}
          </p>
        )}
      </div>
    </section>
  );
}
