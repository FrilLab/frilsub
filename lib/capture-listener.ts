import { HOST_ACCESS, hasCrossSiteAccess } from "./activation";

type HeadersListener = (
  details: chrome.webRequest.WebResponseHeadersDetails,
) => void;

// Keep one stable callback per worker. Do not register webRequest without
// the optional host grant: Chromium rejects that on a clean installation.
export function createCaptureListener(listener: HeadersListener) {
  let revision = 0;

  function detach() {
    revision += 1;
    const event = chrome.webRequest.onHeadersReceived;
    if (event.hasListener(listener)) event.removeListener(listener);
  }

  async function sync(): Promise<boolean> {
    const started = revision;
    const granted = await hasCrossSiteAccess();
    if (started !== revision) return false;
    if (!granted) {
      detach();
      return false;
    }
    const event = chrome.webRequest.onHeadersReceived;
    if (!event.hasListener(listener))
      event.addListener(listener, { urls: HOST_ACCESS }, ["responseHeaders"]);
    return true;
  }

  return { detach, sync };
}
