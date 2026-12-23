# Google Analytics (GA4)

Reporting → **Google Analytics** shows a client account's GA4 numbers (sessions, users, engagement, key events, location,
traffic sources and UTM campaigns, landing pages, devices), and published funnel pages on the client's own domains load
the property's gtag.js automatically.

Nothing is created in Google. ASR never makes GA4 properties under its own account: an agency (once, for all its
clients) or a client account (its own) connects a Google account through ASR's own Google OAuth app (no Composio), then
links a GA4 property that Google account can already see (at least Viewer). A client without a property creates a free
one at analytics.google.com first; the connect screen links there.

Code: `packages/core/src/google-analytics.ts` (OAuth, the Admin / Data API client, connections and links),
`packages/core/src/google-analytics-sync.ts` (daily snapshots, the report), `apps/web/src/app/api/google-analytics/`
(start and callback), `apps/web/src/app/agency/[agencyId]/google-analytics/` (agency page),
`apps/web/src/app/s/[subAccountId]/reporting/google-analytics/` (the tab). Migrations `1480_google_analytics.sql`
(tables) and `1481_google_analytics_fns.sql` (RLS, permissions, functions). Tests: `packages/core/test/google-analytics.test.ts`
and "google analytics" in `packages/db/test/rls.test.ts`.

## Setup (Google Cloud)

A separate OAuth app from the sign-in / Calendar one (docs/GOOGLE_OAUTH.md), so the Analytics scope never touches that
app's verified consent screen:

1. In the Google Cloud project, enable the **Google Analytics Admin API** and the **Google Analytics Data API** (both
   free; the Data API has per-property token quotas, which the daily sync stays far below).
2. OAuth consent screen: scopes `openid`, `email` and `https://www.googleapis.com/auth/analytics.readonly`. The last one
   is a **sensitive** scope: until Google verifies the app, only test users added to the consent screen can connect (and
   their refresh tokens expire after 7 days while the app is in "Testing").
3. Create an OAuth client (Web application) with the redirect URI `https://<app domain>/api/google-analytics/callback`
   (every app domain people connect from, including agencies' white-label app domains).
4. Set on the server:

| Variable | What |
|---|---|
| `GOOGLE_MARKETING_OAUTH_CLIENT_ID` | the OAuth client's id |
| `GOOGLE_MARKETING_OAUTH_CLIENT_SECRET` | its secret |
| `GA_BACKFILL_DAYS` | optional: how far back a newly linked property is filled (default 90, 3 to 400) |

Without the two OAuth variables the Connect buttons say Google Analytics isn't set up yet; nothing else changes.

## Connecting

Two ways, mirroring Meta Ads (docs/META_ADS.md "Connecting"):

- **Agency**: Agency → **Google Analytics** (menu section `agency_sections.google_analytics`). People with
  `agency_analytics.connect` (agency owners by default; a sensitive permission other agency roles can be given) connect
  the agency's Google account once (`ga_connections`), then assign one of its GA4 properties to any client account. Those
  links have `source = 'agency'` and are read with the agency's token.
- **Client account**: Reporting → Google Analytics → **Connect Google Analytics**. On a **self-managed** account its own
  admins connect their Google account (stored on the account's `ga_links` row, `source = 'client'`) and pick a property.
  On a **managed** account only the agency links (the client's people see "Your agency manages Google Analytics"), as
  `app.can_client_meta` does for Meta. The agency page lists client-owned links as "Client's own" and leaves them alone.

The OAuth flow: `/api/google-analytics/start?agency=<id>` or `?sub=<id>` checks the person may connect, then sends them to
Google with a signed `state` (key derived from `APP_ENCRYPTION_KEY`; the target and the person; 10 minutes),
`access_type=offline` and `prompt=consent` (so a reconnect always gets a fresh refresh token). `/api/google-analytics/callback`
checks the state is the same signed-in person, swaps the code server side, refuses a grant without the
`analytics.readonly` scope or without a refresh token, and saves the refresh token encrypted (`encryptSecret`). Tokens are
never logged and never returned to the browser: people can't read the token columns (column grants), and the server reads
them only through `app.get_agency_ga_credentials` / `app.get_client_ga_credentials` (which check the same permission as
writing) or, for the sync, the service role. Disconnecting revokes the token at Google (best effort).

Linking checks the property is one the connection can see (`accountSummaries`, ordinary properties only, not roll-ups)
and reads its time zone, currency and first web data stream's Measurement ID (`properties/<id>/dataStreams`). One
property per client account (`ga_links.sub_account_id` is unique). Changing or unlinking the property removes the old
property's stored numbers and sync state (`app.ga_forget`), so Reporting only ever shows the linked property.

Who can see what (RLS): `ga_links` with Reporting (`app.has_module(sub, 'reporting')`) or as the agency's GA people;
`ga_daily_metrics` and `ga_sync` with Reporting; `ga_connections` (who connected, never the token) by agency members.
Writes: `ga_connections` by `app.can_agency_ga`, `ga_links` by `app.can_client_ga`, the snapshots only by the sync.

## Daily snapshots

Like Meta's daily insights (docs/META_ADS.md "Daily insights"): the numbers are stored per day, so the tab never waits on
Google.

- `ga_daily_metrics`: one row per property, day and breakdown — `total`, `location` (country, region, city), `source`
  (session source, medium, campaign), `landing` (landing page) and `device` (device category) — with sessions, total
  users, new users, active users, engaged sessions, engagement seconds and key events.
- One `:batchRunReports` call (five requests) per range. Properties that don't know `keyEvents` yet are asked for
  `conversions` instead.
- `runGaSync` (the service role, `withService`): `app.ga_sync_due` returns linked properties whose recent days are older
  than an hour (or never synced, or whose backfill isn't finished) with the token to use. Each run re-reads the last 3
  days (GA4 keeps processing them), then one backfill step of 30 days, back to `GA_BACKFILL_DAYS`. `app.ga_sync_save`
  replaces that range's rows; `app.ga_sync_fail` keeps the error and waits (15 minutes after a quota error, which also
  stops the run; 6 hours when the token or access was refused; 1 hour otherwise). Numbers already saved stay.
- Run by the jobs tick (`/api/jobs/tick`, every 5 minutes, up to 15 properties a tick while there's time left) and, stale-while-revalidate,
  after Reporting → Google Analytics is sent (`refreshGaSync`, `after()`): only for the client account whose link the
  person's own read returned, if its numbers are older than 15 minutes.

The tab adds the days up for the chosen range (Last 7 / 30 / 90 days, ending yesterday as in GA, or Custom up to 400
days) and compares with the period just before. Bounce rate is 1 − engaged sessions ÷ sessions, engagement rate engaged
sessions ÷ sessions, average engagement time engagement seconds ÷ active users. Users are summed day by day, so over
several days they can be higher than GA's own de-duplicated count (the tab says so).

## Tag on funnel pages

`app.published_page_tracking` returns `ga4_id`: the site's own **GA4 Measurement ID** (Pages → Tracking,
`site_tracking_settings.ga4_measurement_id`) if set, else the linked property's web stream's. Only a well-formed
`G-XXXXXXXX` gets through (checked in SQL, again in `publishedPageTracking`, and the column has a check).

`buildTrackingParts` (`packages/core/src/tracking-code.ts`) adds Google's fixed gtag.js snippet (`ga4Snippet`) after the
Meta Pixel and before site / funnel / page head code:

- only on the client's own verified domains — never on the app's `/p/…` addresses (`pixelOnly`), and the website (HTML)
  pages pass `ga4: clientDomain`;
- not when the head code already loads gtag.js for that same ID;
- it isn't custom code (only the ID is stored, the snippet is fixed), so it needs no `funnels.custom_code` permission:
  the account's admins set the ID. A change to the ID or the link purges the account's edge-cached pages
  (`app.mark_public_cache`).

## MCP tools

`get_google_analytics_report`, `list_ga_properties`, `link_ga_property`, `unlink_ga_property`, `disconnect_client_ga`,
`list_ga_clients`, `disconnect_agency_ga` (`apps/web/src/lib/mcp/tools-google-analytics.ts`), and `ga4_measurement_id` on
`get_tracking` / `set_tracking`; docs/MCP-TOOLS.md "Google Analytics (GA4)". Connecting a Google account is done in the app.
