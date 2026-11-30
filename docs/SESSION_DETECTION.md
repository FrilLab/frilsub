# Session-only automatic detection

- Fresh browser session: OFF, no enabled sites, no subtitle entries, empty badges.
- Turn ON from the popup: reuse existing webRequest and full HTTP/HTTPS host access or request them together in one native Chrome prompt. The explicit current-site activation is completed in the worker, including if the popup closes during approval. Denial leaves the site inactive; no follow-up grant or enable button.
- On a new site, the switch is OFF until the user turns it ON there. Already enrolled sites continue to detect; a small pause-all action is available in this exceptional state. Turning OFF on an enrolled site pauses all sites.
- Broad optional host access is for unknown subtitle CDN hosts. It does not enroll all sites or bypass authentication, CORS, or other browser restrictions.
- The toolbar icon is gray when detection is OFF for the tab and retains the brand colors when ON, even with no detected subtitles. The tooltip also reports ON/OFF. The icon updates on navigation, tab activation, global OFF, grants and worker startup.
- Incomplete capture grants turn detection OFF and clear capture data; valid in-flight native consent and manually entered text are preserved during startup reconciliation.
- Each tab has its own unique candidate count via chrome.action.setBadgeText; zero means blank.
- Navigation clears that tab's entries and badge; close removes its entries. OFF clears all entries, badges and pending fetches but keeps the enabled-site list until session end. Permission removal turns OFF and clears capture data; manual editor text remains separate. Loss of full host access also releases the optional webRequest API grant.
- Chrome grants are managed by Chrome and may survive a restart; application preferences and data never use storage.local. Re-enable when needed in a fresh session.

## Browser release checks

- [ ] Fresh browser session starts OFF even with earlier host grants.
- [ ] First ON with no grants: exactly one native permission dialog; approve, close/reopen popup, no additional button; reload/play captions.
- [ ] Deny, dismiss or navigate during consent: no enrollment. Reopen on a previously granted origin and turn ON without a prompt.
- [ ] Open another tab on that origin; counts are independent. Other origins remain ignored even with broad host access.
- [ ] Navigate/close one tab without affecting another. OFF clears all badges/data and aborts in-flight fetches. ON resumes previously enrolled sites.
- [ ] Revoke a permission and confirm detection OFF, no entries or stale preview.
- [ ] Restart the service worker (state survives), then restart Chrome (state resets).
- [ ] Verify cross-origin captions, actual copy/download and final manifest in Chrome.

These browser checks are not represented as completed.
