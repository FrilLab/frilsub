import { isExtensionMessage } from "../lib/messaging";
import {
  addSubtitle,
  clearTab,
  findSubtitle,
  getTabSubtitles,
} from "../lib/storage";
import { detectSubtitle } from "../lib/subtitles/detector";
import { fetchSubtitle } from "../lib/subtitles/fetcher";

export default defineBackground(() => {
  chrome.webRequest.onHeadersReceived.addListener(
    (details): undefined => {
      if (details.tabId < 0) return;
      const contentType =
        details.responseHeaders?.find(
          (header) => header.name.toLowerCase() === "content-type",
        )?.value ?? "";
      const candidate = detectSubtitle(details.url, contentType);
      if (!candidate) return;
      const entry = {
        id: crypto.randomUUID(),
        url: details.url,
        name: candidate.name,
        format: candidate.format,
        contentType,
        detectedAt: Date.now(),
      };
      void addSubtitle(details.tabId, entry).then((added) => {
        if (added)
          void chrome.runtime
            .sendMessage({ type: "SUBTITLE_ADDED", tabId: details.tabId })
            .catch(() => undefined);
      });
    },
    { urls: ["<all_urls>"] },
    ["responseHeaders"],
  );

  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === "loading") void clearTab(tabId);
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    void clearTab(tabId);
  });

  chrome.runtime.onMessage.addListener(
    (message: unknown, sender, sendResponse) => {
      if (sender.id !== chrome.runtime.id || !isExtensionMessage(message))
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
  message: import("../types/subtitle").ExtensionMessage,
): Promise<Record<string, unknown>> {
  const tab = await chrome.tabs.get(message.tabId);
  if (tab.id !== message.tabId) throw new Error("invalidTab");
  if (message.type === "GET_SUBTITLES")
    return { ok: true, subtitles: await getTabSubtitles(message.tabId) };
  if (message.type === "GET_PERMISSION")
    return { ok: true, granted: await currentTabPermission(tab.url) };
  const entry = await findSubtitle(message.tabId, message.id);
  if (!entry) throw new Error("subtitleUnavailable");
  const url = new URL(entry.url);
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new Error("invalidUrl");
  const permissionPattern = originPattern(url.href);
  if (!permissionPattern) throw new Error("invalidUrl");
  const registeredPermission = await chrome.permissions.contains({
    origins: [permissionPattern],
  });
  if (!registeredPermission) throw new Error("permissionDenied");
  const content = await fetchSubtitle(entry.url, entry.name, entry.format);
  return { ok: true, content };
}

async function currentTabPermission(tabUrl?: string): Promise<boolean> {
  const pattern = originPattern(tabUrl);
  return pattern ? chrome.permissions.contains({ origins: [pattern] }) : false;
}

function originPattern(value?: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return `${url.origin}/*`;
  } catch {
    return null;
  }
}
