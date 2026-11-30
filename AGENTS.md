# FrilSub development instructions

FrilSub is a small Manifest V3 Chrome extension for detecting, fetching on user request, previewing, copying and downloading original web video subtitle data. v1.0.0 extracts and edits plain text locally for supported subtitle formats while preserving original downloads.

## Stack and scope

- Use WXT, strict TypeScript, React, Tailwind CSS, shadcn/ui patterns, Lucide React, Chrome i18n, Biome, Vitest and pnpm.
- Keep WXT's default entrypoint/build structure. Do not separately configure Vite or duplicate manifest management.
- Do not add Next.js, React Router, state/query libraries, Axios, i18next, animation frameworks, backend services, databases or AI APIs.
- Keep the popup focused and localized in English, Korean and Japanese.
- Prefer browser APIs and simple components. Avoid speculative abstractions and unused directories.

## Privacy and security

- webRequest exposes metadata, never response bodies. Fetch subtitle content only after explicit user action.
- Request minimal permissions and optional host access. Validate messages and registered URLs, bound requests, render data as text, and never log signed URLs or secrets.
- Never reproduce authentication headers, collect credentials, bypass DRM or access restrictions, or send subtitle content to a server.
- Keep detection state in session storage and clear it on navigation and tab close. Do not store full network logs.
- Use synthetic fixtures. Keep documentation and store claims accurate to verified behavior.

## Verification and release

- Use `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` and `pnpm zip` when available.
- Pin GitHub Actions by full commit SHA and configure Dependabot.
- See `docs/RELEASE.md`; never claim site compatibility or store approval without verification.
