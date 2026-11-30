# First release checklist

Target: v1.0.0, subject to implementation and verification.

- [ ] Detect authorized SRT/VTT requests, isolate tabs and deduplicate results.
- [ ] Preview subtitles, copy text, and download the original file.
- [ ] Handle unavailable, expired or unsupported subtitle requests clearly.
- [ ] Verify site permission requests, revocation, session cleanup, response size and timeout limits.
- [ ] Test parsing, state handling and failure cases with synthetic fixtures.
- [ ] Build an unpacked Manifest V3 extension and test it on authorized pages, including a cross-origin subtitle source.
- [ ] Add package lockfile, documented build/test commands and CI; pin all external Actions to full-length SHAs and configure Dependabot.
- [ ] Complete English, Korean and Japanese UI strings.
- [ ] Provide required extension icons, store listing copy and screenshots showing actual functionality.
- [ ] Finalize privacy policy and store disclosures; explain each requested permission.
- [ ] Check the ZIP contains only the required runtime files and manifest.json at its root; exclude keys and development files.
- [ ] Update READMEs, changelog and release notes.
- [ ] Submit via the Chrome Web Store developer dashboard. Do not claim publication until approved.

## Listing draft

Name: FrilSub — Subtitle Extractor

Short description: Automatically detect, extract, and view subtitles from web videos.

No AI analysis, video download or universal website compatibility claims.
