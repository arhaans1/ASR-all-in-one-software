import { sql } from "drizzle-orm";
import { bigint, boolean, check, date, foreignKey, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { agencies, profiles, subAccounts } from "./tenancy";

/**
 * An agency's Meta (Facebook) connection: a system-user token with ads_read, from the agency's own
 * Business Manager. Meta's Marketing API is free; nothing is billed through us. The token is
 * encrypted with APP_ENCRYPTION_KEY and can't be read back through the API.
 */
export const metaConnections = pgTable("meta_connections", {
  agencyId: uuid("agency_id")
    .primaryKey()
    .references(() => agencies.id, { onDelete: "cascade" }),
  encryptedToken: text("encrypted_token").notNull(),
  /** Only needed when the Meta app has "Require app secret" switched on. */
  encryptedAppSecret: text("encrypted_app_secret"),
  /** Last 4 characters, to recognise the token. */
  tokenHint: text("token_hint").notNull(),
  /** "facebook_login" for a token from Connect with Facebook (proven with our app's secret); null for a pasted one. */
  tokenSource: text("token_source"),
  /** When a Facebook Login user token runs out (about 60 days); null for tokens that don't expire. */
  tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
  /** The Facebook user who connected it, for Meta's data deletion and deauthorize callbacks. */
  metaUserId: text("meta_user_id"),
  createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Which Meta ad account feeds a client account's Meta Ads dashboard (the agency links it, or the
 * client with their own token), and what counts as a result:
 * "purchase" (sales campaigns), "schedule" (appointment campaigns) or "auto" (every campaign, like
 * Ads Manager's Results column). resultEvents: "standard" and/or "cc:<custom conversion id>".
 */
export const metaAdLinks = pgTable(
  "meta_ad_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    /** Null while a client has saved their own token but not picked an account yet. */
    adAccountId: text("ad_account_id"),
    accountName: text("account_name"),
    resultType: text("result_type").notNull().default("auto"),
    resultEvents: text("result_events").array().notNull().default(sql`'{}'::text[]`),
    campaignFilter: text("campaign_filter"),
    /**
     * The client's own system-user token (optional): used instead of the agency's, so a client can
     * connect ad accounts the agency's Business Manager can't see. Encrypted; never readable via the API.
     */
    encryptedToken: text("encrypted_token"),
    tokenHint: text("token_hint"),
    /** How the client's own token was made: pasted system-user token, or Facebook Login for Business. */
    tokenSource: text("token_source"),
    /** When a Facebook Login token stops working (null: doesn't expire, or a system-user token). */
    tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
    /** The app-scoped Facebook user who connected with Facebook Login (data deletion clears their token). Never readable. */
    metaUserId: text("meta_user_id"),
    /** The identity ads run as (docs/META_ADS.md "Launcher"): a Facebook Page, optionally its Instagram account. */
    pageId: text("page_id"),
    pageName: text("page_name"),
    instagramUserId: text("instagram_user_id"),
    instagramUsername: text("instagram_username"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "meta_ad_links_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("meta_ad_links_sub_account_key").on(t.subAccountId),
    check("meta_ad_links_account_check", sql`${t.adAccountId} ~ '^act_[0-9]{5,20}$'`),
    check("meta_ad_links_result_type_check", sql`${t.resultType} in ('purchase', 'schedule', 'auto')`),
    check("meta_ad_links_token_source_check", sql`${t.tokenSource} is null or ${t.tokenSource} in ('system_user', 'facebook_login')`),
    check("meta_ad_links_meta_user_check", sql`${t.metaUserId} is null or ${t.metaUserId} ~ '^[0-9]{1,40}$'`),
    check("meta_ad_links_page_check", sql`${t.pageId} is null or ${t.pageId} ~ '^[0-9]{1,30}$'`),
    check("meta_ad_links_instagram_check", sql`${t.instagramUserId} is null or ${t.instagramUserId} ~ '^[0-9]{1,30}$'`),
    index("meta_ad_links_meta_user_idx").on(t.metaUserId),
  ],
);

/**
 * A campaign made with the launcher (docs/META_ADS.md "Launcher"): the builder's settings, and the Meta objects created
 * from them (campaign, ad set, creative and ad, all PAUSED until someone activates them). Each step's Meta id is saved
 * as soon as it exists, so a retry carries on where it stopped instead of creating duplicates.
 */
export const metaAdLaunches = pgTable(
  "meta_ad_launches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    adAccountId: text("ad_account_id").notNull(),
    name: text("name").notNull(),
    /** draft → launching → (processing: a video Meta is still preparing) → paused → active; failed keeps the last error. */
    status: text("status").notNull().default("draft"),
    /** The builder's settings (validated by @asr/core metaLaunchInput). */
    payload: jsonb("payload").notNull(),
    /** The step that runs next (or failed): media, campaign, adset, creative, ad, done. */
    step: text("step").notNull().default("media"),
    imageHash: text("image_hash"),
    videoId: text("video_id"),
    campaignId: text("campaign_id"),
    adsetId: text("adset_id"),
    creativeId: text("creative_id"),
    adId: text("ad_id"),
    /** The positions Meta actually uses (effective_*_positions), read after creating the ad set. */
    effectivePlacements: jsonb("effective_placements"),
    error: text("error"),
    /** Meta's error fields (code, subcode, title, message, fbtrace_id, blame fields); never tokens. */
    errorDetail: jsonb("error_detail"),
    /** Set while a request is creating objects, so two clicks can't launch twice (expires after 5 minutes). */
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    /** When the first create request started (a retry adopts objects Meta made after this with the same name). */
    firstAttemptAt: timestamp("first_attempt_at", { withTimezone: true }),
    launchedAt: timestamp("launched_at", { withTimezone: true }),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "meta_ad_launches_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("meta_ad_launches_sub_idx").on(t.subAccountId, t.createdAt),
    check("meta_ad_launches_account_check", sql`${t.adAccountId} ~ '^act_[0-9]{5,20}$'`),
    check("meta_ad_launches_status_check", sql`${t.status} in ('draft', 'launching', 'processing', 'paused', 'active', 'failed')`),
    check("meta_ad_launches_step_check", sql`${t.step} in ('media', 'campaign', 'adset', 'creative', 'ad', 'done')`),
  ],
);

/**
 * The Meta ad accounts linked to a client account (docs/META_ADS.md "Several ad accounts"), any number of them. Each is
 * read with the agency's connection (source 'agency') or the client's own (source 'client': the token on
 * meta_ad_links), and has its own result settings and ad identity (the Page / Instagram account ads run as).
 */
export const metaAdAccounts = pgTable(
  "meta_ad_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    adAccountId: text("ad_account_id").notNull(),
    accountName: text("account_name"),
    /** The account's currency as Meta reports it (amounts in different currencies are never added together). */
    currency: text("currency"),
    source: text("source").notNull().default("agency"),
    resultType: text("result_type").notNull().default("auto"),
    resultEvents: text("result_events").array().notNull().default(sql`'{}'::text[]`),
    campaignFilter: text("campaign_filter"),
    pageId: text("page_id"),
    pageName: text("page_name"),
    instagramUserId: text("instagram_user_id"),
    instagramUsername: text("instagram_username"),
    position: integer("position").notNull().default(0),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "meta_ad_accounts_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("meta_ad_accounts_sub_account_key").on(t.subAccountId, t.adAccountId),
    index("meta_ad_accounts_agency_idx").on(t.agencyId),
    check("meta_ad_accounts_account_check", sql`${t.adAccountId} ~ '^act_[0-9]{5,20}$'`),
    check("meta_ad_accounts_source_check", sql`${t.source} in ('agency', 'client')`),
    check("meta_ad_accounts_result_type_check", sql`${t.resultType} in ('purchase', 'schedule', 'auto')`),
    check("meta_ad_accounts_currency_check", sql`${t.currency} is null or ${t.currency} ~ '^[A-Z]{3}$'`),
    check("meta_ad_accounts_page_check", sql`${t.pageId} is null or ${t.pageId} ~ '^[0-9]{1,30}$'`),
    check("meta_ad_accounts_instagram_check", sql`${t.instagramUserId} is null or ${t.instagramUserId} ~ '^[0-9]{1,30}$'`),
  ],
);

const count = (name: string) => bigint(name, { mode: "number" }).notNull().default(0);
const amount = (name: string) => numeric(name, { precision: 16, scale: 4 });

/**
 * Meta's numbers per ad and day (docs/META_ADS.md "Daily insights"), kept so reports read the database instead of
 * waiting for Meta. Written only by the sync (app.meta_insights_save, the server's service role); people with Meta Ads or
 * Reporting read them. One row per linked ad account, day (the ad account's own time zone, as Meta reports it) and ad.
 * Amounts are in the ad account's currency (currencies are never added together).
 */
export const metaDailyInsights = pgTable(
  "meta_daily_insights",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    adAccountId: text("ad_account_id").notNull(),
    date: date("date").notNull(),
    campaignId: text("campaign_id"),
    campaignName: text("campaign_name"),
    adsetId: text("adset_id"),
    adsetName: text("adset_name"),
    adId: text("ad_id").notNull(),
    adName: text("ad_name"),
    currency: text("currency"),
    /** The ad's effective status when it was synced (ACTIVE, PAUSED, …). */
    status: text("status"),
    spend: amount("spend").notNull().default("0"),
    impressions: count("impressions"),
    reach: count("reach"),
    frequency: amount("frequency"),
    clicks: count("clicks"),
    inlineLinkClicks: count("inline_link_clicks"),
    outboundClicks: count("outbound_clicks"),
    uniqueOutboundClicks: count("unique_outbound_clicks"),
    uniqueOutboundClicksCtr: amount("unique_outbound_clicks_ctr"),
    cpm: amount("cpm"),
    cpc: amount("cpc"),
    ctr: amount("ctr"),
    actionsJson: jsonb("actions_json"),
    actionValuesJson: jsonb("action_values_json"),
    conversionsJson: jsonb("conversions_json"),
    conversionValuesJson: jsonb("conversion_values_json"),
    video3sPlays: count("video_3s_plays"),
    videoP25Watched: count("video_p25_watched"),
    videoP50Watched: count("video_p50_watched"),
    videoP75Watched: count("video_p75_watched"),
    videoP100Watched: count("video_p100_watched"),
    videoThruplay: count("video_thruplay"),
    addToCart: count("add_to_cart"),
    metaLeads: count("meta_leads"),
    metaPurchases: count("meta_purchases"),
    metaPurchaseValue: amount("meta_purchase_value").notNull().default("0"),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "meta_daily_insights_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("meta_daily_insights_ad_day_key").on(t.subAccountId, t.adAccountId, t.date, t.adId),
    index("meta_daily_insights_sub_date_idx").on(t.subAccountId, t.date),
    index("meta_daily_insights_agency_date_idx").on(t.agencyId, t.date),
    index("meta_daily_insights_campaign_idx").on(t.subAccountId, t.campaignId, t.date),
    check("meta_daily_insights_account_check", sql`${t.adAccountId} ~ '^act_[0-9]{5,20}$'`),
    check("meta_daily_insights_currency_check", sql`${t.currency} is null or ${t.currency} ~ '^[A-Z]{3}$'`),
    check("meta_daily_insights_spend_check", sql`${t.spend} >= 0`),
  ],
);

/**
 * Where the daily insights sync stands for each linked ad account (docs/META_ADS.md "Daily insights"): when the recent
 * days were last read, how far back the one-time backfill has got, and the last error (no token yet, rate limit). Written
 * only by the sync; people with Meta Ads or Reporting read it ("Synced 5 minutes ago").
 */
export const metaInsightsSync = pgTable(
  "meta_insights_sync",
  {
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    adAccountId: text("ad_account_id").notNull(),
    /** When today and the days just before it were last read from Meta. */
    syncedAt: timestamp("synced_at", { withTimezone: true }),
    /** The earliest day read so far; the backfill carries on before it until backfillDoneAt is set. */
    backfilledFrom: date("backfilled_from"),
    backfillDoneAt: timestamp("backfill_done_at", { withTimezone: true }),
    /** Not before this time again (a rate limit, or a missing or refused token). */
    retryAt: timestamp("retry_at", { withTimezone: true }),
    error: text("error"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "meta_insights_sync_pkey", columns: [t.subAccountId, t.adAccountId] }),
    foreignKey({ name: "meta_insights_sync_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("meta_insights_sync_due_idx").on(t.syncedAt),
    check("meta_insights_sync_account_check", sql`${t.adAccountId} ~ '^act_[0-9]{5,20}$'`),
  ],
);

/**
 * Each linked ad account's ads with their creative (docs/META_ADS.md "Creatives"): the creative's picture, text and
 * call to action and the ad's live status, refreshed by the insights sync about once an hour. Only the sync writes
 * (`app.meta_creatives_save`); people with Meta Ads or Reporting read them. Unlinking the ad account removes them.
 */
export const metaAdCreatives = pgTable(
  "meta_ad_creatives",
  {
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    adAccountId: text("ad_account_id").notNull(),
    adId: text("ad_id").notNull(),
    adName: text("ad_name"),
    campaignId: text("campaign_id"),
    adsetId: text("adset_id"),
    /** ACTIVE, PAUSED, CAMPAIGN_PAUSED, ADSET_PAUSED, … (Meta's effective_status). */
    effectiveStatus: text("effective_status"),
    creativeId: text("creative_id"),
    thumbnailUrl: text("thumbnail_url"),
    imageUrl: text("image_url"),
    body: text("body"),
    title: text("title"),
    callToActionType: text("call_to_action_type"),
    /** SHARE, VIDEO, PHOTO, … */
    objectType: text("object_type"),
    videoId: text("video_id"),
    previewUrl: text("preview_url"),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "meta_ad_creatives_pkey", columns: [t.subAccountId, t.adAccountId, t.adId] }),
    foreignKey({ name: "meta_ad_creatives_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("meta_ad_creatives_agency_idx").on(t.agencyId),
    check("meta_ad_creatives_account_check", sql`${t.adAccountId} ~ '^act_[0-9]{5,20}$'`),
    check("meta_ad_creatives_ad_check", sql`${t.adId} ~ '^[0-9]{1,40}$'`),
  ],
);

/**
 * Saved Meta Ads views (docs/META_ADS.md "Metrics, cards and columns"): which KPI cards the Overview shows and which
 * columns the Campaigns / Ad sets / Ads tables have, in order, as metric ids from the catalog
 * (packages/core/src/meta-metric-catalog.ts). A view is shared with everyone who sees the account's Meta Ads
 * (`owner_id` null; changing those needs "Connect and change Meta Ads") or kept for one person (`owner_id`, theirs
 * only). One shared and one personal default each; pinned ones show as one-click chips next to the built-in presets.
 */
export const metaAdsViews = pgTable(
  "meta_ads_views",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    /** Null: shared with the account's team. Else the one person who sees it. */
    ownerId: uuid("owner_id").references(() => profiles.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    cards: text("cards").array().notNull().default(sql`'{}'::text[]`),
    columns: text("columns").array().notNull().default(sql`'{}'::text[]`),
    isDefault: boolean("is_default").notNull().default(false),
    pinned: boolean("pinned").notNull().default(false),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "meta_ads_views_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("meta_ads_views_sub_account_idx").on(t.subAccountId),
    index("meta_ads_views_agency_idx").on(t.agencyId),
    uniqueIndex("meta_ads_views_shared_default_key").on(t.subAccountId).where(sql`${t.isDefault} and ${t.ownerId} is null`),
    uniqueIndex("meta_ads_views_own_default_key").on(t.subAccountId, t.ownerId).where(sql`${t.isDefault} and ${t.ownerId} is not null`),
    check("meta_ads_views_name_check", sql`length(btrim(${t.name})) between 1 and 60`),
    check("meta_ads_views_cards_check", sql`cardinality(${t.cards}) <= 16`),
    check("meta_ads_views_columns_check", sql`cardinality(${t.columns}) <= 24`),
  ],
);

/**
 * Custom formula metrics for Meta Ads (docs/META_ADS.md "Custom metrics"): a formula over the metric catalog (+ - * /,
 * brackets, numbers), its format and whether lower is better, usable as a KPI card, a table column, a sort and in saved
 * views by its key (`cm_…`). Shared with the account's team (owner_id null; changing those needs "Connect and change
 * Meta Ads") or kept for one person. Read and written as the person (RLS: Meta Ads module); anon gets nothing.
 */
export const metaAdsCustomMetrics = pgTable(
  "meta_ads_custom_metrics",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    /** Null: shared with the account's team. Else the one person who sees it. */
    ownerId: uuid("owner_id").references(() => profiles.id, { onDelete: "cascade" }),
    /** Its id in views and addresses: cm_ and 6 to 16 lowercase letters or digits, unique in the account. */
    key: text("key").notNull(),
    name: text("name").notNull(),
    formula: text("formula").notNull(),
    format: text("format").notNull().default("count"),
    lowerIsBetter: boolean("lower_is_better").notNull().default(false),
    description: text("description").notNull().default(""),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "meta_ads_custom_metrics_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("meta_ads_custom_metrics_sub_account_idx").on(t.subAccountId),
    index("meta_ads_custom_metrics_agency_idx").on(t.agencyId),
    uniqueIndex("meta_ads_custom_metrics_key").on(t.subAccountId, t.key),
    check("meta_ads_custom_metrics_key_check", sql`${t.key} ~ '^cm_[a-z0-9]{6,16}$'`),
    check("meta_ads_custom_metrics_name_check", sql`length(btrim(${t.name})) between 1 and 60`),
    check("meta_ads_custom_metrics_formula_check", sql`length(btrim(${t.formula})) between 1 and 500`),
    check("meta_ads_custom_metrics_format_check", sql`${t.format} in ('money', 'crm_money', 'count', 'decimal', 'percent', 'roas')`),
    check("meta_ads_custom_metrics_description_check", sql`length(${t.description}) <= 200`),
  ],
);
