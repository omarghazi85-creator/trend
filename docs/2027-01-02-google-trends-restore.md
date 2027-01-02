# Restore ArabiaTrend Now without origin load — first source, shadow only

2027-01-02: the old arabiatrend-now PHP plugin and four background jobs were intentionally stopped due to shared Namecheap load. Do not restart them. Existing archive, WordPress, menus, routing, cached pages, publication jobs and Netlify production must stay unchanged until a validated cutover.

Run from the repository (Python 3 + Node 22+):
```sh
python scripts/test_collect_google_trends.py
python scripts/collect-google-trends.py --output /tmp/trend-shadow.json
```

Default: SA, EG, MA, QA, TN, AE. Official Google Trends Trending now RSS (one bounded HTTPS request per country, no redirects/retries or news/image fetching); 50 entries max per country; 512 KB max feed. Raw RSS stays in memory. The existing repository editorial gate is applied before a snapshot is retained. Note that the publishing team must also enforce the full Arab Trend editorial policy before exposing results; existing gate alone is not a complete editorial review. Approximate traffic values are thresholds, not exact search counts. Source attribution must remain visible. Failed countries retain the last screened observation and are labeled stale, never current; absent data is never invented. This is a separate product feed, not a replacement for the manually collected OSF research protocol. No data or credentials are committed.

Actual shadow test on January 2: all six feeds returned ten admitted rows each, total 60; JSON about 15 KB; zero WordPress/Namecheap requests. An additional bounded test of the other 16 countries returned 11 successful feeds. In total 17 distinct geographies returned 170 admitted observations; the five unavailable were SD, MR, SO, DJ, KM. Do not pretend these are covered. These are separate country snapshots, not necessarily 170 globally unique terms. First source only: YouTube/music and the other historical sources are not yet restored.

Production plan:
1. Use an isolated scheduled collector outside WordPress (free standard GitHub runner or confirmed free Cloudflare Worker/KV); one run every 3 hours initially; no overlap, no automatic retry storms, max one official source request per country per cycle, graceful stop on provider rate limits. Verify quota and cost before turning on, not a paid plan. Do not trigger a Netlify production build for each snapshot.
2. Save immutable daily snapshots and one last-good compact JSON outside the origin, with timestamps, source, status, and checksums. Keep daily snapshots off the web server; don't backfill timestamps or replace historical entries.
3. Serve the screened cached snapshot via a dedicated isolated Cloudflare route. Render in browser from one static file; no public visitor-triggered refreshes, dynamic MySQL or PHP, no expensive external source querying on visit. Retain existing URLs, site identity, header, footer, and archive. Review existing bar/route rules and test in a private preview before swapping.
4. Verify at least two consecutive successful cycles, no origin calls, assert stale labels/last-good fallback and no exposure of disallowed results, and check mobile/desktop and links. Then cut over only the approved current-trend route (do not reactivate old cron or replace archive). Rollback: disable new route, leave old engine stopped. Provider permissions are currently missing for Workers/KV; Netlify project is private team SSO on all deploys. Do not change those settings casually.
