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
const SOURCE_KIND_PRIORITY: Readonly<
  Record<NonNullable<SubtitleEntry["sourceKind"]>, number>
> = {
  "native-track": 4,
  "track-element": 3,
  "manifest-rendition": 2,
  network: 1,
  performance: 0,
};

function mergeSubtitleOwnership(
  existing: SubtitleEntry,
  incoming: SubtitleEntry,
): SubtitleEntry | null {
  const existingPrio = existing.sourceKind
    ? SOURCE_KIND_PRIORITY[existing.sourceKind]
    : -1;
  const incomingPrio = incoming.sourceKind
    ? SOURCE_KIND_PRIORITY[incoming.sourceKind]
    : -1;
  const next: SubtitleEntry = {
    ...existing,
    // Upgrade player/frame/document/manifest/language metadata when newly discovered.
    ...(!existing.playerId && incoming.playerId
      ? { playerId: incoming.playerId }
      : existing.playerId && incoming.playerId && incomingPrio > existingPrio
        ? { playerId: incoming.playerId }
        : {}),
    ...(incoming.playerMediaKey &&
    (!existing.playerMediaKey || incomingPrio >= existingPrio)
      ? { playerMediaKey: incoming.playerMediaKey }
      : {}),
    ...(existing.frameId === undefined && incoming.frameId !== undefined
      ? { frameId: incoming.frameId }
      : {}),
    ...(!existing.documentId && incoming.documentId
      ? { documentId: incoming.documentId }
      : {}),
    ...(incoming.documentRevision !== undefined &&
    (existing.documentRevision === undefined || incomingPrio >= existingPrio)
      ? { documentRevision: incoming.documentRevision }
      : {}),
    ...(!existing.manifestUrl && incoming.manifestUrl
      ? { manifestUrl: incoming.manifestUrl }
      : {}),
    ...(!existing.language && incoming.language
      ? { language: incoming.language }
      : {}),
    ...(incomingPrio > existingPrio && incoming.sourceKind
      ? { sourceKind: incoming.sourceKind }
      : {}),
    ...(incoming.sourceKind === "track-element" &&
    existing.sourceKind !== "track-element" &&
    incoming.name
      ? { name: incoming.name }
      : {}),
  };
  const changed =
    next.playerId !== existing.playerId ||
    next.playerMediaKey !== existing.playerMediaKey ||
    next.frameId !== existing.frameId ||
    next.documentId !== existing.documentId ||
    next.documentRevision !== existing.documentRevision ||
    next.manifestUrl !== existing.manifestUrl ||
    next.language !== existing.language ||
    next.sourceKind !== existing.sourceKind ||
    next.name !== existing.name;
  return changed ? next : null;
}

/** Files of a stream that only differ in their number, before it is certain. */
const MAX_NUMBERED_SIBLINGS = 3;

/** The address without its numbers, equal for all parts of a stream. */
function seriesOf(url: string): string | null {
  try {
    const { origin, pathname } = new URL(url);
    const series = pathname.replace(/\d+/g, "#");
    return series === pathname ? null : origin + series;
  } catch {
    return null;
  }
}

/**
 * Players load the subtitles of a stream as many short numbered files. Each is
 * only a few seconds, and together they would fill the list. The stream's own
 * manifest offers them as a whole.
 */
async function isStreamPart(
  tabId: number,
  entry: SubtitleEntry,
  list: SubtitleEntry[],
): Promise<boolean> {
  if (entry.sourceKind !== "network" && entry.sourceKind !== "performance") {
    return false;
  }
  const series = seriesOf(entry.url);
  if (!series) return false;
  const siblings = list.filter(
    (item) => !item.playerId && seriesOf(item.url) === series,
  );
  if (siblings.length < MAX_NUMBERED_SIBLINGS) return false;
  const audioKey = `audioTab:${tabId}`;
  const media = (await chrome.storage.session.get(audioKey))[audioKey] as
    | readonly { readonly kind: string }[]
    | undefined;
  if (
    !media?.some(
      ({ kind }) => kind === "hls-manifest" || kind === "dash-manifest",
    )
  ) {
    return false;
  }
  if (siblings.some((item) => !item.excluded)) {
    await chrome.storage.session.set({
      [key(tabId)]: list.map((item) =>
        siblings.includes(item) ? { ...item, excluded: true } : item,
      ),
    });
  }
  return true;
}

export async function addSubtitle(
  tabId: number,
  entry: SubtitleEntry,
): Promise<boolean> {
  const pending = writeQueue.then(async () => {
    const list = await readTabEntries(tabId);
    const existingIndex = list.findIndex((item) => item.url === entry.url);
    if (existingIndex >= 0) {
      const existing = list[existingIndex];
      if (!existing || existing.excluded) return false;
      const merged = mergeSubtitleOwnership(existing, entry);
      if (!merged) return false;
      list[existingIndex] = merged;
      await chrome.storage.session.set({ [key(tabId)]: list });
      return true;
    }
    if (await isStreamPart(tabId, entry, list)) return false;
    if (list.length >= MAX_ENTRIES_PER_TAB) return false;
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
  validationReason?: string,
): Promise<boolean> {
  const pending = writeQueue.then(async () => {
    const list = await readTabEntries(tabId);
    const hit = (item: SubtitleEntry) =>
      (match.id !== undefined && item.id === match.id) ||
      (match.url !== undefined && item.url === match.url);
    if (
      !list.some(
        (item) =>
          hit(item) &&
          (item.status !== status ||
            (validationReason !== undefined &&
              item.validationReason !== validationReason)),
      )
    ) {
      return false;
    }
    await chrome.storage.session.set({
      [key(tabId)]: list.map((item) =>
        hit(item)
          ? {
              ...item,
              status,
              ...(validationReason !== undefined ? { validationReason } : {}),
            }
          : item,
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
