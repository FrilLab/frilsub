# Changelog

Notable changes for FrilSub. Dates use ISO 8601. Store approval and publication are reported separately from code releases.

## [1.1.0] - Unreleased (release candidate, pending #75 and #85)

### Added

- Independent app language preference (System, English, Japanese, Korean) across the popup, settings, and floating subtitle panel; localized icon tooltips replace the routine OFF-state instruction. Removed the redundant routine Cancel button and numerical lag label from the floating overlay; close still stops viewing-only work, says so in its label while it would, and consent cancellation remains available. Pages that cannot be detected now say so instead of asking to turn detection ON, and the OFF-state explanation is announced to screen readers.

- Simplified popup and Settings UI: left-aligned Settings header with far-right Back button, 3-group layout (Language, Local models, General) with group-only separators, compact icon actions, and accessible help popovers across EN/KO/JA and light/dark themes.
- One compact `[Source] → [Target]` control in the popup's subtitle toolbar, always visible and with the same codes, names and languages as the floating panel. It replaces the header globe and its language card, and offers every language of the translation catalog.
- Translation models in Settings: choose any source and target language, see whether Chrome has the model, can download it or does not support the pair, and download or cancel it there. Recently used pairs are listed with their current state. Looking at a pair never downloads anything.
- Download a missing translation model right under the languages of the subtitle toolbar, with progress and a way to stop. The line is there only while the chosen pair lacks its model.
- Translate the text editor with Shift + Enter and go back the same way or with Escape. Typing or pasting on the translation continues in the original at the last caret position. The shortcut can be viewed, changed or switched off in Settings.
- Lithuanian as a translation language.
- Compact captions action in the popup header. The first start on a device says that FrilSub may listen to the tab, that sound stays local and how large the speech model is; afterwards the button's tooltip says so instead of a permanent line of text.
- A short usage guide in Settings.
- Read a video's own captions when they are only turned off. "Generate subtitles" turns on the player's caption button for a moment, reads the file the player then requests, and turns it off again, before it reads the media or listens to the tab.
- Swap button between the two languages of the text editor. A translation on screen becomes the new text, and swapping back restores the first one.
- Clear button for the text editor, with undo. The toolbar now ends with download, clear and copy, and has more room between its controls.
- A single translation-view icon replaces Original/Translation tabs in the popup and floating overlay; automatic source-language labels expand to fit.
- Immediate TXT, SRT and VTT export of available original or translated cues, with incomplete coverage clearly marked. Completing missing ranges on export is deferred until after 1.1.0. The existing intent recovery code remains for legacy session state.
- Documented deferred post-1.1.0 mixed-language speech recognition and candidate source-language proposal in `docs/MULTILINGUAL_PROPOSAL.md`.
- Generate subtitles on the device from recorded MP4, WebM, HLS and DASH video, read in parts instead of as whole files.
- Generate subtitles for `<audio>` players, players inside open Shadow DOM, and MOV, MKV, OGV, MKA and M4B files.
- Read the audio of videos that a page loads as one file in memory, of DASH audio stored as one file, and of media addresses without a file extension.
- Choose the audio track the player uses, or the language the user selected, when a stream has several.
- Start everything with one button, "Generate subtitles": the video's captions, or else its media file, or else the sound of the tab, then the translation.
- Listen to the tab, with an optional permission, when a recorded video shares no captions, file or supported stream.
- Listen to a live broadcast in the tab, for up to 2 hours of sound at a time. Protected broadcasts are refused.
- Prepare the subtitles of a broadcast before they are needed. While FrilSub listens, it also reads the open HLS stream whose sound matches the tab, which is some seconds ahead of the player.
- Show the stored speech model's size in the popup and let the user delete it.
- Translate while generating, change the target language mid-job, and cancel and resume without losing finished cues.
- Bundle third-party licence notices.
- Choose the shown subtitles, resume unfinished ones and allow the speech model download in the floating panel, without going back to the popup.
- Export what is ready of unfinished subtitles, marked as partial.

### Fixed

- Show generated subtitles when their words are spoken. Sentence times now follow the pauses in the sound, two sentences in one long subtitle are separated where the speaker stops, and a subtitle disappears soon after its last word.
- Keep the original readable, with the reason, when a translation fails or needs a download, and show a finished translation again after switching back from a language that could not be translated.
- Listen to a broadcast although another player of the page holds the keys of a protected one. Sound is left out while such a player can be heard.
- Go on listening to the tab after the user agrees to download the speech model, instead of failing at once.
- Offer the video selector in the popup only when FrilSub cannot tell which video is meant, as the floating panel does, and name videos by number and length.
- Keep found and generated subtitles usable after Chrome restarts the background worker, and when only the time or section in the page address changes.
- Show every line while listening to a tab. When several lines came at once, only the last one was shown, which could cut off the beginning of a sentence.
- Read HLS subtitle playlists as a whole instead of listing their parts, subtitle files behind redirects to sites FrilSub may access, and files in UTF-16 or older Korean, Japanese and Chinese encodings.
- Find captions that a page keeps in memory or has switched off, and players in closed Shadow DOM. Prefer the main video to a silent looping one.
- Read the times of TTML, YouTube XML, ASS/SSA, SAMI, SBV and MPsub subtitles.
- Never start a language detector download by itself; use Chrome's built-in extension language detection when the model is not there.
- Continue speech recognition in a new worker after a crash, and report a failure instead of waiting forever.
- Follow the tab's sound again after the audio device changes or the computer sleeps, and keep the click's permission to listen while the speech model downloads.
- Read more DASH manifests, HE-AAC sound, clips that keep the timestamps of a longer recording, and media servers that answer in small parts.
- End a job with a message when its subtitles no longer fit into storage, and keep unsaved cue edits while their times are invalid.
- Keep subtitles in fullscreen for players that hide or remove what they do not know, and for players in a shadow tree. They disappeared until fullscreen ended.
- Show one panel only. After FrilSub was updated or reloaded with a panel open, the old panel stayed on the page next to the new one, with its old language, also in and after fullscreen. Leaving fullscreen in an embedded player also showed two panels for a moment, the returning one with an outdated language.
- Do not show the panel in the fullscreen frame of an advert. The panel in a player's frame also goes on after Chrome restarted the background worker.
- Translate the next video after a translation was cancelled. Every one of its cues failed, and the job still called itself finished.
- Show the panel at once while Chrome gets a translation model. It appeared only after the download.
- Show the translation without a further click, also after the target language changed, and never switch back from the view the user picked.
- Show the original when a video is already in the viewer's language, instead of an empty translation.
- Mark subtitles that come late while listening, and remove them after 8 seconds. Lines up to 20 seconds old were shown as if they were current.
- Write nothing where nobody speaks. On music, applause and noise the speech model invents sentences, such as a request to subscribe, and FrilSub showed them as subtitles.
- Follow the language that is spoken. It was fixed by the first seconds, so opening music or an advert could turn the rest of the video into gibberish. Remarks in another language are translated from that language, if Chrome already has the translation model.
- Stop the speech model when it repeats itself. Such a loop took up to 17 seconds, and the speech after it came too late or was lost.
- Hear very quiet videos while listening, instead of reporting that there is no speech.
- Leave the popup closed while listening. It opened by itself to ask for the translation model and took the page's focus, which stops some videos. The panel says so instead.
- Refuse an encrypted broadcast also when the page asks for it only after listening began, as right after detection was turned on.
- Show why a translation failed in the popup. An older answer could bring back "Translating…" over an empty text.
- Keep subtitles in sight when more of them are generated, instead of a notice that generation starts.
- Go on when a page loads its live broadcast again as the popup closes. Listening ended after two seconds without subtitles.
- Show captions that are already in the viewer's language as they are, without an error.
- Find the player of a page that takes its video away while it is not in focus. Opening the popup is enough for that, so such a video was never found.
- Go on listening when such a page hides its video for up to 30 seconds, as while the popup is open, and keep the panel's subtitles.
- Close the popup when the floating panel takes over, so that the page gets its focus back.
- Let the floating panel be moved anywhere in the window when the video plays in an embedded frame. It could not leave the video's area before. In fullscreen it is shown in that frame.
- Read a video whose address looks like a part of a stream when it is the player's own address. Only listening was offered before.
- Keep every letter and space typed into a cue. Saving an edit used to undo what was typed meanwhile.
- Go on showing the progress of a job after Chrome restarted the background worker. Opening the popup then used to freeze it.
- Keep edits when unfinished subtitles are resumed, and translate the edited text.
- Never drop the subtitles in use to make room for others, and say so when subtitles cannot be kept.
- Count sound as finished only once it was recognized. While listening, sound that was merely heard counted before.
- Find the stream of a `blob:` player when the user asks for subtitles, from the popup as well as from the panel, instead of asking which file to use.
- Go on to the tab's sound when no captions are found, also if the popup was closed while FrilSub was still looking. The floating panel stayed at "No subtitles detected." It now has a button that starts too.
- Go on when a frame of the page, such as an advert, never answers. "Generate subtitles" used to wait forever.
- Refuse encrypted streams completely. Listening was still offered after the refusal.
- Go on to listening when a media file turns out to be unreadable after the popup was closed during the model download.
- Start a cue where the sound begins instead of in the silence before it. The first cue of one HLS test came 8 seconds early.
- Read HLS playlists whose header changes or that have missing parts, and DASH manifests with signed addresses or a time offset.
- Refuse web pages and data that a server sends in place of media.
- End a listening job when a looping video was heard in full, or when the page never reports the end, instead of running forever.
- Always show the last translated cue, and report cues as failed when the translator stops answering.
- Keep background generation at full speed when the popup is closed.
- Generate subtitles from files up to 50 MiB in Chrome 102–105, whose audio decoder lacks an event that mediabunny needs, instead of failing partway.
- Identify the language of a tab being listened to from its sound only, so a silent opening is no longer taken for another language.
- List every package bundled in the extension, and the exact source of mediabunny, in the licence notices.
- Keep finished translations when a job is cancelled, and reuse the known language on resume.
- Keep subtitles when a player changes quality, and clear them when it loads another video.
- Explain what a player blocks instead of saying HLS and DASH are unsupported.

### Changed

- Get a missing speech or translation model with one download button in the floating panel's bar. The popup no longer opens for it, and one click gets both models when the spoken language is chosen.
- Make subtitles without opening an extension tab in Chrome 116 and later. This adds the `offscreen` permission, which shows no warning. Older versions keep the background tab.
- Fewer lines of advice in the popup and the floating panel. They state what is the case, such as "No subtitles detected.", and the guide in Settings explains the rest.
- Stop listening when another video takes over, instead of starting again with that video.
- Show the first subtitles of a longer video sooner, starting where the user is watching.
- A line that is ready only at the last moment stays in the floating panel for at least a second, above the next line if there is one, instead of only flashing.
- After a jump in the video, make subtitles for the new position next, also without the floating panel. Work that nobody waits for any more is stopped.
- Store finished parts about every 10 seconds, so that little is lost if a job ends unexpectedly, and keep them on screen while a job resumes.
- Show in the panel when subtitles for the current moment are still being made, and no earlier lines after a jump.
- While listening, recognize what plays now first, and hold at most about half a minute of sound in memory instead of five minutes.
- Translate next to recognition, the cues at the playhead first, so that a slow or missing translator no longer delays the original subtitles.
- Recognize speech on several processor threads, about twice as fast on the tested Apple M2.
- Download the speech model two files at a time, show the received size, and continue a cancelled or dropped download where it stopped.
- Offer generating and listening in one compact row, with details behind a help button, and show one short status line per job.
- Document the recorded-video product scope, single public release strategy, on-device AI safeguards and staged Chrome verification gates.

## [1.0.2] - 2026-12-04

### Added

- Add official Chrome Web Store installation links to all localized READMEs.
- Add store screenshot assets under `docs/assets/` and localized messages with regression tests for thumbnail track filtering, non-dialogue exclusion and storage state updates.

### Fixed

- Exclude confirmed thumbnail-only subtitle candidates after explicit retrieval, suppress duplicate detections until tab state resets, and refresh badge counts.
- Omit ASS vector drawing commands and XML `<head>`/metadata from extracted text; reject streaming manifest and media segment extensions.

### Changed

- Prepare version 1.0.2 with localized, descriptive extension names and summaries; retain FrilSub as the short name.
- Refresh localized store listing copy with accurate feature, permission and compatibility descriptions.
- Set package and manifest versions to 1.0.2 for the next store submission.
- Add `merge_group` triggers to CI, dependency review, lockfile audit and secret scan workflows, and reduce Dependabot update frequency.

Source snapshot: [`ec7f626`](https://github.com/FrilLab/frilsub/commit/ec7f626570ca0547465ed128ec08646c84e7c8e0). Store publication and site compatibility remain separate from source release tracking.

## [1.0.1] - 2026-12-01

### Added

- Per-tab toolbar appearance: gray for OFF, brand colors for ON, including when no subtitles have been detected. Existing numeric badges remain available for active tabs.
- Localized ON/OFF toolbar tooltips in English, Korean and Japanese.
- Regression tests for optional permission listener lifecycle and toolbar appearance.

### Fixed

- Make webRequest an optional API permission requested together with optional HTTP/HTTPS host access on explicit activation.
- Register the listener synchronously on worker startup when the API is available, and reconcile grants on startup and permission changes.
- Reset detection to OFF and clear capture metadata when grants are incomplete; preserve manually entered session text and valid in-flight consent during startup recovery.
- Refresh per-tab toolbar appearance on activation, navigation, global OFF and permission revocation.

### Changed

- Refresh all three localized READMEs with the existing product demonstration and move documentation assets into `docs/assets/`.
- Update Node.js development types from 22.20.7 to 26.6.11.
- Align privacy, store listing and release verification documentation with the optional permission lifecycle.

Source snapshot: [`fc03a52`](https://github.com/FrilLab/frilsub/commit/fc03a52e3aa364e768e672c18eb52e2e078497fd). This snapshot still declares version 1.0.0 in the package and manifest configuration; a version bump is required for a 1.0.1 Chrome Web Store update. Fresh-install, cold-worker and upgrade browser checks remain release verification items.

## [1.0.0] - 2026-11-30

- Detect likely subtitle network responses for SRT, WebVTT, TTML/DFXP, ASS/SSA, subtitle JSON/XML endpoints and YouTube timedtext URL patterns.
- Keep minimal detected URL metadata in tab-isolated session storage with duplicate suppression and navigation/tab-close cleanup.
- Fetch subtitle bodies only on selection or download, with optional site access, a 10-second timeout, a 2 MiB response limit and redirects rejected.
- Preview extracted subtitle dialogue, copy it, download UTF-8 TXT, or download original response bytes using a temporary Blob URL.
- Add English, Korean and Japanese popup strings, light/dark system theme, synthetic fixtures, unit tests, CI and release documentation.
- Local format-specific text extraction; unsupported formats retain original download.
- Animated FrilSub SVG header link to FrilLab.

- Offer optional all-HTTP/HTTPS host access for cross-origin subtitle detection before a subtitle host is known.
- Ignore stale subtitle fetch completions after the user changes the selection, and do not classify generic `text/plain` responses as subtitles.
- Update WXT, Vitest, TypeScript, Chrome types, Lucide and GitHub Actions dependencies; the current lockfile reports no known vulnerabilities with `pnpm audit`.

Source snapshot: [`0feb9d2`](https://github.com/FrilLab/frilsub/commit/0feb9d234e9e2d9e32c313f18d245878f37bbf5b). Changes previously listed under Unreleased were already present in this snapshot. Store publication and site compatibility are separate from source release tracking.
