import { CircleHelp, Trash2 } from "lucide-react";
import { useCallback, useId, useRef, useState } from "react";
import { inspectAIEnvironment } from "../lib/ai/capability";
import {
  type TranslationLanguagePreferences,
  type TranslationPair,
  translationLanguageOptions,
  type UserPreferencesPatch,
} from "../lib/ai/languages";
import {
  MEMO_SHORTCUTS,
  type MemoShortcut,
  memoShortcutKeys,
} from "../lib/memo-editor";
import { type UiLocalePreference, uiMessage } from "../lib/ui-locale";
import type { PreparePairOptions } from "./pair-model";
import { TranslationModels } from "./translation-models";
import { Button } from "./ui/button";
import { Separator } from "./ui/separator";
import { Switch } from "./ui/switch";
import { useDismiss } from "./use-dismiss";

const message = (key: string, substitution?: string) =>
  uiMessage(key, substitution);

type HelpTopic = "translation" | "shortcut" | "reload" | "privacy";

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
  onOpenGuide,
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
  onUpdatePreferences: (patch: UserPreferencesPatch) => void;
  onDeleteModel: () => void;
  /** Gets a language pair ahead of time; runs within the user's click. */
  onPreparePair: (
    pair: TranslationPair,
    options: PreparePairOptions,
  ) => Promise<unknown>;
  onOpenGuide: () => void;
  onClose: () => void;
}) {
  const hasTranslatorApi = inspectAIEnvironment().hasTranslator;
  const languages = translationLanguageOptions([
    preferences.fixedTarget ?? "",
    preferences.defaultSourceLanguage,
  ]);
  const [openHelp, setOpenHelp] = useState<HelpTopic | null>(null);
  const viewRef = useRef<HTMLElement | null>(null);
  const helpId = useId();
  const closeHelp = useCallback(() => setOpenHelp(null), []);
  useDismiss(viewRef, openHelp !== null, closeHelp);

  const toggleHelp = (topic: HelpTopic) =>
    setOpenHelp((prev) => (prev === topic ? null : topic));

  const shortcutKeys = memoShortcutKeys(preferences.memoShortcut);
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
            {languages.map(({ code, label }) => (
              <option key={code} value={code}>
                {label}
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
              {languages.map(({ code, label }) => (
                <option key={code} value={code}>
                  {label}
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
          {!hasTranslatorApi && (
            <span className="settings-value">
              {message("settingsTranslationUnsupported")}
            </span>
          )}
        </div>

        {openHelp === "translation" && (
          <p id={helpId} role="status" className="toolbar-popover help-text">
            {message("settingsTranslationManaged")}
          </p>
        )}

        {hasTranslatorApi && (
          <TranslationModels
            sourceLanguage={currentSourceLanguage}
            targetLanguage={
              preferences.fixedTarget ||
              currentTargetLanguage ||
              preferences.globalTarget
            }
            preferences={preferences}
            onPreparePair={onPreparePair}
          />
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
            <label htmlFor="settings-memo-shortcut" className="settings-label">
              {message("settingsMemoShortcut")}
            </label>
            <Button
              variant="ghost"
              size="icon"
              className={`settings-icon-btn ${openHelp === "shortcut" ? "active" : ""}`}
              aria-label={message("help")}
              aria-expanded={openHelp === "shortcut"}
              aria-controls={openHelp === "shortcut" ? helpId : undefined}
              title={message("help")}
              onClick={() => toggleHelp("shortcut")}
            >
              <CircleHelp size={13} aria-hidden="true" />
            </Button>
          </div>
          <select
            id="settings-memo-shortcut"
            className="settings-select"
            value={preferences.memoShortcut}
            onChange={(event) =>
              onUpdatePreferences({
                memoShortcut: event.target.value as MemoShortcut,
              })
            }
          >
            {MEMO_SHORTCUTS.map((shortcut) => (
              <option key={shortcut} value={shortcut}>
                {memoShortcutKeys(shortcut).translate || message("shortcutOff")}
              </option>
            ))}
          </select>
        </div>

        {openHelp === "shortcut" && (
          <dl id={helpId} className="toolbar-popover help-text shortcut-list">
            {[
              [shortcutKeys.translate, "shortcutTranslate"],
              [shortcutKeys.newLine, "newLine"],
              ["Esc", "shortcutOriginal"],
            ].map(
              ([keys, label]) =>
                keys &&
                label && (
                  <div key={label}>
                    <dt>{message(label)}</dt>
                    <dd>{keys}</dd>
                  </div>
                ),
            )}
          </dl>
        )}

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

        <div className="settings-row">
          <span className="settings-label">{message("guideTitle")}</span>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={onOpenGuide}
          >
            {message("guideOpen")}
          </Button>
        </div>
      </div>
    </section>
  );
}
