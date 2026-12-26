/** App display language only; never changes subtitle/source/target preferences. */
export const UI_LOCALE_KEY = "frilsub.uiLocale";
export type UiLocalePreference = "system" | "en" | "ja" | "ko";
type Catalog = Record<string, { message: string }>;

let preference: UiLocalePreference = "system";
let catalog: Catalog | undefined;
let revision = 0;
let writeRevision = 0;
let initialized: Promise<void> | undefined;
const catalogs = new Map<string, Promise<Catalog>>();

export function normalizeUiLocale(value: unknown): UiLocalePreference {
  return value === "en" || value === "ja" || value === "ko" ? value : "system";
}

export function getUiLocalePreference(): UiLocalePreference {
  return preference;
}

export function getUiLanguage(): string {
  if (preference !== "system") return preference;
  try {
    const language = chrome.i18n.getUILanguage().toLowerCase().split(/[-_]/)[0];
    return language === "ko" || language === "ja" ? language : "en";
  } catch {
    return "en";
  }
}

/** Same positional substitutions used by the existing Chrome catalogs. */
export function formatUiMessage(
  text: string,
  substitutions?: string | string[],
): string {
  const values =
    typeof substitutions === "string" ? [substitutions] : (substitutions ?? []);
  return text.replace(/\$\$|\$(\d+)/g, (token, index: string | undefined) =>
    token === "$$" ? "$" : (values[Number(index) - 1] ?? ""),
  );
}

export function uiMessage(
  key: string,
  substitutions?: string | string[],
): string {
  const override =
    catalog && Object.hasOwn(catalog, key) ? catalog[key]?.message : undefined;
  if (override !== undefined) return formatUiMessage(override, substitutions);
  try {
    return chrome.i18n.getMessage(key, substitutions);
  } catch {
    return "";
  }
}

function loadCatalog(
  locale: Exclude<UiLocalePreference, "system">,
): Promise<Catalog> {
  const cached = catalogs.get(locale);
  if (cached) return cached;
  // Only the three packaged extension catalogs; never a web/translation API.
  const pending = fetch(
    chrome.runtime.getURL(`_locales/${locale}/messages.json`),
  )
    .then(async (response) => {
      if (!response.ok) throw new Error("requestFailed");
      return (await response.json()) as Catalog;
    })
    .catch((error: unknown) => {
      catalogs.delete(locale);
      throw error;
    });
  catalogs.set(locale, pending);
  return pending;
}

async function applyUiLocale(value: unknown): Promise<void> {
  const next = normalizeUiLocale(value);
  const request = ++revision;
  const nextCatalog = next === "system" ? undefined : await loadCatalog(next);
  if (request !== revision) return;
  preference = next;
  catalog = nextCatalog;
}

export function initializeUiLocale(): Promise<void> {
  initialized ??= (async () => {
    const initialRevision = revision;
    try {
      const stored = await chrome.storage.local.get(UI_LOCALE_KEY);
      if (revision === initialRevision)
        await applyUiLocale(stored[UI_LOCALE_KEY]);
    } catch {
      // Browser-native system strings remain available even if storage fails.
    }
  })();
  return initialized;
}

export async function setUiLocalePreference(
  next: UiLocalePreference,
): Promise<void> {
  const request = ++writeRevision;
  // Ensure the local asset is readable before persisting a selection.
  if (next !== "system") await loadCatalog(next);
  if (request !== writeRevision) return;
  await chrome.storage.local.set({ [UI_LOCALE_KEY]: next });
  if (request === writeRevision) await applyUiLocale(next);
}

/** Each extension document/worker owns its cache and reacts to the same preference. */
export function watchUiLocale(onChange: () => void): () => void {
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) => {
    if (area !== "local" || !Object.hasOwn(changes, UI_LOCALE_KEY)) return;
    void applyUiLocale(changes[UI_LOCALE_KEY]?.newValue)
      .then(onChange)
      .catch(() => undefined);
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}
