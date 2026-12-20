const OFFSCREEN_PATH = "offscreen.html";
const RUNNER_PATH = "runner.html";
const PING_TIMEOUT_MS = 3_000;
const READY_TIMEOUT_MS = 6_000;

/** Jobs the engine is running, or `null` when there is no engine. */
export interface RunnerStatus {
  readonly tabId?: number;
  readonly jobIds: readonly string[];
}

/** First version whose offscreen documents can receive a tab's sound. */
const OFFSCREEN_SINCE = 116;

/**
 * Reads the version number because Chrome 115 already has both functions, but
 * not the tab sound.
 */
export function supportsOffscreen(): boolean {
  const version = /Chrom(?:e|ium)\/(\d+)/.exec(navigator.userAgent)?.[1];
  return (
    Number(version) >= OFFSCREEN_SINCE &&
    typeof chrome.offscreen?.createDocument === "function" &&
    typeof chrome.runtime.getContexts === "function"
  );
}

export function isRunnerUrl(url: string | undefined): boolean {
  return [OFFSCREEN_PATH, RUNNER_PATH].some((path) => {
    const own = chrome.runtime.getURL(path);
    return url === own || Boolean(url?.startsWith(`${own}?`));
  });
}

/**
 * Starts and finds the one page that runs subtitle jobs. On Chrome 116 and
 * later that is an offscreen document and never a tab, even if it fails.
 */
export function createRunnerLauncher() {
  let tabId: number | null = null;
  let opening: Promise<boolean> | null = null;
  let readyWaiters: (() => void)[] = [];

  /** Asks the page itself: a restarted service worker has forgotten it. */
  const ping = async (): Promise<RunnerStatus | null> => {
    const reply = (await Promise.race([
      chrome.runtime.sendMessage({ type: "RUNNER_PING" }).catch(() => null),
      new Promise<null>((resolve) =>
        setTimeout(() => resolve(null), PING_TIMEOUT_MS),
      ),
    ])) as { ok?: boolean; tabId?: number; jobIds?: string[] } | null;
    tabId = reply?.ok ? (reply.tabId ?? null) : null;
    if (!reply?.ok) return null;
    return {
      jobIds: reply.jobIds ?? [],
      ...(tabId === null ? {} : { tabId }),
    };
  };

  const openOffscreen = async (): Promise<boolean> => {
    const existing = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
    });
    // It exists but did not answer, and Chrome allows only one.
    if (existing.length > 0) {
      await chrome.offscreen.closeDocument().catch(() => undefined);
    }
    // Resolves once the page has loaded and listens.
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_PATH,
      reasons: ["WORKERS", "USER_MEDIA"],
      justification:
        "Recognizes and translates speech of a video on this device.",
    });
    return (await ping()) !== null;
  };

  const openTab = async (): Promise<boolean> => {
    const ready = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, READY_TIMEOUT_MS);
      readyWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
    const created = await chrome.tabs.create({
      url: chrome.runtime.getURL(RUNNER_PATH),
      active: false,
    });
    if (!created.id) return false;
    tabId = created.id;
    await ready;
    return true;
  };

  return {
    ping,
    /** Opens the page that runs jobs unless it is there. */
    async ensure(): Promise<boolean> {
      if (opening) return opening;
      if (await ping()) return true;
      opening ??= (supportsOffscreen() ? openOffscreen() : openTab())
        .catch(() => false)
        .finally(() => {
          opening = null;
        });
      return opening;
    },
    ready() {
      for (const resolve of readyWaiters) resolve();
      readyWaiters = [];
    },
    isOwnTab: (id: number) => id === tabId,
    setTab(id: number) {
      tabId = id;
    },
    forgetTab() {
      tabId = null;
    },
    /** Brings an older Chrome's runner tab to the front, for its consent. */
    async showTab(): Promise<boolean> {
      if (tabId === null) return false;
      const shown = await chrome.tabs
        .update(tabId, { active: true })
        .catch(() => undefined);
      return Boolean(shown);
    },
    async isTabShown(): Promise<boolean> {
      if (tabId === null) return false;
      const tab = await chrome.tabs.get(tabId).catch(() => undefined);
      return Boolean(tab?.active);
    },
    /**
     * Closes the runner tab, which asked for it itself, but never the last tab
     * of a window. Older versions hide its address, so it cannot be compared.
     */
    async closeTab(): Promise<void> {
      if (tabId === null) return;
      const target = tabId;
      const tab = await chrome.tabs.get(target).catch(() => undefined);
      if (!tab) return;
      const siblings = await chrome.tabs
        .query({ windowId: tab.windowId })
        .catch(() => []);
      if (siblings.length <= 1) return;
      tabId = null;
      await chrome.tabs.remove(target).catch(() => undefined);
    },
  };
}
