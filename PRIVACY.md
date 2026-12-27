# FrilSub Privacy Policy

Last updated: 2026-12-27. Takes effect when FrilSub 1.1.0 is published; until then the policy for 1.0.2 applies.

This Privacy Policy describes how FrilSub handles, uses, and protects user data.

## Local-only processing guarantee

FrilSub performs all subtitle extraction, editing, speech recognition, and translation locally on your device. FrilSub does **not** operate a backend server, require an account, run analytics or telemetry, sell user data, or send subtitle text or audio to any remote AI inference service.

## Data handled in the browser

### 1. Subtitle and media metadata (session-only)

Detection starts **OFF** in every browser session. When the user turns **ON** detection and grants the optional `webRequest` and HTTP/HTTPS host permissions, FrilSub inspects request URL and response `Content-Type` metadata only while detection is ON and the top-level and initiating origins match a site explicitly enabled by the user. Other sites are ignored even when broad host permission is granted. FrilSub does not maintain a general network log.

Detected subtitle and media resource metadata (request URL, random ID, display label, inferred format, response `Content-Type`, detection timestamp, and top-level page origin) is stored strictly in `chrome.storage.session` (in-memory session storage, partitioned by tab and bounded in size). It is cleared automatically when the tab navigates or closes, detection is turned OFF, or permissions are revoked.

### 2. Authorized subtitle and recorded-media retrieval

`webRequest` never exposes response bodies. FrilSub fetches a registered subtitle or recorded-media URL only after an explicit user action (selecting a subtitle, downloading the original subtitle file, or clicking **Generate subtitles** / **Resume subtitles**). Exporting generated or translated subtitles saves only available cues; it does not start or resume generation, translation, media fetching, or model downloads. Requests for original resources are sent directly from Chrome to the original host without reproducing cookies or authentication headers, subject to Chrome's host permissions and server access controls. When a page holds a video as an in-memory `blob:` URL, FrilSub reads bounded slices from that selected player only after the user requests subtitles; to disambiguate multi-track streams, FrilSub compares resource URLs observed on the page in memory without persisting or transmitting them. DRM-protected media and encrypted streams are refused.

If no captions are found after the user clicks **Generate subtitles**, FrilSub may turn on the caption button of the selected player for a moment and turn it off again. The site then requests its caption file as it does when the viewer presses that button, and FrilSub reads that file as described above. FrilSub does not do this on page load, during detection, or for an export.

### 3. Temporary decoded audio and selected-tab listening

- **Direct recorded media:** Audio is decoded in bounded time windows in memory for local Whisper speech recognition, zeroed and released immediately after each window is transcribed, and never written to disk or sent over the network.
- **Selected-tab listening (optional `tabCapture`):** When a video exposes no readable captions or media file (including supported live broadcasts), the user may initiate listening to that one active tab by clicking the disclosed **Generate subtitles** button. For a live broadcast, FrilSub may also request the unencrypted stream segments that the same page plays, directly from their host and without cookies, to prepare subtitles in time; it compares their sound with the tab's on your device, keeps at most 90 seconds of each stream in memory, and stores none of it. Captured tab audio is held only in short in-memory buffers (at most ~30 seconds) until recognized, never persisted, never sent remotely, and stopped immediately on Stop, overlay close, navigation, tab closure, OFF, failure, media replacement, permission revocation, or the 2-hour live-broadcast limit. FrilSub never accesses your microphone, screen capture, or other tabs.

### 4. Generated transcripts, translations, export intents, and manual memo (session-only)

Generated transcripts, derived edits, cached translations, tab-scoped complete export intents (`TabExportIntent`), and manually typed/pasted memo text (up to 65,536 UTF-16 code units) are kept in `chrome.storage.session` so they survive Chrome service-worker suspension without persisting across browser restarts. Tab-scoped subtitle, translation, and export intent state is cleared on navigation, tab close, OFF, or permission revocation. Manually entered memo text contains no site URL or timestamp and is cleared on browser session end or when deleted by the user.

### 5. Persistent local preferences and cached models (`storage.local` and Cache Storage)

The following items are stored locally on your device across browser sessions and contain **no** website URLs, video identifiers, subtitle text, or audio:

- **User preferences (`chrome.storage.local`):** App display language preference, default/per-source target language preferences, up to six recently used language pairs (language codes only), the text translation shortcut, whether the listening notice was accepted, automatic source-language detection setting, optional bounded auto-reload recovery setting, and floating subtitle panel position/width/height.
- **Speech recognition model (Cache Storage):** The Whisper Base Q8 model (~76 MiB) is downloaded **only** after explicit user action directly from Hugging Face (`https://huggingface.co/onnx-community/whisper-base/resolve/27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c/` and its CDN), verified against pinned SHA-256 checksums, and cached locally on-device for offline reuse until you delete it in **Settings**.
- **Translation models (Chrome-managed):** When you use local translation, Chrome's built-in Translator API downloads and manages on-device language packs directly through Chrome's own browser infrastructure after explicit user activation.

Subtitle processing network requests are limited to authorized subtitle/media resources after your request and user-initiated downloads of the pinned speech model files (or Chrome's own built-in translation packs). No subtitle content or audio is ever uploaded.

### 6. User-initiated file downloads and clipboard

Saving a subtitle file (TXT, SRT, VTT, or unchanged original bytes) uses a temporary local `Blob` URL and anchor click initiated from the popup; copying uses the clipboard only after an explicit click. Previously saved files on your device remain under your control. Clicking the FrilSub logo opens `https://frillab.com` in a new tab without passing any page or subtitle data.

## Permissions

| Permission | Type | Purpose |
| --- | --- | --- |
| `storage` | Required | Stores session-scoped tab state (`storage.session`) and local language/panel preferences (`storage.local`). |
| `activeTab` | Required | Temporarily reads the active tab's URL when you open the popup to identify the site enabled with the ON switch. |
| `offscreen` | Required | Runs local speech recognition and translation in a hidden extension document on Chrome 116+ without opening a tab; grants no access to websites, microphone, or screen. |
| `webRequest` | Optional | Requested with HTTP/HTTPS host access on ON to observe subtitle/media URL and `Content-Type` metadata only (never response bodies). |
| `scripting` | Optional | Requested on subtitle/overlay activation to discover video players, turn on a selected player's own captions for a moment to read them, read playback time, and render the floating subtitle panel on enabled pages. |
| `tabCapture` | Optional | Requested during explicit subtitle generation when listening may be needed, before source discovery finishes to preserve Chrome user activation. Actual capture starts only when needed on the selected tab. |
| `http://*/*`, `https://*/*` | Optional host access | Requested on ON so cross-origin subtitle/media servers can be detected and fetched after user action; monitoring stays strictly scoped to explicitly enabled site origins. |

FrilSub does **not** request `downloads`, `clipboardWrite`, `clipboardRead`, `tabs`, `cookies`, `history`, `debugger`, `webRequestBlocking`, `unlimitedStorage`, microphone, or screen-capture permissions.

## User controls and retention

- Detection starts OFF each browser session. Turning OFF stops all active capture/jobs and clears tab detection and subtitle session data.
- Revoking any optional permission stops capture, turns detection OFF, and clears session data; revoking HTTP/HTTPS host access also releases optional `webRequest`.
- You can delete the locally cached speech model at any time in **Settings**.

## Chrome Web Store Limited Use Compliance

FrilSub's use of user data complies with the Chrome Web Store User Data Policy, including its Limited Use requirements. FrilSub does not sell user data, use it for advertising or creditworthiness assessments, or transfer it for purposes unrelated to its single purpose of handling web-video subtitles.

## Contact

For privacy questions, open an issue at [github.com/FrilLab/frilsub](https://github.com/FrilLab/frilsub/issues) without including private subtitle URLs or content. Report security issues via [SECURITY.md](SECURITY.md).
