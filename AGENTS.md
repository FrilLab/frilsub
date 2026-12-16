# FrilSub development instructions

FrilSub is a local-first tool for downloading, translating and transcribing web-video subtitles. Its current v1.0.2 release detects subtitle resources, fetches them only on user request, extracts and edits text locally, and preserves original downloads. Translation and transcription are roadmap work, not shipped v1.0.2 features; do not describe them as available until implemented and verified.

## Product scope and design

- Keep FrilSub focused on subtitle data and its language content. General web image and asset discovery belongs to FrilLens.
- Preserve the existing v1.0.2 detection, preview, editing, copying, text export, original-byte download, tab isolation, privacy behavior and minimum Chrome version of 102.
- Apply FrilLab's `DESIGN.md` and [Engineering Standard](https://github.com/FrilLab/Engineering-Standard) where applicable. Prefer functional minimalism, clear contextual controls, keyboard access, readable localized text, and equivalent light/dark hierarchy; follow the standard's security, review and release controls.
- Keep the popup focused and localized in English, Korean and Japanese. Avoid speculative abstractions and unused directories.

## Stack and architecture

- Use WXT, strict TypeScript, React, Tailwind CSS, shadcn/ui patterns, Lucide React, Chrome i18n, Biome, Vitest and pnpm.
- Keep WXT's default entrypoint/build structure. Do not separately configure Vite or duplicate manifest management.
- Do not add Next.js, React Router, state/query libraries, Axios, i18next, animation frameworks, backend services, databases or unused provider frameworks.
- AI features may use only browser-native APIs whose on-device inference behavior is verified in the actual supported Chrome context. Feature-detect API, language, device and runtime support; do not assume availability from type definitions or mocks.
- Never use paid AI APIs, API keys, remote inference or fallback services. Do not add accounts, telemetry, analytics, or services that upload subtitle text or audio.
- Keep the minimum Chrome version at 102. Isolate newer optional APIs behind runtime checks so unsupported or older Chrome versions retain all existing subtitle workflows. Do not raise the minimum without a separate compatibility review and human approval.

## AI activation and privacy

- Do not download or prepare an AI model on install, startup, page load, capability checks, or in the background. A clearly labeled user action must initiate each model download; report actual per-device and per-language availability and failures.
- Never send subtitle text or audio to an inference service. A browser-native API is eligible only after real-browser evidence confirms inference stays on-device, including an offline check after any explicitly requested model download.
- Do not capture audio until the user has explicitly consented and activates capture. Limit future capture to the selected tab, show an active capture state and a stop control, retain no raw audio, and clean up on stop, navigation, tab close, failure or revocation. Never fall back to microphone, screen capture, another tab or remote recognition.
- `webRequest` exposes metadata, never response bodies. Fetch subtitle content only after explicit user action. Request minimal optional permissions; any future permission must be justified, scoped, user initiated where supported, and separately reviewed.
- Validate messages and registered URLs, bound requests, render subtitle data as text, and never log signed URLs, secrets or subtitle contents.
- Never reproduce authentication headers, collect credentials, bypass DRM or access restrictions, or send subtitle content to a server.
- Keep detection state in session storage and clear it on navigation and tab close. Do not store full network logs or persist raw audio.
- Use synthetic fixtures. Keep documentation, README and store claims accurate to the feature behavior actually verified.

## Verification and release

- Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` and `pnpm zip` when available.
- Automated checks do not replace installing the unpacked build in real Chrome. Verify the existing workflows in Chrome stable and test compatibility at the declared minimum where a runnable environment is available. Record browser, OS, hardware, commit, result and evidence; do not claim untested site or API support.
- For AI changes, verify real API and language availability, explicit model download, failure and unsupported paths, and offline inference. For audio capture, verify explicit consent, visible capture state, playback, stop and lifecycle cleanup in real Chrome.
- Require human review before merge or release. See `docs/ARCHITECTURE.md`, `docs/ROADMAP.md` and `docs/RELEASE.md` for the architecture, milestone permissions and release evidence gates.
- Pin GitHub Actions by full commit SHA and configure Dependabot.
