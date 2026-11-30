export function badgeText(count: number): string {
  return count > 0 ? String(Math.min(count, 999)) : "";
}

export async function setTabBadge(tabId: number, count: number) {
  await chrome.action
    .setBadgeBackgroundColor({ tabId, color: "#1186ce" })
    .catch(() => undefined);
  await chrome.action
    .setBadgeText({ tabId, text: badgeText(count) })
    .catch(() => undefined);
}
