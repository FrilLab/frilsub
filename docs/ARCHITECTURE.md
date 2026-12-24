# FrilSub architecture and product boundaries

## Product purpose and current release

FrilSub is a local-first web-video subtitle downloader, generator, editor and translator, with transcription for recorded/on-demand sources. The single purpose is to work with subtitles and their language content. General web image and asset discovery belongs to FrilLens.

The current source and store copy describe v1.0.2 behavior: detect subtitle request metadata on a site the user enables, fetch a selected resource on request, extract and edit supported text locally, copy or export that text, and download the original response bytes unchanged. Subtitle generation, translation and timed editing are implemented in the source for v2.0 but not released; they are not features of v1.0.2. README and store claims must continue to describe only verified, shipped behavior.

The project uses WXT's Manifest V3 structure, strict TypeScript, React, Tailwind, Chrome i18n and the existing pnpm toolchain. Keep the default WXT entrypoint/build flow and the current minimum Chrome version, 102.

## Existing subtitle data flow

1. Detection is OFF by default. The user turns it ON for a site; Chrome may then ask for the existing optional webRequest and HTTP/HTTPS host access.
2. The extension observes request URL and response metadata only. It does not passively read response bodies or create a general network log.
3. Candidate metadata is bounded and tab-scoped in chrome.storage.session. It is cleared on OFF, navigation, tab close or permission revocation.
4. Only after the user selects or downloads a candidate does the extension make a bounded request to the registered original URL. The request does not reproduce cookies or credentials; redirects are rejected and response limits apply.
5. The response bytes remain available for an unchanged original download. Supported text extraction and edits happen locally. Preview, copy and text export render subtitle content as text, never active markup.

## Generation and translation flow (v2.0, unreleased)

1. **Find.** When the user asks for subtitles, FrilSub uses existing captions first, then a subtitle already generated in this session, then the selected video's audio.
2. **Run.** The service worker starts one job at a time in an offscreen document, or in `runner.html`, a background extension tab, before Chrome 116. Both run the same engine (`lib/runner/engine.ts`). Closing the popup does not stop a job, and the service worker finds the page again after Chrome suspends the worker. A lost page ends its job with an error instead of an endless spinner. The page closes itself when idle.

   An offscreen document can use only Chrome's `runtime` API. It asks the service worker to check site access, read the player's clock and resolve languages, and sends message keys that the service worker localizes. The service worker answers about a tab only for the job the user started there. The ID for a tab's sound comes from the popup instead (see [OFFSCREEN_DECISION.md](OFFSCREEN_DECISION.md)).
3. **Acquire.** The selected player's source is looked up first; what was merely seen on the page is never fetched before this. Audio is read by byte range, by HLS/DASH segment, or through the page when the page holds the file, one window at a time, starting near the playhead. A file or stream that cannot be tied to the player with certainty is not used without the user's choice. See [LOCAL_STT_ENGINE.md](LOCAL_STT_ENGINE.md).
4. **Transcribe.** Whisper Base runs locally in a worker. Each finished window adds cues to the tab's state.

   The model writes sentences for any sound, also for music and noise. The first step of each transcription therefore also tells how likely speech is and in which language, and the rest how sure the words are (`lib/stt/hearing.ts`). Words that do not hold up are dropped, and a loop is ended (`lib/stt/decoding-watch.ts`). A window clearly in another language is recognized again in that one. The subtitles as a whole, and the translator, change over when nothing was written yet or the other language goes on for 15 seconds of sound. A language the user chose is never changed.
5. **Translate.** Chrome's built-in Translator handles cues as they arrive, directly or through English. A missing model asks for consent without stopping transcription; the download starts from a click in the popup, which opens by itself if the job was started in the panel. While FrilSub listens it does not, because many pages stop their video when they lose the focus; the panel has a button for it. The speech model is part of the "Show subtitles" click when its size was shown there; otherwise the popup or the panel asks. Changing the target language keeps the recognized text and starts the translation by itself; cues translated earlier are used again.

   Chrome starts a language pack download only for a page with a fresh click, and drops it when that page closes. When the pair is known, the popup therefore begins it within the "Generate subtitles" click and stays open meanwhile, while the panel and the job already run. The job asks the popup whether a model is on its way (`lib/ai/translation-wait.ts`), waits for it, and goes on by itself. Chrome reports a pack as "downloadable" to an extension that has not used the pair yet, even when the pack is on the computer, so a first use always needs a click. Nothing is prepared at start, on page load or by a capability check; Settings can get a listed pair ahead of time when the user presses its button.

   The panel shows the translation as soon as there is one, and the original while there is none. A view the user picked stays until they start something new.
6. **Show.** The floating panel is part of the page itself, so it can be moved anywhere in the window, also when the player is in an embedded frame. That frame then sends only the player's clock through the service worker: time, length, pause, speed and whether its source changed, never addresses or subtitles. Each report says when it was read, so a slow delivery does not turn the panel back.

   In fullscreen the panel moves into the element that fills the screen, also inside a player's shadow tree, and moves back afterwards; the job never notices. When a frame is fullscreen, the page asks the service worker for the panel in the player's frame. The service worker checks that this frame, and not an advert's, fills the screen. The page's panel, which the frame covers anyway, stays hidden until the service worker confirms that the frame's panel is closed, and then shows the current state.

   A tab has one panel. `panelInPlayerFrame` in the tab's state says whether the page or the chosen player's frame shows it, and `panelHandover` counts the changes between them. Every panel sends that number, the tab revision and the closed epoch with what the user does. The service worker takes a click only from the panel that is meant to be seen, ignores overtaken fullscreen reports, and closes the panels of all other frames at each change. An update of FrilSub cuts open panels off from it: such a panel closes itself, at the latest when a new one appears. When the video element itself is fullscreen, nothing can be drawn over it, so FrilSub fills one subtitle track of its own in Chrome and leaves the page's tracks alone.

   The player's own time decides what is shown. Subtitles heard from a playing tab come late: the newest line is then shown for up to 8 seconds (longer at a higher speed) with a note of how many seconds it is behind, never after a jump, and never with a changed time.
7. **Keep.** Finished parts are stored in `chrome.storage.session` while the job runs, bounded, and are cleared on OFF, navigation or tab close. Raw audio is never stored.

Do not change this flow to upload subtitle text, original bytes, audio or derived content to a FrilSub service, analytics, an AI provider or another remote processor.

## Local AI and recorded-media boundary

Future translation and transcription may use only browser-native APIs with verified on-device inference. A browser API name, TypeScript type, mocked result or successful build is not proof. Before shipping an API, prove in real Chrome that it works in the selected extension context, report actual device/language availability, and verify inference remains available offline after model setup. If a browser version, language, device or context is unsupported, the AI operation is unavailable while the existing downloader and editor continue to work.

The only permitted AI-related network transfer is a model download performed by a verified browser-native API after a clear, explicit user action. Do not prefetch models on install, startup or page load, or start downloads during capability checks. Show truthful readiness, progress and failure states where the API supports them. No paid AI API, API key, remote inference, silent fallback, account, backend, analytics or telemetry is allowed.

Through v2.0, transcription is batch processing of user-selected files/buffers or authorized audio resources extracted from recorded/on-demand media. For web sources, detect metadata separately; the user selects a resource and initiates retrieval. Reuse existing URL validation, bounded fetch, optional host permission and tab isolation. Distinguish standalone audio, muxed media and unsupported streams; extract/decode only the needed audio, preserve source offsets/duration/identity, bound memory and bytes, and do not require video playback. Evaluate segmented HLS/DASH audio separately rather than promising broad support. #70 is historical native audio NO-GO; #91 defers the engine decision until engine-independent implementation is connected. #71 and normalized-track integration do not wait for engine approval. Actual offline inference, alignment, quality, language and resource limits must be established before release. Do not invent precise timestamps or claim faster-than-real-time performance without evidence. Any alternative model or dependency needs separate maintainer approval.

One exception to file-based processing was approved on 2026-12-18: when a recorded video exposes no captions, file or supported stream, the user can start listening to that tab while it plays. Since 2026-12-20 this includes a live broadcast in that tab. See [TAB_CAPTURE_DECISION.md](TAB_CAPTURE_DECISION.md). It starts only after the click on "Show subtitles", whose text says so, and has an optional permission, a visible state and a stop control. It keeps no raw audio, stops on stop, navigation, tab close, OFF, failure or revocation, and never falls back to a microphone, the screen, another tab or a remote service.

All other live audio recording/capture, microphone input, meeting interpretation and real-time translated voice are excluded through v2.0. They are candidates under deferred epic #78 only after #75 passes and a maintainer explicitly approves a narrower scope. Until then, add no production code or permissions for those features.

AI subtitle summarization (#66) is deferred until after v3.0, demonstrated user demand and explicit maintainer approval. It is not a dependency, model download, UI or QA requirement for v2.0.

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

The manifest requires storage, activeTab and, for v2.0, offscreen; it requests optional webRequest and optional HTTP/HTTPS host access only through the user's detection activation flow. The minimum Chrome version is 102. For v2.0, extension pages are also isolated with `cross_origin_embedder_policy` and `cross_origin_opener_policy`, which are not permissions.

| Milestone | Permission plan | Gate |
| --- | --- | --- |
| v1.0.2 current downloader | Existing required and optional permissions above. | Preserve tab isolation, OFF-by-default detection, user-requested fetch and original-byte download. |
| v1.1 foundation (#54, #55) | No new permissions. | Capability spike and timed cue core must not change the manifest. |
| v1.2 translation (#57–#61) | No extension permission is currently expected. | Use verified browser-native local APIs; no host access or remote service for inference. |
| v1.3 overlay/editor (#62–#65, #67, #69) | No additional permission is approved by this roadmap. | Any specific page, scripting or host permission needs its own least-privilege proposal, user-consent path and human review before implementation. |
| v2.0 recorded-media generation (#70–#75) | Reuse existing validation and optional host access where sufficient. Optional `tabCapture` only for listening to the tab of one recorded video or live broadcast, requested at the "Show subtitles" button. Required `offscreen` (approved 2026-12-19) to run jobs without a tab; it gives no access to pages or data. No microphone, MediaRecorder or recording permission. | #71 must keep retrieval user initiated. Any other permission change needs a separate least-privilege proposal and review before implementation. |
| Post-v2.0 deferred candidates (#78) | No permission is approved. | Microphone, meeting and voice features need a separate maintainer decision after #75 and independent privacy/permission review. |

Any permission change requires concrete necessity, privacy and compatibility review, corresponding disclosure and human approval. Do not raise the Chrome 102 minimum to obtain an AI API; feature-detect newer APIs and retain existing core behavior in older supported Chrome.

## Issue and product reconciliation

- #2 and #3 describe plain-text extraction, preview/editing and TXT/original export already present in v1.0.2. Audit remaining acceptance criteria using evidence; do not reimplement existing functionality. #55 owns the timed-cue core; #75 consolidates foundation QA.
- #7 remains independent, evidence-led subtitle detection and compatibility work. Reuse confirmed fixtures in #75; do not widen collection or claim support from AI milestones.
- General image/asset discovery is outside FrilSub's purpose and belongs to FrilLens; #4–#6 remain outside this project scope.
- #54 and #55 are completed foundations. #56/#61/#65/#69 are consolidated into #75.
- #70 records native STT NO-GO. #71 retrieves only a user-selected authorized resource and does not record; #72–#74 can implement engine-independent contracts and track workflows before #91 resolves actual inference. Do not release with unresolved required STT.
- #67/#69 cover focused existing/timed subtitle editing and its regression smoke, not a general AI assistant or v1.4 release. #66 stays deferred until post-v3.0; microphone, meeting and voice candidates stay under #78.

## Design and release guardrails

Apply FrilLab's functional-minimalism principles to future UI: keep each control purposeful and near its effect, preserve accessible keyboard operation and localized EN/KO/JA text, and maintain equivalent light/dark hierarchy. See [ROADMAP.md](ROADMAP.md) for milestone scope and [RELEASE.md](RELEASE.md) for automated checks and final RC evidence. Human review is required before merge or release.
