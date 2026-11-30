# FrilSub privacy policy — draft

Status: pre-release draft, 2026-11-30. This document describes intended behavior, not an audited or released implementation. Review against the final extension before publishing or submitting to the Chrome Web Store.

## Intended data handling

FrilSub is designed to detect subtitle requests from pages the user has authorized, display subtitle contents, and let the user copy or download them. Processing should happen within the browser.

- Request metadata, including subtitle URLs and tab identifiers, may be handled temporarily for detection.
- Subtitle contents should be retrieved only for user-requested viewing or export. Requests go to the original subtitle source; FrilSub should not operate a remote processing server.
- No accounts, advertising, analytics, tracking, sale or sharing of user data with third parties for unrelated purposes.
- Do not collect credentials or persist sensitive request URLs beyond the session. Clear detection data on navigation, tab closure or user request; document any persistent preferences.
- User-initiated copies and downloads are controlled by the user and may remain on their device after uninstall.

## Browser permissions

The extension is expected to need webRequest, storage and optional host access to detect subtitle requests and maintain temporary state. Additional permissions must be justified against the final implementation. Users should be able to revoke site access via Chrome settings.

## Contact

For privacy questions, use [GitHub Issues](https://github.com/mors119/frilsub/issues) without posting private content. See [SECURITY.md](SECURITY.md) for sensitive reports.

## Before publication

Confirm actual permissions, data retention, network destinations, local storage and deletion behavior; finalize a public policy URL and ensure the store's privacy disclosures match the shipped extension.
