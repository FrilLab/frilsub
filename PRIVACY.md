# FrilSub Privacy Policy

Effective date: 2026-11-30.

This Privacy Policy describes how FrilSub handles, uses, and protects user data.

## Data handled in the browser

When the user turns ON detection and grants the optional host access, FrilSub observes web request metadata for authorized HTTP/HTTPS hosts, and registers candidates only while detection is ON and the top-level and initiating origin match a site explicitly enabled in the current browser session. Multiple tabs of enabled sites can be detected automatically. Other origins are ignored even if Chrome has granted broad access. It registers only requests matching subtitle extensions, known caption/timedtext endpoints, or subtitle-related response content types. It does not record a general network log.

For each detected response, FrilSub temporarily stores the request URL (which may contain signed query parameters), a random entry ID, a display name, an inferred format, the response Content-Type, detection time and top-level page origin. This is stored in `chrome.storage.session`, partitioned by tab, capped at 100 entries per tab and 500 entries total, and cleared when that tab navigates or closes, detection is turned OFF, or any host access is revoked. Chrome session storage is not written to disk and is removed when the browser session ends or the extension is removed. The URL is shown as a filename/endpoint label in the popup, not as a full URL.

Subtitle bodies are not captured by webRequest. The extension requests the registered URL only after the user selects an item or clicks its download button. Requests are sent directly from the browser to the original subtitle host, without cookies or credentials, with redirects rejected, no referrer, a 10-second timeout, a 2 MiB response limit and at most two concurrent content requests. Only successful GET subresource candidates with supported response media types are replayed; responses are checked again before use. The response and edits to a selected subtitle are held in popup memory for preview, copy or download and are not persisted. Original downloads preserve response bytes. Text preview uses local format-specific extraction from UTF-8 decoded content. Users can edit the extracted text; copy and the selected row's TXT export use the edited text. The parser never renders active markup or sends content elsewhere. Clicking the logo explicitly opens frillab.com in a new tab without passing subtitle data.

FrilSub does not send data to a FrilSub server or any analytics, advertising, tracking, AI or other processing service. The only network destination for an extraction request is the URL the user selected, subject to Chrome's host permissions and the remote server's normal access controls. A site's own requests remain under that site's privacy policy.

When no subtitle is selected, the same editor accepts manually typed or pasted text. Only this independent text is saved in `chrome.storage.session` (up to 65,536 UTF-16 code units), without a site URL or timestamp. It is available while detection is OFF, survives closing the popup, and is cleared on browser session end or by removing the text. Selecting a subtitle does not overwrite it. This text is never sent to any network destination.

## Permissions

- Optional `webRequest` (requested together with host access on ON): inspect request URL and response Content-Type metadata to detect likely subtitles. Response bodies are not available through this API and are not collected passively.
- `storage`: use `storage.session` for the ON/OFF preference, enabled sites, manually entered editor text and temporary tab-isolated detection entries so they survive a service worker restart but not a browser restart.
- `activeTab`: temporarily read the active page URL when the user opens the popup to identify the site explicitly enabled with the ON switch. Tab navigation/removal events do not require the broader tabs permission.
- Optional host access `http://*/*` and `https://*/*`: On first activation the ON switch requests both host patterns together for unknown cross-origin subtitle servers. Chrome requires explicit consent; the grant is not requested at installation. Chrome may expose request metadata across granted origins, but FrilSub records candidates only for explicitly enabled site origins with matching top-level and initiating origins. Existing grants are reused. Turning OFF pauses all capture without revoking Chrome-managed permissions. Restricted pages and access-controlled requests remain unsupported.

FrilSub does not request `downloads`, `clipboardWrite`, `clipboardRead`, `tabs`, `scripting`, `cookies`, `history`, `debugger`, `webRequestBlocking` or `unlimitedStorage`. Download uses a temporary Blob URL and anchor click; copy uses the clipboard after an explicit click.

## User controls and retention

Users grant optional host access using the ON switch and Chrome's native prompt and can revoke it in Chrome's extension site access settings. Detection starts OFF in a new browser session. Turning it OFF clears all capture metadata and badges and aborts in-flight requests, but retains the enabled-site list for that session. Any permission removal conservatively turns detection OFF and clears that list, capture metadata, badges and preview. If full HTTP/HTTPS host access is removed, FrilSub also releases the optional webRequest API permission. Chrome itself may retain previously granted host permissions across browser restarts; FrilSub checks and reuses those permissions instead of asking again. A short-lived activation intent (tab, origin, random ID and creation time) is held in session storage for up to two minutes of validity to complete native consent if the popup closes. It is cleared on completion, cancellation, navigation, OFF or revocation. No settings or subtitle data are written to storage.local. Previously saved copies/downloads cannot be revoked. No subtitle data is kept in persistent extension storage. Copies and files saved by a user remain under the user's control.

## Chrome Web Store Limited Use Compliance

FrilSub's use of user data complies with the Chrome Web Store User Data Policy, including its Limited Use requirements.

FrilSub does not sell user data, use it for advertising or creditworthiness assessments, or transfer it for purposes unrelated to its disclosed single purpose.

## Contact

For privacy questions, open an issue at [github.com/mors119/frilsub](https://github.com/mors119/frilsub/issues) without including private subtitle URLs or content. Report security issues using [SECURITY.md](SECURITY.md).
