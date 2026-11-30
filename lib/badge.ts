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
