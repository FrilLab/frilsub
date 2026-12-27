# FrilSub 1.1.0 release preparation

**Not released.** The published version remains **1.0.2**. The package/manifest version is **1.1.0**, pending maintainer approval in [#85](https://github.com/FrilLab/frilsub/issues/85). Feature development is frozen; the localized READMEs, [STORE_LISTING.md](STORE_LISTING.md), and [PRIVACY.md](../PRIVACY.md) have been reconciled for the 1.1.0 release candidate while explicitly distinguishing published 1.0.2 from the unpublished 1.1.0 candidate. Publish only after [#75](https://github.com/FrilLab/frilsub/issues/75) passes and a maintainer approves the exact 1.1.0 package. This release was planned as 2.0.0 until 2026-12-27, so the evidence below can name that number.

## Release notes (draft)

- Generate subtitles for recorded web videos that have none. Speech recognition runs on your device. Where the page allows it, FrilSub reads the audio directly, faster than the video plays.
- When a video has sound in several languages, FrilSub uses the one that is playing, or the one you choose.
- Translate existing or generated subtitles with Chrome's built-in translator, also on your device.
- Show the original or the translation over the video in a panel you can move and resize.
- When a recorded video shares no audio file, FrilSub can listen to the tab while you play it, after you allow it.
- When a player's captions are only turned off, FrilSub turns them on for a moment to read them, where the player's caption button allows it.
- Download a missing translation model right under the languages in the popup.
- Edit cue text and times, undo edits, and export TXT, SRT or VTT. Export saves the subtitles that are ready and marks an unfinished file as partial.
- Subtitles appear near the current position first, and keep coming with the popup closed. You can cancel and resume.

### Known limits

- Videos that share no audio file, such as YouTube without captions, only get subtitles by listening to the tab. FrilSub checks for a readable source first, after you press "Generate subtitles", and then offers to listen. That runs at playback speed, subtitles appear several seconds late the first time, and only played parts get them. The video's sound must be on.
- DRM and encrypted HLS/DASH are not supported, neither directly nor by listening. Live broadcasts only get subtitles by listening to the tab, with an open stream also read ahead of the player, for up to 2 hours of sound at a time. Listening ends when the page loads the broadcast again. DASH videos made of several periods, often because of inserted adverts, cannot be read directly. Longer videos than 2 hours cannot be read directly, only heard like a broadcast.
- The first use downloads a 76 MB speech model, after confirmation. Chrome may also download a translation model, after confirmation.
- If captions were already on before FrilSub was turned on, some sites need them turned off and on again.
- Translation needs a Chrome version and device that support the built-in Translator. Everything in 1.0.2 works without it.
- In Chrome 102–105, subtitles can be generated only from video or audio files up to 50 MiB, not from larger files or HLS/DASH. Translation is not available there. Detecting, previewing and downloading subtitles work as in 1.0.2.
- Recognition makes mistakes, especially with names and outside English. Cue times are estimates from the speech model.

## Store listing changes (approved 2026-12-18)

Add to the feature list:

- **English:** Generate subtitles for recorded videos without captions, and translate subtitles, on your device. Not every site is supported.
- **한국어:** 자막이 없는 녹화 동영상의 자막을 기기에서 직접 생성하고 번역합니다. 일부 사이트는 지원하지 않습니다.
- **日本語:** 字幕のない録画動画の字幕を端末上で生成し、翻訳します。対応していないサイトもあります。

Remove the sentence saying FrilSub does not generate or translate captions. Add this permission:

| Permission | Why it is used |
| --- | --- |
| `offscreen` | Runs the subtitle work in a hidden page of the extension, so no tab has to be opened. It gives no access to websites and Chrome shows no warning for it. Chrome 116 and later. |
| Optional `tabCapture` | Requested only when the user presses "Listen to this tab" for a recorded video whose audio cannot be read directly. Hears that one tab to make subtitles on the device. |
| Optional `scripting` | Requested when the user asks for subtitles or opens the panel. Finds the video on the enabled page and shows subtitles over it. |

## Privacy policy changes (approved 2026-12-18)

- After the user asks for subtitles, FrilSub reads the selected video's audio from its original server, without cookies or credentials. Audio is processed in memory and never saved or sent.
- New on 2026-12-20, still to be approved as text: if the page holds the video as a file in its own memory, FrilSub reads it there, after the same request and only for the selected video. To tell which audio track is playing, it compares the addresses the page has requested. The comparison is not kept or sent.
- If the user presses "Listen to this tab", FrilSub hears that one tab's sound while the video plays. The sound is held in memory until it is recognized, normally for seconds and never more than about half a minute, and is never saved or sent. Listening ends on stop, navigation, tab close, OFF or revoked access. The microphone and other tabs are never used.
- Generated and translated subtitles stay in session storage for the tab. They are cleared on navigation, tab close, OFF or revoked access.
- The speech model comes from Hugging Face, only after confirmation, and is checked against a fixed SHA-256. Chrome downloads translation models itself.
- The speech model stays on the device until the user deletes it from the popup.
- Language choices and the panel's position and size are saved on the device. No site, video or subtitle data is saved with them.
- `scripting` and `tabCapture` move from the "not requested" list to the optional permissions.
- New on 2026-12-19, still to be approved as text: `offscreen` is a required permission. It lets FrilSub do this work in a hidden page of its own instead of a tab. It gives no access to websites, the microphone or the screen.

### What Chrome tells the user

Read from Chrome 159 with `management.getPermissionWarningsByManifest`:

| When | Warning |
| --- | --- |
| Install, and update from 1.0.2 | None. `offscreen` adds none, so Chrome has no new permission to ask about on update |
| Turning detection ON | "Read and change all your data on all websites" |
| First "Listen to this tab" (`tabCapture`) | The same sentence |
| First generation or panel (`scripting`) | None |

## Verification so far

Chrome 159.0.8154.60, macOS (Darwin 27.2.0), Apple M2 with 8 GB, 2026-12-17 and 2026-12-18 (the second day on battery in low-power mode). Local test pages with public-domain speech; the popup was closed and work was started from the panel unless noted. This is development evidence, not the #75 gate. Times are for one run each.

| Scenario | Result | Evidence |
| --- | --- | --- |
| Direct MP4, 5 min | PASS | First cue 11.5 s |
| Direct MP4, 30 min, 179 MB | PASS | First cue 11.7 s, first translation 20.3 s, all 334 cues translated in 8 min 52 s |
| HLS, 5 min | PASS | First cue 16.5 s, 54 of 54 cues translated in 2 min 2 s |
| HLS in a cross-origin frame | PASS | 54 of 54 cues translated in 2 min |
| DASH, 5 min, Japanese | PASS | 57 cues in 3 min 10 s, language detected |
| MP4, 5 min, Korean | PASS | 63 cues in 1 min 47 s, language detected; the wording has clear mistakes |
| Page with several videos | PASS | Picked the main video, 55 of 55 cues translated |
| Existing `<track>` captions | PASS | 54 of 54 cues translated in 1.8 s, no speech model used |
| Missing translation model, asked from the panel | PASS | Japanese to Korean: consent tab, back to the video, 39 of 39 cues |
| Seek, quality change, target change, cancel, resume | PASS | Started from the popup; no repeated cues, Resume continues after a quality change |
| Target changed to the spoken language mid-job | PASS | Same job continued to 55 cues without a translation |
| HLS cancelled, then resumed on an MP4 with other window lengths | PASS | 17 of 20 cues kept, the partly covered window recognized again, 56 cues, none repeated |
| Chrome stops the service worker | PASS | During a job and when idle |
| No network except the video server | PASS | Recognition and translation both worked after model setup |
| Navigation, OFF, tab close | PASS | Job stopped, tab data cleared, background tab closed, other tabs kept |
| Edit, revert, TXT/SRT/VTT export, separate memo | PASS | Files checked; the memo survived OFF and ON |
| WebM, 5 min, Spanish | PASS | 45 cues in 1 min 59 s, language detected |
| `<audio>` player with MP3 | PASS | 56 of 56 cues translated, panel in sync |
| Hidden `<audio>` with Opus | PASS | 57 of 57 cues translated, panel in sync |
| Player inside open Shadow DOM | PASS | 55 of 55 cues translated, panel in sync |
| MOV and MKV | PASS | 55 and 57 cues, all translated |
| Audio played without a page element | PASS | The user picks the file; run to the first cues only |
| Redirected video, server without range support | PASS | 55 of 55 cues translated in 1 min 25 s each |
| Late-loading video without a file extension | PARTIAL | First cue appeared; not run to the end |
| Listening: player without a file or manifest, 5 min | PASS | Run for 70 s of playback. First cue 13 s after start, later cues 3–4 s after a sentence ended, translations shown |
| Listening: accuracy across pause, mute, seek and 1.5x speed | PASS | 16 cues in the right places, none repeated; 97% of words found in the reference text |
| Listening: pause and mute | PASS | The panel says what to do |
| Listening: cancel, then keep listening | PASS | Earlier cues and translations back at once, parts already heard skipped |
| Listening: OFF, navigation, tab close | PASS | Chrome reports the capture stopped each time |
| Listening: advert before the video | PASS | The advert was left out, also on YouTube |
| Listening: YouTube without captions | PASS | One Korean video, 11 cues in 51 s; translation not needed there |
| Listening: a whole 5-minute video from the start | PASS | 72 of 72 cues translated, no gap over 8 s, record complete, capture stopped at the end |
| Listening: video starting with near silence | PASS after fix | Before: the language was taken from the silence (Norwegian), so nothing was translated. After: English in 3 of 3 runs, first line placed where speech begins |
| Listening: panel in sync | PASS | While hearing: 394 of 425 samples showed the newest lines, 28 were blank because the line was not ready, and 3 showed a line that was later corrected. Afterwards: 10 of 10 positions correct |
| MP4 panel in sync | PASS | While generating: 100 samples on the right line, 25 blank before the line existed, none wrong. Afterwards: 10 of 10 |
| Chrome memory over a job | PASS | 30-minute MP4: 1.0–1.1 GB during the job, 1.66 GB peak at its start, 0.79 GB after. Listening for 5 minutes: 1.0–1.2 GB. All Chrome processes |
| Speech model: ask, download, cancel, resume, delete | PASS | Fresh profile: no request before consent; cancelled at 43% kept 6 of 7 files and the retry fetched only the missing one; Delete removed all and the next request asked again |
| Speech model offline | PASS | All requests outside the test server blocked: 25 Spanish cues recognized. Translation needs Chrome's own model, which a fresh profile does not have offline |
| Speech model files | PASS | Only the 7 pinned JSON and ONNX files were fetched, from huggingface.co and its CDN us.aws.cdn.hf.co |
| 1.0.2 features | PASS | Fresh profile: subtitle file detected, preview shows every line without times, copy, TXT export, downloaded VTT byte-identical to the original, cleared on navigation |
| `tabCapture` permission prompt, denial and revocation | NOT TESTED | Test builds grant it in advance |
| YouTube with captions | BLOCKED | YouTube sent empty caption files to the automated browser, on three videos |
| Fullscreen | BLOCKED | The automated window could not stay in fullscreen, with or without FrilSub |
| Chrome's permission prompts, denial and revocation | NOT TESTED | Needs a person; covered by unit tests only |
| Windows, Linux, Google Chrome 102, other languages | NOT TESTED | Chromium 102 results are in the #75 rows below |

### #75 acceptance runs, 2026-12-18

| Scenario | Browser | Result | Evidence |
| --- | --- | --- | --- |
| 1.0.2 features in old Chrome | Chromium 102.0.5005.0 (snapshot 992716, macOS arm64) | PASS | Fresh profile: subtitle file detected, every line previewed, TXT saved, VTT byte-identical to the original, cleared on navigation |
| Translation in old Chrome | Chromium 102.0.5005.0 | PASS | Shows "Local Chrome translation is not supported in this browser." Nothing else breaks |
| Generation in old Chrome | Chromium 102.0.5005.0 | FAIL, then PASS after fix | Before: WebM failed with `this.decoder.addEventListener is not a function` (mediabunny needs the WebCodecs `dequeue` event from Chrome 106). After: 5-minute Spanish WebM, 44 cues in 85 s, language detected; 60-second WAV, 14 cues |
| Same paths in current Chrome after the fix | Chrome 159 | PASS | MP4 55 of 55 cues translated, HLS 54 of 54, WebM 45 cues |
| Update from public 1.0.2 | Chrome 159 | PASS | 1.0.2 installed, detection turned on, then the release candidate installed over it in the same session as version 2.0.0: same extension ID, granted site access kept, `scripting` and `tabCapture` not granted until asked, subtitle preview and download work, no errors |
| YouTube without captions, listening | Chrome 159 | PASS | The previously reported video: Korean detected, 21 cues while 53 s played, panel showing them |

Not runnable here: MP4/AAC in Chromium 102 (the open-source build has no AAC decoder), Google Chrome 102 itself, and tab listening in Chromium 102 (the automation cannot press the toolbar button there).

A restart-only file swap from 1.0.2 to the candidate, with both manifests at the same version, kept running the 1.0.2 background script. That is an artefact of replacing an unpacked folder on disk; a store update installs a new version and was simulated with an in-session update instead.

Peak memory across all Chrome processes was 2.0 GB during the 30-minute run and 2.3 GB at most in the other runs. An idle Chrome with the test page used about 1.2 GB.

### Speed and job runs, 2026-12-19

Same machine and Chrome as above. Tested code: `ce8ef27`, package SHA-256 `d189ee6f185f4ee05331a450f90c930eba6b08cc7c551a12b1cfc248f45ec264` (7.08 MB). Local test pages, one run each unless noted, permissions granted in advance in a copy of the manifest. The speech model was already stored.

| Scenario | Result | Evidence |
| --- | --- | --- |
| MP4, 5 min | PASS | First cue 5.6 and 5.8 s, first translation 5.9 and 6.0 s, finished in 37.0 and 37.5 s (two runs). `main` before this work (`5822759`): 14.8 s, 21.3 s and 89.1 s, measured once on the same day |
| MP4, 30 min | PASS | First cue 4.2 s, 356 of 356 cues translated in 164 s |
| MP4, 60 min | PASS | First cue 4.3 s, 711 of 711 cues translated in 341 s |
| Started at 2:30 of a 5-minute MP4 | PASS | Cue at the playhead after 4.0 s |
| HLS and DASH, 5 min | PASS | Finished in 33.5 s and 39.2 s |
| WebM, 5 min, Spanish | PARTIAL | Recognized in 16.9 s. Not translated: that Chrome language pack was not installed |
| Listening, player without a file | PASS | First cue after 8.1 s; later cues about 2 s after the words (median) |
| Looping video, listening | PASS after fix | Before: the job never ended. After: a 19-second video ends at 26 s with 8 of 8 cues translated, a 4-second one at 8 s |
| Popup closed during a job | PASS | Job finished; reopening shows the result |
| Background worker stopped during a job | PASS | Stopped at 9 cues; the job finished with 53 of 53 translated |
| Cancel, then resume | PASS | 9 cues kept, finished with 52, none repeated, no Cancel button left over |
| Navigation and tab close during a job | PASS | Job and cues cleared, background tab closed |
| Pause and play while listening | PASS | Says to play the video, shows no spinner while paused, continues on play |
| Existing captions beside audio | PASS | Generate uses the page's captions without speech recognition, then offers making subtitles from audio |
| Memo after reopening the popup | PASS | Kept |
| Speech model deleted during a job | PASS | The running job finished with 53 cues; the next one asked again, downloaded and finished |
| Cancelled model download | PASS | Stopped at 22 MB, continued from 24 MB |
| Permission prompts, denial and revocation; real video sites; other computers; Chrome 102–158 | NOT TESTED | Not repeated for this code. Denial and revocation are covered by unit tests only |

**Cost of updates in long jobs.** Popup and panel were both open. Total processor time over the whole job:

| | 30 min | 60 min |
| --- | --- | --- |
| Background script | 1.0 s | 2.9 s |
| Web page with the panel | 0.4 s | 0.7 s |
| Writes to session storage | 159, 10 MB | 303, 39 MB |
| Tasks over 50 ms that could block the page | none | none |
| Peak memory, all Chrome processes | 2.4 GB | 2.4 GB |

The written amount grows faster than the length of the video, because every update carries the whole track. At under 1% of the job's time this is not worth a second update format, so updates keep sending the whole track. Look at it again if the 2-hour limit is raised.

### Work without a visible tab, 2026-12-19

Chrome 159.0.8154.60 on the same machine, on mains power, unless another version is named. Tested code: `3b45ee5`, package SHA-256 `6be04dcd890e245c89d2e729a8939aaaa39f8296acf6fd6486fdaa30a65c57dd` (7.08 MB). One run each unless noted. Permissions were granted in advance in a copy of the manifest, except in the rows marked "real manifest".

| Scenario | Result | Evidence |
| --- | --- | --- |
| MP4, 5 min | PASS | First cue 3.8 and 3.9 s, 53 cues finished in 27.0 and 27.5 s. With the background tab, in the same session: 4.3 and 3.9 s, 26.2 and 27.2 s (two runs each) |
| MP4, 30 min | PASS | 356 of 356 cues translated in 164 s, peak memory 2.3 GB |
| MP4, 60 min | PASS | 711 of 711 cues translated in 337 s. Memory stayed at 1.9–2.1 GB, peak 2.4 GB. No task over 50 ms in the web page |
| No tab opened, document closes when idle | PASS | In every run on Chrome 116 and 159 |
| Popup closed, service worker stopped, cancel and resume, navigation, tab close, pause and play, captions first, memo, model deleted | PASS | 9 of 9 |
| Offscreen document closed during a job | PASS | Error shown after 0.1 s, no spinner left, restart finished all 53 cues |
| Listening: sound during and after | PASS | Tab audible while captured; released and unmuted afterwards |
| Listening: another video takes over | PASS | Capture stops, a short clip's cues are dropped, and the user is asked to start again |
| Listening with the toolbar popup closed afterwards | PASS | Continues, and is released on navigation |
| Fresh profile: speech model | PASS | Nothing stored or captured before consent; the popup opened by itself for a request from the panel |
| Fresh profile: translation model | PASS | Spanish to Korean. The language pack stayed "downloadable" until "Download model & translate" was pressed in the toolbar popup, then 18 of 18 cues were translated |
| Offline after both downloads | PASS | All servers except the test page blocked: 18 of 18 cues recognized and translated; listening works too |
| Popup closed during the model download for listening | PASS | Says a click is needed; one more click works (3 of 3) |
| Video, captions or player frame from another server | PASS | 4, 2 and 4 cues when checked |
| Update from 1.0.2, real manifest | PASS | Same extension ID, only `offscreen` added, no optional permission granted. With site access granted before: kept |
| `tabCapture` revoked while listening, real manifest | PASS | Job gone within 0.5 s, document closed within 4 s, detection OFF |
| Site access revoked while generating, real manifest | PASS | Document closed, detection OFF |
| Listening permission prompt not answered, real manifest | PASS | No job, no capture, the video keeps playing. **Pressing "Deny" or "Allow" needs a person** |
| 1.0.2 features | PASS | Subtitle file detected, previewed, edited, copied and saved as TXT; VTT identical to the original; cleared on navigation |
| YouTube without captions, the previously reported video | PARTIAL | First cue after 6.7–6.8 s, 15 cues. YouTube's player then stopped with "Something went wrong" after about 40 s; it did the same in Chrome without any extension. The capture ended and the cues were kept |
| YouTube: an advert, or a click on another video | PASS | Capture stopped each time and did not start again for the new video |
| YouTube: next video by autoplay | BLOCKED | The player stopped with the same error first. Passed on local test pages |
| Wikimedia Commons, WebM with captions | PASS | Used the captions, 45 of 45 translated in about 1 s |
| archive.org, 9-minute MP4 in Shadow DOM | PASS | Its caption file was empty, so speech was recognized. First cue after 35 s from a slow server; run for 110 s, not to the end |
| Chrome 115 and Chromium 102 (background tab) | PASS | Generation, listening and existing captions; the tab closes when idle. Translation is not available in Chromium 102 |
| Chrome 116 (offscreen document) | PASS | Generation with the first model download, listening, existing captions |
| Windows, Linux, ChromeOS, other computers, Chrome 103–114 and 117–158 | NOT TESTED | |

See [OFFSCREEN_DECISION.md](OFFSCREEN_DECISION.md) for why the popup asks for the tab's sound, and for a risk in Chromium 102.

### Direct reading, 2026-12-20

Chrome 159.0.8154.60 on the same machine, on mains power, unless another version is named. Final code: `e024c8b`, package SHA-256 `cc1ea7bc32fb56e6bad5443209c42f695b0dd5aeeeb646d0e1764b9a5a2acfd8` (7.09 MB), version still 1.0.2. The runs below are from `8e6163d`, which differs only in the level below which sound counts as silence before a cue. After that change, cue texts and times on four test pages and the 1.0.2 features were checked again. Rows marked `06168a3`, `247db51` or `46817cd` ran on earlier commits of the same work and were not repeated; `06168a3` differs also in how the end of a job is reported. "Before" is `main` at `83eccf8`. Local pages with public-domain speech, one run each unless noted, speech model already stored, permissions granted in advance in a copy of the manifest unless marked "real manifest". The screen was locked, so Chrome was told to keep drawing hidden windows.

**Finding and reading the sound.** The player is a `blob:` player except in the first three rows. "Read" is what FrilSub loaded from the server.

| Page | Before | After | First cue | Finished | Read |
| --- | --- | --- | --- | --- | --- |
| MP3 in `<audio>`, 2 min | Direct | PASS, direct | 3.7 s | 11.6 s | 1.8 MB |
| MP4, 5 min | Direct | PASS, direct | 3.7 and 4.1 s | 26.2 and 27.4 s | 18.5 MB |
| MP4 without a file extension, 5 min | Direct | PASS, direct | 3.8 s | 26.5 s | 18.5 MB |
| HLS with sound in the video, 5 min | User picks the file | PASS, direct | 3.0 s | 28.8 s | 21.3 MB |
| HLS with separate sound, 2 languages | User picks 1 of 3 files | PASS, sound only | 2.9 s | 12.6 s | 2.1 MB |
| The same, Spanish playing, English default | English subtitles | PASS, Spanish subtitles | 3.0 s | 15.0 s | 1.7 MB |
| HLS address without an extension, 2 min | Not compared | PASS, direct | 2.9 s | 12.8 s | 2.2 MB |
| DASH, separate sound, 5 min | User picks the file | PASS, sound only | 2.9 s | 34.3 s | 4.4 MB |
| DASH, English playing, Spanish listed first | Spanish subtitles | PASS, English subtitles | 3.0 s | 15.7 s | 2.2 MB |
| DASH, sound in one file (two layouts) | Refused | PASS, direct | 2.9 and 3.8 s | 13.2 and 13.5 s | 2.2 and 1.8 MB |
| File held by the page, WebM, 2 min | Listening only | PASS, direct | 5.5 s | 16.6 s | None |
| The same, with a strict content policy | Listening only | PASS, direct | 5.5 s | 16.3 s | None |
| Video beside an advert and background music | User picks 1 of 3 files | PASS, the video's sound | 2.9 s | 13.1 s | 2.1 MB |
| Stream that cannot be found | Listening | PASS, listening offered after 0.1 s | – | – | None |
| The same, another audio file on the page | Listening | PASS, the user picks the file or listening | – | – | None |
| HLS with AES-128, live HLS | Refused, then listening offered | PASS, refused only | – | – | Manifest |
| Page with valid captions | Captions | PASS, captions, no speech model | 0.1 s | 0.2 s | Captions |
| Thumbnail WebVTT beside a stream | Not used as captions | PASS, not used as captions | – | – | – |

**Speed and memory against `main`,** run in turns under the same conditions (`06168a3`):

| | Before | After |
| --- | --- | --- |
| MP4, 5 min, finished (average of 3) | 28.4 s | 28.4 s |
| MP4, 30 min, finished | 197 s | 180 s |
| MP4, 30 min, peak memory of all Chrome processes | 2.1 GB | 2.2 GB |
| Words recognized wrongly, 4 min of English against the book | 6.3% | 6.3% |

- Both builds were a little slower than on 2026-12-19 (27 s and 164 s), because other programs were running. Quieter runs of the new code earlier that day took 163 s for 30 minutes and 331 s for 60 minutes, with all cues translated and peaks of 2.0 and 2.1 GB (`247db51`, which differs in cue starts and frame discovery).
- Word errors were 7.2% for HLS and 6.7% for DASH. Speech begins at 8.2 s in this recording: the first HLS and DASH cue started at 0 s before and starts at 4.6 s now (`e024c8b`). On four pages with 182 cues, only these two starts changed.
- Started at 2:30 of a 5-minute MP4, the cue at the playhead came after 3.6 s (`06168a3`). The existing order of work met this, so it was not changed.

**Real websites** (`06168a3` unless noted). Results apply to these pages on this day, not to the sites in general.

| Page | Result | Evidence |
| --- | --- | --- |
| hls.js demo, 10 min 34 s | PASS | Read directly, first cue 4.7 s, finished in 36.8 s |
| DASH-IF multi-audio sample, 12 min 14 s | PARTIAL | Read directly, first cue 9.9 s, 8 min 40 s covered after 2 min |
| TED talk, 19 min | PASS after fix | Before: "Generate subtitles" never answered, because an advert's frame did not. After: 427 caption cues read after 1.7 s, translated after 8.6 s |
| Wikimedia Commons, 3 min | PASS | Used the captions, 60 of 60 translated (`46817cd`) |
| Vimeo, one protected video | PASS | Refused as protected, its 4 caption files listed (`46817cd`) |
| YouTube without captions | PARTIAL | Listening offered after one press of "Generate subtitles". Listening itself was not repeated; see 2026-12-19 |
| archive.org, 9-minute MP4 | PARTIAL | The file was found and the job started. Not run to cues, because this test profile had no speech model |

**Everything else:**

| Scenario | Result | Evidence |
| --- | --- | --- |
| First generation with the model download, Chrome 115 and 116 | PASS after fix | Before: in several runs with both browsers working at once, finished cues were replaced by "Processing stopped unexpectedly". After: 8 of 8 runs under the same conditions, 18 cues each |
| Listening and existing captions, Chrome 115 and 116 | PASS | Tab audible again afterwards |
| Generation with the model download, listening, existing captions, Chromium 102 | PASS | Each in its own browser start. Chromium 102 can freeze with two extension windows open; see [OFFSCREEN_DECISION.md](OFFSCREEN_DECISION.md) |
| Popup closed, service worker stopped, cancel and resume, navigation, tab close, pause and play, captions first, memo, model deleted | PASS | 9 of 9 |
| Offscreen document closed during a job | PASS | Error shown after 0.1 s, cues kept, restart finished |
| Listening, and another video taking over | PASS | Capture stopped, sound restored, the user is asked to start again |
| Listening with the toolbar popup closed afterwards | PASS | Continues, and is released on navigation |
| Video, captions or player frame from another server | PASS | 3 of 3 |
| Offline after both downloads | PASS | 18 of 18 cues recognized and translated; listening works too |
| 1.0.2 features | PASS | Preview, edit, copy and TXT; VTT identical to the original; cleared on navigation (`e024c8b`) |
| Update from 1.0.2, real manifest | PASS | Same extension ID, granted site access kept (`06168a3`) |
| `tabCapture` or site access revoked during a job, real manifest | PASS | Job and document gone, detection OFF (`06168a3`) |
| Listening permission prompt not answered, real manifest | PASS | No job, no capture (`06168a3`) |
| No saved model or capture before consent, fresh profile | PASS | 3 of 3 (`247db51`) |
| Pressing "Allow" or "Deny" in Chrome's own prompts; fullscreen; YouTube listening for 5 minutes and autoplay; Windows, Linux, ChromeOS, other computers, other Chrome versions | NOT TESTED | Needs a person |

### Playback first, 2026-12-20

Chrome 159.0.8154.112 on the same machine (Apple M2, 8 GB), with other programs running. "Before" is `main` at `1714bca`; both builds carry the same local diagnostics (`pnpm build:diagnostics`, never part of the package) and ran in turns. Local pages with public-domain or synthetic speech, speech model stored, permissions granted in advance in a copy of the manifest. Few runs each, so ranges are given instead of tail values unless stated. The figures for directly read media come from earlier states of the same work; only the length of pieces while listening changed after them. The word errors before are those from the section above. These numbers describe this computer and these pages only.

**Where sound comes from.** Checked before anything was changed, because a media address on the page is not yet readable sound.

| Page | Route | Read ahead of playback |
| --- | --- | --- |
| MP4, HLS, DASH, paused at the start | Direct | Yes, the whole recording while paused |
| MP4 whose own address looks like a stream part | Before: listening only. Now: direct | Yes |
| YouTube without captions, one 19-second video | Listening, after the user asks for it | **No.** Only sound that has played |

**Jumps in directly read media,** from the jump to the first cue at the new position, two rounds:

| | Before | After |
| --- | --- | --- |
| MP4, not yet recognized | 1.7–4.2 s, only with the floating panel | 1.6–2.4 s, with or without it |
| HLS, not yet recognized | 2.7–5.6 s, only with the floating panel | 1.6–2.7 s, with or without it |
| Already recognized | – | 3–80 ms |
| Ten quick jumps | – | About 2.1 s after the last one; two recognitions given up |
| First cue after the start, MP4 | 3.8–4.2 s | 3.2–3.4 s |
| First cue after the start, HLS | About 3.05 s | About 3.1 s |
| Words recognized wrongly, real English, MP4 / HLS / DASH | 6.3 / 7.2 / 6.7% | 5.4 / 5.6 / 6.1% |

The first translated cue followed 0.1–0.35 s after the original one.

**Listening,** 100 seconds with five jumps, two runs each, from the last word of a cue to the cue:

| | Before | After |
| --- | --- | --- |
| Median | 2.2 and 2.4 s | 2.0 and 2.1 s |
| 90% within | 4.6 and 4.7 s | 4.0 and 4.3 s |
| Longest | 5.3 and 5.4 s | 4.4 and 4.5 s |
| First cue after a jump that is not followed by another | 6.4–7.8 s | 5.4–6.6 s |

The aim of 1–2 seconds is met by about half of the cues. Shorter pieces would be faster but get more words wrong. Ten minutes of real English speech, cut by the rule for listening:

| A piece ends at a pause after | or at a quiet point after | Words wrong | Average piece |
| --- | --- | --- | --- |
| 3 s | 7 s | 11.8% | 2.9 s |
| **4 s (now)** | **8 s** | **9.6%** | **3.9 s** |
| 5 s (before) | 10 s | 9.2% | 4.9 s |
| 12 s | 15 s | 6.0% | 12.0 s |

**Length of a window in directly read media,** synthetic speech, characters recognized wrongly and typical time for one window:

| Window | Time | English | Korean | Japanese | Spanish |
| --- | --- | --- | --- | --- | --- |
| 5 s | 1.1–1.3 s | 0.1% | 3.3% | 12.3% | 3.5% |
| 12 s | 1.4–2.6 s | 0.1% | 2.8% | 8.5% | 0.9% |
| 25 s | 2.5–3.8 s | 0.1% | 2.6% | 11.4% | 0.3% |

Windows of 3 s cut in the middle of speech failed badly (Korean 153%), so the shortest planned window is 6 s, and longer ones follow as soon as there is time. Synthetic voices are clearer than real ones; the Korean and Japanese figures only compare window lengths.

### Finished parts kept, 2026-12-20

Same machine and conditions as above, with the code of the pull request that adds this section. One run per line unless stated. "Before" is `main` at `1714bca`.

**Jumps into parts not yet recognized,** seven per run. A run made its next jump 0.4 s after the cue for the last one appeared.

| | To the first cue | Note |
| --- | --- | --- |
| MP4, two runs | 1.4–1.9 s | |
| MP4, a third run | 2.6–5.3 s | One recognition took about twice as long as in the other runs. The same build and the build without this change were back at 1.4–1.9 s right after, so other programs are the likely cause |
| HLS | 1.4–1.5 s | Before: no cue within 30 s for a jump to 3:20, 7.8 s for one to 4:40 |
| DASH | 1.5–1.7 s | Before: 21.5 s and 5.9 s for the same jumps |
| All 35 jumps | Median 1.6 s, 90% within 4.5 s, longest 5.3 s | The slow run is included |
| Already recognized, five jumps | 5–16 ms | |
| Ten jumps, 0.2 s apart, MP4 / HLS / DASH | 1.5 s after the last | Five recognitions up to that cue, with the one at the start |

"Before" ran without the floating panel, where `main` does not follow the viewer.

| | Result |
| --- | --- |
| Whole MP4 of 5 minutes, two runs each in turns | First cue 4.3 and 4.8 s before, 3.1 and 3.3 s now; finished after 29.2 and 32.7 s before, 25.7 and 27.7 s now |
| Words recognized wrongly, real English, MP4 | 4.8%; 5.2% while the video plays at double speed |
| Listening, 100 s with five jumps | Median 1.8 s, 90% within 3.4 s, longest 4.3 s |
| Listening at 1.5 times the speed, 70 s | Median 1.9 s, 90% within 4.4 s, longest 6.3 s; the delay did not build up |
| MP4 of 60 minutes with the floating panel | 382 s, 703 cues, all translated. Memory of all browser processes 1.6 GB after half a minute and 1.1 GB near the end, highest 1.8 GB. No long task on the page |

**Keeping, going on and exporting,** real Chrome, permissions granted in advance:

| Checked | Result |
| --- | --- |
| Export while subtitles are being made | 11 cues in order, none empty, file name marked `partial`, note with the finished time |
| "Finish the rest first" | One file with all 55 cues when the job ended |
| Processing document lost, then resumed | 20 cues kept and shown at once, none of their parts recognized again, 55 at the end, none twice or missing |
| A cue edited before the rest was made | Edit kept and translated, recognized text kept beside it |
| Floating panel after a jump | "Generating subtitles…" in a part not yet recognized, text after 2.0 s; the stored text at once in a finished part |
| Export while listening | Only the 20 s heard, marked `partial`; finishing the rest is not offered |
| Popup closed, cancel and resume, navigation, tab closed, pause while listening, background worker stopped | Passed |
| Chromium 102, Chrome 115 and 116: subtitles with the first model download, listening, existing captions | Passed |

Found and fixed on the way: progress stood still after Chrome restarted the background worker, and quick typing in the cue editor could lose letters. Both were in `main` too.

Lint, types, tests and packaging pass. Package: 7,096,308 bytes, SHA-256 `9121c81ce5b0fd54cc0b35dfda33b1479dcbd8e60b394897a40f84af23d8427f`, manifest still 1.0.2, permissions and dependencies unchanged, no diagnostics inside.

Not tested in a browser: session storage that is really full (unit tests only), Chrome's own permission prompts, and other computers and systems. Only the 19-second YouTube video above was tried, and not again with this change.

### Hearing properly, 2026-12-21

Chrome 159 on macOS (Apple M2), Whisper Base Q8, synthetic speech and sounds. "Before" is `main` at `3638895`. The first list feeds sound to the real recognizer; the second uses the whole extension with the toolbar popup.

| Sound | Before | Now |
| --- | --- | --- |
| 14 s of music, then Korean | Taken for Shona, 178.9% of the characters wrong | Korean, 6.9% wrong |
| Music, applause, noise, bangs, no speech | Invented sentences | No subtitles |
| Speech at -50, -56 and -62 dB | "No speech" | Recognized |
| Clear Korean speech | 4.4% of the characters wrong | 3.6–4.1% wrong |
| English recordings, 309 words | 12.0% of the words wrong | 5.5% wrong; too few words to claim more than "not worse" |

| In the browser | Before | Now |
| --- | --- | --- |
| Music, Korean, music, Korean | Wrong language, meaningless text | All 8 sentences, nothing during the music |
| Popup while listening | Opened by itself after about 22 s and took the focus | Stayed closed; the panel's Translation tab offers it |
| Page that loads its live broadcast again on focus | Listening ended after about 2 s, no subtitles | Subtitles in 3 of 3 runs |

Known limits: remarks of a second or two in loud music are often left out, a part that mixes two languages can be lost, and long chants count as repetition.

Run again with this change and passed: listening to a video that cannot be read, a video taken away out of focus, a framed player, resuming, and broadcasts with and without a growing length. The translation of remarks in another language came last: after it, only the unreadable video, music and speech in turns, and the broadcast with a growing length were run again, and the remarks themselves only in unit tests. With the approved reload exception back, the reloading page and the two other kinds of broadcast were run again too. Package: 7,107,663 bytes, SHA-256 `56a16817ac66bf4f289c5531c6a5394e8f2d16db9a977f8f760b63ff765817f6`, built on top of the dependency updates of #151, manifest still 1.0.2, permissions unchanged. The browser runs above used the same code before those updates. After them, only the popup was opened again, as a page, and showed the same as before without errors; the toolbar popup could no longer be opened in the test browser, not with the earlier build either.

Not tested: real sites, other computers and systems, and sound other than the kinds above.

### Final media validation and two-action UX, 2026-12-23

Google Chrome 159.0.8154.113 on macOS (arm64), production MV3 extension build (`.output/chrome-mv3`, version still `1.0.2`, `minimum_chrome_version: "102"`, permissions and runtime dependencies unchanged, zero remote CDN URLs).

| Checked | Result | Evidence |
| --- | --- | --- |
| Automated validation, ownership, cache identity, Settings & reload-recovery suite (`pnpm test`) | PASS | 56 test files, 443 tests passed, including `tests/media-validation-ownership.test.ts` and `tests/two-action-settings-recovery.test.ts` |
| Static checks & packaging (`pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm zip`) | PASS | Zero lint errors/warnings, strict TypeScript clean, zero jsDelivr CDN strings in `.output/chrome-mv3`, `THIRD_PARTY_NOTICES.txt` verified |
| Production extension load & manifest check in Chrome 159 | PASS | MV3 service worker active; `permissions: ["storage","activeTab","offscreen"]`; `optional_permissions: ["webRequest","scripting","tabCapture"]`; zero granted host origins on fresh install |
| Popup header & Settings view in Chrome 159 | PASS | Settings icon replaces standalone floating-panel toggle (2 header controls total); model status/size/delete moved out of popup footer into Settings; first-use activation disclosure prominent |
| Settings persistence, passive Translator capability & zero passive model downloads in Chrome 159 | PASS | Fixed target language persisted to `chrome.storage.local` and cleared cleanly; `Translator.availability({ en -> ko })` reported `downloadable` passively; `0` Hugging Face network requests on install/open/Settings check; auto-reload recovery defaults OFF |
| Synthetic media fixtures in Chrome 159 (MP4, video-only MP4, standalone M4A, wrong-duration MP4, `<track>` captions + chapters, Resource Timing, ordinary Blob & SPA blob swap) | PASS | Real Chrome decoded 8.2 s MP4 and M4A, measured 1.4 s wrong-duration MP4, rejected video-only MP4, observed `<track>` + 6 VTT resources via Resource Timing, read ordinary Blob via 206 (`80,740` bytes), and observed SPA blob URL replacement |

Not tested interactively in Chrome without bypassing Chrome's native permission prompts (requires manual human QA in `#75` with real user clicks on Chrome's optional permission dialogs): granting/denying/revoking `webRequest`/`scripting`/`tabCapture`, live Whisper model download/delete/regeneration and STT inference on the updated two-action UI, live Chrome Translator model download and overlay rendering, live tab-listening fallback on YouTube or DRM/live pages, and interactive reload recovery on live websites. Do not claim YouTube direct-audio support from tab listening.

### Playback experience and performance, 2026-12-24

Commit `1f514af` (PR #157) against `main` at `7cf8a65`. Google Chrome 159.0.8154.113, macOS (arm64), Apple M2 with 8 GB, production build, version still `1.0.2`. Synthetic speech with known line times unless noted. The test copy's manifest had site access and permissions granted beforehand, the popup was opened by script, and a Chrome testing switch allowed tab sound without a toolbar click.

Speed, with the speech model and language pair already on the computer:

| Measured | Result | Target |
| --- | --- | --- |
| Captions, first translated line | median 0.16 s, slowest 0.44 s (7 videos in a row) | 1–2 s |
| Same on `main` | 0.43–0.47 s in 3 of 5 videos; 2 of 5 were not translated within 15 s | |
| MP4 without captions, first translated line | median 2.8 s, slowest 2.8 s (5 runs) | about 5 s |
| Same on `main` | median 2.7 s, slowest 2.9 s (5 runs): no difference | |
| HLS, DASH, MP4 in same-origin, cross-origin and nested frames | 2.9–3.0 s (one run each) | about 5 s |
| Jump to a translated line | median 5–8 ms, P95 12–13 ms (30 jumps each in a caption and a speech job) | 100 ms |
| Jump to a line not translated yet, 75-minute captions | 0.13–0.21 s (4 jumps) | |
| Jump to speech not recognized yet, 30-minute MP4 | median 1.4 s, slowest 2.2 s (6 jumps) | |
| Look-ahead after 14 s of playback | about 2 minutes of finished subtitles | 30–60 s |
| Listening, first translated line | 5.7–8.0 s (3 runs) | |
| Listening, how far lines are behind | median 3–4 s, P95 6 s; at 1.5x with a jump 6 s and 10 s of video time | |

Timing error is separate from this delay. Cues from files start 0.12–0.15 s early at the median, at most 0.5 s at P95. While listening they start 0.3–0.5 s early at the median, because the model places a sentence in the pause before it; the captured sound itself was placed within 60 ms. These medians hid single sentences that were seconds early; see "Subtitle timing, 2026-12-27".

Where the time goes for speech: loading the model 0.65 s, language detection 0.84 s, the first recognition 1.07 s, the first translation 0.05 s. In 16.7 s of translating 1,097 lines, the page used 0.2 s of processor time, the offscreen document 0.03 s and the service worker 1.4 s, part of it the measurement itself. Cue scans, sorting, native cues and drawing are therefore no bottleneck, and nothing was changed there. The service worker writes the whole state with each update (50 MB in that job); this delays nothing the viewer sees, so updates still carry the whole track.

| Checked | Result | Evidence |
| --- | --- | --- |
| Fullscreen, 13 page layouts | PASS after fix | `main` showed nothing in 4 of them: hostile player styles, a player that removes unknown children, two shadow tree layouts |
| Fullscreen before FrilSub was opened, in the page and in a frame | PASS | Subtitles in the fullscreen player, back in the page afterwards |
| Six entries and exits | PASS | 1,702 frames during speech, none without its subtitle |
| Fullscreen during speech recognition and listening | PASS | Same job, exactly one display in all 72 samples, also as a native track |
| Quick changes; another frame fullscreen; service worker stopped meanwhile | PASS | No moment with two panels, no panel in the other frame, panel goes on |
| 0.5x, 1x, 1.5x (listening), 2x | PASS | MP4: subtitles during 99% of speech after the first translation. HLS and DASH: 87–88% in the first 14 s, because the second part came about 1 s after the first line. Listening at 1.5x with a jump: 80% |
| English to Korean, Korean to English, found automatically | PASS | Also with an unknown source and the model ready |
| Translation model needing a click | PASS | One control; the same job went on, first line 0.7 s after the click |
| Video in the viewer's language | PASS after fix | Original shown, nothing translated |
| Next video after a cancelled translation | PASS after fix | `main`: 0 of 15 lines. Now 15 of 15 |
| MP4 of 75 minutes | PASS | 1,069 cues, all translated, in 391 s. Extension memory rose to about 850 MB in the first minutes, stayed there (peak 885 MB) and was 171 MB after the end. No long task on the page |
| Offline after both downloads | PASS | Every other address blocked: 2.8–2.9 s to the first translated line |
| Original caption file | PASS | Listed on its own; the download is byte for byte what the server sent |
| Settings, language pair ahead of time | PASS | Japanese to English, 2.8 s after the click |
| YouTube, listening and fullscreen | PARTIAL | 11 cues, first translated line after 13.4 s; the panel moved into YouTube's player and back. YouTube's player then stopped with "Something went wrong", as it did earlier without any extension |
| YouTube with captions | BLOCKED | YouTube sent empty caption files to the automated browser again |

`requestVideoFrameCallback` is not used: it fires once per video frame, 200 ms apart in the 5-frames-per-second test files, and not for sound alone, while drawing per screen frame already follows a jump within 13 ms.

If detection is turned on only after a video in a frame has loaded, its file is not found and FrilSub offers to listen; reloading the page helps. `main` does the same.

Not tested: Chrome's own permission prompts and a real toolbar click, YouTube with captions, a live broadcast, adverts and quality changes with this commit, listening for longer than a minute, other real sites with this commit, other computers and systems, and Chrome versions before 159.

### One panel only, 2026-12-24

Production build of the regression fix, Chrome 159 on macOS, Apple silicon, synthetic media, models already on the device. A script logged every panel in every frame on each drawn frame, and asked every frame for its panel controller.

What went wrong, reproduced with `main` after #157 and #158:

- **Two panels that stay.** Updating or reloading FrilSub cuts the open panel off from it, but it stayed on the page and put itself back when removed. Opening FrilSub again added a second panel. Both stayed visible, in fullscreen and afterwards, and only the new one followed a new language. The two different languages were a consequence, not the cause.
- **Two panels for a moment.** When a player in a frame left fullscreen, the page showed its own panel at once, with what it knew from before, while the frame's was still being closed: about 20 ms each time, and up to 49 ms with Korean and Japanese side by side after a language change in fullscreen.

| Checked | `main` | Now |
| --- | --- | --- |
| FrilSub reloaded with a panel open, opened again, fullscreen and back | 2 visible panels throughout | 1 |
| 10 entries and exits in a frame, a nested frame, the page and a wrapper around the frame | about 200 ms with two panels in the frames | 0 ms in all four |
| Korean to Japanese in fullscreen, then exit | 59–66 ms with both languages | 0 ms, Japanese |
| Another language right after exit, 12 times | 12 of 12 kept, 586 ms with two panels | 12 of 12 kept, 0 ms |
| 8 entries and exits as fast as possible, each layout | not measured | 1 panel, 0 ms with two |

| Checked with the fix | Result | Evidence |
| --- | --- | --- |
| Service worker stopped 5 to 250 ms into entering and 2 to 60 ms into leaving, 10 different moments | PASS | 1 visible panel each time, never two; at most 0.5 s without one |
| Panel moved and widened in the fullscreen frame | PASS | Same place and width on the page afterwards |
| The page itself makes the frame fullscreen | PASS | Panel in the frame, back afterwards |
| Native video fullscreen, in the page and in a frame | PASS | No panel, one FrilSub track with 15 cues; the track is off and empty afterwards, the page's own track untouched |
| Fullscreen five times during speech recognition and translation, language changed in the third | PASS | One job throughout, 2 to 22 cues, 0 ms with two panels |
| Closed in fullscreen; opened again after exit | PASS | 0 panels and 0 controllers after closing, 1 after opening |
| Another player chosen in the popup during fullscreen | PASS | The old frame's panel is closed. None is shown while that frame still fills the screen, because its player is no longer the chosen one; 1 panel after exit |
| Clicks sent to the covered panel of the page | PASS | Language and view unchanged |
| Player replaced in fullscreen; navigation from fullscreen | PASS | 1 panel; 0 after navigation, 1 after opening |
| Fullscreen, 13 page layouts; six entries and exits | PASS | As before; 1,702 frames during speech, none without its subtitle |
| Fullscreen during speech recognition and listening in the page | PASS | Same job, one display in all 72 samples |
| Jumps in 75-minute captions | PASS | Translated positions: median 7 ms, P95 9 ms |
| Popup: original VTT and TXT, copy, and SRT, VTT and TXT of the translation | PASS | Copy filled the clipboard; the translation has 15 cues as SRT and as VTT; each file has its language in the name |

After leaving fullscreen in a frame, the page's panel is back after a median of 60 ms, at most 110 ms (12 exits); `main` showed it at once, but outdated. The time until the panel is there in fullscreen is the same as on `main` (median 183 and 180 ms).

A choice made in the frame's panel in the few milliseconds between the end of fullscreen and its closing is not taken over (8 of 8 scripted attempts); the panel that stays shows the language in use. When a player's frame is loaded again, Chrome reports the tab as loading and the panel closes, as on `main`.

Not tested: real sites, Chrome's own update of an installed copy (a reload was used instead), other systems and Chrome versions before 159.

### Language control, translation models and text editor, 2026-12-27

Google Chrome 159.0.8154.113 on macOS (arm64), build of the branch `feat/v2-multilingual-language-control`, clean profiles, synthetic pages and texts. The popup was opened as an extension page at 360 px and driven with synthetic key and mouse events. For the video checks, a copy of the build had the optional permissions granted in its manifest, because Chrome's permission prompt cannot be clicked by a script; the shipped manifest is unchanged.

| Checked | Result | Evidence |
| --- | --- | --- |
| Looking up nine pairs in Settings | PASS | en→ko, ko→en, ja→ko, es→ko, de→en, fr→ja and ar→en downloadable, ur→en unavailable, ko→ko the same language; nothing downloaded by looking |
| Download by its button, and cancel | PASS | The seven pairs became ready; a cancelled pair was downloadable again |
| Translation in the text editor with detection OFF | PASS | All seven pairs gave text in the target language; quality was not measured |
| Shift + Enter, Enter, Escape, typing, pasting and deleting on the translation, late results, reuse of a translation | PASS | Original and caret kept; one translator session for unchanged text |
| Hangul composition, simulated through the debugger | PASS | No translation while composing, no added line break; a real input method was not used |
| Pair without a model, unavailable pair, same language | PASS | Original stays readable, with the reason or the download question |
| VTT and SRT detection, de→en subtitles, popup and floating panel in step | PASS | Languages changed in either appear in the other; seeking, fullscreen and closing work |
| Video selector | PASS | None for one video or one playing of two; shown for two paused videos |
| English, Korean and Japanese popup and Settings | PASS | One toolbar row at 360 px; changing the display language kept the languages of the subtitles |

Chrome reported every listed pair as directly available, so the route through English was tested only with mocks. Chrome does not offer Urdu, Malayalam, Gujarati or Punjabi here. Not tested: the toolbar's own popup window, the permission prompt, real sites, other systems and Chrome versions before 159.

### Quieter popup, first start and guide, 2026-12-27

Same Chrome, device and method as above, branch `feat/v2-first-use-guide`, in English, Korean and Japanese.

| Checked | Result | Evidence |
| --- | --- | --- |
| No permanent notice under the header | PASS | The start button's tooltip carries it |
| First start | PASS | Shows the listening notice and the model size; no job and no panel before "Start"; cancel starts nothing |
| "Start" (English) | PASS | The speech model download began; the notice was stored as accepted |
| Clear button and undo | PASS | Text emptied and restored; order is download, clear, copy on one row at 360 px |
| Guide | PASS | Does not open by itself; opened from Settings, "Back" returns there |

Not tested: listening to a tab after this change, because Chrome allows it only from the toolbar's own popup; and the question for the speech model on a later start without the model.

### Subtitle timing, 2026-12-27

Google Chrome 159.0.8154.113 on macOS (arm64), Apple M2 with 8 GB, diagnostics builds of `main` at `fcab8b5` and of the branch `fix/v2-cue-sync`, with permissions granted in the test copy's manifest. Synthetic voices reading 26 sentences per file, with pauses of 0.12 to 2.5 s and known sentence times. These four files were not used to tune the method. "Early" is the time a cue appears before its first word.

| File read ahead | Within 0.3 s, before → after | More than 1 s early | Largest error |
| --- | --- | --- | --- |
| Korean | 24 → 26 of 26 | 1 → 0 | 5.96 → 0.11 s |
| English | 23 → 25 of 26 | 0 → 0 | 0.72 → 0.49 s |
| English over tones and noise | 8 → 26 of 26 | 13 → 0 | 10.49 → 0.10 s |
| Japanese | 20 → 26 of 26 | 5 → 0 | 7.34 → 0.11 s |

| Checked | Result | Evidence |
| --- | --- | --- |
| Subtitles gone after the last word | PASS | P90 1.5–8.2 s before, 0.4 s after |
| Panel during playback, English over noise, logged at every frame | PASS | From the second sentence on, up to 2.4 s early before; 0.05–0.1 s early after |
| Recognized text | PASS | Unchanged in two recorded speeches by real people; no sentence lost in any file |
| Speed | PASS | Same time for whole files with both builds running side by side; finding the pauses takes about 1 ms per window |
| Listening to a tab | Stored times better, delay unchanged | Six sentences: up to 2.4 s early before, 0.06–0.08 s late after. A line still appears about 6 s after its first word, because a sentence is recognized only after it was heard |

One sentence in an earlier English file with noise stays 5 s early, because the model ran it together with the one before without a full stop. Not tested: real sites, films with loud music or several voices, and other languages. For the two real speeches there are no known sentence times, only the pauses in the sound.

### Review of the merged candidate, 2026-12-27

Google Chrome 159 on macOS (arm64), Apple M2 with 8 GB, production build of `abdbec7`; `frilsub-1.1.0-chrome.zip` has SHA-256 `5d4fc770b43ccceed46829eb2a56008f6d648a6e103af01a3f62e47402425366`. Local synthetic pages, English to Korean, one run each. Except for the update, permissions were granted in the test copy's manifest, and the popup was opened as a page. This does not replace #75.

| Checked | Result | Evidence |
| --- | --- | --- |
| Lint, types, unit tests, build, production dependencies | PASS | 625 tests; no known vulnerabilities; the ZIP equals the build, without source maps |
| Update from 1.0.2 in one profile | PASS | Same ID, stored settings kept, starts OFF, no optional permission, model or hidden page by itself |
| MP4 of 160 s and on-demand HLS | PASS | 40 and 30 lines, all translated; first translation after 4–6 s; right line after jumps |
| TXT, SRT and VTT of generated subtitles, TXT of the text editor | PASS | Every line present, 40 of 40 timed |
| Open broadcast | PASS | 8 translated lines in 38 s, 1 missed; nothing captured after the panel was closed |
| Encrypted broadcast (AES-128) seen before the click | PASS | Refused, nothing captured |
| The same, seen only after the click | Fixed | Was heard before; now listening ends after about 5 s with the refusal and no line |
| Captions that are turned off; a player without captions or file | PASS | Read and turned off again; heard |
| Captions, languages, panel, fullscreen, text editor, Settings | PASS | English, Korean and Japanese display language |
| Popup after a translation that Chrome does not offer | Fixed | Stayed at "Translating…" over an empty text; now shows the original and the reason |

Not tested: real sites, Chrome's own permission questions and the toolbar popup, Chrome before 159, Windows, and a recorded encrypted stream whose playlist the page asked for before detection was on. FrilSub cannot see such a playlist, so it may offer to listen.

## Maintainer decisions

Approved on 2026-12-18:

1. Tab listening for recorded video ([TAB_CAPTURE_DECISION.md](TAB_CAPTURE_DECISION.md)).
2. Keeping the silent audio output that holds background transcription at full speed (`lib/stt/background-speed.ts`). Since 2026-12-19 only Chrome 102–115 use it.
3. The store listing and privacy text above. Copy it into [STORE_LISTING.md](STORE_LISTING.md), [PRIVACY.md](../PRIVACY.md) and the READMEs only with the release, and only for features #75 confirms.

4. Downloading the Whisper Base Q8 model only when the user asks, with SHA-256 checks, local caching, cancel, delete and offline use ([LOCAL_STT_ENGINE.md](LOCAL_STT_ENGINE.md)).
5. Bundling `mediabunny` 1.66.8 under MPL-2.0, unmodified, with its licence and the address of its exact source in `THIRD_PARTY_NOTICES.txt`.

Approved on 2026-12-19:

6. The `offscreen` permission, with the background tab kept for Chrome 102–115 ([OFFSCREEN_DECISION.md](OFFSCREEN_DECISION.md)).
7. `cross_origin_embedder_policy: require-corp` and `cross_origin_opener_policy: same-origin`, for recognition on up to four threads.
8. Updates that carry the whole track. Change this only if measurements show a bottleneck.

Approved on 2026-12-22:

9. Going on listening when the same player loads its broadcast again within 5 seconds of the click, as some pages do when the popup closes. FrilSub cannot tell it from another broadcast loaded in that time. Sound heard before it is thrown away.

Approved on 2026-12-27:

10. The version number 1.1.0 for this release instead of 2.0.0.

Still open: the `offscreen`, page-memory and caption-button texts for the store and privacy policy, the tag, GitHub Release and store submission. None of them may happen without a further approval.
