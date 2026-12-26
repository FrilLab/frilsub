import { initializeUiLocale, uiMessage } from "./ui-locale";
export function badgeText(count: number): string {
  return count > 0 ? String(Math.min(count, 999)) : "";
}

export async function setTabBadge(tabId: number, count: number) {
  await chrome.action
    .setBadgeBackgroundColor({ tabId, color: "#171717" })
    .catch(() => undefined);
  // Custom text colors are available from Chrome 110. Older versions
  // retain Chrome's automatic contrasting text color.
  if (typeof chrome.action.setBadgeTextColor === "function")
    await chrome.action
      .setBadgeTextColor({ tabId, color: "#ffcd49" })
      .catch(() => undefined);
  await chrome.action
    .setBadgeText({ tabId, text: badgeText(count) })
    .catch(() => undefined);
}

export async function setTabAppearance(
  tabId: number,
  active: boolean,
  count: number,
) {
  await initializeUiLocale();
  const path = active
    ? { 16: "/icon/16.png", 32: "/icon/32.png" }
    : { 16: "/icon/off-16.png", 32: "/icon/off-32.png" };
  await Promise.all([
    chrome.action.setIcon({ tabId, path }).catch(() => undefined),
    chrome.action
      .setTitle({
        tabId,
        title: uiMessage(active ? "actionTitleOn" : "actionTitleOff"),
      })
      .catch(() => undefined),
    setTabBadge(tabId, active ? count : 0),
  ]);
}
