# FrilSub release verification

The current source baseline is v1.0.2. The project version and manifest remain unchanged by this documentation work. FrilSub currently detects subtitle candidates, extracts supported text locally, and offers TXT and original downloads. A successful build is not proof of real-Chrome behavior, Chrome Web Store approval or broad site compatibility.

## Verification contract

- For each behavior-changing PR and milestone, run the automated commands below and install the unpacked build in actual Chrome stable. A mock, headless browser, Playwright Chromium run or successful build does not replace real-Chrome verification.
- Use synthetic fixtures first. Verify the changed feature and affected existing workflows, including detection, preview/edit/copy, text export, unchanged original-byte downloads, tab isolation and permission behavior as applicable.
- Keep Chrome 102 as the declared minimum. Test the minimum supported version and current stable in real Chrome where those environments are available. If the minimum-version browser cannot be run, record that gap; typechecking or feature mocks alone do not establish compatibility. An optional AI API missing from older Chrome must leave the current subtitle workflows usable.
- Record the tested commit, Chrome version, OS, hardware, language/model availability, online/offline state, pass/fail/unsupported results and sanitized evidence. Do not include private subtitle content, signed URLs, credentials or secrets in evidence.
- Keep README and store materials limited to verified shipped behavior. Do not claim AI availability, language-pair support, site compatibility or store approval based on API shape, mocks or build output.
- Require human review before merge and release. A browser failure blocks the milestone until it is fixed and re-tested or explicitly recorded as an unsupported limitation.

## Current source baseline

- [x] Manifest V3 WXT extension; strict TypeScript, React, Tailwind, Chrome i18n and minimum runtime permissions.
- [x] Synthetic SRT, VTT, JSON and XML samples plus a local VTT test page.
- [x] Unit coverage for detection, filtering ordinary JSON/XML, session isolation/dedup/cleanup, byte preservation, timeout, size limit, failure and Unicode count.
- [x] English, Korean and Japanese UI strings and 16/32/48/128 PNG icons.
- [x] README install instructions, privacy policy, store listing copy and release notes.
- [ ] Run CI on the proposed PR and resolve any environment-specific failures.
- [ ] Install the unpacked build in current Chrome stable and run the browser checklist below; test Chrome 102 as described above.
- [ ] Capture store screenshots from the actual extension after browser checks; add 1280×800 or 640×400 listing screenshots to `docs/store/`.
- [ ] Final review of ZIP root contents and permissions after `pnpm zip`.
- [ ] For a release, record the reviewed commit, CI result, supported Chrome/OS matrix and browser evidence; build from the reviewed release tag, verify version metadata and artifact contents, and record the ZIP SHA-256 and available provenance.
- [ ] Publish the privacy policy at a stable public URL and complete the Chrome Web Store privacy form.
- [ ] Submit the ZIP and listing through the developer dashboard; wait for approval before claiming publication.

## Browser verification checklist

Use the synthetic local page first. Verify detection while the popup is closed, popup refresh while open, choosing a row, safe plain-text extraction, edit/copy with a click, edited TXT encoding and original downloaded bytes/filename, manual editor text across popup closure and ON/OFF, selected row deselection without losing manual text, light and dark theme, one-click optional all-HTTP/HTTPS host permission grant/revoke (including native prompt closure and denial), CDN origin access behavior, tab isolation/navigation/close cleanup, and service worker restart. Record browser/OS versions and results before making store compatibility claims. No live production site has been claimed as verified yet.

### AI capability and model lifecycle (when an AI feature is proposed)

- [ ] In actual Chrome, record API/context support and real device/language or language-pair availability; confirm unsupported and unavailable states leave existing subtitle features working.
- [ ] Confirm a model download starts only after a clearly labeled user action; startup, install, page load and capability checks do not download or prefetch a model. Verify progress/failure/retry/cancel states that the API supports.
- [ ] After an explicit model download, disconnect the network and verify the operation still runs locally. Confirm subtitle text is not sent to an inference service and there is no paid, remote or silent fallback.
- [ ] Verify older supported Chrome without the API starts and uses detection, preview, copy and original download without errors or new permissions.

### Audio capture (only after the #70 go/no-go and production approval)

- [ ] Verify a separate explicit consent and start action for one selected tab, with a visible active-capture state and stop control. No capture begins on install, startup or page load.
- [ ] Verify original playback where supported; stop and release audio tracks, contexts and listeners on stop, navigation, tab close, failure, revocation and lifecycle recovery.
- [ ] Verify no microphone/screen/cross-tab fallback, raw-audio retention, protected-content workaround or remote recognition. Record real-Chrome offline and cleanup evidence before shipping.
- [ ] Review each proposed capture permission and disclosure separately; this checklist does not authorize a manifest change.

### Fresh installation regression gate

- [ ] Gray toolbar icon on OFF and unenrolled/restricted pages; brand-color icon on enabled origins even with zero detections; existing yellow count on black for detections. Verify all open tabs refresh after global OFF or revocation, and after navigation/restart.
- [ ] Incomplete grants on startup reset detection to OFF, clear capture metadata but preserve manually entered text and any valid in-flight consent; a subsequent explicit ON recovers.

- [ ] Build and unzip the release ZIP, load it in a fresh Chrome profile (no previously granted hosts); OFF starts without the webRequest host-permission error.
- [ ] Deny ON consent: no listener, no capture; grant on a later ON and immediately play/reload a captioned video without reloading the extension.
- [ ] Let the service worker become idle, then trigger a single subtitle request on an already enabled site with the popup closed. Verify it is detected, including the first request that wakes the worker.
- [ ] Revoke all host access while the worker is running and while it is idle; verify no subsequent capture and no new permission errors. Grant again via ON.

Chrome MV3 requires synchronous listener registration on worker startup. The webRequest API permission is optional and requested together with the optional host grant. If Chrome exposes the API at startup, register synchronously, then reconcile permissions. After external host revocation, release the orphaned optional API permission. Test this in real Chrome, including upgrade from a prior version with mandatory webRequest and host revocation while idle: API exposure and host permissions may temporarily differ, and browser-reported registration errors are not proven absent by mocks. These are release-blocking checks. No experimental asynchronous-listener manifest option is used.

## Previous automated browser smoke (not Chrome verification)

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

## Store listing review

Use the localized copy in [STORE_LISTING.md](STORE_LISTING.md) for the current v1.0.2 feature set. Do not describe translation or transcription as available until the corresponding implementation and real-Chrome gate pass. Keep source version, Chrome Web Store submission and store approval as separate facts; do not imply publication without evidence.

See [STORE_LISTING.md](STORE_LISTING.md) for translations and permission declarations.
