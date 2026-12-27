<p align="center">
  <img src="docs/assets/frilsub.svg" alt="FrilSub" width="240" />
</p>

<h1 align="center">FrilSub</h1>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/frilsub/nnakjafaekccmdndoalljpedkmcmkhfe">Install from the Chrome Web Store</a>
</p>

<p align="center"><strong>Local-first web-video subtitle downloader, generator, editor, and translator.</strong></p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.ko.md">한국어</a> · <a href="README.ja.md">日本語</a>
</p>

FrilSub is an open-source Chrome extension for working with subtitles from web videos on your device—with no account, backend, telemetry, or paid AI APIs.

> **Release status:** The currently published Chrome Web Store release is **1.0.2** (subtitle detection, extraction, editing, copy, TXT export, and original-byte download). This repository prepares the **1.1.0 release candidate** (local speech recognition, local translation, floating overlay, and export of available subtitles), pending final QA (#75) and maintainer approval (#85).

<p align="center">
  <img src="docs/assets/popup-main.png" alt="FrilSub popup interface" width="320" />
  &nbsp;&nbsp;
  <img src="docs/assets/popup-settings.png" alt="FrilSub Settings interface" width="320" />
</p>

## Workflow

1. Open a supported web video.
2. Turn FrilSub **ON** for the site.
3. Click the captions icon (**Generate subtitles**) in the popup header.
4. Watch automatically translated subtitles in the floating overlay where supported; use the translation icon to switch between the original and translation.
5. Optionally edit text or timestamps, copy, or export TXT, SRT, VTT, or the unchanged original subtitle file.

## Features

- **Existing-caption detection:** Detects native `<track>` captions and subtitle requests on enabled sites; downloads original subtitle files byte-for-byte without modification. If a player's captions are only turned off, a click on **Generate subtitles** turns them on for a moment to read them, where the player's caption button allows it.
- **Direct audio acquisition:** Reads authorized recorded MP4, WebM, MOV, MKV, standalone audio, page-held Blob media, and unencrypted HLS/DASH VOD directly in bounded windows without waiting for real-time playback.
- **Selected-tab listening fallback:** When a video exposes no readable captions or media file—including supported live broadcasts—listens to that one selected tab while it plays (up to 2 hours per broadcast session, with visible status and Stop control).
- **Local speech recognition and translation:** Runs multilingual Whisper Base Q8 locally on-device (WebGPU or WASM) and translates locally using Chrome's built-in Translator API when supported.
- **Fullscreen subtitle overlay:** Draggable, resizable subtitle panel synchronized to video playback, moving into fullscreen elements and frames with a native `<track>` fallback when the `<video>` element itself enters fullscreen.
- **Unified language preferences:** Compact single-row `[Source] → [Target]` selector with automatic translation when models are ready, plus default target and source preferences in Settings. Settings also shows whether Chrome has, can download or does not support the translation model for any pair you choose. A missing model can also be downloaded right under the languages in the popup.
- **Interface language:** Choose System (Chrome interface language), English, Japanese, or Korean in Settings independently of subtitle translation languages.
- **Subtitle export:** Instantly save available original or translated subtitles as TXT, SRT, or VTT (timed formats require valid timestamps). Incomplete coverage is marked; saving does not start or resume processing.
- **Local speech model management:** Inspect installed model status and size, pre-download Chrome translation pairs, or delete the cached speech model in Settings.
- **Offline session memo:** Edit, copy, and translate pasted text in the popup even when site detection is OFF. Shift + Enter switches between the original and its translation; change or turn off the shortcut in Settings.
- **Localized UI:** English, Korean, and Japanese interfaces with automatic light and dark themes.

[Supported subtitle formats and limitations](docs/SUBTITLE_FORMATS.md)

## Compatibility and limitations

| Capability | Requirements and behavior |
| --- | --- |
| Extension installation & 1.0.2 downloader/editor | Chrome **102+** (manifest minimum unchanged). Existing detection, preview, editing, copy, TXT export, and original-byte downloads work even when newer AI APIs are unavailable. |
| Background execution host | Chrome **116+** runs jobs in an offscreen document (`offscreen` permission, no background tab). Chrome **102–115** falls back to a background extension tab (`runner.html`). |
| Local speech recognition (Whisper Base Q8) | Requires an explicit user action for the initial ~76 MiB model download (verified by SHA-256). Uses WebGPU when available, falling back to multi-threaded or single-threaded WASM. On Chrome 102–105, direct decoding is limited to files up to 50 MiB without segmented HLS/DASH. |
| Local translation | Uses Chrome's built-in Translator API where supported by the browser, device, and language pair. Chrome manages its own on-device language packs and requires explicit user activation for downloads. |

**Important limitations:**

- **No universal site support or guaranteed accuracy:** Compatibility depends on site delivery methods and permissions. Speech recognition accuracy varies by audio quality and language, and generated cue timestamps are approximate.
- **DRM and encrypted media:** DRM-protected videos and encrypted HLS/DASH streams are refused for both direct reading and tab listening. FrilSub never bypasses access controls.
- **Selected-tab listening:** Operates at playback speed only while the video plays with audio unmuted, introduces several seconds of delivery latency (less for live broadcasts whose open HLS stream can be read ahead of the player, which uses additional data), covers only played segments (producing partial exports for unplayed audio), and stops after 2 hours on live broadcasts.

## Install from source

Requirements: Node.js 22 or newer and pnpm 12.21.0.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

For a production build, run `pnpm build`, open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select `.output/chrome-mv3`. `pnpm zip` creates the Chrome Web Store submission archive in `.output`.

## Privacy

Detection starts **OFF** in every browser session. Audio and subtitles stay on your device; FrilSub uses no accounts, backends, telemetry, or remote AI inference APIs. Raw audio is never saved, and tab-scoped subtitle/export session data clears on navigation, OFF, permission revocation, or tab closure. Local language preferences, panel geometry, and user-requested cached speech model files remain stored locally until you change or delete them.

See the [Privacy Policy](PRIVACY.md) and [Chrome Web Store permission justifications](docs/STORE_LISTING.md).

## Development

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm zip
```

## Project

Published Chrome Web Store version: **1.0.2** (1.1.0 release candidate in preparation). See [CHANGELOG.md](CHANGELOG.md), [docs/RELEASE.md](docs/RELEASE.md), and [public/THIRD_PARTY_NOTICES.txt](public/THIRD_PARTY_NOTICES.txt).

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Issues](https://github.com/FrilLab/frilsub/issues) · [FrilLab](https://frillab.com)

Do not post private subtitle URLs, tokens, cookies, or personal data in issues.

[MIT License](LICENSE)
