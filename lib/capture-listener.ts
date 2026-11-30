import { HOST_ACCESS, hasCrossSiteAccess } from "./activation";

type HeadersListener = (
  details: chrome.webRequest.OnHeadersReceivedDetails,
) => undefined;

// webRequest itself is optional, requested together with host access.
// At a cold worker start Chrome exposes the API only if it was granted.
export function createCaptureListener(listener: HeadersListener) {
  let revision = 0;

  function attach(): boolean {
    const event = chrome.webRequest?.onHeadersReceived;
    if (!event) return false;
    try {
      if (!event.hasListener(listener))
        event.addListener(listener, { urls: HOST_ACCESS }, ["responseHeaders"]);
      return true;
    } catch {
      // A partially retained grant may reject registration. Reconcile OFF.
      return false;
    }
  }

  function detach() {
    revision += 1;
    const event = chrome.webRequest?.onHeadersReceived;
    if (event?.hasListener(listener)) event.removeListener(listener);
  }

  async function sync(): Promise<boolean> {
    const started = revision;
    const granted = await hasCrossSiteAccess();
    if (started !== revision) return false;
    if (!granted) {
      detach();
      return false;
    }
    return attach();
  }

  return { attach, detach, sync };
}

// External host revocation can leave the optional API permission behind.
// Release it when the paired host grant is incomplete.
export async function releaseUnpairedCaptureAccess(): Promise<void> {
  if (await chrome.permissions.contains({ origins: HOST_ACCESS })) return;
  if (await chrome.permissions.contains({ permissions: ["webRequest"] }))
    await chrome.permissions.remove({ permissions: ["webRequest"] });
}
