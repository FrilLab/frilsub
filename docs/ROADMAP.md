# FrilSub roadmap

This roadmap follows [Epic #52](https://github.com/FrilLab/frilsub/issues/52). The published store baseline is v1.0.2; the source version is 1.1.0. The current target is one user-facing v1.1.0 release after the strict integrated QA gate in #75. It was planned as v2.0.0 until the maintainer chose the number 1.1.0 on 2026-12-27; the internal checkpoints once named v1.1–v1.3 were never released.

## Product direction

Build FrilSub as a local-first subtitle downloader, generator, editor and translator for recorded/on-demand web video, with batch transcription from authorized audio resources. Keep subtitle data and its language content as the single purpose. Do not expand into general image or web-asset discovery; FrilLens owns that area.

Future AI processing must use verified browser-native, on-device APIs. Paid APIs, remote inference or fallbacks, API keys, backends, accounts, analytics, telemetry, and uploading subtitle/audio content are out of scope. Model download and processing require explicit user action. Preserve current detection, preview, editing, copy, text export, original-byte downloads, privacy guarantees and Chrome 102 support when optional APIs are unavailable.

Through v1.1.0, audio work is authorized resource discovery/extraction and file/buffer-based batch processing for recorded/on-demand media, plus user-started listening to one tab when a recorded video exposes no readable audio ([TAB_CAPTURE_DECISION.md](TAB_CAPTURE_DECISION.md), approved 2026-12-18, and for live broadcasts 2026-12-20). Other live audio capture/recording, microphone input, meeting interpretation and TTS/translated voice are deferred under #78 until after #75 and separate maintainer approval. AI summarization #66 is deferred until after v3.0, demonstrated user demand and explicit approval.

## Implementation order (one public v1.1.0 release)

1. Completed foundation: #53, #54, #55. Historical #70 concluded native Prompt API audio NO-GO. Standalone test pages/builds retired.
2. Implemented translation & export: #57–#60.
3. Implemented overlay & timed editing: #62–#64, #67.
4. Implemented recorded-media acquisition, local Whisper Base Q8 STT engine (#91), progressive generation/translation/overlay, available-cue export, and UI simplification: #71–#74, #91. Completing missing ranges automatically when exporting is deferred until after v1.1.0.
5. **Scope frozen (2026-12-24):** Final integrated real-Chrome QA gate in #75 (consolidating retired standalone gates #56/#61/#65/#69) and exact-package approval/publication in #85. Publish only the exact reviewed 1.1.0 package after explicit maintainer approval.

## Verification and evidence

- One focused PR per feature issue; stack against required dependency branches if awaiting review. Human review required before merge. No intermediate manual or browser QA gates, releases, version bumps, or tagging.
- Preserve targeted unit/regression tests, lint, typecheck, test, build and ordinary CI/security checks; ZIP only when packaging relevant. Record actual failures; do not suppress checks.
- Historical capability evidence is not a promise of current device/site support. Report untested cases; only #75 proves actual release behavior.
- Never initialize models without explicit user action, use remote inference, invent timestamps, or retain private raw audio. Maintain all existing security, permission and lifecycle boundaries.

## Scope boundaries and existing issues

- #2 and #3 are regression/remaining-scope reviews, not duplicate implementation. #55 owns the timed cue core and #75 covers foundation regression.
- #7 remains independent evidence-led subtitle detection and compatibility work; keep it separate from parsing and AI.
- #4–#6 general asset discovery is outside FrilSub and belongs to FrilLens.
- #67 is focused subtitle cue editing; #69 is included in final #75; preserve original bytes/timing and do not turn them into a general assistant.
- #78 holds post-v1.1.0 live audio other than the approved tab listening, microphone, meetings and voice candidates. They cannot block v1.1.0 and require a separate maintainer decision after #75.
- #66 summarization is not planned before post-v3.0 and is not a v1.1.0 feature, dependency, model download or QA requirement.
- Post-v1.1.0 mixed-language speech recognition with optional candidate source languages and per-segment detection is documented as a deferred proposal in [MULTILINGUAL_PROPOSAL.md](MULTILINGUAL_PROPOSAL.md).

See [ARCHITECTURE.md](ARCHITECTURE.md) for data flow, capabilities and permission boundaries, and [RELEASE.md](RELEASE.md) for automated checks and final RC verification.
