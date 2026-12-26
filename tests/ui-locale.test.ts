import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const catalog = (locale: string) =>
  JSON.parse(
    readFileSync(`public/_locales/${locale}/messages.json`, "utf8"),
  ) as Record<string, { message: string }>;

const KEY = "frilsub.uiLocale";
type Listener = (
  changes: Record<string, chrome.storage.StorageChange>,
  area: string,
) => void;
const setup = (initial: unknown = undefined) => {
  const stored: Record<string, unknown> = {
    [KEY]: initial,
    translationPreference: "unchanged",
  };
  const listeners = new Set<Listener>();
  const get = vi.fn(async (key: string) => ({ [key]: stored[key] }));
  const set = vi.fn(async (patch: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(patch)) {
      const oldValue = stored[key];
      stored[key] = value;
      for (const listener of listeners)
        listener({ [key]: { oldValue, newValue: value } }, "local");
    }
  });
  const fetchLocal = vi.fn(async (url: string) => {
    const match =
      /^chrome-extension:\/\/test\/_locales\/(en|ja|ko)\/messages\.json$/.exec(
        url,
      );
    if (!match?.[1]) throw Error("unexpected URL");
    return new Response(JSON.stringify(catalog(match[1])));
  });
  vi.stubGlobal("fetch", fetchLocal);
  vi.stubGlobal("chrome", {
    runtime: { getURL: (path: string) => `chrome-extension://test/${path}` },
    i18n: {
      getUILanguage: () => "en-US",
      getMessage: (key: string) => catalog("en")[key]?.message ?? "",
    },
    storage: {
      local: { get, set },
      onChanged: {
        addListener: (listener: Listener) => listeners.add(listener),
        removeListener: (listener: Listener) => listeners.delete(listener),
      },
    },
  });
  return { stored, fetchLocal, set, listeners };
};

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

describe("Independent UI locale preference", () => {
  it("restores an explicit Korean preference before rendering and localizes overlay and language names", async () => {
    const { fetchLocal } = setup("ko");
    const locale = await import("../lib/ui-locale");
    await locale.initializeUiLocale();
    expect(locale.getUiLocalePreference()).toBe("ko");
    expect(locale.getUiLanguage()).toBe("ko");
    expect(locale.uiMessage("settingsTitle")).toBe(
      catalog("ko").settingsTitle?.message,
    );
    const { buildFloatingPanelLabels } = await import(
      "../lib/video/panel-payload"
    );
    expect(buildFloatingPanelLabels().close).toBe(
      catalog("ko").closePanel?.message,
    );
    const { formatTranslationLanguageLabel } = await import(
      "../lib/ai/languages"
    );
    expect(formatTranslationLanguageLabel("en")).toContain("영어");
    expect(fetchLocal).toHaveBeenCalledTimes(1);
  });
  it("switches Japanese and system independently of translation preferences, with positional substitutions", async () => {
    const { stored, fetchLocal } = setup();
    const locale = await import("../lib/ui-locale");
    await locale.initializeUiLocale();
    expect(locale.getUiLocalePreference()).toBe("system");
    expect(fetchLocal).not.toHaveBeenCalled();
    await locale.setUiLocalePreference("ja");
    expect(locale.uiMessage("settingsTitle")).toBe(
      catalog("ja").settingsTitle?.message,
    );
    expect(locale.uiMessage("failedAtStage", ["A", "B"])).toContain("A");
    expect(locale.uiMessage("failedAtStage", ["A", "B"])).toContain("B");
    expect(stored.translationPreference).toBe("unchanged");
    await locale.setUiLocalePreference("system");
    expect(locale.uiMessage("settingsTitle")).toBe(
      catalog("en").settingsTitle?.message,
    );
    expect(stored[KEY]).toBe("system");
  });
  it("observes another context's preference change and detaches its listener", async () => {
    const { set, listeners } = setup("invalid");
    const locale = await import("../lib/ui-locale");
    await locale.initializeUiLocale();
    expect(locale.getUiLocalePreference()).toBe("system");
    const changed = vi.fn();
    const stop = locale.watchUiLocale(changed);
    await set({ [KEY]: "ko" });
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    expect(locale.getUiLanguage()).toBe("ko");
    stop();
    expect(listeners.size).toBe(0);
  });
  it("keeps literal substitution text and normalizes unsupported stored values", async () => {
    const locale = await import("../lib/ui-locale");
    expect(locale.formatUiMessage("$1 / $2 / $$", ["$2", "done"])).toBe(
      "$2 / done / $",
    );
    expect(locale.normalizeUiLocale("fr")).toBe("system");
    expect(locale.normalizeUiLocale("ja")).toBe("ja");
  });
});

it("keeps routine overlay status free of cancel controls and numerical lag labels", () => {
  const overlay = readFileSync("lib/video/overlay.ts", "utf8");
  expect(overlay).not.toContain("late-note");
  expect(overlay).not.toContain("secondsBehind");
  expect(overlay).toContain(
    'const cancelDisplay = waitsForConsent ? "" : "none"',
  );
  expect(overlay).toContain('type: "PANEL_CLOSED_BY_USER"');
});
