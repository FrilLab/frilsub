# Session-only automatic detection

- Fresh browser session: OFF, no enabled sites, no subtitle entries, empty badges.
- Turn ON from the popup: enroll the current origin if its host access is already granted. Otherwise show a site-access button.
- ON + a new site: explicitly enable it; only ask Chrome for permission if access is not already granted. Opening a previously enabled site in another tab does not require another activation.
- Optional cross-site host access remains separate for CDN requests. This does not enroll other sites, and does not bypass CORS, authentication or browser restrictions.
- Each tab has its own unique candidate count via chrome.action.setBadgeText; zero means blank.
- Navigation clears that tab's entries and badge; close removes its entries. OFF clears all entries, badges and pending fetches but keeps the enabled-site list until session end. Permission removal turns OFF and clears everything.
- Chrome grants are managed by Chrome and may survive a restart; application preferences and data never use storage.local. Re-enable when needed in a fresh session.

## Browser release checks

- [ ] Fresh browser session starts OFF even with earlier host grants.
- [ ] Enable a previously granted origin without another prompt, then reload/play captions.
- [ ] Open another tab on that origin; counts are independent. Other origins remain ignored even with broad host access.
- [ ] Navigate/close one tab without affecting another. OFF clears all badges/data and aborts in-flight fetches. ON resumes previously enrolled sites.
- [ ] Revoke a permission and confirm detection OFF, no entries or stale preview.
- [ ] Restart the service worker (state survives), then restart Chrome (state resets).
- [ ] Verify cross-origin captions, actual copy/download and final manifest in Chrome.

These browser checks are not represented as completed.
