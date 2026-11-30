# Repository security checks

- CI validates lint, types, tests, build and ZIP with frozen dependencies.
- Dependency review blocks newly introduced high/critical advisories on PRs. Enable the dependency graph in repository settings.
- Lockfile audit runs pnpm audit for all dependencies, including development tools, on PRs, main and weekly. Registry errors fail rather than silently passing. Investigate failures; do not blindly suppress advisories.
- Secret scan checks tracked source using the same pinned and checksum-verified Gitleaks release as FrilAdd. It is not a full history scan.
- CodeQL scans JavaScript/TypeScript and GitHub Actions on main and weekly. This advanced workflow intentionally runs on main only to keep write access away from PR jobs. Avoid simultaneous conflicting default CodeQL setup; enable code scanning if needed.
- CODEOWNERS identifies the maintainer; it does not itself enforce review.

All third-party Actions are pinned to full commit SHAs. Dependabot updates them.

## Maintainer setup

In Settings > Security / Advanced Security, enable dependency graph, Dependabot alerts/security updates, secret scanning and push protection if available. Verify CodeQL advanced configuration and the first run. In the active main ruleset, require CI verify, dependency-review, secret-scan and lockfile-audit only after the checks have run successfully; do not require the main-only CodeQL job as a PR check. For a single maintainer, avoid requiring an approval from the PR author. Keep force pushes and branch deletion blocked. No repository secrets are required for these workflows.
