# Runtime security hardening

Capture is OFF in a fresh browser session. When ON, detection is limited to explicitly enrolled site origins and matching top-level and initiating origins, even if the optional all-host grant is enabled. Multiple tabs of an enrolled site can be detected independently. See [SESSION_DETECTION.md](SESSION_DETECTION.md). Cross-origin subtitle CDNs still need permission; the optional broad grant and optional webRequest API permission are requested together directly by ON when missing because webRequest does not expose unauthorized destinations. The short-lived session intent binds consent to the active tab and exact origin. Cross-origin embedded initiators are ignored. This is not an assertion of universal compatibility.

Any permission removal turns detection OFF, clears enrolled sites, signed URLs and badges, and aborts in-flight content requests. Turning OFF also clears data and badges. Navigation cancels requests and clears entries and badge for the affected tab. Only successful GET subresources are candidates, and re-fetches read a redirected answer only after checking site access on the final address, reject incompatible media types, omit credentials/referrer, and cap concurrency, duration and bytes. This is metadata/MIME validation, not subtitle body parsing.

## Release verification (not yet performed)
- [ ] Fresh Chrome profile: activeTab exposes the URL on popup invocation; one native grant from ON works, including popup closure and denial.
- [ ] Same-origin detection after reload; optional cross-origin CDN detection; unenrolled sites and cross-origin frame initiators ignored.
- [ ] Navigation, tab close, OFF and permission removal during slow requests clear entries/preview and prevent stale responses/downloads.
- [ ] Restart service worker; check enrolled sites and tab isolation.
- [ ] Verify packaged manifest and popup sender path.
- [ ] Test original copy/download with the existing synthetic fixtures.
