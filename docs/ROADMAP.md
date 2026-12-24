# FrilSub roadmap

This roadmap follows [Epic #52](https://github.com/FrilLab/frilsub/issues/52). The current source/store baseline is v1.0.2. v1.1–v1.3 are internal development checkpoints, not release or store-submission targets. The current target is one user-facing v2.0.0 release after feature completion and the strict integrated QA gate in #75.

## Product direction

Build FrilSub as a local-first subtitle downloader, generator, editor and translator for recorded/on-demand web video, with batch transcription from authorized audio resources. Keep subtitle data and its language content as the single purpose. Do not expand into general image or web-asset discovery; FrilLens owns that area.

Future AI processing must use verified browser-native, on-device APIs. Paid APIs, remote inference or fallbacks, API keys, backends, accounts, analytics, telemetry, and uploading subtitle/audio content are out of scope. Model download and processing require explicit user action. Preserve current detection, preview, editing, copy, text export, original-byte downloads, privacy guarantees and Chrome 102 support when optional APIs are unavailable.

Through v2.0, audio work is authorized resource discovery/extraction and file/buffer-based batch processing for recorded/on-demand media, plus user-started listening to one tab when a recorded video exposes no readable audio ([TAB_CAPTURE_DECISION.md](TAB_CAPTURE_DECISION.md), approved 2026-12-18, and for live broadcasts 2026-12-20). Other live audio capture/recording, microphone input, meeting interpretation and TTS/translated voice are deferred under #78 until after #75 and separate maintainer approval. AI summarization #66 is deferred until after v3.0, demonstrated user demand and explicit approval.

## Implementation order (one public v2.0 release)

1. Completed foundation: #53, #54, #55. Historical #70 concluded native Prompt API audio NO-GO. Standalone test pages/builds retired.
2. Translation: #57 → #58 → #59 → #60.
3. Overlay and editor: #62 → #63 → #64 → #67.
4. Recorded audio: #71 independently of STT engine choice, then engine-independent #72 job/track pipeline → #73 → #74. Existing normalized-track integration can proceed without real model inference. Unsupported model states must be truthful.
5. Resolve #91 (engine choice), finish #72 actual inference and connected generation flow. Alternative engines/dependencies need explicit maintainer approval; no fake transcript or cloud fallback. Do not claim feature complete with required generation unavailable.
6. Freeze scope and execute #75 as the only integrated real-Chrome manual QA gate. All #56/#61/#65/#69 checklists are consolidated into #75 (not marked passed). Fix blockers, retest and prepare #85; publish only the exact reviewed package after explicit approval.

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
- #78 holds post-v2.0 live audio other than the approved tab listening, microphone, meetings and voice candidates. They cannot block v2.0 and require a separate maintainer decision after #75.
- #66 summarization is not planned before post-v3.0 and is not a v2.0 feature, dependency, model download or QA requirement.
- Post-v2.0 mixed-language speech recognition with optional candidate source languages and per-segment detection is documented as a deferred proposal in [MULTILINGUAL_PROPOSAL.md](MULTILINGUAL_PROPOSAL.md).

See [ARCHITECTURE.md](ARCHITECTURE.md) for data flow, capabilities and permission boundaries, and [RELEASE.md](RELEASE.md) for automated checks and final RC verification.
