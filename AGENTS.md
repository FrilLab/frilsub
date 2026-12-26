# FrilSub development instructions

FrilSub is a local-first web-video subtitle downloader, generator, editor and translator, with transcription for recorded/on-demand sources. The currently published Chrome Web Store release is v1.0.2 (detect subtitle resources, fetch only on user request, extract and edit supported text locally, and preserve original downloads). The v2.0.0 feature set (local Whisper speech recognition, local Chrome translation, floating overlay, timed editing, export of available cues, and approved selected-tab listening) is implemented and feature-frozen as an unpublished release candidate pending #75 QA sign-off and #85 maintainer approval; do not describe v2.0.0 as publicly released until approved and published.

## Product scope and design

- Keep FrilSub focused on recorded/on-demand video subtitles and their language content. General web image and asset discovery belongs to FrilLens.
- Preserve existing detection, preview, editing, copying, text export, original-byte download, tab isolation, privacy behavior and minimum Chrome version of 102.
- Through v2.0, transcription means local processing of authorized recorded media, from files/buffers first. When a recorded video exposes no readable file, stream or captions, FrilSub may listen to the sound of that one selected tab while it plays (maintainer approval 2026-12-18, `docs/TAB_CAPTURE_DECISION.md`). The same listening also covers a live broadcast playing in that tab (maintainer approval 2026-12-20). Any other live audio recording/capture, microphone input, meeting interpretation and real-time translated voice are deferred to #78 and require a separate post-v2.0 maintainer decision. Do not add their production code or permissions to current milestones.
- AI subtitle summarization (#66) is deferred until after v3.0, demonstrated user demand and explicit maintainer approval. Do not add its API, UI, model downloads or QA dependency before then.
- Apply FrilLab's `DESIGN.md` and [Engineering Standard](https://github.com/FrilLab/Engineering-Standard) where applicable. Prefer functional minimalism, clear contextual controls, keyboard access, readable localized text, and equivalent light/dark hierarchy; follow the standard's security, review and release controls.
- Keep the popup focused and localized in English, Korean and Japanese. Avoid speculative abstractions and unused directories.

## Stack and architecture

- Use WXT, strict TypeScript, React, Tailwind CSS, shadcn/ui patterns, Lucide React, Chrome i18n, Biome, Vitest and pnpm.
- Keep WXT's default entrypoint/build structure. Do not separately configure Vite or duplicate manifest management.
- Do not add Next.js, React Router, state/query libraries, Axios, i18next, animation frameworks, backend services, databases or unused provider frameworks.
- Local AI features use Chrome's built-in Translator API (verified on-device where supported) and the maintainer-approved local Whisper Base Q8 engine (`onnx-community/whisper-base`, SHA-256 verified, Transformers.js + ONNX Runtime Web, #91; `docs/LOCAL_STT_ENGINE.md`). The #70 native Prompt API audio spike is historical NO-GO. Any alternative engine or dependency requires explicit maintainer approval. Do not claim public release before #75 and #85 pass.
- Never use paid AI APIs, API keys, remote inference or fallback services. Do not add accounts, telemetry, analytics, or services that upload subtitle text or audio.
- Keep the minimum Chrome version at 102. Isolate newer optional APIs behind runtime checks so unsupported or older Chrome versions retain all existing subtitle workflows. Do not raise the minimum without a separate compatibility review and human approval.

- Run subtitle jobs in an offscreen document on Chrome 116 and later (`offscreen` permission, maintainer approval 2026-12-19, `docs/OFFSCREEN_DECISION.md`). Never open a tab for processing there. Keep `runner.html` as the fallback for Chrome 102–115. Both hosts use the one engine in `lib/runner/engine.ts`; do not copy the transcription or translation pipeline. Privileged Chrome calls belong to the service worker, except the tab-sound ID, which Chrome gives only to the popup's process.
- Keep `cross_origin_embedder_policy: require-corp` and `cross_origin_opener_policy: same-origin` (approved 2026-12-19). Keep at most four recognition threads and the WebGPU and single-thread fallbacks, and choose by what the device offers, not by one benchmark.

## AI activation and privacy

- Do not download or prepare an AI model on install, startup, page load, capability checks, passive preference/language changes, or in the background. A clearly labeled user action must initiate each model download and processing operation; the "Generate subtitles" click may include the speech model only when its size is shown next to the button (maintainer approval 2026-12-20); report actual per-device and per-language availability and failures.
- Never send subtitle text or audio to an inference service. A browser-native API is eligible only after real-browser evidence confirms inference stays on-device, including an offline check after any explicitly requested model download.
- For recorded media, access audio resources only from an authorized source and process them only after a user action. Bound processing and clear temporary buffers when the operation ends; do not persist raw audio by default.
- The only approved capture through v2.0 is selected-tab listening for recorded video and live broadcasts, using the optional `tabCapture` permission. Request the capture from the popup only, after a click on its "Show subtitles" button (or the quieter "Make subtitles from audio"). One click may cover captions, the media file and listening (maintainer approval 2026-12-20), so the first start on a device must first show, next to the button that starts it, that FrilSub may listen to this tab and that the sound stays on the device; afterwards the button's tooltip and accessible description must keep saying so (maintainer request 2026-12-27, in place of a permanent line of text). Never start listening without such a click, never go on with another video that replaces the chosen one (only a broadcast that the same player loads again within 5 seconds of the click counts as the chosen one, maintainer approval 2026-12-22), visibly identify the active selected-tab capture, provide a stop control, retain no raw audio, and clean up on stop, navigation, tab close, failure or revocation. Refuse DRM-protected media and encrypted streams, live ones too. Never read a live stream directly, and stop listening to a broadcast after 2 hours of sound. Do not implement other live audio capture, microphone input or related production permissions. Never fall back to microphone, screen capture, another tab or remote recognition.
- After a click on "Show subtitles" that finds no captions, FrilSub may turn on the chosen player's own caption button for a moment, read the file the player requests, and turn it off again (maintainer approval 2026-12-27). Press only a button that identifies itself as captions and as off, on any site by the same rules; never open menus, change other settings, or do this on page load, detection or export.
- `webRequest` exposes metadata, never response bodies. Fetch subtitle content only after explicit user action. Request minimal optional permissions; any future permission must be justified, scoped, user initiated where supported, and separately reviewed.
- Validate messages and registered URLs, bound requests, render subtitle data as text, and never log signed URLs, secrets or subtitle contents.
- Never reproduce authentication headers, collect credentials, bypass DRM or access restrictions, or send subtitle content to a server.
- Keep detection state in session storage and clear it on navigation and tab close. Do not store full network logs or persist raw audio.
- Use synthetic fixtures. Keep documentation, README and store claims accurate to the feature behavior actually verified.

## Verification and release

- For v2.0, export saves only currently available subtitles in the selected view. Do not start or resume transcription, translation, media fetching or model downloads from export. Completing missing ranges on export is deferred until after launch.
- Retire standalone development-only PoC UI/builds. Retain reusable libraries, test fixtures, unit tests and historical evidence. Feature UI belongs to actual production workflows.
- Implement one focused PR per feature issue; stack branches against their dependencies if awaiting human review. Do not automatically merge.

- For each PR, run targeted tests and `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build`; run `pnpm zip` when packaging is relevant. Use CI/security checks as applicable.
- Consolidate manual and real-Chrome validation in final #75; #56/#61/#65/#69 are retired standalone gates, not passed checks. Continue focused implementation PRs without waiting for manual QA. Mocks and headless runs do not prove browser support. Keep ordinary automated checks and essential privacy, permission, lifecycle and original-file regression tests.
- Treat v1.1–v1.3 as internal development checkpoints, not separate public releases. Run the comprehensive integrated release-candidate matrix at #75; prepare the exact package with #85 and publish only after explicit maintainer approval.
- Record tested commit, Chrome/OS/device, language/model status, result and sanitized evidence. Never include subtitle content, signed URLs, credentials or secrets. Do not claim untested site, API, accuracy, speed or language support.
- Require human review before merge. Keep the current source/store version unchanged during internal milestones. See `docs/ARCHITECTURE.md`, `docs/ROADMAP.md` and `docs/RELEASE.md` for product boundaries, sequencing and evidence gates.
- Pin GitHub Actions by full commit SHA and configure Dependabot.
