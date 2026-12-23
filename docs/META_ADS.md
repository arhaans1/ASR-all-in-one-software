# Meta Ads

Two parts, both per client account (the `meta_ads` module):

- **Dashboard** (read only): spend, results and the funnel for the linked ad account (`packages/core/src/meta-ads.ts`,
  `meta-ads-report.ts`). Every Meta round trip the report waits for adds 0.3-1.5 s, so keep its calls side by side:
  objects read by id go in one `?ids=` request (`graphByIds`, falling back to one by one when Meta refuses it), and calls
  that don't depend on each other run in the same `Promise.all`. `packages/core/test/meta-ads-speed.test.ts` counts the
  round trips on a cold cache (6 for "All results", 7 for Sales or Appointments; it was 15).
- **Launcher**: GHL-style campaign creation. The person builds a campaign in the app; it's created in the client's ad
  account through the Marketing API, **paused**, and only starts spending when someone presses **Activate**.

Marketing API version: `META_GRAPH_VERSION` (default `v27.0`). App: ASR Media Pro (`SOCIAL_META_APP_ID` /
`SOCIAL_META_APP_SECRET`, falling back to `META_APP_ID` / `META_APP_SECRET`). The API itself is free; the ads are billed to
the client's own ad account by Meta.

## Connecting

`meta_ad_links` holds one row per client account: the client's own encrypted token (or none). The linked ad accounts
are rows of `meta_ad_accounts` (see "Several ad accounts" below), each read with the client's own token or the
agency's. Three ways to get a token, newest first:

| Source (`token_source`) | How | Lifetime |
|---|---|---|
| `facebook_login` | Meta Ads → Settings → **Continue with Facebook** (Facebook Login for Business) | system-user token: never expires; user token: about 60 days (shown, with a reconnect link) |
| `system_user` | paste a system-user token from the client's own Business Manager | never expires |
| none | the agency's system-user token (Agency settings → Meta), for ad accounts shared with the agency's business portfolio | never expires |

**Facebook Login for Business** (`/api/meta-ads/start` → Facebook → `/api/meta-ads/callback`, `packages/core/src/meta-ads-auth.ts`):

- Needs a signed-in person with `meta_ads.manage`. The OAuth `state` is signed (key derived from `APP_ENCRYPTION_KEY`),
  holds the account and person, and expires after 10 minutes; the callback checks it is the same person.
- With `META_ADS_LOGIN_CONFIG_ID` set, the dialog uses that Login for Business configuration (`config_id`, plus
  `override_default_response_type=true` so a configuration that issues system-user tokens still returns a code).
  Without it, the classic permission list: `ads_management`, `ads_read`, `pages_show_list`, `pages_read_engagement`,
  `instagram_basic`, `business_management`.
- The code is swapped for a token server side; user tokens are exchanged for long-lived ones (`fb_exchange_token`). The
  token is encrypted (`APP_ENCRYPTION_KEY`), never logged and never returned. Calls with it carry `appsecret_proof` made
  with our app secret.
- The app-scoped Facebook user id is saved in `meta_ad_links.meta_user_id` (writable, never readable by people) so Meta's
  data deletion / deauthorize callback (`app.social_meta_user_disconnect`, docs/SOCIAL.md "Data deletion") also clears
  this token, the ad account and the identity.
- The Meta app's **Valid OAuth Redirect URIs** must include `https://<app domain>/api/meta-ads/callback` (the admin sets
  this in the Meta developer portal; we don't change the portal from here).

**Refresh accounts** (Settings → Meta connection): ad accounts, Pages and Instagram accounts added to the business
portfolio later don't appear by themselves.

- Connected with Facebook Login: the button re-opens the Login for Business dialog (`/api/meta-ads/start?refresh=1`,
  which adds `auth_type=rerequest`) so the person can tick the new assets. The token is renewed on the way back, the
  linked ad account stays if still visible, and the ad account picker opens with what the token now sees.
- System-user token (or the agency's, for agency members): it lists the ad accounts again past the 5-minute cache, plus
  the linked ad account's Pages and Instagram accounts (`refreshMetaAssets`), opens both pickers with them, updates the
  linked account's name, and warns when the linked account is no longer visible. New assets have to be assigned to the
  system user in Meta Business Settings first.

**Until App Review approves `ads_management`**, only people with a role on the ASR Media Pro app (and ad accounts in its
business portfolio) can finish Facebook Login, and only for those ad accounts. The system-user
token paths work today for ad accounts in our business portfolio. The Settings tab doesn't mention App Review (reviewers
see it): it only offers the system user token, or the agency, when Facebook Login can't connect someone.

## Several ad accounts

A client account can link any number of ad accounts (`meta_ad_accounts`, `packages/core/src/meta-ad-accounts.ts`).

- **Each row** has the ad account (`act_…`), its name and currency (from Meta), its own result settings (what counts
  as a result, custom conversions, campaign name filter), its own ad identity (Page / Instagram), and `source`: the
  connection it is read with, `agency` (the agency's system user) or `client` (the client's own token on
  `meta_ad_links`). `app.get_meta_account_credentials(sub, source)` hands out that token to people with the module.
- **Linking adds, never replaces.** Settings → **Ad accounts** lists them with a connection badge and **Unlink**;
  **Add ad account** offers what the client's own connection sees and, for agency members, what the agency's sees
  (an account both can see is offered with the client's own). An account is only linked if the chosen connection
  can see it (`linkVisibleMetaAdAccount`), and only agency members can link with the agency's connection. Clicking an
  account opens its **Results** and **Ad identity** cards.
- **Changing the client's connection** unlinks only the `client` accounts the new token can't see (all of them when
  the connection is removed, or when Meta's data deletion callback clears it). Accounts on the agency's connection stay.
- **Dashboard**: **All accounts** (default) builds every account's report in parallel and adds them up
  (`combineAdsReports`): spend, impressions, clicks, landing page views, results and revenue are summed; costs, CPM,
  CTR (weighted by impressions) and ROAS are worked out again; days, breakdowns, campaigns and ads are merged (each
  campaign and ad names its account). **Currencies are never added together**: there is one section per currency
  with a note. A pill per account shows one at a time (`?account=<row id>`). An account Meta refuses is named above the
  rest. **Ads to revenue** (below) compares the app's orders with the spend in the same currency.
- **Launcher**: the builder has an **Ad account** select when several are linked; Pages, Instagram accounts and
  pixels load for the chosen one and are cleared when it changes. The draft records its ad account
  (`meta_ad_launches.ad_account_id`), and launching, activating and live status use that account's connection
  (`metaClientForAdAccount`). `launch/new?account=act_…` preselects one.
- **Migration** 0286/0287 copied every existing link (ad account, result settings, identity, creator) into
  `meta_ad_accounts` (`client` when the link had the client's own token). `meta_ad_links`' old ad-account columns are
  no longer read. `getMetaLink` still returns the connection plus the first linked account for older callers.

**Ad identity**: Settings → Ad identity (per linked ad account) picks the Facebook Page (from the ad account's `promote_pages`) and, optionally,
an Instagram account (the Page's own, or the ad account's `instagram_accounts`). The builder starts from it and can
change it per campaign. Ads use `instagram_user_id` (not the old `instagram_actor_id`).

## Agency view

`/agency/<id>/meta-ads` is a split view for the agency's team:

- **Left**: every client account with a status dot (`metaClientState` in `packages/core/src/meta-ads-agency.ts`):
  - green **Linked**;
  - grey **Not linked**;
  - amber **Connection problem**: the client's own Facebook token has expired, or the account uses the agency's token
    and the agency disconnected it.

  Made for 50–200+ clients (`ClientSwitcher`, `apps/web/src/components/client-switcher.tsx`, shared so other agency
  pages can use it): on a computer (lg up) the list has a search box (client name, ad account, status; Enter opens the
  first match) and **All / Linked** pills with counts at its top, and scrolls on its own beside the page. Below lg it's
  one bar with the selected client (or All clients) that opens a searchable sheet; picking closes it and the client's
  dashboard follows the bar. Each client is a link that keeps `?client=`.
- **Right**: the selected client (`?client=<id>`; else the first linked one). One client is loaded at a time (the same
  5-minute report cache as the account's own page).
  - **Ad accounts**: the client's linked accounts with their connection and **Unlink** (see "Who can connect" below).
  - **Dashboard**: the client's full dashboard (all its ad accounts added up, or one picked with the pills), with the
    range presets and the previous-period comparison.
  - **Ads to revenue**, the same strip as the client's own dashboard (below), with First touch / Last touch.
  - **Campaigns**: the launcher's campaigns for that client.
  - **New campaign** opens the builder in the client account. It shows only to people with `meta_ads.launch` there.
  - **Link ad account** / **Add ad account** adds one of the agency's ad accounts (never replaces), with the agency's
    connection.
- The agency's connection sits under the **Connection** button, open only while nothing is connected: **Continue with
  Facebook** and the system user token form.

### Who can connect

Changing the agency's connection (connect, replace, disconnect) and linking or unlinking client ad accounts from this
page need **Connect Meta and link ad accounts** (`agency_meta.connect`, a sensitive agency permission): the agency's
owners always have it (`app.is_agency_owner`), platform staff on a support visit too, and agencies tick it on custom
roles (off by default; the built-in admin, manager and staff roles don't have it). `canConnectAgencyMeta`
(`packages/core/src/agency-sections.ts`) gates the page, its server actions, `/api/meta-ads/start?agency=` and the
callback, and the MCP tools `list_agency_meta_ad_accounts`, `link_client_meta_ad_account`,
`unlink_client_meta_ad_account` and `disconnect_agency_meta`. The database checks the same with
`app.can_agency_meta(agency)` in the write policies of `meta_connections`, and of `meta_ad_accounts` and `meta_ad_links`
next to the account's own `app.can_manage_sub_account`. Everyone else sees "Ask your agency owner for the Connect Meta
permission."

### Managed client accounts

On a client account the agency manages (`sub_accounts.management = 'managed'`), only the agency connects Meta and links
ad accounts. `app.can_client_meta(sub)` = `app.can_agency_meta(agency)`, or `management = 'self'` and
`app.can_manage_sub_account(sub)`; it is the write policy (`USING` and `WITH CHECK`) of `meta_ad_accounts` and
`meta_ad_links` (migration 1435). The app checks the same first (`clientMetaAccess` / `assertClientMeta` in
`packages/core/src/meta-ads.ts`), because a write RLS refuses on update or delete would otherwise change nothing silently:
the account's Meta Ads page (no Settings tab for client-side people; they see "Your agency manages your Meta ad accounts.
Ask them to link one."), its server actions, `/api/meta-ads/start` and the callback for a client account, and the MCP
settings tools (`list_linkable_meta_ad_accounts`, `link_meta_ad_account`, `unlink_meta_ad_account`,
`set_meta_ad_identity`, `update_meta_ad_account_settings`). Reading (dashboard, campaigns) is unchanged.

A client's own connection on a managed account (saved before, or while it was self-managed) is kept and keeps
reporting; nothing is deleted when an account switches from self-managed to managed. Client-side people just can't
change it any more. The agency removes it with **Disconnect client's Meta** on the agency page
(`removeClientConnectionAction`) or the MCP tool `disconnect_client_meta` (`removeClientMetaToken`: clears the token and
unlinks the ad accounts read with it). Self-managed accounts behave as before.

### The agency's Facebook Login

**Continue with Facebook** on the agency page runs the same Facebook Login for Business as a client account
(`/api/meta-ads/start?agency=<id>` → Facebook → the same `/api/meta-ads/callback`, so no new redirect URI in the Meta
app). The signed `state` names the agency instead of a client account (exactly one of the two), and the callback saves
the token as the agency's `meta_connections` row (`saveAgencyMetaLogin`) with `token_source = 'facebook_login'`,
`token_expires_at` and `meta_user_id` (never readable), replacing a system user token; saving a system user token clears
them again. Calls with it carry `appsecret_proof` made with our app secret (`metaAppSecretFor`). A user token lasts
about 60 days: **Connection** shows the date, in amber in its last 10 days, with **Reconnect with Facebook**. Meta's
data deletion and deauthorize callbacks (`app.social_meta_user_disconnect`) also remove an agency connection made with
that person's login. The same App Review limit applies: until `ads_management` is approved, only people with a role on
the app can finish it.

### All clients

**All clients**, at the top of the list (`?client=all`), is one table for the chosen dates
(`agencyMetaAdsSummary` in `packages/core/src/meta-ads-summary.ts`):

- **Per client**: Meta spend and results (all its linked ad accounts, one line per currency), leads from ads (of all
  leads), cost per lead from ads, sales from ads (of all), revenue, and ROAS from ads (and on all revenue). ROAS uses
  the spend in the orders' currency.
- **Totals** across clients: spend per currency with results and cost per result, leads, and sales and ROAS per
  orders' currency. Amounts in different currencies are never added together.
- Sort by spend (default), leads, sales, revenue or ROAS from the column headers (`?sort=`). A client's name opens its
  dashboard with the same dates.
- An ad account Meta refuses (expired token, no access, rate limit) is listed in a warning and left out; client
  accounts with nothing linked are listed under the table.
- Only client accounts where the person has the Meta Ads module are included (RLS on `meta_ad_accounts` and the
  credentials function). The app's numbers follow their own modules: someone without Contacts or Payments in a client
  account sees zero leads or sales there.
- Meta is read with the light report (account totals and ad set results, no campaign or ad lists), 4 ad accounts at a
  time, with the same cache as the dashboards. The app's numbers for every client come from one statement
  (`metaAppResultsMany`).

## Ads to revenue

Every Meta Ads dashboard (the client's own and the agency view) and the client account's **Reporting** page start with
one strip that shows **every objective side by side** for the chosen dates, whatever an ad account's result setting
(`meta_ad_accounts.result_type`, still used for the report's own "Results" tiles below it) says:

- **Ad spend** (Meta). On the dashboard it's the spend just read from Meta; on Reporting it's the stored daily numbers
  (below). Spend in another currency than the orders' is shown in the hint and **never added in**.
- **Leads**: new contacts in the range, how many came from Meta ads, and the leads Meta itself reports.
- **Appointments**: booked in the range (not waiting for payment) and how many of those came from ads; **showed** is
  the appointments that took place in the range and were marked Completed.
- **Sales** and **Revenue**: paid orders in the range in the orders' main currency (revenue before refunds), with the
  part from ads, and the purchases Meta reports.
- **Cost per lead** (spend ÷ leads from ads; the hint shows spend ÷ Meta's leads), **Cost per booking** (spend ÷
  bookings from ads), **CAC** (spend ÷ distinct paying customers from ads) and **True ROAS** (revenue from ads ÷ spend,
  only in the same currency; the hint shows ROAS on all revenue).
- **Won deals**: deals won in the range, their value in the orders' currency, and how many came from ads.

"From Meta ads" means the contact's (or order's) tracking has an `fbclid` or a Facebook / Instagram `utm_source`.
**First touch / Last touch** (`?touch=last`; first is the default) picks which visit counts: the first ad click the
tracker saw (`first_*` fields) or the latest. For orders, last touch uses the order's own tracking when it has one,
like the Attribution report (`orderTouchOf`, `metaTouch` in `packages/core/src/attribution.ts`).

Dates: the Meta Ads presets (Today, Yesterday, This week, Last 7 / 14 days, This month, Last month, Last 30 / 90 / 365 days, Lifetime) and
**Custom** (any two days, `?since=&until=`). Everything is read as the signed-in person (RLS), so a module they can't
open counts as zero. Code: `adsFunnelCrm` / `adsFunnel` in `packages/core/src/ads-funnel.ts`, the strip in
`apps/web/src/components/ads-funnel/`, `loadAdsFunnel` in `apps/web/src/lib/ads-funnel.ts`. MCP:
`get_meta_ads_report` returns it as `adsToRevenue` (with `touch`, and `since` / `until`).

## Daily insights

Meta's numbers are also stored per ad, per day (`meta_daily_insights`), so reports don't depend on Meta answering
while a page loads and Reporting can show spend without calling Meta.

- **What's stored**: one row per linked ad account, day (the ad account's own days, as Meta reports them) and ad, with
  campaign / ad set / ad ids and names, the ad's status (recent days), currency, and spend, impressions, reach,
  frequency, clicks, link clicks, outbound and unique outbound clicks (and CTR), CPM, CPC, CTR, the raw `actions`,
  `action_values`, `conversions` and `conversion_values`, 3-second video plays and the 25 / 50 / 75 / 100% and
  ThruPlay counts, add to cart, Meta's leads, purchases and purchase value.
- **Sync** (`runMetaInsightsSync` in `packages/core/src/meta-insights.ts`, Graph API `META_GRAPH_VERSION`, v27.0 by
  default, `level=ad`, `time_increment=1`): the jobs tick takes up to 15 due accounts every 5 minutes. An account's **last 3
  days** are fetched again when they're older than about an hour, then **one 14-day step** of its history, until the
  history reaches `META_INSIGHTS_BACKFILL_DAYS` (90 by default, 3–400). Each save replaces exactly the days it
  fetched. Opening a Meta Ads dashboard or Reporting also refreshes the accounts the person can see once the page is
  sent, if their numbers are older than 15 minutes (stale-while-revalidate, `refreshMetaInsights`).
- **Failures**: Meta's rate limit holds the account back 15 minutes and ends that run; an expired token or no access
  6 hours; an account without a token yet (Meta not connected, or the client's own connection missing) 6 hours; other
  errors an hour. The error shows under the strip.
- **Who can write and read**: only the service role writes (`app.meta_insights_due`, `app.meta_insights_save`,
  `app.meta_insights_fail`; people can't insert or change rows). People with Meta Ads **or** Reporting in the client
  account can read them (RLS). Unlinking an ad account removes its stored numbers and sync state. Sync state:
  `meta_insights_sync` (last sync, how far back, retry time, last error).
- Migrations 1470 (tables) and 1471 (functions, RLS).

## Drill-down

Both Meta Ads dashboards (the client's own and the agency view, for the selected client) have view tabs under the dates:
**Overview** (the report read from Meta) and **Campaigns**, **Ad sets**, **Ads** and **Creatives**, which come from the
stored daily insights (above) for any preset or custom range.

- **Address**: `?level=campaign|adset|ad|creative`, `&campaign=<id>`, `&adset=<id>`, `&q=` (search a name or id),
  `&status=active` (Active / All), `&sort=` (any metric id of the catalog; costs sort cheapest first), next to the range, `account` and
  `touch`. Clicking a campaign opens its ad sets; an ad set, its ads. The breadcrumb ("All campaigns › Campaign › Ad
  set") and **Clear filter** go back. Changing the ad account keeps the view but drops the campaign / ad set.
- **Columns** per row come from the open view (see "Metrics, cards and columns" below); Standard's are spend,
  impressions, reach (daily reach added up: Meta's reach over several days can't be added exactly), clicks, CTR, unique
  outbound CTR (unique outbound clicks ÷ reach), CPM, Meta's leads, CRM leads, appointments booked, showed, sales,
  revenue, CPL, cost per booking, CAC and true ROAS. Spend and costs are in the row's ad account currency; revenue is in
  the orders' main currency, and true ROAS is shown only when both are the same. The totals above the table are per
  currency, never added across.
- **Status**: an ad's effective status from Meta (`meta_ad_creatives.effective_status`, else the latest stored day's);
  a campaign or ad set is Active when one of its ads is, else Paused when one is paused. **Active** shows only those.
- **CRM joins** (`metaBreakdown` in `packages/core/src/meta-breakdown.ts`): the same leads (new contacts),
  appointments, paid orders and won deals as Ads to revenue, counted only when they came from Meta ads by the touch
  model (`?touch=`). Each is matched by the ids in its tracking (`utm_campaign_id` or `utm_id`, `utm_adset_id`,
  `utm_ad_id`), most specific first; without ids, by name (`utm_campaign`, `utm_adset` or `utm_term`, `utm_ad` or
  `utm_content`, case ignored) when exactly one campaign, ad set or ad (ever stored for the account) has it. What
  matches nothing is shown as "Not matched" under the totals (only without filters). Names and parents come from every
  stored day, so a lead in range still finds an ad that spent earlier.
- Read as the person (RLS): Meta Ads or Reporting for the numbers, and each CRM module they can open.

## Creatives

The **Creatives** tab is a leaderboard of ads with their creative: thumbnail (or image), ad name, campaign › ad set,
status, the ad's title and text, a **Preview the ad** link, and spend, true ROAS, revenue, CRM leads, CPL and unique
outbound CTR. Video ads add watch rates: 3-second views ÷ impressions, and 25 / 50 / 75 / 100% and ThruPlay ÷ 3-second
views. Sort by any of them; Active / All and search as above.

- **Stored** in `meta_ad_creatives` (one row per client account, ad account and ad: ad name, campaign and ad set ids,
  effective status, creative id, thumbnail and image URL (https only), body, title, call to action, object type, video
  id, preview link). The insights sync reads them with the recent days, in the same `/act_…/ads` call it used for the
  statuses (`META_AD_FIELDS`, thumbnails at 600 px), and saves them with `app.meta_creatives_save` (service role
  only). A later read without a picture keeps the last one. If Meta refuses the creative fields, only the statuses are
  read, as before.
- People with Meta Ads or Reporting read them (RLS); nobody writes them directly. Unlinking an ad account removes them
  (`app.meta_insights_forget`).
- Migrations 1473 (table) and 1474 (policies, functions).

## Metrics, cards and columns

Every number the Meta Ads dashboards can show is one metric of the catalog in `packages/core/src/meta-metric-catalog.ts`
(browser-safe, also `@asr/core/meta-metric-catalog`): an id, label, category, format, description, whether lower is
better (costs: sorted cheapest first) and how it's worked out from one row or the totals (`MetaMetricInput`).

| Category | Metrics |
|---|---|
| Delivery | Spend, Impressions, Reach, Frequency, CPM |
| Engagement | Clicks, Link clicks, Outbound clicks, Unique outbound clicks, CTR, Unique outbound CTR, CPC |
| Video | 3-second views, Hook rate (3-second views ÷ impressions), 25 / 50 / 75 / 100% and ThruPlay rates (÷ 3-second views) |
| Meta conversions | Meta leads, Cost per Meta lead, Add to carts, Cost per add to cart, Meta purchases, Meta purchase value, Meta AOV, Meta ROAS |
| CRM & Revenue | CRM leads, Booked, Showed, No-shows, No-show rate, Show rate, Sales, Customers, Revenue, AOV, Won deals, Won value, New deals, New deal value, Open deals, Open value, Lost deals, Lost value, Average deal value, Close rate (won deals ÷ showed) (from Meta ads, by touch) |
| Unit economics | CPL, Cost per booking, Cost per show, CAC, True ROAS (only when the ad account and the CRM use the same currency) |
| Custom metrics | the account's own formula metrics (below) |

CRM counts are of leads from Meta ads by touch, in the range: no-shows are their appointments marked no-show that
start in it; new, open and lost deals (lost or abandoned) are their deals created in it.

- **KPI cards**: the Overview's "Ads to revenue" cards on the client's Meta Ads page and the agency view
  (`AdsKpiCards`), from the chosen spend group (an ad account or one currency) and the CRM's counts from Meta ads
  (`adsFunnelInput`). The Reporting page keeps its fixed strip.
- **Table columns**: the Campaigns / Ad sets / Ads tables (`tableColumns` in `components/meta-breakdown/view.tsx`); each
  heading sorts by its metric. The Creatives leaderboard keeps its own columns.
- **Views** (`components/meta-breakdown/customize.tsx`): chips under the view tabs for the built-in presets
  (**Standard**, **Call funnel / Lead gen**, **E-commerce / Low-ticket**, **Creative testing**, **Executive summary**,
  `META_VIEW_PRESETS`) and pinned saved views, a **Saved views** menu, and **Customize**: a panel with KPI cards,
  Table columns and Custom metrics tabs (add by category, move up / down, remove; up to 16 cards and 24 columns), **Apply** (to the
  address only; cards and columns together, whichever tab was edited), **Reset** (both kept at the panel's bottom), **Save changes to …**, **Save as a new view** (name, pin, open by default, share with the
  team) and pin / default / delete for the open view.
- **Address**: `?view=<preset key or saved view id>`, `&cards=<ids>` and `&cols=<ids>` (comma-separated, unsaved
  changes), next to the others. `chooseMetaView` (`packages/core/src/meta-views.ts`) picks `?view`, else the
  person's own default, else the account's shared default, else Standard; then `cards` / `cols` replace its lists.
- **Saved views** are stored in `meta_ads_views` (one row per view: client account, `owner_id` (null: shared with the
  account's team), name, `cards` and `columns` as metric ids, `is_default`, `pinned`; one shared default and one
  default per person). RLS: the Meta Ads module to read shared views and one's own; anyone with the module saves,
  changes and deletes their own; shared ones need **Connect and change Meta Ads** (`meta_ads.manage`). `anon` has
  nothing. Audit and `set_updated_at` triggers. Up to 50 per account. Migration 1475.

## Launcher

Pages: Meta Ads → **Campaigns** → New campaign (`/s/<sub>/meta-ads/launch/new`), a campaign's page
(`launch/<id>`) and Edit while it's still a draft (`launch/<id>/edit`).

Who can: the `meta_ads.launch` permission ("Create and activate Meta ad campaigns", sensitive), given to agency owners,
admins and managers and client owners and admins. Everyone with the module can see the campaign list.

### What the builder sets

All rules live in `packages/core/src/meta-ads-launch-spec.ts` (browser-safe; the builder shows problems as you type,
and the server checks again before saving and before creating).

- **Campaign**: name, objective (Traffic, Leads, Sales, Engagement, Awareness), special ad categories (credit,
  employment, housing, social issues / politics, online gambling and gaming) and the countries they apply in.
  `special_ad_categories` is always sent (empty when none). Housing, employment and credit force ages 18–65, all
  genders, no demographic targeting and 25 km city radius, as Meta requires.
- **Budget**: campaign budget (Advantage+ campaign budget) or ad set budget, daily or lifetime (a lifetime budget needs
  an end date), in the ad account's currency (sent in minor units). Ad set budgets send
  `is_adset_budget_sharing_enabled=false`.
- **Ad set**: name, performance goal (per objective), pixel and conversion event for Sales/Leads website goals,
  start/end, locations (countries, regions, cities with a radius; Meta's location search), age, gender, detailed
  targeting (interests, behaviours and demographics from the ad account's `targetingsearch`, falling back to
  `search?type=adinterest`) and Advantage+ audience (`targeting_automation.advantage_audience`, always sent; when on,
  age from must be 25 or lower and age to is 65+). EU countries ask for "paid for by" and "beneficiary" (`dsa_payor`,
  `dsa_beneficiary`).
- **Placements**: Advantage+ (no placement fields: Meta picks) or Manual, a checklist of every position the current API
  accepts, grouped by platform (`publisher_platforms` plus `facebook_positions`, `instagram_positions`,
  `threads_positions`, `audience_network_positions`, `messenger_positions`, `whatsapp_positions`) and devices. The
  builder enforces Meta's pairing rules:
  - Audience Network needs Facebook Feed; Facebook Stories need Facebook Feed or Instagram Stories; Marketplace,
    Search, profile feed and notifications need Facebook Feed; Threads needs the Instagram feed.
  - Sponsored messages must be the only placement; the right column can't be the only placement for a video.
  - In-stream and rewarded video take video ads only.
  - WhatsApp Status needs a click-to-WhatsApp ad and marketing messages need WhatsApp onboarding, so both are shown
    but can't be picked here.
  - Removed positions (Facebook `video_feeds`, Messenger `story`, `messenger_home`) aren't offered.
  "Check with Meta" calls `GET /act_<id>/ad_campaign_placement` with the objective, goal, billing event and promoted
  object and shows the positions Meta won't use plus its recommendations. After the ad set is created, the app reads
  `targeting{effective_*_positions}` back and shows **Where Meta will show it** on the campaign's page.
- **Ad**: Page / Instagram identity, name, single image or single video from the media library, primary text,
  headline, description, call to action, website URL.
- **URL parameters**: a UTM builder (`utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term` plus up to
  10 more) with Meta's macros (`{{campaign.name}}`, `{{adset.name}}`, `{{ad.name}}`, `{{campaign.id}}`, `{{adset.id}}`,
  `{{ad.id}}`, `{{placement}}`, `{{site_source_name}}`), written to the creative's `url_tags` (the link itself stays
  clean). The preview shows the final link.
  - "Add the campaign, ad set and ad ids and names…" (on by default, `ad.utm.ids` through MCP; drafts saved before it
    have it on) adds `utm_id` and `utm_campaign_id` = `{{campaign.id}}`, `utm_adset` / `utm_adset_id`, `utm_ad` /
    `utm_ad_id`, `placement` and `site_source_name` (`META_ID_PARAMS`), the keys the tracker stores, so every lead's
    Tracking details show its campaign, ad set and ad with their ids. An extra parameter with one of those keys wins.
  - The same template for ads made in Ads Manager (Ad → Tracking → URL parameters):
    `utm_source=facebook&utm_medium=paid_social&utm_campaign={{campaign.name}}&utm_content={{ad.name}}&utm_term={{adset.name}}&utm_id={{campaign.id}}&utm_campaign_id={{campaign.id}}&utm_adset={{adset.name}}&utm_adset_id={{adset.id}}&utm_ad={{ad.name}}&utm_ad_id={{ad.id}}&placement={{placement}}&site_source_name={{site_source_name}}`.
    Meta's own names (`campaign_id`, `adset_id`, `ad_id`, `campaign_name`, `adset_name`, `ad_name`) work too
    (docs/FORMS.md "Tracking").
- **Advantage+ creative**: a master switch plus a checkbox for every documented
  `degrees_of_freedom_spec.creative_features_spec` feature that applies to the format. Meta turns several on by default,
  so every feature that's off is sent as an explicit `OPT_OUT` (and with the master switch off, all of them are).
  Generative-AI features start off. `product_extensions` opts out with `action_metadata: {type: "MANUAL"}` (v27).
  Music is `asset_feed_spec.audios`: `[{type: "random"}]` when on, `[]` when off.

### Creating it

`launchMetaCampaign` (`packages/core/src/meta-ads-launch.ts`) runs the steps in order, saving each Meta id in its own
transaction the moment it exists:

1. **Media**: images are uploaded as bytes to `/act_<id>/adimages` (hash saved); videos are sent to
   `/act_<id>/advideos` by `file_url` (the media library's public URL) and polled (`status.video_status`). While Meta is
   still preparing a video the record is `processing`; the campaign's page carries on every 6 seconds.
2. **Campaign** (`status=PAUSED`), 3. **Ad set** (`PAUSED`, then the effective placements are read), 4. **Creative**
   (`object_story_spec` link_data or video_data with the thumbnail, `url_tags`, `degrees_of_freedom_spec`,
   `asset_feed_spec`), 5. **Ad** (`PAUSED`).

Then the record is `paused`. **Activate** sets the ad, ad set and campaign to `ACTIVE` (Meta reviews the ad first);
**Pause** pauses the campaign.

- **Idempotent retries**: a 5-minute lock stops two runs at once; a retry starts at the first step without an id; before
  creating, it looks for an object with the same name created since the first attempt (a request that timed out but
  went through) and adopts it instead of making a duplicate.
- **Errors**: Meta's own explanation is shown (`error_user_title` / `error_user_msg`, else `message`) with the step,
  the field Meta blamed (`error_data.blame_field_specs`) and the `fbtrace_id` for Meta support. The record keeps
  `status=failed`, the step, the error and the detail; **Try again** carries on from that step.
- Drafts (nothing in Meta yet) can be edited and deleted. Once a campaign exists in Meta its settings are changed in
  Ads Manager (the page links there) or with the MCP tools below; **Duplicate** makes an editable copy.

### Data

- `meta_ad_launches` (agency_id, sub_account_id, composite FK): name, status (`draft`, `launching`, `processing`,
  `paused`, `active`, `failed`), the builder's payload, step, image hash / video id, campaign / ad set / creative / ad
  ids, effective placements, error and detail, lock, first attempt, launched / activated times, created_by. RLS: the
  module reads; `meta_ads.launch` inserts and updates; only rows with no campaign id can be deleted. Audit and
  updated_at triggers.
- `meta_ad_links` gained `token_source`, `token_expires_at`, `meta_user_id` (never readable), `page_id`, `page_name`,
  `instagram_user_id`, `instagram_username`.
- The media library opens for Meta Ads (`app.media_can`), since creatives come from it.

Migrations: 0270 (tables/columns), 0271 (permission, policies, triggers, data deletion, media access).

## Managing live campaigns

`packages/core/src/meta-ads-manage.ts`, through the MCP tools (`apps/web/src/lib/mcp/tools-meta-manage.ts`): read and
change **any** campaign, ad set or ad in a linked ad account, whether the launcher or someone in Ads Manager made it. It
reuses the launcher's schemas, rules and payloads (`meta-ads-launch-spec.ts`), so both send Meta the same things.

- **Ownership**: an agency's token sees many clients' ad accounts, so every id is read from Meta first
  (`findLive`) and its `account_id` must be an ad account linked to this client account (with the connection it was
  linked with). Otherwise nothing is read further or written, and it says the id wasn't found. Ids must be digits. The
  object's own fields are asked for, so an ad set's id isn't taken as a campaign's. A pixel, Page or Instagram account
  other than the saved ones must be one the ad account can use.
- **Who**: looking needs the module; every change needs `meta_ads.launch`, checked by the tool and again in the database
  (`app.can`) before anything is sent. `meta_ads.manage` (connect and change settings) isn't enough.
- **Amounts** go in and out in the ad account's currency (`toMinorUnits` / `fromMinorUnits`; no cents for JPY, IDR…).
  The currency is Meta's, else the saved one, and never guessed.
- **Budgets**: a campaign budget (CBO) is changed on the campaign and an ad set budget (ABO) on the ad set; the wrong
  one is refused with where to change it. A daily and a lifetime budget can't be sent together.
- **Targeting changes** are merged: Meta replaces the whole `targeting` object, so the current one is read, only the
  parts passed are replaced, and the rest (custom audiences, exclusions…) is sent back.
- **Bid amount**: works with a bid cap or cost cap strategy. An ABO ad set without a cap is moved to
  `LOWEST_COST_WITH_BID_CAP` (the answer says so); under a CBO campaign the strategy is the campaign's.
- **New ad sets and ads** are always `PAUSED`. An ad set follows its campaign's objective, special ad categories and
  budget. Without an ad yet, manual placements keep video-only positions (Meta leaves image ads out of them).
- **Videos** for a new ad are uploaded once: the upload's title carries a hash of the Library file, so calling again
  while Meta prepares it (`PROCESSING`, nothing created yet) finds it.
- **Launcher records**: turning a launcher campaign on or off here updates its `meta_ad_launches` status too, so its page
  shows the right button.
- **Errors**: a missing `ads_management` permission (codes 3, 10, 200–299, 294) says to reconnect Meta and where; anything
  else is Meta's own explanation. When Meta didn't answer, it says the change may still have gone through (creating
  isn't retried on its own).
- **Activity log**: changes to live objects aren't recorded in the app's activity log (they change nothing in the
  database, except a launcher campaign's status). Meta's own Activity history in Ads Manager shows them under the
  connection's user.

## App Review: `ads_management` screencast script

Meta asks for one screencast per permission showing the full flow, with the app in English, captions where the
UI isn't obvious, and a test ad account. Record at 1080p, about 2–3 minutes, no real client data.

1. **Sign in** to `https://crm.asrmediapro.com` as a test agency user. Caption: "ASR Media Pro is a CRM for agencies
   and their clients. Clients create and manage Meta ad campaigns from it."
2. Open a client account → **Meta Ads → Settings**. Click **Continue with Facebook**.
3. In the Facebook dialog, show the permissions requested (ads_management, ads_read, pages_show_list,
   pages_read_engagement, instagram_basic, business_management) and pick the test business, ad account and Page.
   Caption: "We use ads_management to create campaigns, ad sets, creatives and ads in the ad account the user picked,
   and to pause or activate them."
4. Back in the app, show the connected state, choose the **ad account** and the **Page / Instagram identity**
   (pages_show_list, instagram_basic, business_management).
5. **Campaigns → New campaign**. Fill in: objective Traffic, a daily budget, a location (search), ages, one interest
   (search), Manual placements (tick a few, show a pairing warning, press **Check with Meta**), pick an image, write
   the text and link, add UTM parameters with a macro, leave Advantage+ creative off.
6. Press **Create in Meta (paused)**. Show the steps turning green and the "Where Meta will show it" list. Caption:
   "Everything is created paused; nothing spends until the user activates it."
7. Click **Open in Ads Manager** and show the same paused campaign, ad set and ad in Ads Manager.
8. Back in the app press **Activate**, confirm, then **Pause**. Show the status in Ads Manager changing each time.
9. Caption to close: "Users can disconnect at any time from Settings, or remove the app in Facebook settings; we then
   delete the token (data deletion callback)."

For `pages_read_engagement` / `pages_show_list` / `instagram_basic` / `business_management`, reuse steps 2–4 (picking
the Page and Instagram account the ads run as).

## Custom metrics

The account's own formula metrics (`packages/core/src/meta-custom-metrics.ts`, Customize → **Custom metrics**): a name,
a formula, a format (`money`, `crm_money`, `count`, `percent`, `decimal`, `roas`), lower is better and a description.
Each gets a key (`cm_` and 10 hex) and is used by that key everywhere a catalog id is: KPI cards, table columns, sorts,
saved views (`meta_ads_views`), the address (`cards`, `cols`, `sort`) and the MCP tools. They show under "Custom
metrics" in the panel's metric list.

- **Formulas** (`packages/core/src/meta-formula.ts`): catalog metric ids, numbers, `+ - * /` and parentheses, parsed by
  a small recursive-descent parser (no `eval`; up to 500 characters, 200 tokens, 40 levels). Unknown names are refused
  when saving (`checkFormula`); a custom metric can't use another one. In a formula, percentages are fractions (CTR 2%
  is 0.02) and CRM money is in major units; the result is stored as the catalog keeps that format (percent ×100, CRM
  money in minor units). Division by 0 shows —, and so does mixing Meta money and CRM money when the ad account and the
  CRM use different currencies.
- **Pipeline stages**: `stage_<first 8 hex of the stage id>` is the number of deals created in the range (of leads
  from Meta ads) that reached the stage (its furthest stage, from `deal_stage_moves` and the current one, is at or
  after it, or it was won), `stage_<8 hex>_value` their value. They're counted only when a shown metric uses one
  (`needsStageCounts`). The panel's "Insert a metric" lists every pipeline's stages.
- **Templates** (`META_CUSTOM_METRIC_TEMPLATES`), one click to add, then change: **Abandoned carts**
  (`meta_add_to_cart - meta_purchases`), **Money lost on abandoned carts** (`(meta_add_to_cart - meta_purchases) * aov`),
  **Money lost on no-shows** (`(booked - showed) * close_rate * avg_deal_value`), **Money lost on lost deals**
  (`lost_value`) and **Unconverted pipeline value** (`open_value + lost_value`). Replace `aov` or
  `avg_deal_value` with a number for a fixed value.
- **Preview**: the panel's Preview works the formula out over the shown dates, touch and accounts (as the person).
- **Stored** in `meta_ads_custom_metrics` (client account, `owner_id` (null: shared with the team), `created_by`,
  `key` (unique per account), name, formula, format, `lower_is_better`, description). RLS like `meta_ads_views`: the
  Meta Ads module to read shared ones and one's own; anyone with the module saves, changes and deletes their own;
  shared ones need **Connect and change Meta Ads**. `anon` has nothing. Audit and `set_updated_at` triggers. Up to 100
  per account. Deleting one leaves its key in views, which then don't show it. Migration 1476.

## Funnel

The **Funnel** tab (`?level=funnel`, on the client's Meta Ads page and the agency view;
`packages/core/src/meta-funnel.ts`, `components/meta-breakdown/funnel.tsx`): a waterfall from Meta's **Impressions**
and **Link clicks** for the ads shown to the **CRM leads** whose first or last touch (the toggle) was a Meta ad and who
were added in the range, then of those people: **Booked**, **Showed**, **Got a deal**, each **stage** of a pipeline,
**Won** and **Paid**, whenever that happened. Each step has its count, its value (deals: their values; paid: revenue),
its rate from the step before and the drop-off (people and value). Below: leakage cards (no-shows, lost deals and
their value, open deals and their value, carts Meta saw abandoned).

- **Filters** (`?campaign=&adset=&ad=`): the leads whose tracking matches the campaign, ad set or ad (by Meta's id,
  else a name only one has, as in the drill-down), and Meta's numbers of those ads. With one ad account picked (of
  several), only leads matched to its ads count.
- **Pipeline** (`?pipeline=<id>`, or `all`): whose stages are shown; by default the one most of these leads' deals are
  in. "All pipelines" shows deals in any pipeline and no stages.
- Read as the person (RLS): a CRM module they can't see counts as nothing. Up to 20,000 leads.

## MCP tools

`apps/web/src/lib/mcp/tools-meta-ads.ts`, for AI tools connected to the app's MCP server. They run as the signed-in
person (RLS applies) and use the same core functions as the app, so the rules, checks and paused default are the same.

| Tool | Needs | What it does |
|---|---|---|
| `list_meta_ad_accounts` | `meta_ads.launch` | every linked ad account (`linked`: id, name, currency, connection) and every ad account the connections see; `refresh: true` skips the cache and adds one linked account's Pages and Instagram accounts (Refresh accounts) |
| `list_meta_pages` | `meta_ads.launch` | Pages, Instagram accounts and pixels a linked ad account can use, plus its saved ad identity |
| `search_meta_interests` | `meta_ads.launch` | detailed targeting search (`targetingsearch`) |
| `search_meta_locations` | `meta_ads.launch` | country / region / city search |
| `check_meta_placements` | `meta_ads.launch` | the builder's "Check placements with Meta": positions Meta wouldn't use for the objective and goal, plus its recommendations; creates nothing |
| `list_meta_campaigns`, `get_meta_campaign` | the module | launcher campaigns, status, Meta ids, errors, live status and review notes |
| `create_meta_campaign` | `meta_ads.launch` | the builder's payload (`campaign`, `budget`, `adset`, `ad`, optional `identity`) in the chosen ad account; saved, then created in Meta **paused** (`create_in_meta: false` only saves a draft) |
| `launch_meta_campaign` | `meta_ads.launch` | create a saved draft in Meta, or carry on after a failure / while a video is processing; safe to repeat |
| `set_meta_campaign_active` | `meta_ads.launch` | activate (starts spending) or pause; marked destructive so clients ask first |
| `list_live_meta_campaigns` | the module | live campaigns of a linked ad account, Ads Manager's too: status, budgets, `budget_level` (`campaign` = CBO, `adset` = ABO), spend cap, `issues_info`; `status` filter, `limit`, `after` (from `nextCursor`) (in `tools-meta-manage.ts`, as are the next seven; "Managing live campaigns" above) |
| `list_live_meta_adsets` | the module | live ad sets of the ad account or a `campaign_id`: budgets, goal, bid, pixel event, full targeting, schedule, issues |
| `list_live_meta_ads` | the module | live ads of the ad account, a `campaign_id` or an `adset_id`: status, creative summary, issues, tracking specs |
| `set_meta_object_status` | `meta_ads.launch` | `ACTIVE` or `PAUSED` on any `campaign`, `adset` or `ad`; destructive, ask before activating |
| `update_meta_campaign` | `meta_ads.launch` | name, daily or lifetime budget (CBO), spend cap (`null` removes it), status (destructive) |
| `update_meta_adset` | `meta_ads.launch` | name, daily or lifetime budget (ABO), bid amount, end time, status, goal, targeting parts, EU names (destructive) |
| `create_meta_adset` | `meta_ads.launch` | a paused ad set in any existing `campaign_id`, with `create_meta_campaign`'s `adset` settings; `budget` for ABO only |
| `create_meta_ad` | `meta_ads.launch` | a paused ad in any existing `adset_id` from a Library file, with `create_meta_campaign`'s `ad` settings (Advantage+ creative off, ids in the link by default) |
| `list_meta_clients` | agency member | an agency's client accounts with their Meta status (`linked`, `not_linked`, `token_issue`) and every linked ad account with the connection it uses |
| `get_meta_agency_summary` | agency member | every client's Meta spend and results per currency for a range, next to the app's leads, sales and revenue (in rupees) and ROAS from ads, with totals, refused ad accounts and unlinked clients (the All clients table) |
| `get_meta_ads_breakdown` | the module | the drill-down: per campaign, ad set, ad or creative (`level`), Meta's stored numbers next to CRM leads, appointments, sales, revenue and won deals by `touch`, with CPL, cost per booking, CAC and true ROAS; `status`, `sort_by` (any catalog metric or custom metric key), `campaign_id`, `adset_id`, `search`, `range` or `since` / `until`; `view` (a preset or saved view) or `columns` (catalog ids or `cm_…` keys) add each row's `metrics` (value and formatted) (in `tools-more.ts`) |
| `list_meta_ads_metrics` | — | the metric catalog by category (id, label, format, description, lower is better), the limits and the presets (custom metrics: `list_meta_ads_custom_metrics`) |
| `list_meta_ads_views` | the module | the presets and the saved views the person sees, which opens by default for them, and whether they can share (in `tools-meta-views.ts`, as are the next five) |
| `create_meta_ads_view` | the module (`meta_ads.manage` to share) | save a view: `cards` / `columns`, or `from_preset` / `from_view_id` with `add_*` / `remove_*`; `shared`, `is_default`, `pinned` |
| `update_meta_ads_view` | own view, or `meta_ads.manage` for shared | rename, replace or add / remove cards and columns, pin, default |
| `pin_meta_ads_view`, `set_default_meta_ads_view` | as above | pin or unpin; make a view the default, or clear the person's own (or with `shared`, the team's) default |
| `delete_meta_ads_view` | as above | delete a saved view (destructive; presets can't be deleted) |
| `list_meta_ads_custom_metrics` | the module | the custom metrics the person sees (key, formula, format, shared, whether they can change it), the templates, the pipeline-stage variables and the formats |
| `create_meta_ads_custom_metric` | the module (`meta_ads.manage` to share) | a formula metric from `name` / `formula` / `format` or a `template`; `add_to_view_id` with `add_as` (card, column, both) puts it on a saved view |
| `update_meta_ads_custom_metric`, `delete_meta_ads_custom_metric` | own metric, or `meta_ads.manage` for shared | change name, formula, format, lower is better, description (the key stays); delete (destructive) |
| `preview_meta_ads_custom_metric` | the module | a saved metric or an unsaved formula worked out over the totals for a range and touch, with each variable's value |
| `get_meta_ads_funnel` | the module | the Funnel tab: steps with counts, values (rupees), rates and drop-offs, leakage; `campaign_id`, `adset_id`, `ad_id`, `pipeline_id` (or `all`), `touch`, `range` or `since` / `until` |
| `get_meta_ads_report` | the module | the report (spend, results, ROAS, by day and campaign) plus `app`: the app's leads, sales and revenue for the same dates and ROAS from them (in `tools-more.ts`); without `ad_account_id`, all linked accounts added up (`currencies` when they spend in more than one) |

Every tool that works in one ad account takes an optional `ad_account_id` (`act_…` or digits, from
`list_meta_ad_accounts`); left out, it's the first linked one. An id that isn't linked is refused with the list of
linked ones.

Results include the app link and the Ads Manager link, and a `next` hint (for example "ask the user before
activating"). Tokens are never returned.

## Not yet

- Changing live campaigns, and several ad sets or ads per campaign, in the app itself (the MCP tools do it).
- Carousels, lead forms (instant forms), click-to-WhatsApp/Messenger destinations, catalogue
  (Advantage+ shopping) campaigns.
- Heavy video uploads go through `file_url` (Meta downloads from the public media URL), so no worker job is needed.
