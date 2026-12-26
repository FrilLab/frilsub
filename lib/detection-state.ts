import { webOrigin } from "./permissions";

export const DETECTION_KEY = "detectionSettings";
const MAX_SITES = 100;

export interface DetectionSettings {
  enabled: boolean;
  sites: string[];
}

export function normalizeSettings(value: unknown): DetectionSettings {
  if (!value || typeof value !== "object") return { enabled: false, sites: [] };
  const data = value as Partial<DetectionSettings>;
  const sites = Array.isArray(data.sites)
    ? data.sites.filter(
        (site) => typeof site === "string" && webOrigin(site) === site,
      )
    : [];
  return {
    enabled: data.enabled === true,
    sites: [...new Set(sites)].slice(0, MAX_SITES),
  };
}

export async function getDetectionSettings(): Promise<DetectionSettings> {
  const data = await chrome.storage.session.get(DETECTION_KEY);
  return normalizeSettings(data[DETECTION_KEY]);
}

export async function saveDetectionSettings(settings: DetectionSettings) {
  await chrome.storage.session.set({
    [DETECTION_KEY]: normalizeSettings(settings),
  });
}

export function addSite(
  settings: DetectionSettings,
  origin: string,
): DetectionSettings {
  if (webOrigin(origin) !== origin || settings.sites.includes(origin))
    return settings;
  if (settings.sites.length >= MAX_SITES) throw new Error("requestFailed");
  return { ...settings, sites: [...settings.sites, origin] };
}

export function canCapture(
  settings: DetectionSettings,
  origin: string | null,
): boolean {
  return settings.enabled && !!origin && settings.sites.includes(origin);
}

/** Message key that says why detection is off, or null when nothing needs saying. */
export function detectionHintKey(
  state: { readonly enabled: boolean; readonly origin: string | null } | null,
  active: boolean,
): "detectionUnsupportedPage" | "siteInactive" | "detectionPaused" | null {
  if (!state || active) return null;
  if (!state.origin) return "detectionUnsupportedPage";
  return state.enabled ? "siteInactive" : "detectionPaused";
}
