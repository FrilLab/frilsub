# FrilSub 1.0.0 release gate

The release captures subtitle candidates, extracts plain text locally for supported formats, and offers TXT and original downloads. A successful build is not proof of Chrome Web Store approval or broad site compatibility.

## Local release checks

- [x] Manifest V3 WXT extension; strict TypeScript, React, Tailwind, Chrome i18n and minimum runtime permissions.
- [x] Synthetic SRT, VTT, JSON and XML samples plus a local VTT test page.
- [x] Unit coverage for detection, filtering ordinary JSON/XML, session isolation/dedup/cleanup, byte preservation, timeout, size limit, failure and Unicode count.
- [x] English, Korean and Japanese UI strings and 16/32/48/128 PNG icons.
- [x] README install instructions, privacy policy, store listing copy and release notes.
- [ ] Run CI on the proposed PR and resolve any environment-specific failures.
- [ ] Install the unpacked build in supported Chrome stable and run the browser checklist below.
- [ ] Capture store screenshots from the actual extension after browser checks; add 1280×800 or 640×400 listing screenshots to `docs/store/`.
- [ ] Final review of ZIP root contents and permissions after `pnpm zip`.
- [ ] Publish the privacy policy at a stable public URL and complete the Chrome Web Store privacy form.
- [ ] Submit the ZIP and listing through the developer dashboard; wait for approval before claiming publication.

## Browser verification checklist

Use the synthetic local page first. Verify detection while the popup is closed, popup refresh while open, choosing a row, safe plain-text extraction, edit/copy with a click, edited TXT encoding and original downloaded bytes/filename, manual editor text across popup closure and ON/OFF, selected row deselection without losing manual text, light and dark theme, one-click optional all-HTTP/HTTPS host permission grant/revoke (including native prompt closure and denial), CDN origin access behavior, tab isolation/navigation/close cleanup, and service worker restart. Record browser/OS versions and results before making store compatibility claims. No live production site has been claimed as verified yet.

### Fresh installation regression gate

- [ ] Gray toolbar icon on OFF and unenrolled/restricted pages; brand-color icon on enabled origins even with zero detections; existing yellow count on black for detections. Verify all open tabs refresh after global OFF or revocation, and after navigation/restart.
- [ ] Incomplete grants on startup reset detection to OFF, clear capture metadata but preserve manually entered text and any valid in-flight consent; a subsequent explicit ON recovers.

- [ ] Build and unzip the release ZIP, load it in a fresh Chrome profile (no previously granted hosts); OFF starts without the webRequest host-permission error.
- [ ] Deny ON consent: no listener, no capture; grant on a later ON and immediately play/reload a captioned video without reloading the extension.
- [ ] Let the service worker become idle, then trigger a single subtitle request on an already enabled site with the popup closed. Verify it is detected, including the first request that wakes the worker.
- [ ] Revoke all host access while the worker is running and while it is idle; verify no subsequent capture and no new permission errors. Grant again via ON.

Chrome MV3 requires synchronous listener registration on worker startup. The webRequest API permission is optional and requested together with the optional host grant. If Chrome exposes the API at startup, register synchronously, then reconcile permissions. After external host revocation, release the orphaned optional API permission. Test this in real Chrome, including upgrade from a prior version with mandatory webRequest and host revocation while idle: API exposure and host permissions may temporarily differ, and browser-reported registration errors are not proven absent by mocks. These are release-blocking checks. No experimental asynchronous-listener manifest option is used.

## Previous browser smoke result (before one-click activation)

An isolated Playwright Chromium profile loaded the unpacked extension and rendered the popup (`Subtitles: 0`). Clicking **Grant site access** opened Chrome's native localhost permission prompt. The automated environment denied macOS keystroke control, so the prompt was left unresolved; the page-scoped and new cross-site permission grants, detection, preview, copy, download, revocation, cross-origin and service-worker-restart behavior remain unverified in-browser. The user-facing page permission flow reached Chrome's native approval UI.

## Package commands

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm zip
```

Load unpacked from `.output/chrome-mv3`. The WXT ZIP is written under `.output`; ensure `manifest.json` is at the archive root and inspect that only runtime files are included.

## Web Store copy

- Product name: FrilSub
- Version: 1.0.0
- Short description: Automatically detect, extract, and view subtitles from web videos.
- Single purpose: Detect subtitle network responses on a user-authorized page and let the user preview, copy or download extracted subtitle text and original subtitle data.

See [STORE_LISTING.md](STORE_LISTING.md) for translations and permission declarations.
