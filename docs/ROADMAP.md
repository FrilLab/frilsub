# FrilSub roadmap

This roadmap follows [Epic #52](https://github.com/FrilLab/frilsub/issues/52). The current source/store baseline is v1.0.2. v1.1–v1.3 are internal development checkpoints, not release or store-submission targets. The current target is one user-facing v2.0.0 release after feature completion and the strict integrated QA gate in #75.

## Product direction

Build FrilSub as a local-first subtitle downloader, generator, editor and translator for recorded/on-demand web video, with batch transcription from authorized audio resources. Keep subtitle data and its language content as the single purpose. Do not expand into general image or web-asset discovery; FrilLens owns that area.

Future AI processing must use verified browser-native, on-device APIs. Paid APIs, remote inference or fallbacks, API keys, backends, accounts, analytics, telemetry, and uploading subtitle/audio content are out of scope. Model download and processing require explicit user action. Preserve current detection, preview, editing, copy, text export, original-byte downloads, privacy guarantees and Chrome 102 support when optional APIs are unavailable.

Through v2.0, audio work is authorized resource discovery/extraction and file/buffer-based batch processing for recorded/on-demand media. Live audio capture/recording, microphone input, live broadcast recognition, meeting interpretation and TTS/translated voice are deferred under #78 until after #75 and separate maintainer approval. AI summarization #66 is deferred until after v3.0, demonstrated user demand and explicit approval.

## Development checkpoints

| Checkpoint | Work | Purpose |
| --- | --- | --- |
| v1.1 Foundation (P0) | #53 scope/standards; #54 browser-native capability spike; #55 timed cue core; #56 foundation smoke. | Establish policies and core evidence. After #53 merges, #54 and #55 proceed independently in separate worktrees; #56 follows both. |
| v1.2 Translation (P0) | #57 language detection; #58 translation engine; #59 UI; #60 export; #61 translation smoke. | Implement local translation while retaining current workflows. |
| v1.3 Overlay/editor hardening (P1) | #62 player discovery; #63 playback synchronization; #64 bilingual overlay; #65 overlay smoke; #67 focused subtitle editing; #69 editing regression smoke. | Complete the core recorded-video subtitle experience. There is no separate v1.4 content-tools release. |
| v2.0 Recorded-video generation | #70 batch local STT decision gate; #71 authorized audio-resource discovery/extraction; #72 batch transcript and time-aligned cue engine; #73 generated-track translation/overlay; #74 edit/export; #75 strict integrated RC QA. | Deliver recorded/on-demand subtitle generation only after a viable local batch STT and timing path is proven. Audio retrieval is user initiated; live capture is excluded. |
| v2.0 release preparation | #85 prepares and submits one exact verified RC. | Prepare materials alongside #75; publish only after #75 passes and the maintainer explicitly approves. |

### Execution order

1. Merge #53 after review. Start #54 and #55 independently in separate worktrees, then run #56.
2. Implement #57 → #58 → #59 → #60 → #61. Run actual Chrome smoke when a feature has an end-to-end flow; fix blockers before advancing.
3. After #54 passes, #70 may run as a separate non-shipping feasibility spike during translation work. Begin with synthetic or otherwise authorized files/buffers, not live capture. Measure quality, timestamp error, real-time factor and resource use. If no-go, stop dependent generation work and request a maintainer decision; independent milestones may continue.
4. Implement #62 → #63 → #64 → #65 → #67 → #69. Keep editing scoped to subtitle cues and preserve original data. Do not add general AI chat/content tools or a v1.4 release.
5. After #70 has a reviewed go decision and #69 passes, implement #71 → #72 → #73 → #74. For #71, show authorized audio-resource metadata, let the user select a source, and fetch only after that action; preserve source identity/time offsets and bound extraction. Do not add tab capture, microphone, MediaRecorder or recording. Freeze scope and run strict integrated #75. Prepare #85 in parallel, then submit only the exact passing package after explicit maintainer approval.

Do not tag, publish or submit store materials for v1.1–v1.3 unless a maintainer separately requests an intermediate release. Keep at most two independent implementation worktrees active initially.

## Verification and evidence

- For each PR, run targeted unit/regression tests, lint, typecheck, test and build; run ZIP packaging when relevant. Run CI/security checks as applicable.
- Run real-Chrome feature smoke once an end-to-end flow works. #54 and #70 are early technical decision gates. Mocks or headless tests do not prove browser capability.
- #56, #61, #65 and #69 are lightweight integration smoke checkpoints, not exhaustive release matrices. Record tested commit, browser/OS and results; retain essential privacy, permission, lifecycle and original-file checks whenever affected.
- Verify model downloads begin only after explicit user action; report actual device/language status; test unsupported and failure paths and offline inference after setup. No remote fallback.
- Record evidence without subtitle contents, signed URLs, credentials or secrets. Do not claim unverified site support, accuracy, performance or language availability.
- #75 is the single comprehensive release-candidate gate: integrated feature and regression coverage, compatibility, actual device/API behavior, accuracy/timing/performance, long inputs, privacy/security, permissions, accessibility, recovery, export and package checks. Resolve release blockers and rerun affected cases.
- #85 must package, checksum and submit only the exact verified artifact after explicit maintainer approval. Human review is required before merge and final release.

## Scope boundaries and existing issues

- #2 and #3 are regression/remaining-scope reviews, not duplicate implementation. #55 owns the timed cue core and #56 covers foundation smoke.
- #7 remains independent evidence-led subtitle detection and compatibility work; keep it separate from parsing and AI.
- #4–#6 general asset discovery is outside FrilSub and belongs to FrilLens.
- #67/#69 are focused subtitle cue editing and regression checks; preserve original bytes/timing and do not turn them into a general assistant.
- #78 holds post-v2.0 live audio, microphone, meetings and voice candidates. They cannot block v2.0 and require a separate maintainer decision after #75.
- #66 summarization is not planned before post-v3.0 and is not a v2.0 feature, dependency, model download or QA requirement.

See [ARCHITECTURE.md](ARCHITECTURE.md) for data flow, capabilities and permission boundaries, and [RELEASE.md](RELEASE.md) for per-PR smoke and final RC verification.
