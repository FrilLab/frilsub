# Maintainer decision: recorded-playback tab capture

**Status: open. Nothing here is implemented.** No capture code or permission is in the product, and none may be added before a maintainer approves it.

## The question

Should FrilSub be allowed to transcribe the audio of one tab, while the user plays a recorded video there, when that video offers no captions and no readable audio file?

## Why it comes up

FrilSub reads audio from direct video or audio files and from unencrypted, on-demand HLS and DASH. Some players offer neither.

YouTube is the main case. Checked in Chrome 159 on macOS, 2026-12-17, on one public 30-minute video:

- the `<video>` source is a `blob:` URL, which is not a file;
- all 38 listed formats have no URL, and there is no HLS or DASH manifest;
- media arrives only as `POST` responses in YouTube's own `application/vnd.yt-ump` format.

Reading that stream would mean rebuilding the player's private requests. The product rules exclude that, so FrilSub reports that the player does not expose its audio. YouTube videos **with** captions use the normal caption path and do not need capture.

## What approval would involve

| Topic | Detail |
| --- | --- |
| Permissions | `tabCapture`, and `offscreen` to hold the stream in the background. Both would need a store disclosure. Whether `tabCapture` can be optional must be checked first. |
| Chrome version | The service worker to offscreen document route needs Chrome 116. The minimum stays 102, so older versions would simply not offer it. |
| Starting it | Chrome only allows capture after the user invokes the extension on that tab, such as by its toolbar button. A click in the floating panel is not enough. |
| Consent | A separate start button, a visible "listening to this tab" state and a stop button. |
| Sound | Chrome mutes a captured tab for the user. FrilSub would have to play the audio back through an `AudioContext`. |
| Privacy | One selected tab only. Audio stays in memory, is dropped after each window, and is never saved or sent. Capture stops on stop, navigation, tab close, OFF, failure or revoked access. No fallback to microphone, screen or another tab. |
| DRM and live | Refused, as today. |
| Speed | Tied to playback: a 30-minute video takes 30 minutes, and unplayed parts have no subtitles. The direct path processed 5 minutes in about 2. |
| Memory | One 20–30 second audio window at a time, plus the speech model already in use. Not measured. |

## Rules that would have to change

- `AGENTS.md`: live audio capture is excluded through v2.0, and `tabCapture` may not be added.
- `docs/ARCHITECTURE.md`: the v2.0 permission row forbids `tabCapture`.
- Issue #78 defers live tab audio until after v2.0. Approval would have to carve out recorded playback only.

## Options

1. **Ship v2.0 without it (recommended).** Captionless YouTube videos stay unsupported and the product says so. No new permission or review risk.
2. **Approve it for a release after v2.0**, under a narrowed #78.
3. **Approve it for v2.0.** This adds two permissions, a new consent flow and another QA round before release.

Sources: Chrome's [tabCapture](https://developer.chrome.com/docs/extensions/reference/api/tabCapture), [offscreen](https://developer.chrome.com/docs/extensions/reference/api/offscreen) and [tab recording](https://developer.chrome.com/docs/extensions/how-to/web-platform/screen-capture) documentation.
