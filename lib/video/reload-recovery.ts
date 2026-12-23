import type { MediaAvailabilityState } from "./media-association";
import { isActiveJobRunning, type TabActiveJob } from "./panel-state";
import type { VideoPlayer } from "./players";

/** Maximum recovery reloads allowed per tab activation. Strictly bounded to 1. */
export const MAX_RELOAD_RECOVERY_ATTEMPTS = 1;

/** Pending restore expires quickly so a later manual reload is never affected. */
const PENDING_RESTORE_TTL_MS = 20_000;

export interface PendingReloadRestore {
  readonly origin: string;
  readonly resumeTimeMs: number | null;
  readonly requestedAt: number;
}

export interface TabReloadRecoveryRecord {
  readonly origin: string;
  readonly attempts: number;
  readonly pendingRestore?: PendingReloadRestore;
}

export interface ReloadRecoveryEligibility {
  readonly canAutoReload: boolean;
  readonly canOfferManualReload: boolean;
  readonly reason:
    | "eligible_auto"
    | "eligible_manual"
    | "already_detected"
    | "active_job"
    | "live_broadcast"
    | "drm_protected"
    | "loop_limit_reached"
    | "unsafe_unsaved_work"
    | "auto_disabled"
    | "unauthorized";
}

const recoveryKey = (tabId: number) => `reloadRecovery:${tabId}`;

/**
 * Evaluates whether bounded reload recovery is permitted for a tab whose
 * initial DOM + Resource Timing discovery missed readable captions or media.
 */
export function evaluateReloadRecoveryEligibility(params: {
  readonly authorized: boolean;
  readonly hasOwnedSubtitles: boolean;
  readonly mediaAvailability: MediaAvailabilityState;
  readonly selectedPlayer: VideoPlayer | null | undefined;
  readonly activeJob: TabActiveJob | null | undefined;
  readonly attemptsForActivation: number;
  readonly autoReloadEnabled: boolean;
  readonly pageSafeForAutoReload: boolean;
}): ReloadRecoveryEligibility {
  if (!params.authorized) {
    return {
      canAutoReload: false,
      canOfferManualReload: false,
      reason: "unauthorized",
    };
  }
  if (isActiveJobRunning(params.activeJob)) {
    return {
      canAutoReload: false,
      canOfferManualReload: false,
      reason: "active_job",
    };
  }
  if (
    params.selectedPlayer?.isLive ||
    params.mediaAvailability.kind === "live"
  ) {
    return {
      canAutoReload: false,
      canOfferManualReload: false,
      reason: "live_broadcast",
    };
  }
  if (
    params.selectedPlayer?.drmProtected ||
    params.mediaAvailability.kind === "unsupported_drm"
  ) {
    return {
      canAutoReload: false,
      canOfferManualReload: false,
      reason: "drm_protected",
    };
  }
  // Never reload a successfully detected page.
  if (
    params.hasOwnedSubtitles ||
    params.mediaAvailability.kind === "accessible"
  ) {
    return {
      canAutoReload: false,
      canOfferManualReload: false,
      reason: "already_detected",
    };
  }
  // Strictly enforce at most one recovery reload per activation.
  if (params.attemptsForActivation >= MAX_RELOAD_RECOVERY_ATTEMPTS) {
    return {
      canAutoReload: false,
      canOfferManualReload: false,
      reason: "loop_limit_reached",
    };
  }
  if (!params.autoReloadEnabled) {
    return {
      canAutoReload: false,
      canOfferManualReload: true,
      reason: "auto_disabled",
    };
  }
  if (!params.pageSafeForAutoReload) {
    return {
      canAutoReload: false,
      canOfferManualReload: true,
      reason: "unsafe_unsaved_work",
    };
  }
  return {
    canAutoReload: true,
    canOfferManualReload: true,
    reason: "eligible_auto",
  };
}

/**
 * Self-contained page probe (serialized by Chrome) that checks whether
 * reloading could discard unsaved user input. Returns false when dirty form
 * fields, contenteditable edits, or a beforeunload handler are present.
 */
export function checkPageSafeForAutoReloadInDocument(
  expectedOrigin: string,
): boolean {
  if (location.origin !== expectedOrigin) return false;
  if (typeof window.onbeforeunload === "function") return false;
  const textInputs = Array.from(
    document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      'input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]), textarea',
    ),
  );
  for (const el of textInputs) {
    if (el.disabled || el.readOnly) continue;
    const val = (el.value ?? "").trim();
    const def = (el.defaultValue ?? "").trim();
    if (val && val !== def) return false;
  }
  const editables = Array.from(
    document.querySelectorAll<HTMLElement>(
      '[contenteditable="true"], [contenteditable=""]',
    ),
  );
  for (const el of editables) {
    if ((el.textContent ?? "").trim().length > 0) return false;
  }
  return true;
}

export async function getTabReloadRecovery(
  tabId: number,
): Promise<TabReloadRecoveryRecord | null> {
  try {
    const key = recoveryKey(tabId);
    const data = await chrome.storage.session.get(key);
    const raw = data[key] as TabReloadRecoveryRecord | undefined;
    if (!raw || typeof raw.origin !== "string") return null;
    if (
      raw.pendingRestore &&
      Date.now() - raw.pendingRestore.requestedAt > PENDING_RESTORE_TTL_MS
    ) {
      const { pendingRestore: _expired, ...rest } = raw;
      return rest;
    }
    return raw;
  } catch {
    return null;
  }
}

export async function saveTabReloadRecovery(
  tabId: number,
  record: TabReloadRecoveryRecord,
): Promise<void> {
  try {
    await chrome.storage.session.set({ [recoveryKey(tabId)]: record });
  } catch {
    // Ignore storage failures.
  }
}

export async function clearTabReloadRecovery(tabId: number): Promise<void> {
  try {
    await chrome.storage.session.remove(recoveryKey(tabId));
  } catch {
    // Ignore storage failures.
  }
}
