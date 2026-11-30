# Changelog

Notable changes for FrilSub. Dates use ISO 8601. Store approval and publication are reported separately from code releases.

## Unreleased

- Offer optional all-HTTP/HTTPS host access for cross-origin subtitle detection before a subtitle host is known.
- Ignore stale subtitle fetch completions after the user changes the selection, and do not classify generic `text/plain` responses as subtitles.
- Update WXT, Vitest, TypeScript, Chrome types, Lucide and GitHub Actions dependencies; the current lockfile reports no known vulnerabilities with `pnpm audit`.

## [1.0.0] - 2026-11-30

- Detect likely subtitle network responses for SRT, WebVTT, TTML/DFXP, ASS/SSA, subtitle JSON/XML endpoints and YouTube timedtext URL patterns.
- Keep minimal detected URL metadata in tab-isolated session storage with duplicate suppression and navigation/tab-close cleanup.
- Fetch subtitle bodies only on selection or download, with optional site access, a 10-second timeout, a 2 MiB response limit and redirects rejected.
- Preview extracted subtitle dialogue, copy it, download UTF-8 TXT, or download original response bytes using a temporary Blob URL.
- Add English, Korean and Japanese popup strings, light/dark system theme, synthetic fixtures, unit tests, CI and release documentation.
- Local format-specific text extraction; unsupported formats retain original download.
- Animated FrilSub SVG header link to FrilLab.

This source release is prepared for review. Chrome Web Store approval/publication and production-site compatibility have not been claimed.
