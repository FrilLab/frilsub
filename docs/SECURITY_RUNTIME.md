# Runtime security hardening

Capture begins when the user opens FrilSub on a page with persistent host access or grants access in the popup. The extension keeps one tab/origin capture scope per browser session. Other tabs and cross-origin embedded initiators are ignored, even if the optional all-host grant is enabled. Reload the authorized page or enable subtitles again after activation. Opening a different authorized tab replaces the scope. Cross-origin subtitle CDNs still need permission; the optional broad grant remains a separate opt-in because webRequest does not expose unauthorized destinations. It is not an assertion of universal compatibility.

Any permission removal clears capture state and signed URLs conservatively and aborts in-flight content requests; reopen the popup to reactivate capture. Navigation cancels requests and clears entries, and a different origin invalidates the scope. Only successful GET subresources are candidates, and re-fetches reject redirects and incompatible media types, omit credentials/referrer, and cap concurrency, duration and bytes. This is metadata/MIME validation, not subtitle body parsing.

## Release verification (not yet performed)
- [ ] Fresh Chrome profile: activeTab exposes the URL on popup invocation; current host grant works.
- [ ] Same-origin detection after reload; optional cross-origin CDN detection; other tabs and cross-origin frame initiators ignored.
- [ ] Navigation, tab close, scope switch and permission removal during slow requests clear entries/preview and prevent stale responses/downloads.
- [ ] Restart service worker; check capture scope and tab isolation.
- [ ] Verify packaged manifest and popup sender path.
- [ ] Test original copy/download with the existing synthetic fixtures.
