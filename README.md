<p align="center">
  <img src="docs/assets/frilsub.svg" alt="FrilSub" width="240" />
</p>

<h1 align="center">FrilSub</h1>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/frilsub/nnakjafaekccmdndoalljpedkmcmkhfe">Install from the Chrome Web Store</a>
</p>

<p align="center"><strong>Detect, extract, and edit video subtitles.</strong></p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.ko.md">한국어</a> · <a href="README.ja.md">日本語</a>
</p>

FrilSub is a lightweight Chrome extension for working with subtitles from web videos. Detect multiple subtitle resources on enabled websites, extract readable text locally, and copy or download the result without an account or backend.

<p align="center">
  <img src="docs/assets/project.gif" alt="FrilSub product demonstration" width="720" />
</p>

## Features

- Automatically detect subtitle requests on explicitly enabled websites.
- Keep detected resources and badge counts separate for each tab.
- Extract, edit, and copy subtitle text; download edited TXT or the unchanged original file.
- Type or paste text in the same editor even when detection is OFF. Manual text remains available for the browser session.
- English, Korean, and Japanese interfaces with system light/dark themes.

[Supported subtitle formats and limitations](docs/SUBTITLE_FORMATS.md)

## Getting started

1. Open FrilSub on a video page and switch detection ON.
2. Approve Chrome's optional site access if requested.
3. Play a video with subtitles enabled, or reload the page. Switching caption languages may reveal additional resources.
4. Select a detected subtitle to view and edit its text. Use the copy button or download TXT or the original file.

FrilSub detects subtitle network requests, not every track advertised by a player. Compatibility depends on the site's delivery method and Chrome permissions. Restricted content, unsupported formats and embedded captions may not be extractable. FrilSub does not bypass access restrictions.

## Install from source

Requirements: Node.js 22 or newer and pnpm 12.21.0.

```sh
pnpm install
pnpm dev
```

For a production build, run `pnpm build`, then open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select `.output/chrome-mv3`. `pnpm zip` creates the Chrome Web Store submission package in `.output`.

## Privacy

Detection starts OFF in each browser session. Optional HTTP/HTTPS host access is requested on ON for unknown cross-origin subtitle servers, but only explicitly enabled origins are monitored for subtitle candidates. Subtitle metadata and manually entered text stay in browser session storage; subtitle bodies are requested directly from their original host only on selection or download. Selected subtitle edits are temporary to the current selection. No account, backend, analytics or tracking is used.

See [Privacy Policy](PRIVACY.md) and [permission justifications](docs/STORE_LISTING.md).

## Development

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm zip
```

Serve the synthetic test page with `python3 -m http.server 4173 --directory tests/fixtures`, open `http://localhost:4173/demo.html`, enable FrilSub on localhost, and play the clip to issue a local VTT request.

## Project

Current version: **1.0.2**. See the [changelog](CHANGELOG.md) and [release checklist](docs/RELEASE.md).

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Issues](https://github.com/FrilLab/frilsub/issues) · [FrilLab](https://frillab.com)

Do not post private subtitle URLs, tokens, cookies, or personal data in issues.

[MIT License](LICENSE)
