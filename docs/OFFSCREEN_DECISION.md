# Maintainer decision needed: processing without a visible tab

**Status: waiting for the maintainer. Nothing here is implemented, and the manifest is unchanged.**

## Question

May FrilSub add Chrome's `offscreen` permission, so that subtitle jobs no longer open a browser tab?

**Recommendation: yes**, for Chrome 116 and later, keeping the current tab as the fallback for Chrome 102–115.

## What users see today

Each job opens an extension tab in the background and closes it about four seconds after the last job ends. Chrome slows hidden tabs down, so the tab also plays a silent sound while it works (approved earlier; see `RELEASE_2.0.md`).

## Measured

Apple M2, 8 GB, Chrome 159, 2026-12-19. A throwaway copy of the build was given the `offscreen` permission. Same model and four threads in each place; time to recognize 25 seconds of speech, as first run / later runs.

| Where | Time | Opens a tab |
| --- | --- | --- |
| Visible tab | 2.7 s / 1.5 s | yes |
| Hidden tab | 14.6 s / 6.4–6.6 s | yes |
| Hidden tab with silent sound (today) | 4.3 s / 2.6 s | yes |
| Offscreen document, no silent sound | 4.0 s / 2.4–2.6 s | no |

In the offscreen document, the stored model, worker threads and an installed Chrome translation model all worked.

## What would change

- **Better:** no extra tab, and no silent sound on Chrome 116 and later. Speed stays about the same.
- **Cost:** two ways to host a job instead of one, with the tab kept for older versions.
- **Privacy:** no change. Same local model, same consent, and nothing is sent. `offscreen` gives no access to pages or data.

| Chrome | Offscreen support |
| --- | --- |
| 102–108 | None. The tab stays. |
| 109–115 | Available, but it cannot receive tab sound. The tab stays, to keep one rule. |
| 116 and later | Available, including listening to a tab. |

## Work needed

Offscreen documents can use only Chrome's `runtime` API. The runner also uses `tabs`, `tabCapture`, `scripting`, `permissions` and `i18n`, so the background worker must do these for it:

- request the tab's stream ID and pass it on;
- inject the script that reports the player's clock;
- check site access;
- turn progress into localized text, which the popup and panel can do themselves.

Asking to download a translation model needs a real click. The popup already handles that. The floating panel opens the runner tab for it today, and would open it only for that question.

## Alternatives

| Option | Why not |
| --- | --- |
| Background service worker | It cannot start workers and is not isolated, so it has no threads. Chrome also stops it when idle. |
| Popup | Closes as soon as the user clicks elsewhere, which ends the job. |
| Extension frame inside the page | Threads need the website itself to be isolated. Recognition would be about 2.7 times slower. |
| Keep the tab | Works today, and is what happens without approval. |

## Not verified

- Listening to a tab from an offscreen document. Chrome documents it for 116 and later; the probe did not capture sound.
- Downloading a translation model there. The test tool simulates user clicks, so its result says nothing about real use.
- Whether Chrome shows existing users a warning when the permission is added. This must be checked with a packed build before release.
- Chrome 109–158, and any other computer.

## If approved

1. Add `offscreen` to the manifest in its own PR, with the background worker taking over the four tasks above.
2. Use it on Chrome 116 and later, and the tab otherwise.
3. Remove the silent sound where the offscreen document is used.
4. Update `AGENTS.md`, the permission explanation and the store listing.

Sources: [Offscreen API](https://developer.chrome.com/docs/extensions/reference/api/offscreen), [recording tab audio](https://developer.chrome.com/docs/extensions/how-to/web-platform/screen-capture), [Translator API](https://developer.chrome.com/docs/ai/translator-api).
