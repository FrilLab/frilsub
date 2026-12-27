# Post-v1.1.0 Proposal: Mixed-Language Speech Recognition and Candidate Source Languages

Status: **Deferred (post-v1.1.0)** — Not implemented in FrilSub v1.1.0.

FrilSub v1.1.0 preserves single source-language selection (`Auto` or one explicit source language) alongside its existing automatic mixed-language handling in `lib/stt/progressive-pipeline.ts`. Multiple source-language selection is intentionally deferred until after the v1.1.0 release and maintainer review.

## Problem statement

Real-world recorded videos frequently contain more than one spoken language inside a single audio stream (for example, bilingual interviews, language-learning videos, technical lectures with code-switching, or international broadcasts). When a viewer knows the two or three languages spoken in a video, fully unconstrained automatic language detection can occasionally misclassify short utterances into acoustically similar languages, while pinning a single source language forces the speech decoder to mis-transcribe the secondary language.

## Proposed post-v1.1.0 capabilities

### 1. Mixed-language speech recognition

- Continue running all recognition locally on-device with no remote inference or paid APIs.
- Keep `Auto` as the default single-click behavior so ordinary single-language and lightly mixed videos require zero configuration.
- Allow Whisper (or a future maintainer-approved local STT engine) to decode each speech segment in its detected language rather than locking the entire video to the first probed window.

### 2. Optional source-language candidate lists

- Expose an optional advanced setting (hidden by default behind Settings or an expandable disclosure, never cluttering the compact `[Source] → [Target]` row) allowing the user to constrain detection to a small candidate set (for example, `["en", "ko"]` or `["en", "ja"]`).
- During acoustic language identification, restrict softmax probability comparison to the user's candidate list instead of the full 99-language vocabulary.
- Fall back gracefully to unconstrained detection only if explicitly reset to `Auto`.
- Include the normalized sorted candidate list in `GeneratedCacheIdentity` so cache entries never collide with single-language or unconstrained runs.

### 3. Per-segment language detection

- Perform lightweight acoustic language scoring per decoded window/segment (reusing the encoder hidden state where the local STT engine supports it so per-segment detection adds minimal latency).
- Record each cue's detected `language` (and optional confidence/uncertainty metadata) directly on `TimedSubtitleCue` rather than assuming one track-wide `outputLanguage`.
- Smooth rapid jitter across consecutive short segments using a bounded hysteresis threshold so transient noise or loanwords do not flip decoder language unnecessarily.

### 4. Translation into one selected target

- Translate every cue from its own detected `cue.language` into the single selected `targetLanguage`, reusing a pooled set of local Chrome Translator sessions keyed by `(cue.language, targetLanguage)`.
- Skip translation (passthrough original cue text) for cues whose detected `cue.language` already matches `targetLanguage` (for example, in an EN+KO interview targeting Korean, translate English cues to Korean and preserve Korean cues verbatim).
- Clearly report when a secondary language in a mixed-language video lacks a local Chrome Translator route or requires explicit user activation for a model download, without blocking translation of cues whose route is ready.

### 5. Distinguishing mixed-language speech from multiple audio tracks

Mixed-language speech within **one** audio track is fundamentally different from containers/manifests exposing **multiple** distinct audio tracks (such as HLS/DASH dub tracks or multi-track MP4/WebM):

| Aspect | Multiple audio tracks (dubs/renditions) | Mixed-language speech (single track) |
| --- | --- | --- |
| Media structure | Separate audio streams in container or manifest (`AUDIO` group / AdaptationSet) | One audio stream containing code-switching or multiple speakers |
| Selection point | Media acquisition / demuxing (choose one track by language tag or observed player rendition) | Speech recognition decoder (per-segment language ID across one decoded PCM stream) |
| Existing v1.1.0 behavior | `loadSegmentedVodWindowedSource` / `openRecordedMediaSource` matches the active rendition or asks the user via `audioTrackChoiceNeeded` when ambiguous | Automatic window-level language tracking in `progressive-pipeline.ts` |
| Proposed post-v1.1.0 handling | Keep track selection strictly at media acquisition; never mix samples from different dub tracks | Apply optional candidate-language constraints only after one audio track is selected |

## Non-goals and guardrails

- Do not add multi-select controls to the v1.1.0 popup toolbar or floating subtitle overlay.
- Do not introduce remote language-ID APIs, extra permissions, or automatic background model downloads.
- Do not change v1.1.0 cache compatibility or break existing automatic mixed-language handling.
