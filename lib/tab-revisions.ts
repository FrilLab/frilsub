/**
 * Counts how often each tab's page was replaced. Stored records carry the
 * count they were found at, so it has to outlive the service worker, which
 * Chrome stops after some idle seconds while the records stay.
 */
const REVISIONS_KEY = "tabRevisions";
/** Matches no revision: the page changed while the count was being read. */
const CHANGED_MEANWHILE = -1;

interface StoredRevisions {
  readonly sequence: number;
  readonly global: number;
  readonly tabs: Readonly<Record<string, number>>;
}

const count = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : 0;

export function createTabRevisions() {
  let sequence = 0;
  let global = 0;
  const tabs = new Map<number, number>();

  /** Changes in the life of this worker, to notice one while waiting. */
  let allChanges = 0;
  const changes = new Map<number, number>();
  const changesOf = (tabId: number) => allChanges + (changes.get(tabId) ?? 0);

  const current = (tabId: number): number =>
    Math.max(global, tabs.get(tabId) ?? 0);

  const save = () =>
    chrome.storage.session
      .set({
        [REVISIONS_KEY]: { sequence, global, tabs: Object.fromEntries(tabs) },
      })
      .catch(() => undefined);

  const restore = async () => {
    const data = await chrome.storage.session
      .get(REVISIONS_KEY)
      .catch(() => undefined);
    const stored = data?.[REVISIONS_KEY] as
      | Partial<StoredRevisions>
      | undefined;
    const before = count(stored?.sequence);
    // Changes seen while reading are newer than everything stored.
    const changed = sequence > 0;
    sequence += before;
    if (global > 0) {
      global += before;
    } else {
      global = count(stored?.global);
    }
    for (const [tabId, revision] of tabs) tabs.set(tabId, revision + before);
    for (const [key, revision] of Object.entries(stored?.tabs ?? {})) {
      const tabId = Number(key);
      if (!tabs.has(tabId)) tabs.set(tabId, count(revision));
    }
    if (changed) await save();
  };
  let restored = false;
  const ready: Promise<void> = restore()
    .catch(() => undefined)
    .then(() => {
      restored = true;
    });

  return {
    /** Settles once the counts of an earlier service worker are back. */
    ready,
    current,
    /** The revision as of now, for an event that may be what woke the worker. */
    async observe(tabId: number): Promise<number> {
      const before = changesOf(tabId);
      await ready;
      return changesOf(tabId) === before ? current(tabId) : CHANGED_MEANWHILE;
    },
    invalidate(tabId?: number): void {
      sequence += 1;
      if (tabId === undefined) {
        global = sequence;
        allChanges += 1;
        tabs.clear();
      } else {
        tabs.set(tabId, sequence);
        changes.set(tabId, (changes.get(tabId) ?? 0) + 1);
      }
      if (restored) void save();
    },
    forget(tabId: number): void {
      tabs.delete(tabId);
      if (restored) void save();
    },
  };
}
