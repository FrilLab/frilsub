import type { SubtitleEntry } from "../types/subtitle";

const key = (tabId: number) => `tab:${tabId}`;
const MAX_ENTRIES_PER_TAB = 100;
const MAX_ENTRIES_TOTAL = 500;
let writeQueue: Promise<void> = Promise.resolve();
export async function getTabSubtitles(tabId: number): Promise<SubtitleEntry[]> {
  const data = await chrome.storage.session.get(key(tabId));
  return (data[key(tabId)] as SubtitleEntry[] | undefined) ?? [];
}
export async function addSubtitle(
  tabId: number,
  entry: SubtitleEntry,
): Promise<boolean> {
  const pending = writeQueue.then(async () => {
    const list = await getTabSubtitles(tabId);
    if (
      list.length >= MAX_ENTRIES_PER_TAB ||
      list.some((item) => item.url === entry.url)
    )
      return false;
    const session = await chrome.storage.session.get(null);
    const total = Object.entries(session)
      .filter(([storageKey]) => /^tab:\d+$/.test(storageKey))
      .reduce(
        (count, [, value]) => count + (Array.isArray(value) ? value.length : 0),
        0,
      );
    if (total >= MAX_ENTRIES_TOTAL) return false;
    list.push(entry);
    await chrome.storage.session.set({ [key(tabId)]: list });
    return true;
  });
  writeQueue = pending.then(
    () => undefined,
    () => undefined,
  );
  return pending;
}
export async function clearTab(tabId: number): Promise<void> {
  const pending = writeQueue.then(() =>
    chrome.storage.session.remove(key(tabId)),
  );
  writeQueue = pending.then(
    () => undefined,
    () => undefined,
  );
  await pending;
}
export async function findSubtitle(
  tabId: number,
  id: string,
): Promise<SubtitleEntry | undefined> {
  return (await getTabSubtitles(tabId)).find((entry) => entry.id === id);
}
