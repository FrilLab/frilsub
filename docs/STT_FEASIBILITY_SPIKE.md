# Local Batch Audio Transcription Feasibility Spike (#70)

> Historical evidence only. Standalone test entrypoints and special build commands below were retired for implementation-first development. To reproduce the archived harness, check out commit `10c6203ad5745772c7bd3e0b368d2f070fad8792` in a separate worktree. Use ordinary production feature UI in newer builds. Final manual verification belongs to #75; actual local STT engine decision belongs to #91.

This document records the non-shipping proof of concept, real-Chrome verification evidence, offline audio decode/segmentation benchmarks, manual test instructions, and the formal **GO / NO-GO** decision gate for [Issue #70](https://github.com/FrilLab/frilsub/issues/70).

---

## Executive Decision: **NO-GO** (Block Production `#71`–`#74` on Current Browser-Native AI APIs)

Based on real-Chrome verification in Google Chrome Stable `159.0.8154.60` (macOS `27.2.1`, Apple M2, 8 GB RAM, clean temporary profile), **FrilSub cannot currently ship viable local-only, non-real-time batch subtitle transcription with reliable timestamps using Chrome's built-in browser-native AI APIs alone.**

Per [ROADMAP.md](ROADMAP.md) and [RELEASE.md](RELEASE.md):
- Production `#71`–`#74` recorded-media subtitle generation **must remain blocked** pending a maintainer decision.
- Independent earlier milestones (`#54`–`#69`: foundation, local translation, overlay/editor) are **not blocked** and may proceed normally.
- No cloud fallback, API keys, live tab audio capture, microphone input, or heavy model dependencies were added. Production manifest (`version: "1.0.2"`, `minimum_chrome_version: "102"`) and packaged runtime files remain unchanged.

### Blocking Evidence Summary

1. **Chrome Prompt API (`LanguageModel`) audio input is `"unavailable"` in real Chrome Stable — even with experimental flags enabled:**
   - Default Chrome Stable `159.0.8154.60` returned `"unavailable"` for every audio input probe (`audio_unspecified`, `audio_en`, `audio_ko`, `audio_ja`), while `text` (`en`, `ja`) and `image` returned `"downloadable"`.
   - Calling `LanguageModel.create({ expectedInputs: [{ type: "text", languages: ["en"] }, { type: "audio" }], expectedOutputs: [{ type: "text", languages: ["en"] }] })` with a real user gesture rejected with `NotSupportedError: Model capability is not available.`
   - Inspecting `chrome://on-device-internals` (`ManifestBrokerState`, manifest `1.20261214.2`) revealed the exact root cause: on this Apple M2 device (`Performance Class: Medium`, `Device Capable: true`, `Enough VRAM: true (5461 MiB actual, 3000 MiB required)`), Chrome's on-device model manifest only declares **`Possible Capabilities: Image`** — **not `Audio`** — across both `nano_v3_gpu_low_tier_model` and `gemma4_gpu_low_tier_model`.
   - Even after enabling `#prompt-api` (`Enabled Multilingual`), `#prompt-api-multimodal-input` (`Enabled`), `#gemma4-for-built-in-ai` (`Enabled`), and `--enable-features=OptimizationGuideOnDeviceModel:BypassPerfRequirement/true`, `text_ko` flipped to `"downloadable"` while **all audio probes remained `"unavailable"`**.
2. **Default Prompt API output languages exclude Korean (`ko`):**
   - Default Chrome Stable emitted a warning listing supported Prompt API output languages as `[de, en, es, fr, ja]` and returned `"unavailable"` for `ko` text without experimental flags, failing FrilSub's core EN/KO/JA requirement.
3. **No native exact timestamps in Prompt API:**
   - Even if a future Chrome release or higher-tier hardware enables `LanguageModel` audio input, `LanguageModel.prompt()` returns free-form `Promise<string>` text without acoustic segment/word timestamp metadata. Any timestamps derived from chunk windows are `approximate-chunk-interval`, and any `[MM:SS]` markers requested via prompting are `unverified-model-estimate` (prone to hallucination) rather than `exact-engine` timestamps.
4. **High local storage installation barrier (`20 GiB` free space gate):**
   - `chrome://on-device-internals` reported `Enough disk space to install: false (11740 MiB available, 20480 MiB required)` and `Enough disk space to retain: true (5120 MiB required)`, meaning Chrome refuses to install built-in LLM components unless >= 20 GiB is free on the user's system volume.
5. **Web Speech API (`SpeechRecognition` with `processLocally: true`) is stream-only / real-time and fails the `#70` batch gate:**
   - While Chrome `159.0.8154.60` exposed `SpeechRecognition.available({ langs, processLocally: true })` returning `"downloadable"` for `en-US`, `ko-KR`, and `ja-JP`, `OfflineAudioContext.prototype.createMediaStreamDestination` is `false` and `SpeechRecognition.start()` only consumes live real-time `MediaStreamTrack` / microphone audio at `1.0x` playback speed without exact media-time alignment. Per `#70`, a stream-only real-time API is not viable batch transcription.

### What *Did* Pass Locally (Non-AI Audio Pipeline)

- Offline, non-real-time decoding of authorized WAV and MP3 fixtures via `OfflineAudioContext.decodeAudioData()`, mono 16 kHz resampling, and deterministic energy-based silence/chunk segmentation succeeded locally in real Chrome with **zero audio playback**, **zero microphone/capture permissions**, and **zero outbound network requests** while offline (`navigator.onLine === false`):
  - Real-time factor for decode + resample + VAD chunking: **`0.00020x` – `0.00172x`** (a 180-second MP3 decoded and segmented in `52.1 ms`).
  - WebCodecs `AudioDecoder` reported `supported: true` for `mp3`, `mp4a.40.2` (AAC), `opus`, and `pcm-s16`.
  - WebGPU reported an active `apple / metal-3` adapter (`maxBufferSize: 4,294,967,292 B`).

---

## Scope and Architecture of the Non-Shipping PoC

All `#70` artifacts are strictly non-shipping and excluded from production builds (`pnpm build`) and release ZIPs (`pnpm zip`):

- `lib/stt-poc/types.ts` — Capability states, Prompt API audio interfaces, explicit `TimestampPrecision` taxonomy (`exact-engine` | `approximate-chunk-interval` | `unverified-model-estimate`), chunk metadata, and benchmark report types.
- `lib/stt-poc/audio.ts` — Pure PCM16 WAV encoder/parser, RMS silence detection, deterministic silence-aware chunk splitter (with overlap on forced mid-speech splits and bounded `50 MiB` / `30 min` guardrails), and `OfflineAudioContext`-based offline batch decoder/resampler.
- `lib/stt-poc/probe.ts` — Passive, read-only runtime probe (`LanguageModel.availability()`, WebGPU, WebCodecs `AudioDecoder`, `OfflineAudioContext`, and Web Speech API batch-ineligibility check). Never starts downloads or throws on Chrome 102 where built-in AI globals are absent.
- `lib/stt-poc/transcriber.ts` — Explicit user-gesture `preparePromptAudioSession()` (with progress normalization, `AbortSignal` cleanup, and safe disposal), chunked batch `transcribeAudioChunks()` (silence skipping, partial-failure isolation, cancellation, explicit timestamp precision tagging), WER/CER + timestamp-error evaluator, and WebVTT formatter with explicit precision `NOTE` header.
- `entrypoints/stt-poc/` — Minimal development-only extension page (`chrome-extension://<id>/stt-poc.html`), gated in `wxt.config.ts` (`wxt.config.command === "serve" || process.env.FRILSUB_STT_POC === "1"`) via `pnpm dev`, `pnpm build:test`, or `pnpm build:stt-poc`.
- `scripts/generate-stt-fixtures.mjs` & `tests/fixtures/stt/` — Reproducible generator and compact authorized synthetic WAV/MP3 fixtures (`en-short.wav`, `en-short.mp3`, `ko-short.mp3`, `ja-short.mp3`, `en-edge-cases.mp3`, `silence-only.wav`, and ground-truth `manifest.json` with exact segment intervals).
- `scripts/run-stt-poc-chrome.mjs` — Zero-dependency Node CDP harness that launches real Chrome in a clean temp profile, verifies popup isolation, runs capability probes, benchmarks short/edge-case/60s/180s WAV/MP3 decoding, tests Prompt API audio setup, and verifies offline zero-network behavior.
- `tests/stt-poc-audio.test.ts` & `tests/stt-poc-transcriber.test.ts` — Unit and regression tests covering Chrome 102 absent APIs, passive no-download probes, WAV round-trips, silence classification, chunk-boundary overlap, partial-failure recovery, repeated-speech retention, and timestamp precision labeling.

---

## Real-Chrome Verification Evidence

### Test Environment

- **Base commit:** `4fcc0a7` (`main`, containing `#53`, `#54`, and `#55`) on independent worktree branch `spike/70-local-batch-stt`
- **Browser:** Google Chrome Stable `159.0.8154.60` (`arm64`)
- **OS / Hardware:** macOS `27.2.1` (Build `26B131`), MacBook Air (`Mac14,15`), Apple M2 (8 cores: 4P + 4E), `8 GB` unified RAM, `11,740 MiB` free disk space on `/System/Volumes/Data`
- **WebGPU:** `apple / metal-3` (`maxBufferSize: 4,294,967,292 B`)
- **WebCodecs `AudioDecoder`:** `mp3: true`, `mp4a.40.2 (AAC): true`, `opus: true`, `pcm-s16: true`
- **Profile:** Clean temporary `--user-data-dir` per run; unpacked extension built with `pnpm build:stt-poc`
- **Popup isolation check:** `popup.html` opened with `0` console errors, detection switch `OFF` (`aria-checked="false"`), manual editor textarea present, and zero AI model downloads on startup.

### 1. Prompt API (`LanguageModel`) Real-Chrome Availability Matrix

| Probe Case | Default Chrome Stable `159.0.8154.60` | With Experimental Flags* | Notes |
| --- | --- | --- | --- |
| `text (en) → text (en)` | `downloadable` | `downloadable` | Baseline works (subject to 20 GiB free disk to install) |
| `text (ko) → text (ko)` | `unavailable` | `downloadable` | Default Chrome warns supported output languages are `[de, en, es, fr, ja]` |
| `text (ja) → text (ja)` | `downloadable` | `downloadable` | Baseline works |
| `image → text (en)` | `downloadable` | `downloadable` | `Possible Capabilities: Image` in `on-device-internals` |
| `audio (unspecified) → text` | `unavailable` | `unavailable` | **Blocked** — `Audio` absent from manifest capabilities |
| `text+audio → text (en)` | `unavailable` | `unavailable` | `create()` throws `NotSupportedError: Model capability is not available.` |
| `text+audio → text (ko)` | `unavailable` | `unavailable` | **Blocked** |
| `text+audio → text (ja)` | `unavailable` | `unavailable` | **Blocked** |

*\*Experimental flags tested strictly as diagnostic evidence (not a shippable user requirement): `#prompt-api=Enabled Multilingual`, `#prompt-api-multimodal-input=Enabled`, `#gemma4-for-built-in-ai=Enabled`, and `--enable-features=OptimizationGuideOnDeviceModel:BypassPerfRequirement/true`.*

### 2. Chrome On-Device Model Broker Diagnostics (`chrome://on-device-internals`)

Observed in clean profile on Chrome `159.0.8154.60`:

- `Broker Type`: `ManifestBrokerState`
- `Manifest Path`: `OptimizationGuideModelsManifest/1.20261214.2` (`Manifest Loaded: true`)
- `Performance Class`: `Medium`
- `Possible Capabilities`: **`Image`** *(no `Audio`)*
- `Device Capable`: `true`
- `Enough VRAM`: `true (5461 MiB actual, 3000 MiB required)`
- `Enough disk space to install`: `false (11740 MiB available, 20480 MiB required)`
- `Enough disk space to retain`: `true (11740 MiB available, 5120 MiB required)`
- Listed models: `nano_v3_gpu_low_tier_model` (GPU), `gemma4_gpu_low_tier_model` (GPU), `speech_recognition_small_expert_model` (GPU)

### 3. Real-Chrome Offline Batch Decode & Segmentation Benchmarks

Measured via `node scripts/run-stt-poc-chrome.mjs --include-long` using `OfflineAudioContext.decodeAudioData()` -> 16 kHz mono -> energy-based chunk segmentation (target chunk `15,000 ms`, `minSilenceMs: 400 ms`, `silenceThresholdRms: 0.008`), **with zero real-time playback**:

| Fixture | Format | Input Size | Audio Duration | Decode (ms) | Resample (ms) | Chunk (ms) | Total (ms) | Decode RTF (`elapsed/dur`) | Chunks (spoken / silence) | Silence Ratio | JS Heap Delta |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: | ---: | ---: |
| `silence-only` | WAV | 125.0 KiB | 4,000 ms | 1.1 | 0.0 | 0.3 | 1.4 | `0.00035x` | 1 (0 / 1) | 100.0% | 0.00 MiB |
| `en-short` | WAV | 248.4 KiB | 7,946 ms | 10.0 | 0.1 | 3.6 | 13.7 | `0.00172x` | 5 (2 / 3) | 28.3% | 0.00 MiB |
| `en-short` | MP3 | 31.5 KiB | 7,946 ms | 4.7 | 0.0 | 0.3 | 5.0 | `0.00063x` | 5 (2 / 3) | 28.3% | 0.00 MiB |
| `ko-short` | MP3 | 35.1 KiB | 8,854 ms | 2.1 | 0.1 | 0.4 | 2.6 | `0.00029x` | 5 (2 / 3) | 27.5% | 0.00 MiB |
| `ja-short` | MP3 | 43.2 KiB | 10,918 ms | 2.5 | 0.1 | 0.4 | 3.0 | `0.00027x` | 5 (2 / 3) | 37.0% | 0.00 MiB |
| `en-edge-cases` | MP3 | 96.2 KiB | 24,511 ms | 8.0 | 0.2 | 1.3 | 9.5 | `0.00039x` | 7 (3 / 4) | 39.7% | 0.00 MiB |
| `en-long-60s` | WAV | 1.83 MiB | 60,000 ms | 11.2 | 1.2 | 4.0 | 16.4 | `0.00027x` | 19 (10 / 9) | 18.8% | 0.00 MiB |
| `en-long-60s` | MP3 | 234.9 KiB | 60,000 ms | 24.3 | 0.7 | 3.6 | 28.6 | `0.00048x` | 19 (10 / 9) | 18.8% | 0.00 MiB |
| `en-long-180s` | WAV | 5.49 MiB | 180,000 ms | 23.2 | 2.9 | 9.9 | 36.0 | `0.00020x` | 57 (29 / 28) | 19.5% | 0.00 MiB |
| `en-long-180s` | MP3 | 703.6 KiB | 180,000 ms | 43.2 | 1.8 | 7.1 | 52.1 | `0.00029x` | 57 (29 / 28) | 19.6% | +33.22 MiB |

- **Offline decode check (`Network.emulateNetworkConditions({ offline: true })`):** `navigator.onLine === false`, `externalNetworkRequests: 0`, `en-edge-cases.mp3` (24,511 ms) decoded and segmented into 7 chunks in `12.4 ms`.
- **Memory note:** `performance.memory.usedJSHeapSize` updates coarsely in Chrome V8; `en-long-180s.mp3` triggered a `+33.22 MiB` heap increase for a 3-minute decoded float32 PCM + chunk slice set (~11 MiB PCM x copies), reinforcing the need for bounded chunk streaming/buffer release if batch STT is ever approved.

### 4. What Could *Not* Be Measured in Real Chrome (and Why)

Because Chrome `159.0.8154.60` returned `"unavailable"` for `LanguageModel` audio input across all EN/KO/JA configurations on this device:
- **End-to-end real-Chrome Prompt API transcription WER/CER, model inference RTF, model-side repeated-speech accuracy, and post-download offline Prompt API audio inference** could **not** be executed in real Chrome on this machine.
- Unit tests (`tests/stt-poc-transcriber.test.ts`) verify the harness logic (silence skipping, partial-failure isolation, cancellation, repeated-speech counting, WER/CER, and `approximate-chunk-interval` vs `unverified-model-estimate` timestamp labeling) using injected mocks only. **Mocks do not prove real-Chrome STT quality or availability.**

---

## Reproducible Manual and Automated Test Instructions

### Prerequisites

```bash
pnpm install --frozen-lockfile
```

*(Synthetic fixtures are already checked in under `tests/fixtures/stt/`. To regenerate them on macOS with `say` + `ffmpeg`, run `node scripts/generate-stt-fixtures.mjs`.)*

### Option 1: Run Automated Real-Chrome Benchmark Script

```bash
pnpm build:stt-poc
node scripts/run-stt-poc-chrome.mjs --include-long --with-experimental-flags
```

**Expected results on Chrome Stable `159.0.8154.60` (macOS Apple M2, 8 GB RAM):**
- `popupIsolation`: `switchChecked: "false"`, `hasTextarea: true`, `consoleErrors: []`.
- `probe.promptApiMatrix`: `text_en`, `text_ja`, `image_en` = `"downloadable"`; `text_ko` and all `audio_*` = `"unavailable"`.
- `rawCreateAudioError`: `"NotSupportedError: Model capability is not available."`
- All 10 synthetic WAV/MP3 decode benchmarks succeed locally with RTF `< 0.005x` and `silence-only.wav` yields `0` spoken chunks.
- `offlineDecodeVerification`: `navigatorOnLine: false`, `externalNetworkRequests: 0`.

*(If you run this on a machine with `>= 16 GB` RAM / discrete `>= 4 GB` VRAM / `>= 22 GB` free disk or a newer Chrome version where `audio_en` reports `"downloadable"` or `"available"`, proceed to Option 2 to measure actual end-to-end transcription quality, RTF, and offline inference!)*

### Option 2: Manual Real-Chrome Interactive Test

1. Build the non-shipping PoC unpacked extension:
   ```bash
   pnpm build:test
   ```
   Use `pnpm build:stt-poc` instead to include only the STT test.
   Verify `.output/chrome-mv3/manifest.json` still has `"version": "1.0.2"`, `"minimum_chrome_version": "102"`, and unchanged permissions, and `.output/chrome-mv3/stt-poc.html` exists.
2. Open Chrome Stable -> `chrome://extensions` -> enable **Developer mode** -> **Load unpacked** -> select `.output/chrome-mv3` (or click **Reload** if the unpacked extension is already loaded from that path).
3. Open the FrilSub popup and click **Audio / STT test** under **Development tests** (available even with detection off). The test opens in a new tab; the manual URL `chrome-extension://<EXTENSION_ID>/stt-poc.html` also works.
   - Use the bundled **English speech (WAV)**, **English speech (MP3)**, **Korean speech (MP3)** or **Japanese speech (MP3)** button. These are actual synthetic spoken sentences, unlike the tone fixtures which only exercise energy-based segmentation.
   - The audio status progresses through read → decode → resample → segment → ready. On failure, record the failed stage from the sanitized report; the old audio/chunks/transcript must be cleared. Reload a file using a different silence threshold if speech is too quiet.
   - Play the decoded mono WAV using the local audio controls or click **Download decoded WAV** to check that the audio is audible and the duration is unchanged. No playback is required for decoding.
   - Capability availability and prepared-session state are distinct. If the selected audio model is unavailable/unsupported, transcription is blocked even when decode works; this does not mean extraction failed. Changing the language destroys the prior session. Inspect per-chunk statuses (including empty responses and errors); download experimental VTT only when there are nonempty text cues and note the approximate timing.
   - This UI is local-file/synthetic-fixture testing, not web-video extraction (#71), and does not change the NO-GO decision.

   - **Expected:** Zero network activity or model downloads on page load.
4. Click **Run capability probe** (Section 1).
   - **Expected:** Displays real Chrome `LanguageModel` text/image/audio EN/KO/JA availability, WebGPU adapter, `OfflineAudioContext`, WebCodecs `AudioDecoder`, and Web Speech API batch-ineligibility note.
5. In Section 2, load `tests/fixtures/stt/en-short.wav`, `en-short.mp3`, `ko-short.mp3`, `ja-short.mp3`, `en-edge-cases.mp3`, and `silence-only.wav` one by one (or click the built-in synthetic WAV buttons).
   - **Expected:** Each file decodes offline without playing sound; `silence-only.wav` classifies as 100% silence (`0` active chunks); `en-short` detects 2 active speech intervals matching `tests/fixtures/stt/manifest.json`; `en-edge-cases.mp3` isolates leading/mid/trailing silence and spoken intervals.
6. In Section 3, select `en`, `ko`, and `ja` and click **Prepare Prompt API Audio Session**.
   - **Expected on unsupported/unavailable builds:** Reports `unavailable` (`audio_modality_unavailable`) cleanly with no crash.
   - **Expected on a future audio-capable build:** Starts explicit user-initiated download with progress -> `ready`; clicking **Transcribe decoded chunks** produces WebVTT explicitly tagged `NOTE ... timestampPrecision: approximate-chunk-interval` (or `unverified-model-estimate` if checkbox enabled); setting `Fault-inject chunk #: 1` isolates chunk failure without losing remaining chunks; disconnecting Wi-Fi/Ethernet verifies offline inference with zero network requests.
7. Verify production packaging excludes the PoC completely:
   ```bash
   pnpm build && pnpm zip
   ```
   Confirm `.output/chrome-mv3/stt-poc.html` is **absent** and the ZIP contains only the 15 production runtime files with `manifest.json` at the archive root.

---

## Maintainer Decision Options & Next Steps

Because `#70` returns **NO-GO** for Chrome's built-in Prompt API audio input today, production `#71`–`#74` remain blocked until a maintainer chooses one of the following paths:

1. **Option A — Hold `#71`–`#74` on browser-native APIs only:**
   - Continue shipping/advancing independent v1.1–v1.3 milestones (`#54`–`#69`).
   - Re-run `node scripts/run-stt-poc-chrome.mjs` on a higher-tier desktop (`>= 16 GB` RAM, discrete GPU `>= 4 GB` VRAM, `>= 22 GB` free disk) and on future Chrome releases to check whether Chrome's manifest adds `Audio` capability, Korean (`ko`) support, and reliable timestamp alignment.
2. **Option B — Approve a separate follow-up spike for a local WebGPU/WASM STT engine (requires explicit maintainer approval before adding any dependency):**
   - Real Chrome verified `OfflineAudioContext` 16 kHz batch decoding (`< 0.002x` RTF) and `WebGPU` (`apple / metal-3`, 4 GiB max buffer) are already available locally and offline.
   - A dedicated local Whisper engine (e.g., ONNX Runtime Web / `whisper.cpp` WASM with an explicitly user-downloaded quantized `tiny`/`base`/`small` multilingual model) could provide true offline batch decoding, EN/KO/JA support, and native segment/word timestamps — at the tradeoff of third-party runtime dependencies, MV3 CSP/WASM packaging review, and a ~40–150 MB user-initiated model download.
   - **Do not add these dependencies or start implementation without separate maintainer approval.**
