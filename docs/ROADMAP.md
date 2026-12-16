# FrilSub roadmap

This roadmap aligns with [Epic #52](https://github.com/FrilLab/frilsub/issues/52). The current source/store baseline is v1.0.2. This page records planned work; it does not announce a release, promise API or language support, or imply that translation or transcription ships today. A capability is supported only after implementation and real-Chrome verification.

## Product direction

Build FrilSub as a local-first web-video subtitle downloader, translator and transcription tool. Keep subtitle data and language content as its single purpose. Do not expand it into general image or web-asset discovery; FrilLens owns that area.

All future AI processing must use verified browser-native, on-device APIs. Paid APIs, remote inference or fallbacks, API keys, backends, accounts, analytics, telemetry and uploading subtitles or audio are out of scope. Model downloads require explicit user activation. Audio capture requires explicit consent and a separate start action, visible capture status, a stop control and complete cleanup. Preserve existing detection, preview, editing, copy, text export, original-byte downloads, privacy guarantees and support for Chrome 102 when an optional API is unavailable.

## Release sequence

| Release | Priority | Work | Exit condition |
| --- | --- | --- | --- |
| v1.1 Foundation | P0 | #53 scope and standards; #54 browser-native AI capability spike; #55 timed subtitle core; #56 foundation browser QA. | #54 and #55 are independently reviewed and tested; #56 verifies the combined foundation in real Chrome. |
| v1.2 Translation | P0 | #57 language detection; #58 local translation; #59 translation UI; #60 translated export; #61 translation browser QA. | Real device/language availability and offline operation are recorded; existing workflows pass regression. |
| v1.3 Overlay | P1 | #62 player discovery; #63 cue synchronization; #64 bilingual overlay; #65 overlay browser QA. | Authorized player behavior, lifecycle, accessibility and permissions are verified without unsupported site claims. |
| v1.4 Content tools | P1 | #66 local summarization; #67 AI text processing; #68 local TTS; #69 content-tools browser QA. | Each browser-native API is proven on-device and optional; unsupported cases preserve the downloader/editor. |
| v2.0 Speech | P2 | #70 local tab-audio STT go/no-go spike; #71 opt-in capture; #72 transcript engine; #73 live translation; #74 generated subtitle export; #75 speech browser QA. | No production capture work before a documented #70 go decision and separate review; real-Chrome evidence confirms local recognition and capture cleanup. |
| v2.1 Voice | P3 | #76 local translated speech; #77 voice browser QA. | Local TTS, explicit playback opt-in, queue controls and cleanup are verified; no voice cloning or remote voices. |

### v1.1 execution order

1. Merge #53 after human review. It updates project scope and engineering/release rules only.
2. Start #54 and #55 independently after the merge, using separate worktrees and their own evidence. Neither depends on the other's implementation.
3. Run #56 after both are ready. Include existing detector/editor/download regression, AI capability behavior and real-browser evidence.

Keep no more than two independent implementation worktrees active initially. A browser QA issue is a release gate, not a replacement for unit tests. An unavailable browser/API is recorded as unsupported or blocked and does not become an unverified product claim.

## Shared acceptance and evidence

- Use the existing WXT, strict TypeScript, React, Tailwind, Chrome i18n, Biome, Vitest and pnpm stack. Keep WXT's default build structure and Chrome minimum 102.
- Retain pure, bounded, synthetic-fixture tests for parsing, timing, Unicode, malformed data, overlaps and original bytes. Do not fabricate timing for untimed input.
- Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` and `pnpm zip` for implementation milestones.
- Install the built extension in actual Chrome stable for each browser gate. Headless tests, mocks and Chromium automation do not establish browser AI capability or site compatibility.
- Record commit, Chrome version, OS, hardware, language/model availability, online/offline state, pass/fail/unsupported result and sanitized evidence. Never include subtitle content, signed URLs, credentials or secrets in evidence.
- Require explicit user action for every model download. Verify no install/startup prefetch, honest per-device/language status, failure/retry paths, unsupported-browser fallback and offline inference after download.
- Before any audio feature, verify explicit consent and start, selected-tab scope, visible capture state, stop behavior, original playback where supported, no raw-audio retention and cleanup on stop/navigation/tab close/failure/revocation.
- Review every permission proposal separately. This roadmap authorizes no new permission by itself. Human review is required before merge and before any release or public compatibility claim.

## Existing issue reconciliation

- #2 and #3 already have substantial v1.0.2 implementation: supported plain-text extraction, editable preview, TXT copy/export and original download. Verify remaining original acceptance criteria and avoid duplicate implementation. Timed normalization belongs to #55; regression/browser checks belong to #56.
- #7 remains open work for evidence-based subtitle detection and site compatibility. Keep detection distinct from parsing and AI; reuse confirmed fixtures without widening collection or permissions.
- General image and asset discovery is outside the FrilSub single purpose and belongs to FrilLens.

See [`ARCHITECTURE.md`](ARCHITECTURE.md) for data flow, capability behavior and milestone permission boundaries, and [`RELEASE.md`](RELEASE.md) for release verification.
