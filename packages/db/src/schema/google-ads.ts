import { sql } from "drizzle-orm";
import { bigint, check, date, foreignKey, index, integer, numeric, pgTable, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { agencies, profiles, subAccounts } from "./tenancy";

/**
 * Google Ads and YouTube Ads reporting (docs/GOOGLE_ADS.md), modelled on Meta Ads. Google is reached directly with
 * ASR's own OAuth client (GOOGLE_MARKETING_OAUTH_CLIENT_ID / _SECRET, scope `adwords`); no Composio. The Google Ads API
 * is free and nothing is ever written to Google: these tables are read-only reporting.
 */

/**
 * An agency's Google Ads connection (Agency → Google Ads): the Google sign-in that can open ASR's Manager (MCC) account,
 * as an encrypted OAuth refresh token (APP_ENCRYPTION_KEY, never readable through the API), and which manager account
 * calls go through (`login_customer_id`). One per agency.
 */
export const googleAdsConnections = pgTable(
  "google_ads_connections",
  {
    agencyId: uuid("agency_id")
      .primaryKey()
      .references(() => agencies.id, { onDelete: "cascade" }),
    encryptedRefreshToken: text("encrypted_refresh_token").notNull(),
    /** Last 4 characters of the refresh token, to recognise it. */
    tokenHint: text("token_hint").notNull(),
    /** The Google account that connected (shown on the page). */
    googleEmail: text("google_email"),
    /** The manager (MCC) account the agency's calls go through (the `login-customer-id` header); null until picked. */
    loginCustomerId: text("login_customer_id"),
    managerName: text("manager_name"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("google_ads_connections_login_customer_check", sql`${t.loginCustomerId} is null or ${t.loginCustomerId} ~ '^[0-9]{10}$'`),
    check("google_ads_connections_email_check", sql`${t.googleEmail} is null or length(${t.googleEmail}) <= 320`),
  ],
);

/**
 * A client account's own Google Ads connection (the fallback for ad accounts that aren't under the agency's manager
 * account): the client signs in with Google from Google Ads → Settings. One per client account; the refresh token is
 * encrypted and never readable through the API.
 */
export const googleAdsLinks = pgTable(
  "google_ads_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    encryptedRefreshToken: text("encrypted_refresh_token"),
    tokenHint: text("token_hint"),
    googleEmail: text("google_email"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "google_ads_links_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("google_ads_links_sub_account_key").on(t.subAccountId),
    index("google_ads_links_agency_idx").on(t.agencyId),
    check("google_ads_links_email_check", sql`${t.googleEmail} is null or length(${t.googleEmail}) <= 320`),
  ],
);

/**
 * The Google Ads customer accounts linked to a client account, any number of them. Each is read with the agency's
 * connection (source 'agency', through its manager account) or the client's own (source 'client'). Currencies are
 * never added together; the time zone is the account's own (Google reports its days in it).
 */
export const googleAdsAccounts = pgTable(
  "google_ads_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    /** The customer id, 10 digits without dashes. */
    customerId: text("customer_id").notNull(),
    accountName: text("account_name"),
    currency: text("currency"),
    timeZone: text("time_zone"),
    source: text("source").notNull().default("agency"),
    /** The manager account calls for this customer go through (login-customer-id); null: the customer itself. */
    loginCustomerId: text("login_customer_id"),
    position: integer("position").notNull().default(0),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "google_ads_accounts_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("google_ads_accounts_sub_account_key").on(t.subAccountId, t.customerId),
    index("google_ads_accounts_agency_idx").on(t.agencyId),
    check("google_ads_accounts_customer_check", sql`${t.customerId} ~ '^[0-9]{10}$'`),
    check("google_ads_accounts_login_customer_check", sql`${t.loginCustomerId} is null or ${t.loginCustomerId} ~ '^[0-9]{10}$'`),
    check("google_ads_accounts_source_check", sql`${t.source} in ('agency', 'client')`),
    check("google_ads_accounts_currency_check", sql`${t.currency} is null or ${t.currency} ~ '^[A-Z]{3}$'`),
  ],
);

const count = (name: string) => bigint(name, { mode: "number" }).notNull().default(0);
const amount = (name: string) => numeric(name, { precision: 16, scale: 4 });
const rate = (name: string) => numeric(name, { precision: 12, scale: 8 });

/**
 * Google's numbers per ad and day (docs/GOOGLE_ADS.md "Daily insights"), read with GAQL SearchStream, so reports read
 * the database instead of waiting for Google. Level 'ad' rows come from `ad_group_ad`; campaigns that report no ads
 * (Performance Max, Smart, …) are stored as one level 'campaign' row per day (ad group and ad empty). Written only by
 * the sync (app.google_ads_insights_save, the service role); people with Google Ads or Reporting read them. Amounts are
 * in the account's currency (never added across currencies); YouTube video metrics are kept as Google reports them.
 */
export const googleAdsDailyInsights = pgTable(
  "google_ads_daily_insights",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    customerId: text("customer_id").notNull(),
    date: date("date").notNull(),
    level: text("level").notNull().default("ad"),
    campaignId: text("campaign_id").notNull(),
    campaignName: text("campaign_name"),
    /** SEARCH, DISPLAY, SHOPPING, VIDEO, PERFORMANCE_MAX, DEMAND_GEN, MULTI_CHANNEL, SMART, … */
    channelType: text("channel_type"),
    channelSubType: text("channel_sub_type"),
    campaignStatus: text("campaign_status"),
    adGroupId: text("ad_group_id").notNull().default(""),
    adGroupName: text("ad_group_name"),
    adGroupStatus: text("ad_group_status"),
    adId: text("ad_id").notNull().default(""),
    adName: text("ad_name"),
    adType: text("ad_type"),
    adStatus: text("ad_status"),
    currency: text("currency"),
    cost: amount("cost").notNull().default("0"),
    impressions: count("impressions"),
    clicks: count("clicks"),
    interactions: count("interactions"),
    conversions: amount("conversions").notNull().default("0"),
    conversionsValue: amount("conversions_value").notNull().default("0"),
    allConversions: amount("all_conversions").notNull().default("0"),
    viewThroughConversions: count("view_through_conversions"),
    /** YouTube / video: TrueView views, view rate (0–1), average cost per view, and the share of impressions watched to 25/50/75/100%. */
    videoTrueviewViews: count("video_trueview_views"),
    videoTrueviewViewRate: rate("video_trueview_view_rate"),
    trueviewAverageCpv: amount("trueview_average_cpv"),
    videoQuartileP25Rate: rate("video_quartile_p25_rate"),
    videoQuartileP50Rate: rate("video_quartile_p50_rate"),
    videoQuartileP75Rate: rate("video_quartile_p75_rate"),
    videoQuartileP100Rate: rate("video_quartile_p100_rate"),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "google_ads_daily_insights_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("google_ads_daily_insights_row_key").on(t.subAccountId, t.customerId, t.date, t.campaignId, t.adGroupId, t.adId),
    index("google_ads_daily_insights_sub_date_idx").on(t.subAccountId, t.date),
    index("google_ads_daily_insights_agency_date_idx").on(t.agencyId, t.date),
    index("google_ads_daily_insights_campaign_idx").on(t.subAccountId, t.campaignId, t.date),
    check("google_ads_daily_insights_customer_check", sql`${t.customerId} ~ '^[0-9]{10}$'`),
    check("google_ads_daily_insights_level_check", sql`${t.level} in ('ad', 'campaign')`),
    check("google_ads_daily_insights_currency_check", sql`${t.currency} is null or ${t.currency} ~ '^[A-Z]{3}$'`),
    check("google_ads_daily_insights_cost_check", sql`${t.cost} >= 0`),
  ],
);

/**
 * Where the daily insights sync stands for each linked Google Ads account: when the recent days were last read, how far
 * back the one-time backfill has got, and the last error. Written only by the sync; Google Ads or Reporting reads it.
 */
export const googleAdsInsightsSync = pgTable(
  "google_ads_insights_sync",
  {
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    customerId: text("customer_id").notNull(),
    syncedAt: timestamp("synced_at", { withTimezone: true }),
    backfilledFrom: date("backfilled_from"),
    backfillDoneAt: timestamp("backfill_done_at", { withTimezone: true }),
    retryAt: timestamp("retry_at", { withTimezone: true }),
    error: text("error"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "google_ads_insights_sync_pkey", columns: [t.subAccountId, t.customerId] }),
    foreignKey({ name: "google_ads_insights_sync_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("google_ads_insights_sync_due_idx").on(t.syncedAt),
    check("google_ads_insights_sync_customer_check", sql`${t.customerId} ~ '^[0-9]{10}$'`),
  ],
);
