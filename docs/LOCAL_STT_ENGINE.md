# Local Batch STT Engine Architecture and Distribution Review (#91)

This document records the exact dependency versions, model artifact pins, SHA-256 digests, licenses, MV3 bundling controls, and model distribution evaluation for FrilSub's local batch Speech-to-Text engine.

## Selected Engine (Approved Option A)

- **Runtime library:** `@huggingface/transformers@4.3.2` (Apache-2.0)
- **Inference backend:** `onnxruntime-web@1.31.0-dev.20260914-8d85527a0` (MIT), locally bundled **WASM SIMD** on up to four processor threads (half the cores). With fewer than three threads (computers with four cores or less, or pages that are not isolated) it tries **WebGPU** first, unless the adapter is only a software one, and then WASM. On an Apple M2 this 8-bit model was no faster on WebGPU than on one thread, and about 2.7 times faster on four.
- **Model:** Multilingual OpenAI Whisper Base quantized to 8-bit (`onnx-community/whisper-base`, pinned commit `27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c`).
- **Model licenses:** OpenAI Whisper Base upstream weights are **MIT**; the Hugging Face `onnx-community/whisper-base` ONNX conversion repository is **Apache-2.0**.
- **Supported languages:** Multilingual Whisper speech recognition (auto acoustic detection with manual override across the Whisper catalog).
- **Timestamp provenance:** Genuine Whisper segment timestamps (`return_timestamps: true`). Segments with complete `[start, end]` timestamps are tagged `accurate`; segments with a missing end timestamp fall back to `approximate`; text without timestamps is tagged `unavailable` and normalized to an untimed track.

## Video-to-Audio Association and Shared Media Capability Layer

- **Shared capability priority (`lib/video/media-capability.ts`):** FrilSub resolves media capabilities platform-agnostically in strict priority order: (1) existing subtitle tracks (`<track>`, native `HTMLVideoElement.textTracks`, VTT/SRT/TTML/JSON3 network captions, or cached generated transcripts) are always preferred to avoid unnecessary STT; (2) direct recorded HTTP/HTTPS progressive audio or muxed video URLs matched strictly by non-reversible exact URL hash (`srcHash`); (3) accessible, unencrypted on-demand HLS (`.m3u8` with `#EXT-X-ENDLIST` and no `#EXT-X-KEY` encryption) and static DASH (`.mpd` without `<ContentProtection` or `type="dynamic"`) manifests decoded one bounded ~25s window at a time (`lib/audio/segmented-vod.ts`); (4) for a recorded player that exposes none of these, an offer to listen to the tab; (5) truthful unsupported reporting for DRM and live streams. Authorized iframe players (`allFrames: true` gated per-frame by `hasHostAccess`) and open Shadow DOM `<video>` elements feed into the same shared timed subtitle model with zero platform-specific STT/translation/overlay forks.
- **Direct recorded media:** `lib/audio/range-reader.ts` reads only the byte ranges needed. It checks `Content-Range`, total size and ETag, omits credentials and referrer, and checks site access again on the final address after a redirect and before every read. `lib/audio/demuxed-source.ts` finds the audio track with the bundled `mediabunny@1.66.8` (MPL-2.0) and decodes one window at a time through WebCodecs. File size is not limited; duration is limited to 2 hours. Servers without range support fall back to a full download, only for small files.
- **Players and containers:** `<video>` and `<audio>` elements, including inside open Shadow DOM. MP4, MOV, WebM, MKV, MP3, AAC, M4A, Ogg, Opus, FLAC and WAV are read; the codec inside must be one Chrome can decode. When a page plays a file without any player element, the user picks the file.
- **Finding the media:** the page's players, Resource Timing (with the reported content type in newer Chrome versions), and network metadata while detection is on. These are hints, recorded with the frame they came from. Nothing is fetched until the user asks for subtitles.
- **`blob:` players:** such an address is either a file the page holds or a stream it feeds piece by piece, and the page alone does not tell which. After the user asks, FrilSub looks once, in this order: the file behind the address, read through the page in parts of up to 4 MiB (`lib/audio/page-blob.ts`); then the streams requested by the player's own frame, of which exactly one must have the player's length. If neither gives one answer, the popup offers the files that may belong to the player, and listening. The media of another player, very short files and series of stream parts are left out of that choice.
- **HLS and DASH:** unencrypted on-demand playlists only. Segments are decoded per window and placed on playlist time. Each segment uses its own initialization header, and missing ones are skipped. DASH tracks may be templates, lists, byte ranges or one file; several periods are refused rather than read in part.
- **Which audio track (`lib/audio/audio-rendition.ts`):** the spoken language the user chose, then the track the player last requested, then the one marked as the default. If several languages remain, FrilSub asks for the language instead of guessing. Audio-only tracks are preferred over video, audio description and commentary are used only when there is nothing else, and tracks with codecs Chrome lacks, such as Dolby Digital Plus, are skipped.
- **Checking what arrived (`lib/audio/media-payload.ts`):** web pages, JSON and captions sent in place of media, and MP4 files marked as encrypted, are refused before decoding. When the media turns out to be encrypted or live, listening is not offered either.
- **Cue start (`lib/stt/cue-start.ts`):** Whisper often dates a sentence from the start of the silence before it. If more than a second of a cue's own time passes before anything can be heard, the cue starts just before that sound. It never starts after a sound, because that may be the first word.
- **What is recognized next (`lib/stt/playback-schedule.ts`, `lib/stt/window-feed.ts`):** the sound at the playhead, then what follows, then what was left out before. The page reports the player's position for every job, with or without the panel. Each report names its job and player and counts the viewer's jumps. Late reports and adverts of another length are ignored. One window is read ahead while the current one is recognized.
- **Window length:** 6 seconds where the viewer has no subtitles yet, then 12, then 25 once 10 seconds are ready. Recognizing a window costs about a second plus about 0.08 seconds per second of speech (Apple M2, four threads), so short windows are only used when someone waits. Windows end in the quietest 200 ms near their end, so they need no overlap, and at most 3 seconds that would be left over are added to the window before.
- **After a jump:** a read that no longer helps is cancelled. A window being recognized is given up only if the viewer would have to wait for it. The worker reads a shared flag between two words, and the model stays loaded. Its time is recognized later. On a GPU, or without cross-origin isolation, that window is finished instead. Jumps in quick succession lead to one read, at the last position.
- **Model start:** the model loads while the media opens. The language is judged from 10 seconds of sound, and from 30 if that is uncertain.
- **Translation:** runs next to recognition and never holds it up. It prepares once the language is known, then takes the cues nearest the playhead first. Changing the target language does not repeat recognition, and changing back does not repeat translation.
- **Finished parts (`lib/stt/history.ts`):** finished work is kept as media time spans, so nothing is recognized twice, even when another rendition of the same media is read. Where a span is:

  | State of a part | Where it is known |
  | --- | --- |
  | Not processed | In no span |
  | Read, decoded, being recognized, failed | Only in the running job: `playback-schedule.ts`, `window-feed.ts`. Failed parts are tried again by Resume |
  | Recognized, or silent | `completedRanges` of the job and of the stored record |
  | Being translated, translated, failed | By cue ID, next to the record |

- **Checkpoints:** about every 10 seconds, and when a job ends, one write stores the cues, their spans and the translation that fits them. If the engine is lost, at most that much work is repeated. Raw audio, addresses and credentials are never stored.
- **Resume:** finished cues stay on screen and only the missing spans are recognized. Edits of single cues are carried over by cue ID, and their new text is translated. An edit of the text as a whole has no times, so its record is kept beside the new one.
- **Room:** records share 4 MB of Chrome's 10 MB for a browser session. The oldest unused ones go first. The ones a tab shows or writes are never dropped. If they do not fit, the popup says that they are not kept.
- **Export:** a file made from unfinished subtitles has `partial` in its name and holds only finished parts. For directly read media the missing parts can be finished first. What a tab has not played is never promised.
- **Session reuse:** a transcript is reused only for the same media content. Direct files and HLS/DASH streams are identified by a digest of small samples across the media, not by URL alone. Sound heard from a tab is identified by its page, player, media address and length.
- **Listening to the tab:** for recorded players that expose no captions, file or supported stream, such as YouTube without captions. It is also offered when reading the media directly has failed. The user starts it with its own button, which requests the optional `tabCapture` permission. `lib/audio/tab-audio.ts` captures that tab, plays the sound back to the user, and `lib/audio/live-window-source.ts` cuts it into pieces at quiet points. A piece ends at a real pause after at least 4 seconds (longer on a slow computer, at most 10), or at the quietest point after 8. What plays now is recognized before sound heard before a seek. At most 15 seconds wait for recognition, or 30 while the language is unknown; beyond that the oldest sound is erased from memory, counts as not recognized, and is heard again on replay. The player's own clock gives each piece its media time, so pauses, seeks and speed changes stay in sync. Another media length means an advert and is skipped. Parts already heard are not recognized twice. Unplayed parts get no subtitles, and a muted player gives none.
- **Finishing:** reading all audio does not finish a job. The last pieces are recognized and translated first, and the progress bar stays below 100% until then. A cue that gets no translation within 10 seconds counts as failed; after two in a row the rest are reported as failed and the result as partial, so a stuck translator cannot keep a job open.
- **Not supported:** DRM, live streams, direct reading of encrypted HLS/DASH, videos over 2 hours, and MPEG-TS files opened directly, which Chrome itself cannot play.
- **Performance controls:** `TranslatorSessionPool` (`lib/ai/session-pool.ts`, max 2 pairs, 120s idle TTL) reuses initialized Chrome Translator sessions across jobs; `translateSubtitleTrack` supports context-aware contiguous cue batching (up to 4 cues with strict 1:1 marker verification and automatic per-cue fallback); `background.ts` deduplicates identical in-flight translation/generation requests across popup, panel, and runner contexts.

## Pinned Model Artifacts & Integrity Digests

Every artifact below is verified for exact byte length and SHA-256 digest via `crypto.subtle.digest("SHA-256", ...)` before caching or loading into ONNX Runtime:

| Artifact Path | Exact Bytes | SHA-256 |
| --- | ---: | --- |
| `config.json` | 2,243 | `f4d0608f7d918166da7edb3e188de5ef1bfe70d9802e785d271fd88111e9cf4b` |
| `generation_config.json` | 3,832 | `61070cf8de25b1e9256e8e102ded49d8d24a8369ed36ef84fdf21549e68125a0` |
| `preprocessor_config.json` | 339 | `a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d` |
| `tokenizer.json` | 2,480,466 | `27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566` |
| `tokenizer_config.json` | 282,682 | `2e036e4dbacfdeb7242c7d4ec4149f4a16e86026048f94d1637e3a8ee9c6a573` |
| `onnx/encoder_model_quantized.onnx` | 23,201,314 | `5862993336bf33acd23736071aae2b32261d3b1b2f37780194460d4ef974dd46` |
| `onnx/decoder_model_merged_quantized.onnx` | 53,693,315 | `fa3ef9902734ce5ae6f9ef2bdb2ba9a6c4b5785b09f4f420ce036573dc9d090b` |
| **Total** | **79,664,191 (~75.97 MiB)** | Verified per artifact before caching |

## MV3 Packaging & Remotely Hosted Code Compliance

1. **Zero remotely hosted executable code:**
   - All JavaScript, Web Worker bundles (`assets/whisper-worker-*.js`), Transformers.js runtime modules, and the ONNX Runtime Web WASM binary (`assets/ort-wasm-simd-threaded.asyncify-*.wasm`, single copy — ~6.9 MiB ZIP total) are bundled locally inside the extension archive.
   - `wxt.config.ts` strips Transformers.js's unused `cdn.jsdelivr.net` default fallback at build time so ONNX Runtime Web exclusively loads the Vite-bundled local WASM asset and zero CDN URLs exist anywhere in the built extension or ZIP.
   - `env.allowRemoteModels = false` is enforced inside the worker so Transformers.js never performs outbound requests during transcription.
2. **Minimal CSP and permissions:**
   - `content_security_policy.extension_pages` is strictly `"script-src 'self' 'wasm-unsafe-eval'; object-src 'self';"` (no `unsafe-eval`, no external script origins).
   - `cross_origin_embedder_policy: require-corp` and `cross_origin_opener_policy: same-origin` isolate the extension's own pages, which Chrome requires for WASM threads. They are not permissions, show no prompt and do not affect websites. If threads fail to start within 10 seconds, recognition starts over without them.
   - Required/optional permissions (`storage`, `activeTab`, optional `webRequest`, optional `scripting`, optional HTTP/HTTPS hosts) and `minimum_chrome_version: "102"` are unchanged. Optional `tabCapture` is added for listening to the tab, and required `offscreen` for running jobs without a tab. No microphone permission is added.
   - Long-running transcription (`generate-and-translate` / `generate-only`) and translation jobs run in an offscreen document coordinated by the service worker, so closing the popup never interrupts a job. Before Chrome 116 they run in a background extension tab (`runner.html`). Chrome gives a hidden tab low CPU priority, which halved transcription speed in testing, so that tab, and only it, holds a silent audio output while a job runs (`lib/stt/background-speed.ts`). Model downloads that need a user gesture are started by a click in the popup, or in the runner tab of older versions.

## Model Distribution Evaluation (Bundled vs. First-Use Verified Download)

1. **Bundled-model evaluation (prioritized per #91):**
   - Adding `79.66 MB` of high-entropy quantized ONNX weights directly into the extension ZIP increases the package from `~7–8 MiB` to `~85–88 MiB`.
   - Every v1.0.2 downloader user — including users who never transcribe audio — would download ~85 MiB on install and on every minor update, which conflicts with FrilSub's explicit user-initiated model download rule in `AGENTS.md` and increases Chrome Web Store upload/update friction.
2. **Distribution strategy (approved by the maintainer on 2026-12-18):**
   - **All executable logic** (JS, workers, ONNX Runtime Web `.mjs` + `.wasm`) is **100% bundled** inside the extension ZIP.
   - **Static, non-executable ONNX model weights + JSON tokenizer configs** (`75.97 MiB`) are downloaded **only on explicit user action** ("Download model (76 MB)") from the fixed pinned Hugging Face commit URL (`27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c`), verified byte-for-byte via SHA-256 before writing to browser Cache API (`frilsub-stt-whisper-base-q8-v1`), and served strictly offline thereafter. Hugging Face may redirect a file to its own CDN (`*.hf.co`); the checksum is verified either way.
   - The download asks first and shows its size and progress. Two files load at a time. A dropped connection is retried up to three times from where it stopped. Cancel keeps what was received, so a later download fetches only the rest. Unfinished files are stored apart from installed ones, are never used for recognition, and must pass the same checksum once complete. When model files are stored, the popup shows their size and a **Delete** button, which removes them all; the next request asks again before downloading. Passive availability checks perform zero network requests.
   - The downloaded files are JSON configuration and ONNX weights only (`tests/whisper-engine.test.ts` checks this). They are data, not code: the worker loads them through `createLocalOnlyModelFetch`, which serves only these pinned files from the cache and bundled runtime files from the extension, and answers anything else with 404.
