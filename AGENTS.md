# FrilSub development instructions

## Scope

Build a small Chrome extension for subtitle detection, extraction and viewing. Initial target: SRT and WebVTT, preview, copy and original download. No AI integrations, translation, subtitle generation, video downloads, accounts, backend or telemetry.

## Implementation

- Use Manifest V3, strict TypeScript, Vite and pnpm; prefer vanilla browser APIs and simple HTML/CSS.
- Keep the UI focused and support English, Korean and Japanese.
- Separate detection, tab/session state, parsing and popup UI only as needed. Do not introduce a monorepo or shared packages.
- webRequest exposes request metadata, not response bodies. Fetch subtitle content on user request only; explain failures without bypassing access restrictions.
- Request minimal permissions and optional host access; validate messages and URLs, bound requests, render subtitle text safely, and do not log secrets or signed URLs.
- Use synthetic SRT/VTT fixtures. Add unit tests and validate the built extension in Chromium where possible.
- Pin external GitHub Actions to full-length commit SHAs and configure Dependabot when workflows and the package manifest exist.
- Keep README and privacy disclosures accurate. Do not mark features complete or publish release claims before verification.

See docs/RELEASE.md for the release gate. Update README installation instructions when build tooling exists.
