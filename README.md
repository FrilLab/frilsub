# FrilSub

**Extract and view video subtitles.**

[English](README.md) · [한국어](README.ko.md) · [日本語](README.ja.md)

FrilSub is a Chrome extension that detects subtitle network responses on a page after you grant site access. Select an item to extract readable dialogue locally, edit or copy it, or download TXT. The original file remains available unchanged. Unsupported or malformed formats may only offer original download.

Compatibility depends on the site's delivery method and browser permissions. Turn ON to authorize the current site for this session. If necessary, Chrome requests optional HTTP/HTTPS host access once for cross-origin subtitle servers; existing grants are reused. Detection remains limited to explicitly enabled sites. Some sites restrict direct browser requests; FrilSub does not bypass those restrictions. YouTube timedtext URLs are recognized by the detector, but no YouTube compatibility claim is made without site-specific verification.

[Supported subtitle candidate formats and limits](docs/SUBTITLE_FORMATS.md)

## Install from source

Requirements: Node.js 22 or newer and pnpm 12.21.0.

```sh
pnpm install
pnpm dev
```

For a production build, run `pnpm build`, then in Chrome open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select `.output/chrome-mv3`. `pnpm zip` creates a Chrome Web Store package in `.output`.

## Development

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm zip
```

The synthetic test page is `tests/fixtures/demo.html`. Serve it with `python3 -m http.server 4173 --directory tests/fixtures`, open `http://localhost:4173/demo.html`, grant FrilSub access to localhost, and play the test clip to issue a local VTT request.

## Privacy and permissions

Subtitle URLs and minimal display metadata are held in `chrome.storage.session` by tab. Subtitle response content is requested only after selection or download. Requests go directly from Chrome to the registered subtitle origin; FrilSub has no backend, accounts, analytics or telemetry. See [PRIVACY.md](PRIVACY.md) and [docs/STORE_LISTING.md](docs/STORE_LISTING.md) for permission details.

## Release

The code and package are prepared for release review. The project is not represented as Chrome Web Store approved or published. See [docs/RELEASE.md](docs/RELEASE.md) and [CHANGELOG.md](CHANGELOG.md).

## Contributing and license

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). Do not post private subtitle URLs, access tokens, cookies or personal data in issues. FrilSub is licensed under the [MIT License](LICENSE).

The same editor accepts typed or pasted text when no subtitle is selected. Manual text is kept only for the browser session; clicking a selected subtitle again returns to it. Edits to a subtitle are temporary to the current selection and can be exported with that row's TXT button.
