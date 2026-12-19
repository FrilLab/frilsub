# Maintainer decision: recorded-playback tab capture

**Status: approved for v2.0 on 2026-12-18, for recorded video only.** Microphone, live broadcasts, meetings and translated voice stay out of scope under #78.

## Decision

FrilSub may transcribe the sound of one tab while the user plays a recorded video there, when that video offers no captions and no audio FrilSub can read. The maintainer considers support for every recorded video with sound essential.

## Why it is needed

FrilSub reads audio from direct video or audio files and from unencrypted, on-demand HLS and DASH. Some players offer neither.

YouTube is the main case. Checked in Chrome 159 on macOS, 2026-12-17, on one public 30-minute video:

- the `<video>` source is a `blob:` URL, which is not a file;
- all 38 listed formats have no URL, and there is no HLS or DASH manifest;
- media arrives only as `POST` responses in YouTube's own `application/vnd.yt-ump` format.

Reading that stream would mean rebuilding the player's private requests, which the product rules exclude. YouTube videos **with** captions use the normal caption path and do not need capture.

## How it works

| Topic | Detail |
| --- | --- |
| Permissions | Optional `tabCapture` only, requested by the start button. `offscreen` is not needed: the existing background page holds the stream. |
| Chrome version | The minimum stays 102. Tested in Chrome 159 only. |
| Starting it | From the popup. Chrome allows capture only after the user opened FrilSub from the toolbar on that page. |
| Consent | A separate "Listen to this tab" button. A line next to it says that the sound stays on the device and is not saved; a "?" button explains the rest. It is never started as a fallback. |
| While active | The popup says "Listening" with the time heard so far, the popup and the panel can stop it, and Chrome marks the tab itself. |
| Sound | Chrome mutes a captured tab, so FrilSub plays the sound back to the user. |
| Privacy | One selected tab only. Sound stays in memory until it is recognized and is never saved or sent. Capture stops on stop, navigation, tab close, OFF, failure or revoked access. No fallback to microphone, screen or another tab. |
| When it ends | When the video ends, when a looping video was heard in full, when the page stops reporting its player for 10 seconds, or when another video takes over. Capture stops at once; the sound already heard is still recognized and translated. |
| Next video | After a video of up to 60 seconds that was not heard in full, a longer one is taken for the real video after an advert, and listening starts over with it. |
| DRM and live | Refused before any sound is captured. |
| Speed | Tied to playback: a 30-minute video takes 30 minutes, and unplayed parts have no subtitles. |
| Muted video | Chrome captures what the player outputs, so a muted video gives nothing. FrilSub asks for the sound to be turned on. |
| Other sound in the tab | Captured too, because Chrome captures the whole tab. |

Earlier drafts of this document said `offscreen` and Chrome 116 were required. Testing in Chrome showed they are not.

Source: Chrome's [tabCapture](https://developer.chrome.com/docs/extensions/reference/api/tabCapture) documentation.
