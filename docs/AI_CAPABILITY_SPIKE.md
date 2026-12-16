# Chrome Built-in AI Capability Spike (#54)

> Historical evidence only. Standalone test entrypoints and special build commands below were retired for implementation-first development. To reproduce the archived harness, check out commit `10c6203ad5745772c7bd3e0b368d2f070fad8792` in a separate worktree. Use ordinary production feature UI in newer builds. Final manual verification belongs to #75; actual local STT engine decision belongs to #91.

This document records the technical spike, reusable capability layer, API/context limitations, real-Chrome verification evidence, and reproducible manual test instructions for [Issue #54](https://github.com/FrilLab/frilsub/issues/54).

## Scope and boundaries

- **In scope (#54):**
  - Minimal reusable runtime capability detection and model lifecycle helpers for Chrome's built-in `Translator` and `LanguageDetector` APIs (`lib/ai/types.ts`, `lib/ai/capability.ts`, `lib/ai/lifecycle.ts`).
  - Normalized capability states matching [ARCHITECTURE.md](ARCHITECTURE.md): `unsupported`, `unavailable`, `downloadable`, `downloading`, `ready`, and `failure`.
  - Explicit user-gesture model download, progress monitoring, cancellation (`AbortSignal`), failure classification, retry, and resource disposal (`destroy()`).
  - Read-only `LanguageModel.availability()` check for audio input as an exploratory capability note for `#70`.
  - Minimal development-only extension document test harness (`entrypoints/ai-poc/`) excluded from standard production builds (`pnpm build`) and release archives (`pnpm zip`).
- **Out of scope:**
  - Production translation UI (`#59`), language-detection integration (`#57`), track translation engine (`#58`), and export (`#60`).
  - Batch local STT feasibility/implementation (`#70`–`#74`).
  - Live audio capture, microphone input, TTS, or voice features (deferred to `#78`).
  - AI subtitle summarization (deferred to `#66`, post-v3.0).
  - Manifest changes, new permissions, Chrome minimum version changes (kept at `102`), or public version bumps (kept at `1.0.2`).

## Architecture summary

- `lib/ai/types.ts` — Narrow TypeScript interfaces for Chrome's `Translator`, `LanguageDetector`, and read-only `LanguageModel.availability()` APIs, plus injectable `ChromeAIGlobalScope`, normalized `CapabilityState`, `CapabilityErrorCode`, `CapabilityStatus`, and `CORE_TRANSLATION_PAIRS` (all 6 directional EN/KO/JA pairs).
- `lib/ai/capability.ts` — Pure, non-downloading runtime feature detection (`inspectAIEnvironment`, `detectRuntimeContext`, `checkLanguageDetectorCapability`, `checkTranslatorCapability`, `checkLanguagePairsCapability`, `checkPromptAudioCapabilityNote`) plus BCP 47 tag validation and download progress normalization (`normalizeDownloadProgress`). None of these functions invoke `.create()` or start model downloads.
- `lib/ai/lifecycle.ts` — Explicit user-initiated preparation (`prepareLanguageDetector`, `prepareTranslator`) with `AbortSignal` cancellation, `downloadprogress` callbacks, post-cancel availability refresh, race-safe instance disposal (`safeDestroy`), and thin execution helpers (`detectTextLanguage`, `translateText`).
- `entrypoints/ai-poc/` — Development-only extension document (`chrome-extension://<id>/ai-poc.html`). Gated in `wxt.config.ts` via the `entrypoints:resolved` hook so it is built only during `pnpm dev`, `pnpm build:test` or `pnpm build:ai-poc` (`FRILSUB_AI_POC=1 wxt build`), keeping `pnpm build` and `pnpm zip` identical in manifest and runtime file surface to v1.0.2.

## API and document-context limitations

1. **User activation is strictly required per download attempt in document contexts:**
   - In real Chrome Stable (`159.0.8154.60`), calling `Translator.create()` when availability is `"downloadable"` or `"downloading"` without an active transient user gesture rejects with `NotAllowedError: Requires a user gesture when availability is "downloading" or "downloadable".`
   - After an aborted or failed download attempt, retrying **must** originate from a new explicit user click/gesture; automatic silent retries in the same task fail with `NotAllowedError`.
   - Once a model reaches `"available"`, `create()` succeeds without a new user gesture and works offline.
2. **Directional language pairs are tracked independently:**
   - Probing and downloading `en → ko` transitions `en → ko` to `"available"` while `ko → en` remains `"downloadable"` until explicitly initialized (and likewise `en → ja` vs `ja → en`).
   - Do not infer reverse-direction or cross-pair readiness from a single probe. Always call `Translator.availability({ sourceLanguage, targetLanguage })` per requested pair.
3. **Download progress granularity is coarse / privacy-normalized:**
   - Real Chrome emitted `{ loaded: 0, total: 1 }` and `{ loaded: 1, total: 1 }` (normalized `[0, 1]` ratios rather than raw byte counts). `normalizeDownloadProgress()` handles both `[0, 1]` ratios and byte-based `loaded / total` events safely.
4. **Do not assume service worker support across Chrome versions:**
   - Although Chrome `159.0.8154.60` exposed `Translator`, `LanguageDetector`, and `LanguageModel` on `ServiceWorkerGlobalScope`, older Chrome versions and built-in AI specifications target Window contexts with user activation. Production `#57`/`#58` work should continue running capability probes and user-initiated model setup in extension-owned documents (popup or dedicated extension page), not assume worker availability.
5. **Chrome 102 compatibility:**
   - `manifest.json` keeps `minimum_chrome_version: "102"` and zero new permissions. When `Translator` / `LanguageDetector` globals are absent, all capability checks return `state: "unsupported"` (`errorCode: "api_unsupported"`) without throwing, and existing subtitle detection/preview/download code does not import or invoke AI APIs.
6. **Optional `#70` Prompt API (`LanguageModel`) audio input note:**
   - In real Chrome Stable `159.0.8154.60` on macOS 27.2.1 (Apple M2, default profile without flags), `LanguageModel` was exposed on `self`; `LanguageModel.availability({ expectedInputs: [{ type: "text" }], expectedOutputs: [{ type: "text" }] })` returned `"downloadable"`, while `LanguageModel.availability({ expectedInputs: [{ type: "audio" }], expectedOutputs: [{ type: "text" }] })` returned `"unavailable"`.
   - This is an observational note only. Batch local STT feasibility, audio formats, timestamp accuracy, and go/no-go remain gated by `#70`.

## Real-Chrome verification evidence

Recorded on branch `feat/54-builtin-ai-capability` (based on `main` commit `0002a59`) using an unpacked build from `pnpm build:ai-poc` loaded into a clean temporary Google Chrome profile. No private subtitle contents, signed URLs, credentials, or secrets were used; only synthetic EN/KO/JA test sentences were processed.

- **Environment:** Google Chrome `159.0.8154.60` (Stable), macOS `27.2.1` (`arm64`, Apple M2), UI locale `en-US`, clean temporary profile.
- **Startup & popup isolation:**
  - Extension loaded with unchanged manifest (`version: "1.0.2"`, `minimum_chrome_version: "102"`, `permissions: ["storage", "activeTab"]`, `optional_permissions: ["webRequest"]`, `optional_host_permissions: ["http://*/*", "https://*/*"]`).
  - `popup.html` rendered with `0` console errors, detection switch `OFF` (`aria-checked="false"`), editor textarea active, and zero model downloads on install/startup/popup open.
- **Runtime API exposure:**
  - Extension document (`popup.html`, `ai-poc.html`): `isSecureContext: true`, `Translator: true`, `LanguageDetector: true`, `LanguageModel: true`.
  - MV3 service worker (`background.js`): `ServiceWorkerGlobalScope`, `isSecureContext: true`, `Translator: true`, `LanguageDetector: true`, `LanguageModel: true`.
- **Initial availability matrix (fresh profile, before any user download):**

| Capability / Pair | Initial Chrome `availability()` | Normalized state | Explicit download & local test |
| --- | --- | --- | --- |
| `LanguageDetector` | `downloadable` | `downloadable` | PASS — downloaded in ~3.1 s (`0 -> 1` progress), detected EN (`1.000`), KO (`1.000`), JA (`0.998`) |
| `Translator` `en → ko` | `downloadable` | `downloadable` | PASS — cancel (`AbortError`) -> fresh-gesture retry -> `available`, translated online (61 ms) & offline (38 ms) |
| `Translator` `ko → en` | `downloadable` | `downloadable` | PASS — prepared in 70 ms -> `available`, translated in 62 ms |
| `Translator` `en → ja` | `downloadable` | `downloadable` | PASS — prepared -> `available`, translated in 33 ms |
| `Translator` `ja → en` | `downloadable` | `downloadable` | PASS — prepared in 2216 ms -> `available`, translated in 24 ms |
| `Translator` `ko → ja` | `downloadable` | `downloadable` | PASS — prepared in 1375 ms -> `available`, translated in 50 ms |
| `Translator` `ja → ko` | `downloadable` | `downloadable` | PASS — prepared in 113 ms -> `available`, translated in 43 ms |
| `Translator` `zz → ko` / `en → zz` | `unavailable` | `unavailable` | PASS — unsupported language reported honestly |
| `Translator` `en → en` | `unavailable` | `unavailable` | PASS — same-language guarded cleanly |
| `LanguageModel` (audio -> text note for `#70`) | `unavailable` | `unavailable` | Read-only check only; no download attempted |

- **Lifecycle & offline verification:**
  - **Cancel & retry:** Aborting `Translator.create()` via `AbortController` threw `AbortError` and restored `"downloadable"`. Retrying without a fresh user gesture threw `NotAllowedError`; retrying from a new explicit click in `ai-poc.html` succeeded (`ready`).
  - **Offline inference (CDP network offline emulation):** With `Network.emulateNetworkConditions({ offline: true })` (`navigator.onLine === false`) and CDP network logging enabled:
    - `LanguageDetector`: remained `"available"`, created and detected KO sample in `0 ms` with `0` outbound network requests.
    - `Translator` (`en → ko`): Destroyed instance, re-created already-available model while offline, and translated synthetic EN sample to Hangul in `38 ms` with `0` outbound network requests.
- **Not tested in automated real-Chrome run (requires manual human run below):**
  - OS-level full network disconnect (Wi-Fi/Ethernet off) to confirm Chrome's browser-process component updater cannot perform background downloads while offline.
  - Physical Chrome 102 binary or Chrome with built-in AI flags disabled (covered by unit tests with absent APIs; manual verification steps provided below).
  - Native optional-permission prompt grant/deny/revoke + live subtitle detection/download on `tests/fixtures/demo.html` (Chrome's native permission dialog requires human interaction; see [RELEASE.md](RELEASE.md)).

## Reproducible real-Chrome manual testing instructions

### 1. Build the development-only PoC unpacked extension

```bash
pnpm install --frozen-lockfile
pnpm build:test
```

Use `pnpm build:ai-poc` instead to include only the AI test. Both test builds expose the corresponding test link in the popup, even when subtitle detection is off.

Verify `.output/chrome-mv3/manifest.json` still has `"version": "1.0.2"`, `"minimum_chrome_version": "102"`, and no new permissions, and that `.output/chrome-mv3/ai-poc.html` is present.

*(To verify production packaging excludes `ai-poc.html`, run `pnpm build && pnpm zip` afterward and confirm `.output/chrome-mv3/ai-poc.html` is absent.)*

### 2. Load unpacked in a clean Chrome Stable profile

1. Open Chrome Stable (ideally a fresh profile) and navigate to `chrome://extensions`.
2. Enable **Developer mode**, click **Load unpacked**, and select `.output/chrome-mv3`.
3. If the extension is already loaded from this path, click **Reload** instead.
4. Open DevTools on the extension service worker and confirm zero errors and no AI model initialization on startup.

### 3. Verify capability detection and no-prefetch behavior

1. Open the FrilSub popup and click **AI / Translation test** under **Development tests**. The extension-owned PoC opens in a new tab (the manual URL `chrome-extension://<EXTENSION_ID>/ai-poc.html` still works).
2. **Expected:** Page loads showing passive environment badges (`context: document`, `secure: true`, `online: true`, and global presence of `Translator`, `LanguageDetector`, `LanguageModel`). No model downloads start automatically.
3. Click **Check all capabilities**.
4. **Expected:**
   - All 6 EN/KO/JA pairs are probed individually and shown with their real Chrome state (`downloadable`, `ready`, `unavailable`, or `unsupported`).
   - `LanguageDetector` state and the read-only `#70` Prompt API audio note update without triggering any downloads.

### 4. Verify unsupported and same-language handling

1. In section 3 (**Translator**), select Source `zz (Unsupported test tag)` and Target `ko (Korean)`, then click **Check pair**.
   - **Expected:** State shows `unavailable` (`model_unavailable`); clicking **Prepare / Download** does not crash or start a download.
2. Select Source `en` and Target `en`, then click **Check pair**.
   - **Expected:** State shows `unavailable` (`same_language`).

### 5. Verify explicit download, progress, cancel, failure, and retry

1. Select a `downloadable` pair (for example, `en → ko`).
2. Click **Prepare / Download**, then click **Cancel** while downloading (if the download finishes too quickly on a fast connection, test cancellation on another uncached pair such as `en → ja` or throttle network in DevTools).
   - **Expected:** Status recovers cleanly from `downloading` back to `downloadable` (or `ready` if the download already completed) with a `translator_cancelled` log entry and no stuck busy state.
3. Disconnect network (OS Wi-Fi/Ethernet off) and click **Prepare / Download** on an uncached `downloadable` pair (for example, `ja → en`) to test failure handling.
   - **Expected:** State transitions to `failure` with a clear error code/message; the button label changes to **Retry prepare**.
4. Reconnect network and click **Retry prepare** (explicit user click).
   - **Expected:** Download starts, progress updates if emitted, and state reaches `ready`.
5. Click **Translate** with the synthetic EN sample.
   - **Expected:** Translated text renders locally; sanitized log records character counts and elapsed ms without logging the text itself.
6. Repeat **Prepare / Download** -> **Detect language** in section 2 (**LanguageDetector**) with the EN, KO, and JA synthetic samples.
   - **Expected:** Top detected language matches `en`, `ko`, and `ja`.

### 6. Verify offline translation and already-available reuse

1. After at least one `Translator` pair (for example, `en → ko`) and `LanguageDetector` reach `ready`, disconnect the machine from the network (OS Wi-Fi/Ethernet off; confirm `online: false` badge updates).
2. Click **Destroy**, then click **Prepare / Download** on the already-downloaded pair.
   - **Expected:** Re-creates immediately (`ready`) with no download needed.
3. Click **Translate** (and **Detect language** in section 2) while offline, checking DevTools Network tab.
   - **Expected:** Translation and language detection succeed locally with `online=false` and zero outbound network requests.

### 7. Verify existing subtitle detection/download regression (including unsupported AI)

1. Serve the local fixture directory:
   ```bash
   python3 -m http.server 8765 --directory tests/fixtures
   ```
2. Open `http://127.0.0.1:8765/demo.html` in Chrome (optionally also test on a Chrome build/profile where built-in AI APIs are disabled or unavailable).
3. Open the FrilSub popup (`popup.html`), verify detection is `OFF` by default, turn `ON`, grant the native optional permission prompt, reload `demo.html`, and verify:
   - Synthetic subtitle tracks are detected and listed.
   - Preview, manual edit, copy, edited TXT download, and unchanged original-file download continue to work identically.
   - Opening the popup never initializes or downloads any AI model.

## Next steps

- `#56`: Run the foundation integration smoke combining `#54` (capability layer) and `#55` (timed cue core) with the full v1.0.2 permission/lifecycle regression checks.
- `#57` / `#58`: Reuse `lib/ai/capability.ts` and `lib/ai/lifecycle.ts` inside extension-owned documents for local language detection (with manual override) and cancellable subtitle track translation, keeping per-pair runtime probes and explicit user-gesture download initiation.
- `#70`: Evaluate local batch STT separately using synthetic/authorized audio buffers; note that `LanguageModel` audio input reported `"unavailable"` on default Chrome Stable `159.0.8154.60` (macOS M2), so `#70` must test actual availability/feasibility before any `#71`–`#74` generation work.
