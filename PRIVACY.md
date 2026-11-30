# FrilSub Privacy Policy

Effective date: 2026-11-30. This policy describes the implementation in FrilSub 1.0.0 source. Store submission and site compatibility still require release verification.

## Data handled in the browser

When the user grants a site's optional access, FrilSub observes web request metadata for authorized HTTP/HTTPS hosts. It registers only requests matching subtitle extensions, known caption/timedtext endpoints, or subtitle-related response content types. It does not record a general network log.

For each detected response, FrilSub temporarily stores the request URL (which may contain signed query parameters), a random entry ID, a display name, an inferred format, the response Content-Type and detection time. This is stored in `chrome.storage.session`, partitioned by tab, capped at 100 entries per tab and 500 entries total, and cleared when that tab navigates or closes. Chrome session storage is not written to disk and is removed when the browser session ends or the extension is removed. The URL is shown as a filename/endpoint label in the popup, not as a full URL.

Subtitle bodies are not captured by webRequest. The extension requests the registered URL only after the user selects an item or clicks its download button. Requests are sent directly from the browser to the original subtitle host, without cookies or credentials, with redirects rejected, a 10-second timeout and a 2 MiB response limit. The response is held in memory for preview, copy or download and is not persisted. The original response bytes are used for download; preview text is decoded as UTF-8 and displayed as plain text.

FrilSub does not send data to a FrilSub server or any analytics, advertising, tracking, AI or other processing service. The only network destination for an extraction request is the URL the user selected, subject to Chrome's host permissions and the remote server's normal access controls. A site's own requests remain under that site's privacy policy.

## Permissions

- `webRequest`: inspect request URL and response Content-Type metadata to detect likely subtitles. Response bodies are not available through this API and are not collected passively.
- `storage`: use `storage.session` for temporary tab-isolated detection entries so detection survives a service worker restart.
- `tabs`: read the active tab's URL for a narrowly scoped site permission prompt and identify tab navigation/removal for session cleanup.
- Optional host access `http://*/*` and `https://*/*`: FrilSub first offers access to only the current page's origin. Since Chrome may hide a cross-origin subtitle request until the subtitle host is authorized, the popup also offers a separate, optional grant for all HTTP and HTTPS sites before detection. That broader grant is never requested at installation and requires a separate user click. It allows FrilSub to inspect subtitle-related request metadata across web origins and to fetch a selected registered subtitle URL. Chrome restricted pages and sites denying direct requests cannot be supported.

FrilSub does not request `downloads`, `clipboardWrite`, `clipboardRead`, `activeTab`, `scripting`, `cookies`, `history`, `debugger`, `webRequestBlocking` or `unlimitedStorage`. Download uses a temporary Blob URL and anchor click; copy uses the clipboard after an explicit click.

## User controls and retention

Users grant site access using FrilSub's prompt and can revoke it in Chrome's extension site access settings. Revoking access stops future observation/fetches for the affected origin; already detected metadata remains in session storage until that tab navigates or closes, or the browser session ends. No subtitle data is kept in persistent extension storage. Copies and files saved by a user remain under the user's control.

## Contact

For privacy questions, open an issue at [github.com/mors119/frilsub](https://github.com/mors119/frilsub/issues) without including private subtitle URLs or content. Report security issues using [SECURITY.md](SECURITY.md).
