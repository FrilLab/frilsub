# FrilSub architecture and product boundaries

## Product purpose and current release

FrilSub is a local-first web-video subtitle downloader, generator, editor and translator, with transcription for recorded/on-demand sources. The single purpose is to work with subtitles and their language content. General web image and asset discovery belongs to FrilLens.

The currently published Chrome Web Store version is **1.0.2** (detect subtitle request metadata on a user-enabled site, fetch a selected resource on request, extract and edit supported text locally, copy or export TXT, and download unchanged original bytes). The **1.1.0 release candidate** (planned as 2.0.0 until 2026-12-27) is feature-frozen in this repository (local Whisper speech recognition, local Chrome translation, floating overlay with fullscreen handover, timed cue editing, available-cue TXT/SRT/VTT export, and approved selected-tab listening), awaiting final #75 QA sign-off and #85 maintainer publication approval. Public store publication remains gated behind #85.

The project uses WXT's Manifest V3 structure, strict TypeScript, React, Tailwind, Chrome i18n and the existing pnpm toolchain. Keep the default WXT entrypoint/build flow and the current minimum Chrome version, 102.

## Existing subtitle data flow

1. Detection is OFF by default. The user turns it ON for a site; Chrome may then ask for the existing optional webRequest and HTTP/HTTPS host access.
2. The extension observes request URL and response metadata only. It does not passively read response bodies or create a general network log.
3. Candidate metadata is bounded and tab-scoped in chrome.storage.session. It is cleared on OFF, navigation, tab close or permission revocation.
4. Only after the user selects or downloads a candidate does the extension make a bounded request to the registered original URL. The request does not reproduce cookies or credentials. A redirect is followed, but its answer is read only if FrilSub also has access to the final address. The parts named by a recorded, unencrypted HLS subtitle playlist are read the same way. Response limits apply.
5. The response bytes remain available for an unchanged original download. Supported text extraction and edits happen locally. Preview, copy and text export render subtitle content as text, never active markup.

## Generation and translation flow (v1.1.0, unreleased)

1. **Find.** When the user asks for subtitles, FrilSub uses existing captions first, then a subtitle already generated in this session, then the selected video's audio.
2. **Run.** The service worker starts one job at a time in an offscreen document, or in `runner.html`, a background extension tab, before Chrome 116. Both run the same engine (`lib/runner/engine.ts`). Closing the popup does not stop a job, and the service worker finds the page again after Chrome suspends the worker. A lost page ends its job with an error instead of an endless spinner. The page closes itself when idle.

   An offscreen document can use only Chrome's `runtime` API. It asks the service worker to check site access, read the player's clock and resolve languages, and sends message keys that the service worker localizes. The service worker answers about a tab only for the job the user started there. The ID for a tab's sound comes from the popup instead (see [OFFSCREEN_DECISION.md](OFFSCREEN_DECISION.md)).
3. **Acquire.** The selected player's source is looked up first; what was merely seen on the page is never fetched before this. Audio is read by byte range, by HLS/DASH segment, or through the page when the page holds the file, one window at a time, starting near the playhead. A file or stream that cannot be tied to the player with certainty is not used without the user's choice. See [LOCAL_STT_ENGINE.md](LOCAL_STT_ENGINE.md).
4. **Transcribe.** Whisper Base runs locally in a worker. Each finished window adds cues to the tab's state.

   The model writes sentences for any sound, also for music and noise. The first step of each transcription therefore also tells how likely speech is and in which language, and the rest how sure the words are (`lib/stt/hearing.ts`). Words that do not hold up are dropped, and a loop is ended (`lib/stt/decoding-watch.ts`). A window clearly in another language is recognized again in that one. The subtitles as a whole, and the translator, change over when nothing was written yet or the other language goes on for 15 seconds of sound. A language the user chose is never changed.
5. **Translate.** Chrome's built-in Translator handles cues as they arrive, directly or through English. A missing model asks for consent without stopping transcription; the download starts from a click on the download button in the floating panel's bar, or in the popup. The popup does not open for it while the panel is there, because many pages stop their video when they lose the focus. The speech model is part of the "Generate subtitles" click when its size was shown there; otherwise the same button gets it, with its size beside it, and in the same click the translation model if the spoken language was chosen. Changing the target language keeps the recognized text and starts the translation by itself; cues translated earlier are used again.

   Chrome starts a language pack download only for a page with a fresh click, and drops it when that page closes. It passes a click in the panel on to the offscreen document with the message, also through the service worker, so the job itself gets the model there. When the pair is known, the popup therefore begins it within the "Generate subtitles" click and stays open meanwhile, while the panel and the job already run. The job asks the popup whether a model is on its way (`lib/ai/translation-wait.ts`), waits for it, and goes on by itself. Chrome reports a pack as "downloadable" to an extension that has not used the pair yet, even when the pack is on the computer, so a first use always needs a click. Nothing is prepared at start, on page load or by a capability check; Settings can get a listed pair ahead of time when the user presses its button.

   The panel shows the translation as soon as there is one, and the original while there is none. A view the user picked stays until they start something new.
6. **Show.** The floating panel is part of the page itself, so it can be moved anywhere in the window, also when the player is in an embedded frame. That frame then sends only the player's clock through the service worker: time, length, pause, speed and whether its source changed, never addresses or subtitles. Each report says when it was read, so a slow delivery does not turn the panel back.

   In fullscreen the panel moves into the element that fills the screen, also inside a player's shadow tree, and moves back afterwards; the job never notices. When a frame is fullscreen, the page asks the service worker for the panel in the player's frame. The service worker checks that this frame, and not an advert's, fills the screen. The page's panel, which the frame covers anyway, stays hidden until the service worker confirms that the frame's panel is closed, and then shows the current state.

   A tab has one panel. `panelInPlayerFrame` in the tab's state says whether the page or the chosen player's frame shows it, and `panelHandover` counts the changes between them. Every panel sends that number, the tab revision and the closed epoch with what the user does. The service worker takes a click only from the panel that is meant to be seen, ignores overtaken fullscreen reports, and closes the panels of all other frames at each change. An update of FrilSub cuts open panels off from it: such a panel closes itself, at the latest when a new one appears. When the video element itself is fullscreen, nothing can be drawn over it, so FrilSub fills one subtitle track of its own in Chrome and leaves the page's tracks alone.

   The player's own time decides what is shown. Subtitles heard from a playing tab come late: the newest line is then shown for up to 8 seconds (longer at a higher speed) with a note of how many seconds it is behind, never after a jump, and never with a changed time.
7. **Keep & export.** The v1.1.0 popup saves available cues immediately; no new complete-export intent is created by saving. Completing missing ranges is deferred until after release. Finished parts, cached translations, and recoverable tab-scoped complete export intents (`TabExportIntent`) are stored in `chrome.storage.session` while the job runs, bounded, and cleared on OFF, navigation, permission revocation, or tab close. Raw audio is never stored. Explicit overlay close stops viewing-only jobs (and tab listening) while preserving valid completed cues; existing legacy export intents may still be recovered; closing the browser popup never cancels active work.

Do not change this flow to upload subtitle text, original bytes, audio or derived content to a FrilSub service, analytics, an AI provider or another remote processor.

## Local AI and recorded-media boundary

Translation and speech recognition run strictly on-device: Chrome's built-in Translator API for local translation where supported, and the maintainer-approved local Whisper Base Q8 engine (`onnx-community/whisper-base` pinned by SHA-256, Transformers.js + ONNX Runtime Web WebGPU/WASM) for speech recognition (#91). A browser API name, TypeScript type, mocked result or successful build is not proof: real-Chrome verification in #75 must confirm behavior, device/language availability, and offline inference after explicit model setup. If a browser version, language, device or context is unsupported, the AI operation is unavailable while the existing downloader and editor continue to work.

The only permitted AI-related network transfer is a user-initiated model download (Whisper Base Q8 from Hugging Face verified by SHA-256, or Chrome's own built-in translation packs via explicit user activation). Do not prefetch or prepare models on install, startup, page load, capability checks, or preference-only language changes. Show truthful readiness, progress and failure states. No paid AI API, API key, remote inference, silent fallback, account, backend, analytics or telemetry is allowed.

Through v1.1.0, transcription processes authorized recorded/on-demand media directly in bounded windows where readable (standalone audio, muxed MP4/WebM/MOV/MKV, page-held Blob, unencrypted HLS/DASH VOD). Historical spike #70 concluded browser-native Prompt API audio NO-GO; #91 resolved the local STT engine as Whisper Base Q8 (`docs/LOCAL_STT_ENGINE.md`). Actual offline inference, alignment, quality, language, available-cue export coverage, and resource limits are verified in the #75 release gate. Any alternative model or dependency needs separate maintainer approval.

One exception to file-based processing was approved on 2026-12-18: when a recorded video exposes no captions, file or supported stream, the user can start listening to that tab while it plays. Since 2026-12-20 this includes a live broadcast in that tab, and since 2026-12-27 its open HLS stream may be read ahead while the tab is heard. See [TAB_CAPTURE_DECISION.md](TAB_CAPTURE_DECISION.md). It starts only after the click on "Generate subtitles", whose text says so, and has an optional permission, a visible state and a stop control. It keeps no raw audio, stops on stop, navigation, tab close, OFF, failure or revocation, and never falls back to a microphone, the screen, another tab or a remote service.

All other live audio recording/capture, microphone input, meeting interpretation and real-time translated voice are excluded through v1.1.0. They are candidates under deferred epic #78 only after #75 passes and a maintainer explicitly approves a narrower scope. Until then, add no production code or permissions for those features.

AI subtitle summarization (#66) is deferred until after v3.0, demonstrated user demand and explicit maintainer approval. It is not a dependency, model download, UI or QA requirement for v1.1.0.

### Runtime capability states

Capability is evaluated at runtime in a browser context that the API supports; do not assume extension service workers expose an API. Report status per operation, device and language or language pair. Use explicit states that distinguish:

| State | Meaning |
| --- | --- |
| unsupported | The API or requested operation is not supported in this browser/context. |
| unavailable | The API exists but this device, language or current environment cannot use it. |
| downloadable | The API reports that a model can be made available; no download has started. |
| downloading | A user-started model download is in progress. |
| ready | The requested operation is available for use on this device and language. |
| failure | A capability check, download or operation failed; provide a recoverable explanation where possible. |

Do not infer all EN/KO/JA languages or pairs from one successful probe. Check each requested language/pair at runtime, preserve a manual source-language choice where relevant, and keep existing features usable when a capability is unsupported or fails.

## Permissions by milestone

The manifest requires storage, activeTab and, for v1.1.0, offscreen; it requests optional webRequest and optional HTTP/HTTPS host access only through the user's detection activation flow. The minimum Chrome version is 102. For v1.1.0, extension pages are also isolated with `cross_origin_embedder_policy` and `cross_origin_opener_policy`, which are not permissions.

| Milestone | Permission plan | Gate |
| --- | --- | --- |
| v1.0.2 current downloader | Existing required and optional permissions above. | Preserve tab isolation, OFF-by-default detection, user-requested fetch and original-byte download. |
| Foundation, never released by itself (#54, #55) | No new permissions. | Capability spike and timed cue core must not change the manifest. |
| Translation, never released by itself (#57–#61) | No extension permission is currently expected. | Use verified browser-native local APIs; no host access or remote service for inference. |
| Overlay/editor, never released by itself (#62–#65, #67, #69) | No additional permission is approved by this roadmap. | Any specific page, scripting or host permission needs its own least-privilege proposal, user-consent path and human review before implementation. |
| v1.1.0 recorded-media generation (#70–#75) | Required `storage`, `activeTab`, `offscreen` (approved 2026-12-19; no website/microphone/screen access). Optional `webRequest`, `scripting`, `tabCapture` (only for selected-tab listening on recorded video or live broadcast after explicit disclosed click), and HTTP/HTTPS host access. No `downloads`, `tabs`, microphone, or screen-capture permission. | All optional permissions remain user-initiated and scoped. Any further permission change requires a separate proposal and human approval. |
| Post-v1.1.0 deferred candidates (#78) | No permission is approved. | Microphone, meeting and voice features need a separate maintainer decision after #75 and independent privacy/permission review. |

Any permission change requires concrete necessity, privacy and compatibility review, corresponding disclosure and human approval. Do not raise the Chrome 102 minimum to obtain an AI API; feature-detect newer APIs and retain existing core behavior in older supported Chrome.

## Issue and product reconciliation

- #2 and #3 describe plain-text extraction, preview/editing and TXT/original export already present in v1.0.2. Audit remaining acceptance criteria using evidence; do not reimplement existing functionality. #55 owns the timed-cue core; #75 consolidates foundation QA.
- #7 remains independent, evidence-led subtitle detection and compatibility work. Reuse confirmed fixtures in #75; do not widen collection or claim support from AI milestones.
- General image/asset discovery is outside FrilSub's purpose and belongs to FrilLens; #4–#6 remain outside this project scope.
- #54 and #55 are completed foundations. #56/#61/#65/#69 are consolidated into #75.
- #70 records historical native Prompt API audio NO-GO; #91 integrated the maintainer-approved local Whisper Base Q8 engine (`docs/LOCAL_STT_ENGINE.md`). #71–#74 are implemented and frozen for the v1.1.0 release candidate; final integrated validation is gated on #75 and publication approval on #85.
- #67/#69 cover focused existing/timed subtitle editing and its regression smoke, not a general AI assistant or v1.4 release. #66 stays deferred until post-v3.0; microphone, meeting and voice candidates stay under #78.

## Design and release guardrails

Apply FrilLab's functional-minimalism principles to future UI: keep each control purposeful and near its effect, preserve accessible keyboard operation and localized EN/KO/JA text, and maintain equivalent light/dark hierarchy. See [ROADMAP.md](ROADMAP.md) for milestone scope and [RELEASE.md](RELEASE.md) for automated checks and final RC evidence. Human review is required before merge or release.
