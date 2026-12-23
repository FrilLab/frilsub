import type { AudioEntry, AudioResourceSummary } from "../../types/audio";

const key = (tabId: number) => `audioTab:${tabId}`;
const MAX_AUDIO_PER_TAB = 50;
const MAX_AUDIO_TOTAL = 250;
let writeQueue: Promise<void> = Promise.resolve();

async function readAudioEntries(tabId: number): Promise<AudioEntry[]> {
  const data = await chrome.storage.session.get(key(tabId));
  return (data[key(tabId)] as AudioEntry[] | undefined) ?? [];
}

export function sanitizeAudioEntry(entry: AudioEntry): AudioResourceSummary {
  return {
    id: entry.id,
    ...(entry.urlHash ? { urlHash: entry.urlHash } : {}),
    ...(entry.canonicalPath ? { canonicalPath: entry.canonicalPath } : {}),
    name: entry.name,
    format: entry.format,
    kind: entry.kind,
    contentType: entry.contentType,
    contentLength: entry.contentLength,
    timelineOffsetMs: entry.timelineOffsetMs,
    detectedAt: entry.detectedAt,
    ...(entry.pageOrigin ? { pageOrigin: entry.pageOrigin } : {}),
    ...(entry.frameId !== undefined ? { frameId: entry.frameId } : {}),
    ...(entry.documentRevision !== undefined
      ? { documentRevision: entry.documentRevision }
      : {}),
    ...(entry.documentId ? { documentId: entry.documentId } : {}),
    ...(entry.unsupportedReason
      ? { unsupportedReason: entry.unsupportedReason }
      : {}),
  };
}

export async function getTabAudioResources(
  tabId: number,
): Promise<AudioEntry[]> {
  return readAudioEntries(tabId);
}

export async function addAudioResource(
  tabId: number,
  entry: AudioEntry,
): Promise<boolean> {
  const pending = writeQueue.then(async () => {
    const list = await readAudioEntries(tabId);
    const known = list.findIndex((item) => item.url === entry.url);
    const isPart = (item: AudioEntry | undefined) =>
      item?.kind === "unsupported-stream";
    if (known >= 0) {
      // Its request looked like a part of a stream, but a player has it as its
      // own source, so it is a file.
      if (!isPart(list[known]) || isPart(entry)) return false;
      list.splice(known, 1);
    }
    // Segments only tell us that a stream exists; one record per format is
    // enough and keeps players from filling the list with chunk URLs.
    if (
      entry.kind === "unsupported-stream" &&
      entry.unsupportedReason === "segmented_stream" &&
      list.some(
        (item) =>
          item.kind === "unsupported-stream" &&
          item.unsupportedReason === "segmented_stream" &&
          item.format === entry.format,
      )
    ) {
      return false;
    }
    if (list.length >= MAX_AUDIO_PER_TAB) {
      // Keep manifests: they are requested once, before their segments.
      const evictable = list.findIndex(
        (item) => item.kind !== "hls-manifest" && item.kind !== "dash-manifest",
      );
      list.splice(Math.max(0, evictable), 1);
    }
    const session = await chrome.storage.session.get(null);
    const total = Object.entries(session)
      .filter(([storageKey]) => /^audioTab:\d+$/.test(storageKey))
      .reduce(
        (count, [, value]) => count + (Array.isArray(value) ? value.length : 0),
        0,
      );
    if (total >= MAX_AUDIO_TOTAL) return false;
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

export async function findAudioResource(
  tabId: number,
  id: string,
): Promise<AudioEntry | undefined> {
  return (await readAudioEntries(tabId)).find((entry) => entry.id === id);
}

export async function clearTabAudioResources(tabId: number): Promise<void> {
  const pending = writeQueue.then(() =>
    chrome.storage.session.remove(key(tabId)),
  );
  writeQueue = pending.then(
    () => undefined,
    () => undefined,
  );
  await pending;
}
