# FrilSub verification and release gates

The published store baseline is v1.0.2. Since 2026-12-27 the package and manifest version is 1.1.0, for the maintainer's test on real sites; it is not published. Other internal v1.1–v1.3 checkpoints do not change it. These checkpoints do not require separate store releases, release matrices or store-preparation work. The current public target is one user-facing v2.0.0 release after the strict final gate in #75.

A successful build, mock or headless run does not prove real-Chrome behavior, model availability, site compatibility or store approval.

## Per-PR verification

- Run targeted unit/regression tests, pnpm lint, pnpm typecheck, pnpm test and pnpm build; run pnpm zip when package contents or release artifacts are affected. Run CI and security checks as applicable.
- Run manual real-Chrome validation only at #75. #56/#61/#65/#69 are consolidated into #75, not passed independent gates. #54/#70 are historical capability evidence; #91 integrated the maintainer-approved local Whisper Base Q8 STT engine.
- When a change touches existing behavior, retain relevant checks for permission grant/deny/revoke, tab isolation and cleanup, local text extraction/edit/copy, unchanged original bytes and privacy boundaries.
- Record the tested commit, Chrome/OS/device, language/model status, result and sanitized evidence. Do not include subtitle contents, signed URLs, credentials, audio or secrets.
- Keep Chrome 102 as the minimum. Feature-detect newer APIs so older/unsupported Chrome still runs the existing downloader/editor. A milestone smoke is not a claim that every Chrome version, OS, device or language has been covered.

## AI and batch-STT checks (consolidated into #75)

### #54 browser-native capability and model lifecycle

- [ ] In actual Chrome, record API/context support and real device/language or language-pair availability; demonstrate existing detection/preview remains usable when AI is unsupported.
- [ ] Verify a model download starts only after a clearly labeled user action. Install, startup, page load and capability checks must not download or prefetch. Test available, downloadable, downloading, ready, failure, retry and cancel states where supported.
- [ ] After an explicit model download, disconnect the network and verify inference still runs locally. Confirm no subtitle text is sent to a service and there is no paid, remote or silent fallback.

### #70 file/buffer-based batch transcription decision

- [ ] Use synthetic or otherwise authorized selected audio files/buffers and decoded audio from recorded/on-demand media. Use tab capture only for the approved listening to a recorded video or live broadcast. Do not use live recording, microphone or cloud STT.
- [ ] Record tested Chrome/OS/hardware, model and language status, output stability, transcription quality, timestamp error, elapsed/media duration and observable resource limits. Do not invent precise timestamps or unmeasured speed claims.
- [ ] Verify model setup and inference offline. Keep the maintainer-approved Whisper Base Q8 engine (#91, `docs/LOCAL_STT_ENGINE.md`) verified against pinned SHA-256 digests; no-go does not authorize a remote fallback.

## #75 consolidated v2.0 release-candidate gate

Run the comprehensive integrated matrix on the frozen v2.0 candidate in actual Chrome. This is the only integrated manual validation gate; earlier checklist issues were retired as separate gates, not marked as passed. Record PASS, FAIL, UNSUPPORTED or NOT TESTED for each scenario, with commit, browser/OS/device, evidence and linked issue.

- Verify fresh install and upgrade from v1.0.2; permission allow/deny/revoke, idle service-worker recovery, detection ON/OFF, authorized and unauthorized sources, navigation/tab isolation, thumbnail filtering, and original-byte preservation.
- Verify translation language pairs and manual language override only where actually available; model absent/download/unsupported/offline paths, retries/cancellation, long inputs, quotas, ordering, stale results and source immutability.
- Verify overlay/editor behavior with known-time fixtures: cue order and overlaps, seek/pause/rate, player replacement/fullscreen, unsupported frames, edit/revert, preview/export correspondence, untimed TXT, accessibility, EN/KO/JA, theme and popup/tab lifecycle.
- Verify recorded-media batch processing from authorized standalone/muxed/local audio, supported formats, short and longer fixtures where feasible, transcript quality, exact versus approximate timing, wall-clock/media duration, resource use, cancellation, bounded memory and cleanup. Verify tab listening separately: permission prompt and denial, start, stop, navigation, tab close, OFF and revocation. Include a live broadcast. No other live audio capture, microphone, meeting, translated voice or TTS may ship in v2.0.
- Verify privacy/security: final manifest and host scope, untrusted subtitle markup, authorized fetch only, no DRM/access bypass, no signed-URL logging, no raw-audio retention, no backend, telemetry, remote inference, summary feature or cloud fallback.
- Run the supported Chrome/OS/device matrix on available test systems, including Chrome 102 where runnable and current Chrome stable. Clearly record untested combinations; do not claim unsupported coverage.
- Run frozen install, lint, typecheck, tests, build, zip and current CI/security checks. Inspect manifest, archive root, permissions and runtime files. Resolve all release-blocking failures and rerun affected tests; document accepted non-blocking limitations and obtain human review.

If a batch engine, timing, quality, compatibility or privacy threshold fails, v2.0 is no-go. Keep earlier behavior available and do not ship unsupported claims.

## #85 exact-package release preparation and approval

Prepare release materials in parallel with #75, but publish only after #75 passes and the maintainer explicitly approves.

- Set consistent v2.0.0 package/manifest version and lockfile metadata in the reviewed release candidate; do not change the current version during internal checkpoints.
- Update CHANGELOG, localized README/store listing, privacy policy, permission justifications, install/support notes and compatibility claims using #75 evidence only. Capture store screenshots from the actual tested package.
- Build the exact reviewed candidate; record its commit and ZIP SHA-256, inspect package contents and permissions, and install that exact package in clean and upgrade profiles. Any post-QA code, permission or dependency change invalidates affected evidence and requires a rerun.
- Prepare release notes, known limitations and rollback/disable plan. After explicit approval, tag and submit only the exact verified ZIP. Record submission separately from store approval/publication; verify the public listing after approval.
- Do not automatically merge, tag or distribute based on test completion alone.

## Existing v1.0.2 regression coverage

Use the synthetic local page and preserve the relevant behaviors when changed; integrate the full set into #75:

- Detection while the popup is closed; popup refresh, row selection, safe text extraction, manual editing, copy, edited UTF-8 TXT and unchanged original bytes/filename.
- ON/OFF state, optional permission prompt grant/denial/revocation, cross-origin subtitle source behavior, tab isolation, navigation/close cleanup and service-worker restart.
- Manual text across popup closure and detection changes, selected-row deselection without losing manual text, light/dark theme and EN/KO/JA strings.
- Fresh install with no host grant; OFF must not produce a webRequest permission error. Denied consent must not start monitoring; later explicit activation must recover without reloading the extension.
- Idle service worker's first subtitle request, permission revocation while worker is active and idle, and recovery after a later explicit grant.
- For MV3, verify synchronous listener registration on worker startup when Chrome exposes webRequest; reconcile API and host grants and release an orphaned optional API permission after host revocation. Test upgrade from a version with mandatory webRequest and revocation while the worker is idle. Browser registration errors are not ruled out by mocks; do not use an experimental asynchronous-listener manifest option.

Previous Playwright Chromium smoke evidence is not actual Chrome verification: it opened the extension popup, but the native permission prompt remained unresolved and detection, preview, copy, download, revocation and worker lifecycle were not verified. Do not use it as a release pass.

## Package commands

    pnpm install --frozen-lockfile
    pnpm lint
    pnpm typecheck
    pnpm test
    pnpm build
    pnpm zip

Load unpacked from .output/chrome-mv3. The WXT ZIP is written under .output; ensure manifest.json is at the archive root and inspect that only runtime files are included.

## Current store claims

Published Chrome Web Store copy remains at v1.0.2 until #85 approval. The prepared v2.0.0 candidate copy in [STORE_LISTING.md](STORE_LISTING.md), [PRIVACY.md](../PRIVACY.md), and the localized READMEs must only be published to the Chrome Web Store for the exact approved v2.0.0 package after #75 passes; never claim store availability before confirmed approval.
