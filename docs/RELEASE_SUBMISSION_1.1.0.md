# FrilSub 1.1.0 — release submission kit

Candidate only. Published store baseline: 1.0.2. The former 2.0 milestone was renamed to 1.1.0 by the maintainer. Do not publish, tag, or mark the changelog released until [#75](https://github.com/FrilLab/frilsub/issues/75) and [#85](https://github.com/FrilLab/frilsub/issues/85) are approved for the exact package.

## Chrome Web Store — Privacy practices

**Single purpose:** FrilSub helps users read, generate, translate, edit and export web-video subtitles locally on their device.

**storage:** Keeps per-tab subtitle and detection state in session storage, and language, interface and model-related preferences locally. No account or analytics.

**activeTab:** Identifies the current page when the user opens FrilSub, without requesting access to all browser tabs.

**webRequest (optional):** Detects subtitle and media resource URLs and response Content-Type metadata on sites the user turns ON. Does not read response bodies or maintain a browsing-history log.

**scripting (new, optional):** Inspects the selected video player, discovers its captions and media, follows playback time and displays a synchronized floating subtitle panel. Requested when the user starts the subtitle workflow.

**tabCapture (new, optional):** Enables local speech recognition from the sound of a single selected browser tab if readable captions or media are unavailable. The permission may be requested during the Generate subtitles click before source discovery finishes because Chrome requires user activation. Capture is started only when needed; the user can stop it, and raw audio is not stored or uploaded. No microphone or screen recording.

**offscreen (new, required):** Runs user-initiated local speech recognition and translation in a packaged hidden extension document so the user does not need a separate processing tab on Chrome 116+. It does not grant access to the microphone or websites.

**Host permissions (optional HTTP/HTTPS):** Subtitle and audio resources may originate from a different server than the video page. Optional HTTP/HTTPS access enables discovery and authorized retrieval of those resources on user-enabled sites. Network observation is limited to enabled origins; content is fetched only after a relevant user action. The same access permits the user-initiated pinned speech-model download.

**Remote code:** No. All JavaScript, workers and WebAssembly runtimes are bundled in the extension. On first confirmed speech generation, FrilSub downloads pinned model weight/configuration data, checks SHA-256 hashes and caches it locally. Chrome's built-in Translator API manages its own on-device packs. No remote inference or remotely loaded executable JavaScript/WASM is used.

**Data handling:** Disclose website content (subtitle text and audio, including ephemeral local handling) web history (page/resource URLs used for enabled-site detection), and user activity if the dashboard category includes network monitoring (as the optional webRequest feature observes request metadata on enabled sites). These are processed locally for the stated purpose; no developer analytics, accounts, advertising or user-data uploads. Do not equate local-only handling with no user data. Review the actual dashboard's collection categories against the final package and policy; do not certify before verifying. User-requested resource and model downloads are network requests to their respective hosts. Confirm all Limited Use certifications are true. Privacy policy: https://github.com/FrilLab/frilsub/blob/main/PRIVACY.md (or the public policy URL updated with identical text).

Official guidance: [Privacy fields](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy), [User data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), [Remote hosted code](https://developer.chrome.com/docs/extensions/develop/migrate/remote-hosted-code), [Review process](https://developer.chrome.com/docs/webstore/review-process/). Permission justification is not a guarantee of approval.

## Reviewer test instructions

No account or API key is required. Open an authorized non-DRM video page, open the FrilSub popup and turn ON detection. Grant the optional site permission when prompted. Use the header captions icon to load the video's existing subtitles or generate them from authorized audio. When asked, confirm the initial local speech model download (~76 MiB). Select a supported translation pair; Chrome may need to download its language pack. Verify the synchronized panel, fullscreen, and popup TXT/SRT/VTT export of available cues. Switch OFF or close the panel to stop viewing-only generation or tab listening. For fallback testing use a non-DRM video whose media cannot be read directly; grant optional tab listening and see the capture status. No microphone or screen access is needed. On unsupported devices the existing subtitle extraction workflow remains available. Model preparation and processing depend on the device, and tab listening follows playback.

## GitHub release notes (English)

### FrilSub 1.1.0

FrilSub now goes beyond downloading existing captions: generate and translate subtitles from supported web videos directly on your device.

- Generate subtitles from authorized media using local Whisper speech recognition, with selected-tab listening as a fallback.
- Translate existing and generated subtitles using Chrome's on-device translation, where available.
- Watch synchronized original or translated subtitles in a movable, resizable overlay, including fullscreen where supported.
- Edit, copy and export available subtitles as TXT, SRT and VTT, while preserving original-file downloads.
- Use the compact text editor for quick translation (Shift+Enter; Enter inserts a newline).
- Manage interface language (System, English, Korean, Japanese), translation languages and local models in Settings.
- Improved player detection, timing, seek recovery, model download and background processing.

**Privacy:** No account, telemetry, or remote AI inference. Audio is processed locally and not retained. Initial speech-model and Chrome language-pack downloads may be needed.

**Limitations:** Existing subtitle tools support Chrome 102+. Hidden-document processing requires Chrome 116+; translation is device/browser/language-pair dependent. Some sites and media cannot be read; DRM and encrypted streams are unsupported. Generated timing and text are approximate. Tab listening follows playback and may lag. Export contains only available cues; it does not finish missing sections.

## Final verification and packaging

Baseline reviewed: `510118ba7056faad4e253bb22d32a68add90934a` on main; CI, CodeQL, lockfile audit and secret scan succeeded for that commit. CI runs install/lint/typecheck/test/build/zip but does not retain an uploaded ZIP artifact. The exact final 1.1.0 ZIP and its hash are not yet verified. Older Chrome evidence and SHA-256 values for 1.0.2 builds are not evidence for this package.

- [ ] Human review and merge of submission materials.
- [ ] On the final main commit, frozen install, lint, typecheck, test, build, zip, security checks.
- [ ] Inspect built manifest and archive root; confirm bundled runtime files and THIRD_PARTY_NOTICES.txt (including mediabunny 1.66.8 MPL-2.0 and exact source). No remotely loaded code.
- [ ] Verify clean and upgrade-from-1.0.2 Chrome profiles; native consent allow/deny/revoke, real video, source/translation, fullscreen, seek, stop/OFF and tab closure, offline after model setup, export only available cues. Record unsupported and not-tested cases honestly in #75.
- [ ] Record exact commit and ZIP SHA-256 in #85 and obtain explicit approval.
- [ ] Create annotated tag on that exact commit; attach the same ZIP/checksum to GitHub Release and upload the same ZIP to the store. Record submission, approval and publication separately. If a defect occurs, stop rollout or submit a fixed higher version; never retag or overwrite an already published build.

Build from a clean checkout of the final reviewed main using:

```sh
git switch main
git pull --ff-only
git status --short
git rev-parse HEAD
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm zip
unzip -p .output/frilsub-1.1.0-chrome.zip manifest.json
unzip -l .output/frilsub-1.1.0-chrome.zip
shasum -a 256 .output/frilsub-1.1.0-chrome.zip
```

After human approval, set APPROVED_SHA to the exact tested commit recorded in #85, confirm HEAD matches and use:

```sh
git tag -a v1.1.0 "$APPROVED_SHA" -m "FrilSub v1.1.0"
git push origin refs/tags/v1.1.0
```

Do not use an unverified commit, change the package after approval, or submit a rebuilt ZIP whose checksum differs.
