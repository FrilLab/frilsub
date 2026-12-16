import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const LOCALES = ["en", "ko", "ja"] as const;
const VALID_CHROME_I18N_KEY = /^[A-Za-z0-9_@]+$/;

function loadCatalog(
  locale: (typeof LOCALES)[number],
): Record<string, { message: string }> {
  const filePath = resolve(
    process.cwd(),
    `public/_locales/${locale}/messages.json`,
  );
  return JSON.parse(readFileSync(filePath, "utf8")) as Record<
    string,
    { message: string }
  >;
}

describe("Chrome i18n locale catalogs", () => {
  it("uses valid Chrome message names and keeps EN/KO/JA keys aligned", () => {
    const catalogs = Object.fromEntries(
      LOCALES.map((locale) => [locale, loadCatalog(locale)]),
    );
    const enKeys = Object.keys(catalogs.en ?? {}).sort();
    expect(enKeys.length).toBeGreaterThan(0);

    for (const locale of LOCALES) {
      const catalog = catalogs[locale] ?? {};
      const keys = Object.keys(catalog).sort();
      expect(keys).toEqual(enKeys);
      for (const key of keys) {
        expect(key).toMatch(VALID_CHROME_I18N_KEY);
        expect(catalog[key]?.message.trim().length).toBeGreaterThan(0);
      }
    }
  });
});
