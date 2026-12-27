# Maintainer decision: tab capture while a video plays

**Status: approved for the next public release (v1.1.0) on 2026-12-18 for recorded video, and on 2026-12-20 for live broadcasts.** Microphone, meetings and translated voice stay out of scope under #78.

## Decision

FrilSub may transcribe the sound of one tab while the user plays a recorded video there, when that video offers no captions and no audio FrilSub can read. The maintainer considers support for every recorded video with sound essential.

Since 2026-12-20 the same applies to a live broadcast that plays in the tab. It needs no new permission: the click, the notice, the stop control and the limits below are the same.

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
| Permissions | Optional `tabCapture`, requested by the start button. The stream is held by the offscreen document, or by the runner tab before Chrome 116. |
| Chrome version | The minimum stays 102. Tested in Chrome 159 only. |
| Starting it | From the popup, or since 2026-12-27 with "Generate subtitles" in the floating panel, which opens the popup for a moment (Chrome 127 and later). If the popup is closed while FrilSub still looks for captions, it opens again in the same way to go on. Chrome allows capture only after the user opened FrilSub from the toolbar on that page. From Chrome 116 the popup itself asks Chrome for the sound, so nothing can start without it. The popup closes by itself once the tab is being heard. If a model download comes in between and the popup was closed, the download button in the floating panel gets the model and the same job goes on. A page that takes its video away while the popup is open gets 25 seconds to bring it back; the same click then goes on. |
| Consent | The click on "Generate subtitles". Since 2026-12-20 the maintainer lets this one click cover captions, the media file and listening, in that order. Since 2026-12-27, at the maintainer's request, no line of text stays under the button: the first start on a device shows that FrilSub may listen to this tab and that the sound stays on the device, and begins only with a second click on "Start". Afterwards the button's tooltip and accessible description say it, and the guide in Settings explains it. A missing speech model is downloaded only with a click next to its size. Before that, listening had its own button. It never starts without such a click. |
| While active | The popup says "Listening" with the time heard so far, the popup and the panel can stop it, and Chrome marks the tab itself. |
| Sound | Chrome mutes a captured tab, so FrilSub plays the sound back to the user. |
| Privacy | One selected tab only. Sound stays in memory until it is recognized and is never saved or sent. Capture stops on stop, navigation, tab close, OFF, failure or revoked access. No fallback to microphone, screen or another tab. |
| When it ends | When the video ends, when a looping video was heard in full, when the page stops reporting its player for 10 seconds, when a page that is not in focus keeps its video away for 30 seconds, or when another video takes over. Capture stops at once; the sound already heard is still recognized and translated. |
| Next video | Never followed. When a longer video takes over, capture ends and FrilSub offers to listen to the new one. Subtitles of a clip of up to 60 seconds that was not heard in full are dropped, because it was probably an advert. Shorter videos in between, such as adverts in the middle, are not heard. |
| Reading a broadcast ahead | Approved by the maintainer on 2026-12-27. Players show a broadcast some seconds after it is published, and in that time its subtitles can be made. While the tab is heard, FrilSub reads the unencrypted HLS playlists that the chosen player's document asked for, at most 4 at a time, without cookies or a referrer. It uses one only when its sound is the same as the tab's; this also gives the exact time. The others are dropped, all of them after 20 comparisons without a match. The match is checked again every 8 seconds. Without a match, with an encrypted or DASH stream, or after a failure the tab is only heard, as before, and the subtitles follow late ("Speed"). While the video is paused for more than about a minute, reading stops. The sound stays in memory, at most 90 seconds of each stream, and is cleared at the end. This takes additional data, about as much as watching the video once more. |
| DRM | Refused before any sound is captured, and so are encrypted streams, recorded or live. One exception (maintainer approval 2026-12-27): next to an open broadcast, streams that only a player with browser keys can play do not count against a chosen player that plays without keys, if another player in its frame holds keys. AES-128 streams, which a page can decrypt by itself, still count. The page may ask for an encrypted broadcast only after listening began, as right after detection was turned on. The same check then runs again, and listening ends with the same refusal. Sound is left out while another player with keys can be heard. |
| Live broadcasts | Heard, and since 2026-12-27 also read ahead when the stream is open ("Reading a broadcast ahead"). A video counts as a broadcast when its player gives no end, gives a length over 2 hours, or keeps getting longer. A recorded video of over 2 hours is therefore heard like a broadcast too. Listening ends after 2 hours of sound, recognized or not, and sooner at higher speed. It also ends when the player loads a broadcast again, for example after an advert in the same player, because FrilSub cannot tell whether it is the same one. The user can then press the button again. The one exception is the first 5 seconds after the click: some pages let go of their broadcast while the popup has the focus and load it again when it closes, so the broadcast in the same player is then taken for the chosen one (maintainer approval 2026-12-22). Sound heard before that is thrown away. What was heard is kept as finished subtitles and is never resumed or reused, because the same times can mean another part later. |
| Speed | Tied to playback; a broadcast's subtitles follow several seconds late: a 30-minute video takes 30 minutes, and unplayed parts have no subtitles. A line that comes late is marked as late and disappears after 8 seconds. Up to three lines that come at once, or within 1.5 seconds of each other, are shown together, so that none is skipped. |
| Muted video | Chrome captures what the player outputs, so a muted video gives nothing. FrilSub says that the video is muted. |
| Other sound in the tab | Captured too, because Chrome captures the whole tab. |

`offscreen` is not required for listening. It was added on 2026-12-19 so that jobs no longer open a tab ([OFFSCREEN_DECISION.md](OFFSCREEN_DECISION.md)).

Source: Chrome's [tabCapture](https://developer.chrome.com/docs/extensions/reference/api/tabCapture) documentation.
