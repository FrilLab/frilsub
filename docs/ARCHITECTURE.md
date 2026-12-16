# FrilSub architecture and product boundaries

## Product purpose and current release

FrilSub is a local-first web-video subtitle downloader, translator and transcription tool. The single purpose is to work with subtitle data and its language content. It does not discover general web assets; that belongs to FrilLens.

The current source and store copy describe v1.0.2 behavior: detect subtitle request metadata on a site the user enables, fetch a selected resource on request, extract and edit supported text locally, copy or export that text, and download the original response bytes unchanged. Translation and transcription are planned capabilities, not features of v1.0.2. README and store claims must continue to describe only verified, shipped behavior.

The project uses WXT's Manifest V3 structure, strict TypeScript, React, Tailwind, Chrome i18n and the existing pnpm toolchain. Keep the default WXT entrypoint/build flow and the current minimum Chrome version, 102.

## Existing subtitle data flow

1. Detection is OFF by default. The user turns it ON for a site; Chrome may then ask for the existing optional `webRequest` and HTTP/HTTPS host access.
2. The extension observes request URL and response metadata only. It does not passively read response bodies or create a general network log.
3. Candidate metadata is bounded and tab-scoped in `chrome.storage.session`. It is cleared on OFF, navigation, tab close or permission revocation.
4. Only after the user selects or downloads a candidate does the extension make a bounded request to the registered original URL. The request does not reproduce cookies or credentials; redirects are rejected and response limits apply.
5. The response bytes remain available for an unchanged original download. Supported text extraction and edits happen locally. Preview, copy and text export render subtitle content as text, never active markup.

Do not change this flow to upload subtitle text, original bytes, audio or derived content to a FrilSub service, analytics, an AI provider or another remote processor.

## Local AI boundary

Future translation, transcription and other language tools may use only browser-native APIs with verified on-device inference. A browser API name, TypeScript type, mocked result or successful build is not proof. Before shipping an API, prove in real Chrome that it works in the selected extension context, report actual device/language availability, and verify inference remains available offline after setup. If a browser version, language, device or context is unsupported, the AI operation is unavailable while the existing downloader and editor continue to work.

The only permitted AI-related network transfer is a model download performed by a verified browser-native API after a clear, explicit user action. Do not prefetch models on install, startup or page load, or start downloads during capability checks. Show truthful readiness, progress and failure states where the API supports them. No paid AI API, API key, remote inference, silent fallback, account, backend, analytics or telemetry is allowed.

For audio, require an explicit consent step and a separate clear start action before capture. A future implementation must be limited to the selected tab, visibly indicate active capture, provide a stop control, retain no raw audio, preserve original playback where supported, and release tracks and listeners on stop, navigation, tab close, failure, revocation and lifecycle recovery. Do not use microphone or screen capture, record another tab, or bypass protected-content restrictions. #70 is a feasibility gate; #71 and later production work remain blocked until that gate and review approve a viable on-device path.

### Runtime capability states

Capability is evaluated at runtime in a browser context that the API supports; do not assume extension service workers expose an API. Report status per operation, device and language or language pair. Use explicit states that distinguish:

| State | Meaning |
| --- | --- |
| `unsupported` | The API or requested operation is not supported in this browser/context. |
| `unavailable` | The API exists but this device, language or current environment cannot use it. |
| `downloadable` | The API reports that a model can be made available; no download has started. |
| `downloading` | A user-started model download is in progress. |
| `ready` | The requested operation is available for use on this device and language. |
| `failure` | A capability check, download or operation failed; provide a recoverable explanation where possible. |

Do not infer all EN/KO/JA languages or pairs from one successful probe. Check every requested language/pair at runtime, preserve a manual source-language choice where relevant, and leave existing features usable when a capability is unsupported or fails.

## Permissions by milestone

The manifest currently requires `storage` and `activeTab`; it requests optional `webRequest` together with optional `http://*/*` and `https://*/*` access only through the user's detection activation flow. The minimum Chrome version is 102. This PR changes no manifest, API permission or host permission.

| Milestone | Permission plan | Gate |
| --- | --- | --- |
| v1.0.2 current downloader | Existing required and optional permissions above. | Preserve tab isolation, OFF-by-default detection, user-requested fetch and original-byte download. |
| v1.1 foundation (#54, #55) | No new permissions. | Capability spike and timed cue core must not change the manifest. |
| v1.2 local translation (#57–#61) | No extension permission is currently expected. | Use only verified browser-native local APIs; no host access or remote service for inference. |
| v1.3 overlay (#62–#65) | No additional permission is approved by this roadmap. | Any specific page, scripting or host permission needs its own least-privilege proposal, user-consent path and human review before implementation. |
| v1.4 content tools (#66–#69) | No extension permission is currently expected. | Verify each browser-native API locally and keep it optional. |
| v2.0 speech (#70–#75) | No production capture permission is approved before #70's go/no-go. | #71 may request only the permissions its reviewed selected-tab capture design proves necessary; consent, disclosure and cleanup are mandatory. |
| v2.1 voice (#76–#77) | No additional permission is currently expected. | Verify local-only TTS and explicit playback controls before making claims. |

Any permission change requires a concrete necessity, a privacy and compatibility review, a corresponding permission disclosure and human approval. Do not raise the Chrome 102 minimum to obtain an AI API; feature-detect newer APIs and retain the existing core behavior in older supported Chrome.

## Issue and product reconciliation

- #2 and #3 describe plain-text extraction, preview/editing and TXT/original export that are present in v1.0.2. Audit remaining acceptance criteria using evidence; do not reimplement existing functionality. #55 owns the separate timed-cue contract and #56 is the v1.1 regression/browser gate.
- #7 remains an independent, evidence-led subtitle detection and compatibility task. Reuse confirmed fixtures in #56; do not widen collection or claim support from AI milestones.
- General image/asset discovery is outside FrilSub's subtitle purpose and belongs to FrilLens.
- #54 and #55 both depend only on #53. After this documentation PR is merged, they can proceed independently in separate worktrees. #56 follows both.

## Design and release guardrails

Apply FrilLab's functional-minimalism principles to future UI: keep each control purposeful and near its effect, preserve accessible keyboard operation and localized EN/KO/JA text, and maintain equivalent light/dark hierarchy. See [`ROADMAP.md`](ROADMAP.md) for milestone scope and [`RELEASE.md`](RELEASE.md) for mandatory automated and real-Chrome evidence. Human review is required before merge or release.
