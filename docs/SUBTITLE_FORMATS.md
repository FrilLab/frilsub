# Subtitle format detection

FrilSub v1 detects candidate resources from request type, HTTP status, MIME type, URL extension and known caption endpoints. It does not parse, convert or validate subtitle body structure. Downloads preserve the original response bytes. The preview is UTF-8 plain text; older encodings may require a separate viewer.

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
- Plain-text conversion, character encoding detection, format-specific parsing and live site support claims.

## References

- YouTube supported caption upload formats: https://support.google.com/youtube/answer/2734698
- FFmpeg supported subtitle formats: https://ffmpeg.org/general.html
- Example of YouTube delivery variants: https://github.com/yt-dlp/yt-dlp/issues/9371

Upload-format support is not evidence that a given website serves that format to its web player.
