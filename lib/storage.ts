import type { SubtitleCandidateStatus, SubtitleEntry } from "../types/subtitle";

const key = (tabId: number) => `tab:${tabId}`;
const MAX_ENTRIES_PER_TAB = 100;
const MAX_ENTRIES_TOTAL = 500;
let writeQueue: Promise<void> = Promise.resolve();
async function readTabEntries(tabId: number): Promise<SubtitleEntry[]> {
  const data = await chrome.storage.session.get(key(tabId));
  return (data[key(tabId)] as SubtitleEntry[] | undefined) ?? [];
}
export async function getTabSubtitles(tabId: number): Promise<SubtitleEntry[]> {
  return (await readTabEntries(tabId)).filter((entry) => !entry.excluded);
}
export async function addSubtitle(
  tabId: number,
  entry: SubtitleEntry,
): Promise<boolean> {
  const pending = writeQueue.then(async () => {
    const list = await readTabEntries(tabId);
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
// Retain a bounded, tab-scoped tombstone to suppress repeated requests for
// this URL. It shares the existing entry cap and navigation cleanup.
export async function excludeSubtitle(
  tabId: number,
  id: string,
): Promise<void> {
  const pending = writeQueue.then(async () => {
    const list = await readTabEntries(tabId);
    const entry = list.find((item) => item.id === id);
    if (!entry || entry.excluded) return;
    await chrome.storage.session.set({
      [key(tabId)]: list.map((item) =>
        item.id === id ? { ...item, excluded: true } : item,
      ),
    });
  });
  writeQueue = pending.then(
    () => undefined,
    () => undefined,
  );
  await pending;
}
/** Records what a candidate turned out to be. Matches by id or by URL. */
export async function setSubtitleStatus(
  tabId: number,
  match: { readonly id?: string; readonly url?: string },
  status: SubtitleCandidateStatus,
): Promise<boolean> {
  const pending = writeQueue.then(async () => {
    const list = await readTabEntries(tabId);
    const hit = (item: SubtitleEntry) =>
      (match.id !== undefined && item.id === match.id) ||
      (match.url !== undefined && item.url === match.url);
    if (!list.some((item) => hit(item) && item.status !== status)) return false;
    await chrome.storage.session.set({
      [key(tabId)]: list.map((item) =>
        hit(item) ? { ...item, status } : item,
      ),
    });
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
