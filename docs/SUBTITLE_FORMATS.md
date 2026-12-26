# Subtitle format detection

FrilSub v1 detects candidate resources from request type, HTTP status, MIME type, URL extension and known caption endpoints. Detection is distinct from parsing. Original downloads preserve the response bytes. Preview and TXT use local extraction from UTF-8 text; older encodings may require a separate viewer.

| Candidate formats | Evidence |
| --- | --- |
| SRT, WebVTT, TTML, DFXP, ASS, SSA | Dedicated extension or supported MIME alias |
| JSON3, SRV1, SRV2, SRV3 | Dedicated extension or exact format parameter on a caption endpoint |
| SAMI (SMI/SAMI), SubViewer (SBV), iTunes Timed Text (ITT), Scenarist SCC, MPsub | Dedicated extension or supported subtitle MIME alias where applicable |
| JSON, XML | Caption-related path and extension, MIME or explicit format |
| Unknown timedtext | Exact timedtext path, compatible MIME, no known format |

MIME aliases are compatibility hints, not a claim of official IANA registration for every alias. HTML, scripts, images and other incompatible media types remain excluded. A generic caption-like filename alone is not evidence. A dedicated extension or MIME is still a candidate, not proof of the body format. Legacy SAMI served as HTML is intentionally excluded; no active markup is rendered. SCC is raw timecodes/encoded caption words, not decoded dialogue.

## Deferred

- Ambiguous .sub (text SubViewer/MicroDVD vs binary VobSub), .stl (text Spruce vs binary EBU-STL), .cap and binary/image subtitles (SUP/PGS, VobSub IDX/SUB). These require validation/decoder decisions rather than blanket extension matching.
- HLS/DASH segmented subtitle tracks, embedded MP4/CEA captions and manifests; not treated as standalone subtitle files.
- SCC decoding, character encoding detection, automatic-caption rolling-window deduplication, full format conformance and live site support claims.

## References

- YouTube supported caption upload formats: https://support.google.com/youtube/answer/2734698
- FFmpeg supported subtitle formats: https://ffmpeg.org/general.html
- Example of YouTube delivery variants: https://github.com/yt-dlp/yt-dlp/issues/9371

Upload-format support is not evidence that a given website serves that format to its web player.

## Plain-text extraction

Supported subsets: SRT, WebVTT, JSON3 (including JSON with events/segs/utf8), TTML/DFXP/ITT, SRV1/2/3 and recognized transcript XML, ASS/SSA, SAMI, SBV and MPsub. Unknown candidates are tried only against recognized JSON3/XML/VTT/SRT structures. Generic JSON/XML, malformed or empty data do not become TXT. SCC is original-only. XML extraction uses a restricted text tokenizer; no DTD, external entities or markup rendering. No parser claims full specification conformance. Overlapping rolling captions may repeat; SAMI with multiple languages can include multiple tracks. Original files remain available subject to existing access checks, except confirmed non-subtitle thumbnail resources excluded below.

## Normalized timed track and serialization contract

The internal subtitle core extends the shared format parsers with a normalized timed track model (`parseSubtitleTrack`) and minimal serialization contract (`serializeSubtitleTrack`, `createUntimedSubtitleTrack`, `createDerivedTimedTrack`):

- **Timed extraction**: Covered by unit tests with synthetic fixtures for SRT, WebVTT, JSON3 (including `json` and `unknown` payloads matching those structures), TTML, YouTube XML (`srv1`–`srv3`), ASS/SSA, SAMI and SBV; also implemented for MPsub. Cues carry deterministic track-scoped IDs (`cue-<sourceIndex>`), source indices, optional source cue labels, integer `startMs`, `endMs` (`number | null` when end duration is absent in source data), text, language, and an immutable reference to original metadata and base64-encoded bytes.
- **Malformed and untimed inputs**: Invalid, reversed or out-of-range timestamps are excluded from timed cues and recorded as diagnostics without fabricating timing. XML, ASS/SSA, SAMI, SBV and MPsub files in which any cue has no readable start, tracks with no valid timestamps, and manual plain text are preserved as untimed tracks (`timing: "untimed"`) usable for TXT only.
- **Ordering and overlaps**: Overlapping cues and repeated speech are preserved with distinct cue IDs; out-of-order timed cues are stably sorted by `startMs` while keeping `sourceIndex` provenance.
- **Serialization**: TXT supports timed, untimed and time-aligned bilingual tracks. The serializer requires timed tracks with valid non-null `endMs` for SRT and WebVTT; when a file is exported, a cue without an end lasts until the next cue, at most 7 seconds. It also requires matching cue alignment in bilingual mode; WebVTT escapes `&`, `<` and `>` and collapses internal blank lines so cue boundaries cannot be injected or split.

## Non-dialogue candidates

The network detector still observes only URL/header metadata. After an explicit selection or download, the worker parses the bounded response locally. A resource is excluded only when every nonempty extracted cue is an image path with an explicit positive-size spatial `#xywh` fragment. The tab-scoped exclusion shares existing entry caps and is cleared with tab state. The badge counts visible candidates only. No referenced images are fetched. Mixed dialogue, bare image filenames/URLs, chapters, malformed files, unsupported formats and ambiguous metadata are not automatically excluded. ASS vector drawing mode is omitted from text; TTML/transcript XML metadata and head content are ignored. HLS/DASH manifests and M4S media segments are not subtitle candidates. Other unsupported or unreadable data retains its original-download path.

References: https://videojs.org/docs/framework/html/guides/thumbnails and https://aegisub.org/docs/latest/ass_tags/.
