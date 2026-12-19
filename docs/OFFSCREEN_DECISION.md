# Maintainer decision: processing without a visible tab

**Status: approved and implemented on 2026-12-19.** FrilSub has the `offscreen` permission and runs subtitle jobs in an offscreen document on Chrome 116 and later. Chrome 102–115 keep the background tab.

## Why

Each job used to open an extension tab in the background. Chrome slows hidden tabs down, so that tab also played a silent sound while it worked.

Measured before the decision on an Apple M2, 8 GB, Chrome 159, with the same model and four threads; time to recognize 25 seconds of speech, as first run / later runs:

| Where | Time | Opens a tab |
| --- | --- | --- |
| Visible tab | 2.7 s / 1.5 s | yes |
| Hidden tab | 14.6 s / 6.4–6.6 s | yes |
| Hidden tab with silent sound | 4.3 s / 2.6 s | yes |
| Offscreen document, no silent sound | 4.0 s / 2.4–2.6 s | no |

## How it works

- **One engine.** `lib/runner/engine.ts` runs every job. `entrypoints/offscreen` and `entrypoints/runner` only differ in what their place offers.
- **Choice of place.** `lib/runner/launcher.ts` checks for `chrome.offscreen` and `runtime.getContexts`, which came with Chrome 116. If the offscreen document cannot be opened there, the job fails with a message. It never opens a tab instead.
- **Privileged calls.** The service worker checks site access, runs the script that reports the player's clock, and localizes progress text. It answers only for the job the user started in that tab.
- **Model consent.** Chrome starts a translation model download only from a click, and an offscreen document has none. The popup asks. For a job started in the floating panel the popup opens by itself where Chrome allows it (127 and later); the panel also says to open FrilSub from the toolbar.
- **Lifetime.** The document closes about four seconds after the last job. If it disappears during a job, the job ends with an error and can be started again.

## The ID for a tab's sound comes from the popup

The plan was to ask for it in the service worker. Chrome refuses that together with the isolation that recognition on several threads needs. Tested in Chrome 159:

| ID requested by | Pages isolated | Offscreen document can listen |
| --- | --- | --- |
| Service worker | no | yes |
| Service worker | yes | no, "Error starting tab capture" |
| Popup | yes | yes |

The ID works only in the process that asked for it. The service worker is never in the isolated process, also after a restart. Without isolation, recognition was about 2.7 times slower, so the popup asks Chrome inside the click on "Listen to this tab". The service worker still checks the permission, the tab and the job before it passes the ID on, once. As a result, the background cannot start a capture while the popup is closed.

## Alternatives

| Option | Why not |
| --- | --- |
| Background service worker | It cannot start workers and is not isolated, so it has no threads. Chrome also stops it when idle. |
| Popup | Closes as soon as the user clicks elsewhere, which ends the job. |
| Extension frame inside the page | Threads need the website itself to be isolated. |
| Keep the tab everywhere | Interrupts the user and needs the silent sound. |

Sources: [Offscreen API](https://developer.chrome.com/docs/extensions/reference/api/offscreen), [recording tab audio](https://developer.chrome.com/docs/extensions/how-to/web-platform/screen-capture), [Translator API](https://developer.chrome.com/docs/ai/translator-api).
