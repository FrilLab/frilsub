import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  addSubtitle,
  clearTab,
  excludeSubtitle,
  findSubtitle,
  getTabSubtitles,
} from "../lib/storage";
import type { SubtitleEntry } from "../types/subtitle";

const session = new Map<string, unknown>();
const testEntry = (id: string, url: string): SubtitleEntry => ({
  id,
  url,
  name: id,
  format: "vtt",
  contentType: "text/vtt",
  detectedAt: 1,
});

beforeEach(() => {
  session.clear();
  vi.stubGlobal("chrome", {
    storage: {
      session: {
        get: vi.fn(async (key: string | null) =>
          key === null
            ? Object.fromEntries(session)
            : session.has(key)
              ? { [key]: session.get(key) }
              : {},
        ),
        set: vi.fn(async (values: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(values))
            session.set(key, value);
        }),
        remove: vi.fn(async (key: string) => {
          session.delete(key);
        }),
      },
    },
  });
});

describe("tab-scoped session state", () => {
  it("isolates tabs, deduplicates URLs and restores session values after reads", async () => {
    const duplicateResults = await Promise.all([
      addSubtitle(1, testEntry("a", "https://a.test/a.vtt")),
      addSubtitle(1, testEntry("b", "https://a.test/a.vtt")),
    ]);
    expect(duplicateResults.sort()).toEqual([false, true]);
    expect(await addSubtitle(2, testEntry("c", "https://a.test/a.vtt"))).toBe(
      true,
    );
    expect((await getTabSubtitles(1)).map((item) => item.id)).toEqual(["a"]);
    expect((await getTabSubtitles(2)).map((item) => item.id)).toEqual(["c"]);
    expect((await findSubtitle(1, "a"))?.url).toBe("https://a.test/a.vtt");
  });

  it("hides confirmed thumbnails, suppresses repeat URLs and resets on navigation", async () => {
    const url = "https://a.test/sprite.vtt";
    await addSubtitle(1, testEntry("a", url));
    await addSubtitle(1, testEntry("b", "https://a.test/caption.vtt"));
    await addSubtitle(2, testEntry("c", url));
    await excludeSubtitle(1, "a");
    expect((await getTabSubtitles(1)).map((item) => item.id)).toEqual(["b"]);
    expect(await findSubtitle(1, "a")).toBeUndefined();
    expect(await addSubtitle(1, testEntry("repeat", url))).toBe(false);
    expect((await getTabSubtitles(2)).map((item) => item.id)).toEqual(["c"]);
    await clearTab(1);
    expect(await addSubtitle(1, testEntry("new", url))).toBe(true);
  });

  it("clears a tab on navigation or tab removal", async () => {
    await addSubtitle(3, testEntry("a", "https://a.test/a.srt"));
    await clearTab(3);
    expect(await getTabSubtitles(3)).toEqual([]);
  });

  it("caps the total number of session entries", async () => {
    session.set(
      "tab:99",
      Array.from({ length: 500 }, (_, index) =>
        testEntry(String(index), `https://site.test/${index}.vtt`),
      ),
    );
    expect(
      await addSubtitle(4, testEntry("new", "https://site.test/new.vtt")),
    ).toBe(false);
  });
});
