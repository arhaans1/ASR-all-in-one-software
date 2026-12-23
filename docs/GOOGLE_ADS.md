# Google Ads and YouTube Ads

Read-only reporting of Google Ads (Search, Display, Shopping, Performance Max, Demand Gen and YouTube / Video campaigns)
in a client account's **Google Ads** module, the agency's **Google Ads** tab and Reporting → **Ads to revenue**. It
mirrors Meta Ads (docs/META_ADS.md) and is kept in its own files: `packages/db/src/schema/google-ads.ts`,
`packages/core/src/google-ads*.ts`, `apps/web/src/app/api/google-ads/`, `apps/web/src/app/s/[subAccountId]/google-ads/`,
`apps/web/src/app/agency/[agencyId]/google-ads/`, `apps/web/src/components/google-ads/` and `apps/web/src/lib/google-ads.ts`.
Nothing here is shared with GA4.

## Setup

Direct Google OAuth (no Composio), on its own Google Cloud OAuth client:

1. Google Cloud console → APIs & Services → enable the **Google Ads API**.
2. Credentials → OAuth client ID (Web application), redirect URI `https://<app domain>/api/google-ads/callback`
   (one per app domain, including agencies' white-label domains that use it).
3. OAuth consent screen: add the scopes `https://www.googleapis.com/auth/adwords`, `openid` and `email`.
4. Set `GOOGLE_MARKETING_OAUTH_CLIENT_ID` and `GOOGLE_MARKETING_OAUTH_CLIENT_SECRET` on the server.

**No developer token.** Since 9 September 2026 Google Ads API access is decided by the Google Cloud project (cloud-managed
access levels), not a developer token. `GOOGLE_ADS_DEVELOPER_TOKEN` is optional: it's sent only when set, for projects
still on the old model. Optional: `GOOGLE_ADS_API_VERSION` (default `v26`), `GOOGLE_ADS_BACKFILL_DAYS` (default 90, 3–400).

Sign-in asks for offline access, so Google returns a refresh token. It's encrypted with `APP_ENCRYPTION_KEY`
(`encryptSecret`) before it's saved, never logged or returned to the browser (column grants leave it out), and revoked at
Google on Disconnect. Access tokens are fetched per request and kept in memory only.

## Linking (two ways, like Meta Ads)

- **Agency tab (primary).** Agency → Google Ads: the agency connects a Google user with access to its Google Ads manager
  (MCC) account once (`google_ads_connections`). If the sign-in opens one manager account it's used right away; with
  several, the tab asks which one, and that id is sent as `login-customer-id`. The tab lists the MCC's enabled client
  accounts (`customer_client`, up to three levels down) and assigns each to one or more client accounts
  (`google_ads_accounts`, source `agency`). Only the agency's owners and roles with *Connect Google Ads and link ad
  accounts* (`agency_google_ads.connect`) can do this (`app.can_agency_google_ads`).
- **Client's own sign-in (fallback).** Google Ads → Settings → **Connect Google Ads** for accounts that aren't under the
  agency's MCC (`google_ads_links`). The client picks the accounts to show (source `client`). On an account the agency
  manages only the agency's Google Ads people can do this; on a self-managed one its admins too
  (`app.can_client_google_ads`, the same rule as Meta). Accounts linked this way also appear in the agency tab.

Permissions: `google_ads.view` (open the module), `google_ads.manage` (connect and link), `agency_google_ads.connect`,
and the agency section `agency_sections.google_ads` (migration `1483_google_ads_fns.sql`).

## Daily insights

Google's numbers are read with GAQL `googleAds:searchStream` and kept per ad and day in `google_ads_daily_insights`, so
pages read the database instead of waiting for Google:

- Ad rows from `ad_group_ad`, and campaign rows from `campaign` only for campaign-days with no ad rows (Performance Max,
  Smart campaigns), so spend adds up to the account's without counting a campaign twice.
- Fields: `campaign.advertising_channel_type` / `_sub_type`, statuses, `metrics.cost_micros`, impressions, clicks,
  interactions, conversions, conversion value, all conversions, view-through conversions, and YouTube's
  `video_trueview_views`, `video_trueview_view_rate`, `trueview_average_cpv` and `video_quartile_p25/50/75/100_rate`. If a
  version refuses the video fields, the rows are read again without them.
- The jobs tick (`/api/jobs/tick`, `runGoogleAdsInsightsSync`) syncs a few accounts every 5 minutes: the last 3 days about once an
  hour, then one 14-day step of history per run until 90 days are filled. Opening the module or Reporting refreshes stale
  accounts (15 minutes) after the page is sent (`refreshGoogleAdsInsights`, stale-while-revalidate).
- Writes go through `app.google_ads_insights_due / _save / _fail` for `app_service` only; people read with RLS (Google Ads
  or Reporting). Google's rate limit holds an account back 15 minutes; a revoked sign-in or lost access, 6 hours.
- Amounts are kept in the account's own currency and never added across currencies.

## Module and drill-down

`/s/<account>/google-ads`: date presets and custom dates, one account or all, a campaign type filter (Search, **YouTube /
Video**, Performance Max, Display, Demand Gen, Shopping, Other), per-currency totals, daily spend and the campaign → ad
group → ad drill-down. The YouTube / Video view keeps Video campaigns and any campaign with TrueView views and shows views,
view rate, average CPV (spend on rows with views ÷ views) and the quartile rates (weighted by impressions).

## Ads to revenue

Reporting → Ads to revenue shows Google's strip under Meta's for the same dates and touch: Google and YouTube spend, leads,
bookings and sales whose ad touch was Google's (a `gclid`, `gbraid` or `wbraid`, or a Google / YouTube UTM source), cost per
lead, CAC and true ROAS, plus Meta + Google spend and blended ROAS. Only spend in the orders' currency is used; other
currencies are shown apart, never converted.

## Migrations

- `packages/db/migrations/1482_google_ads.sql`: the five tables.
- `packages/db/migrations/1483_google_ads_fns.sql`: permissions and roles, RLS policies, grants, audit triggers, the
  credential readers and the sync functions.
