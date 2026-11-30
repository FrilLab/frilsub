import { webOrigin } from "./permissions";

export const ACTIVATION_KEY = "pendingActivation";
export const HOST_ACCESS = ["http://*/*", "https://*/*"];
export const CAPTURE_ACCESS: chrome.permissions.Permissions = {
  permissions: ["webRequest"],
  origins: HOST_ACCESS,
};
const MAX_AGE_MS = 120_000;

export interface Activation {
  id: string;
  tabId: number;
  origin: string;
  createdAt: number;
}

export function validActivation(
  value: unknown,
  now = Date.now(),
): value is Activation {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<Activation>;
  return (
    typeof item.id === "string" &&
    item.id.length > 0 &&
    item.id.length <= 128 &&
    typeof item.tabId === "number" &&
    Number.isSafeInteger(item.tabId) &&
    item.tabId >= 0 &&
    typeof item.origin === "string" &&
    webOrigin(item.origin) === item.origin &&
    typeof item.createdAt === "number" &&
    now >= item.createdAt &&
    now - item.createdAt <= MAX_AGE_MS
  );
}

export function hasCrossSiteAccess() {
  return chrome.permissions.contains(CAPTURE_ACCESS);
}
