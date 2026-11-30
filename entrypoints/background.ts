import {
  ACTIVATION_KEY,
  HOST_ACCESS,
  hasCrossSiteAccess,
  validActivation,
} from "../lib/activation";
import { setTabBadge } from "../lib/badge";
import {
  createCaptureListener,
  releaseUnpairedCaptureAccess,
} from "../lib/capture-listener";
import {
  addSite,
  canCapture,
  getDetectionSettings,
  saveDetectionSettings,
} from "../lib/detection-state";
import { isExtensionMessage } from "../lib/messaging";
import {
  hasHostAccess,
  isReplayable,
  isSafeSubtitleMime,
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
  const data = await chrome.storage.session.get(null);
  const keys = Object.keys(data).filter((key) => /^tab:\d+$/.test(key));
  await chrome.storage.session.remove([
    ...keys,
    "captureScope",
    ACTIVATION_KEY,
  ]);
  await Promise.all(keys.map((key) => setTabBadge(Number(key.slice(4)), 0)));
}

async function authorizedOrigin(tabId: number): Promise<string | undefined> {
  const settings = await getDetectionSettings();
  if (!settings.enabled || !(await hasCrossSiteAccess())) return undefined;
  const tab = await chrome.tabs.get(tabId);
  const origin = webOrigin(tab.url);
  if (
    !origin ||
    !canCapture(settings, origin) ||
    (tab.pendingUrl && webOrigin(tab.pendingUrl) !== origin) ||
    !(await hasHostAccess(origin))
  )
    return undefined;
  return origin;
}

async function cancelPendingForTab(tabId: number) {
  const data = await chrome.storage.session.get(ACTIVATION_KEY);
  const pending = data[ACTIVATION_KEY];
  if (validActivation(pending) && pending.tabId === tabId)
    await chrome.storage.session.remove(ACTIVATION_KEY);
}

// The popup may close during native consent. Finish the explicit session
// intent in the worker without requiring another click.
async function completeActivation() {
  const data = await chrome.storage.session.get(ACTIVATION_KEY);
  const pending = data[ACTIVATION_KEY];
  if (!validActivation(pending)) {
    if (pending) await chrome.storage.session.remove(ACTIVATION_KEY);
    return;
  }
  if (!(await capture.sync())) return;
  const tab = await chrome.tabs.get(pending.tabId).catch(() => undefined);
  if (
    !tab?.active ||
    tab.pendingUrl ||
    webOrigin(tab.url) !== pending.origin ||
    !(await hasHostAccess(pending.origin))
  ) {
    await chrome.storage.session.remove(ACTIVATION_KEY);
    return;
  }
  const settings = await getDetectionSettings();
  await saveDetectionSettings(
    addSite({ ...settings, enabled: true }, pending.origin),
  );
  await chrome.storage.session.remove(ACTIVATION_KEY);
}

async function stateFor(tabId: number) {
  const settings = await getDetectionSettings();
  const tab = await chrome.tabs.get(tabId);
  const origin = webOrigin(tab.url);
  const crossSiteGranted = await hasCrossSiteAccess();
  const granted =
    crossSiteGranted && !!origin && (await hasHostAccess(origin));
  const allowed = !!origin && settings.sites.includes(origin);
  const subtitles =
    settings.enabled && granted && allowed
      ? (await getTabSubtitles(tabId)).filter(
          (entry) => entry.pageOrigin === origin,
        )
      : [];
  await setTabBadge(tabId, subtitles.length);
  return {
    ok: true,
    enabled: settings.enabled,
    allowed,
    granted,
    crossSiteGranted,
    origin,
    subtitles,
  };
}

const capture = createCaptureListener((details): undefined => {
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
    const origin = await authorizedOrigin(details.tabId);
    if (
      !origin ||
      webOrigin(details.initiator) !== origin ||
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
      pageOrigin: origin,
    });
    if (added) {
      await setTabBadge(
        details.tabId,
        (await getTabSubtitles(details.tabId)).length,
      );
    }
  }).catch(() => undefined);
});

export default defineBackground(() => {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status !== "loading" && !changeInfo.url) return;
    invalidate(tabId);
    void serial(async () => {
      await clearTab(tabId);
      await setTabBadge(tabId, 0);
      await cancelPendingForTab(tabId);
    }).catch(() => undefined);
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    invalidate(tabId);
    void serial(async () => {
      await clearTab(tabId);
      await cancelPendingForTab(tabId);
      tabRevisions.delete(tabId);
    }).catch(() => undefined);
  });
  chrome.permissions.onAdded.addListener((permission) => {
    if (
      permission.permissions?.includes("webRequest") ||
      permission.origins?.some(
        (origin) =>
          HOST_ACCESS.includes(origin) ||
          origin === "<all_urls>" ||
          origin === "*://*/*",
      )
    )
      void serial(async () => {
        await capture.sync();
        await completeActivation();
      }).catch(() => undefined);
  });
  chrome.permissions.onRemoved.addListener(() => {
    capture.detach();
    invalidate();
    // Conservative: any revocation clears capture state and signed URLs.
    void serial(async () => {
      await saveDetectionSettings({ enabled: false, sites: [] });
      await resetCapture();
      await releaseUnpairedCaptureAccess();
    }).catch(() => undefined);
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

  // Register synchronously when the optional API is available. The first
  // response that wakes an idle worker must not wait for a permission promise.
  capture.attach();
  // Reconcile externally changed grants, without delaying wake-up delivery.
  void serial(async () => {
    if (!(await capture.sync())) await releaseUnpairedCaptureAccess();
  }).catch(() => undefined);
});

async function handle(
  message: ExtensionMessage,
): Promise<Record<string, unknown>> {
  if (message.type === "GET_STATE")
    return serial(() => stateFor(message.tabId));
  if (message.type === "STOP_DETECTION") {
    invalidate();
    return serial(async () => {
      const settings = await getDetectionSettings();
      await saveDetectionSettings({ ...settings, enabled: false });
      await resetCapture();
      return stateFor(message.tabId);
    });
  }
  if (message.type === "BEGIN_ACTIVATION") {
    return serial(async () => {
      const tab = await chrome.tabs.get(message.tabId);
      const origin = webOrigin(tab.url);
      if (!tab.active || !origin || origin !== message.origin || tab.pendingUrl)
        throw new Error("permissionDenied");
      await chrome.storage.session.set({
        [ACTIVATION_KEY]: {
          id: message.id,
          tabId: message.tabId,
          origin,
          createdAt: Date.now(),
        },
      });
      await completeActivation();
      return stateFor(message.tabId);
    });
  }
  if (message.type === "FINISH_ACTIVATION") {
    return serial(async () => {
      const data = await chrome.storage.session.get(ACTIVATION_KEY);
      const pending = data[ACTIVATION_KEY];
      if (
        validActivation(pending) &&
        pending.id === message.id &&
        pending.tabId === message.tabId
      )
        await completeActivation();
      return stateFor(message.tabId);
    });
  }
  if (message.type === "CANCEL_ACTIVATION") {
    return serial(async () => {
      const data = await chrome.storage.session.get(ACTIVATION_KEY);
      const pending = data[ACTIVATION_KEY];
      if (
        validActivation(pending) &&
        pending.id === message.id &&
        pending.tabId === message.tabId
      )
        await chrome.storage.session.remove(ACTIVATION_KEY);
      return { ok: true };
    });
  }
  const controller = new AbortController();
  const requestRevision = revisionFor(message.tabId);
  try {
    const entry = await serial(async () => {
      const origin = await authorizedOrigin(message.tabId);
      if (!origin) throw new Error("permissionDenied");
      const item = await findSubtitle(message.tabId, message.id);
      if (!item || item.pageOrigin !== origin || !webOrigin(item.url))
        throw new Error("subtitleUnavailable");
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
        (await authorizedOrigin(message.tabId)) !== entry.pageOrigin ||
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
