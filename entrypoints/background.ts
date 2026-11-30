import { isExtensionMessage } from "../lib/messaging";
import {
  type CaptureScope,
  hasHostAccess,
  isReplayable,
  isSafeSubtitleMime,
  matchesScope,
  webOrigin,
} from "../lib/permissions";
import {
  addSubtitle,
  clearTab,
  findSubtitle,
  getTabSubtitles,
} from "../lib/storage";
import { detectSubtitle } from "../lib/subtitles/detector";
import { fetchSubtitle } from "../lib/subtitles/fetcher";
import type { ExtensionMessage } from "../types/subtitle";

const SCOPE_KEY = "captureScope";
const MAX_IN_FLIGHT = 2;
const requests = new Map<AbortController, number>();
let queue: Promise<void> = Promise.resolve();
let sequence = 0;
let globalRevision = 0;
const tabRevisions = new Map<number, number>();

function revisionFor(tabId: number): number {
  return Math.max(globalRevision, tabRevisions.get(tabId) ?? 0);
}

function serial<T>(operation: () => Promise<T>): Promise<T> {
  const next = queue.then(operation);
  queue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function scope(): Promise<CaptureScope | undefined> {
  const data = await chrome.storage.session.get(SCOPE_KEY);
  return data[SCOPE_KEY] as CaptureScope | undefined;
}

function invalidate(tabId?: number) {
  sequence += 1;
  if (tabId === undefined) {
    globalRevision = sequence;
    tabRevisions.clear();
  } else tabRevisions.set(tabId, sequence);
  for (const [controller, id] of requests) {
    if (tabId === undefined || id === tabId) controller.abort();
  }
}

async function resetCapture() {
  const previous = await scope();
  if (previous) await clearTab(previous.tabId);
  const data = await chrome.storage.session.get(null);
  const keys = Object.keys(data).filter(
    (key) => key === SCOPE_KEY || /^tab:\d+$/.test(key),
  );
  if (keys.length) await chrome.storage.session.remove(keys);
}

async function authorizedScope(tabId: number) {
  const current = await scope();
  if (!current || current.tabId !== tabId) return undefined;
  const tab = await chrome.tabs.get(tabId);
  if (
    webOrigin(tab.url) !== current.origin ||
    (tab.pendingUrl && webOrigin(tab.pendingUrl) !== current.origin) ||
    !(await hasHostAccess(current.origin))
  )
    return undefined;
  return current;
}

export default defineBackground(() => {
  chrome.webRequest.onHeadersReceived.addListener(
    (details): undefined => {
      if (
        details.tabId < 0 ||
        !isReplayable(details.method, details.statusCode, details.type)
      )
        return;
      const contentType =
        details.responseHeaders?.find(
          (header) => header.name.toLowerCase() === "content-type",
        )?.value ?? "";
      if (!isSafeSubtitleMime(contentType)) return;
      const candidate = detectSubtitle(details.url, contentType);
      if (!candidate || !webOrigin(details.url)) return;
      const observedRevision = revisionFor(details.tabId);
      void serial(async () => {
        const current = await authorizedScope(details.tabId);
        if (
          !current ||
          !matchesScope(
            current,
            details.tabId,
            current.origin,
            details.initiator,
          ) ||
          !(await hasHostAccess(details.url)) ||
          observedRevision !== revisionFor(details.tabId)
        )
          return;
        const added = await addSubtitle(details.tabId, {
          id: crypto.randomUUID(),
          url: details.url,
          name: candidate.name,
          format: candidate.format,
          contentType,
          detectedAt: Date.now(),
        });
        if (added)
          void chrome.runtime
            .sendMessage({ type: "SUBTITLE_ADDED", tabId: details.tabId })
            .catch(() => undefined);
      }).catch(() => undefined);
    },
    { urls: ["http://*/*", "https://*/*"] },
    ["responseHeaders"],
  );

  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status !== "loading" && !changeInfo.url) return;
    invalidate(tabId);
    void serial(async () => {
      await clearTab(tabId);
      const current = await scope();
      if (
        current?.tabId === tabId &&
        changeInfo.url &&
        webOrigin(changeInfo.url) !== current.origin
      )
        await chrome.storage.session.remove(SCOPE_KEY);
    }).catch(() => undefined);
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    invalidate(tabId);
    void serial(async () => {
      await clearTab(tabId);
      if ((await scope())?.tabId === tabId)
        await chrome.storage.session.remove(SCOPE_KEY);
      tabRevisions.delete(tabId);
    }).catch(() => undefined);
  });
  chrome.permissions.onRemoved.addListener(() => {
    invalidate();
    // Conservative: any revocation clears capture state and signed URLs.
    void serial(resetCapture).catch(() => undefined);
  });

  chrome.runtime.onMessage.addListener(
    (message: unknown, sender, sendResponse) => {
      if (
        sender.id !== chrome.runtime.id ||
        sender.tab ||
        sender.url !== chrome.runtime.getURL("popup.html") ||
        !isExtensionMessage(message)
      )
        return;
      void handle(message)
        .then(sendResponse)
        .catch((error: unknown) => {
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : "requestFailed",
          });
        });
      return true;
    },
  );
});

async function handle(
  message: ExtensionMessage,
): Promise<Record<string, unknown>> {
  if (message.type === "GET_PERMISSION") {
    return serial(async () => {
      const tab = await chrome.tabs.get(message.tabId);
      const origin = webOrigin(tab.url);
      const granted = !!origin && (await hasHostAccess(origin));
      if (granted && origin && tab.active && !tab.pendingUrl) {
        const current = await scope();
        if (current?.tabId !== message.tabId || current.origin !== origin) {
          invalidate();
          await resetCapture();
          await chrome.storage.session.set({
            [SCOPE_KEY]: { tabId: message.tabId, origin },
          });
        }
      }
      return { ok: true, granted };
    });
  }
  if (message.type === "GET_SUBTITLES") {
    return serial(async () => ({
      ok: true,
      subtitles: (await authorizedScope(message.tabId))
        ? await getTabSubtitles(message.tabId)
        : [],
    }));
  }
  const controller = new AbortController();
  const requestRevision = revisionFor(message.tabId);
  try {
    const entry = await serial(async () => {
      if (!(await authorizedScope(message.tabId)))
        throw new Error("permissionDenied");
      const item = await findSubtitle(message.tabId, message.id);
      if (!item || !webOrigin(item.url)) throw new Error("subtitleUnavailable");
      if (!(await hasHostAccess(item.url))) throw new Error("permissionDenied");
      if (requestRevision !== revisionFor(message.tabId))
        throw new Error("subtitleUnavailable");
      if (requests.size >= MAX_IN_FLIGHT) throw new Error("requestFailed");
      requests.set(controller, message.tabId);
      return item;
    });
    const content = await fetchSubtitle(
      entry.url,
      entry.name,
      entry.format,
      controller.signal,
    );
    return await serial(async () => {
      if (
        controller.signal.aborted ||
        requestRevision !== revisionFor(message.tabId) ||
        !(await authorizedScope(message.tabId)) ||
        !(await hasHostAccess(entry.url)) ||
        !(await findSubtitle(message.tabId, message.id))
      )
        throw new Error("subtitleUnavailable");
      return { ok: true, content };
    });
  } finally {
    requests.delete(controller);
  }
}
