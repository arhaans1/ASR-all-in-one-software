import { sql } from "drizzle-orm";
import { bigint, check, date, foreignKey, index, numeric, pgTable, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { agencies, profiles, subAccounts } from "./tenancy";

/**
 * Google Analytics (GA4) reporting (docs/GOOGLE_ANALYTICS.md), read with Google's free Analytics Data and Admin APIs and
 * the read-only scope `analytics.readonly`. Nothing is created in Google: each client account links a GA4 property it
 * (or the agency) already has Viewer access to.
 */

/**
 * An agency's Google account for Google Analytics (Agency → Google Analytics → Connect): its refresh token, encrypted with
 * APP_ENCRYPTION_KEY and never readable through the API. The agency assigns any GA4 property it can see to a client
 * account. One per agency.
 */
export const gaConnections = pgTable("ga_connections", {
  agencyId: uuid("agency_id")
    .primaryKey()
    .references(() => agencies.id, { onDelete: "cascade" }),
  encryptedRefreshToken: text("encrypted_refresh_token").notNull(),
  /** The Google account's email, shown on the page ("Connected as …"). */
  googleEmail: text("google_email"),
  /** Google's account id (`sub`), never readable: for revoking / disconnecting by person. */
  googleUserId: text("google_user_id"),
  createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * The GA4 property linked to a client account, and how it's read: with the agency's Google connection (source 'agency')
 * or the client's own (source 'client', its refresh token here, never readable). One per client account. A client that
 * connected Google but hasn't picked a property yet has a row with no property.
 */
export const gaLinks = pgTable(
  "ga_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    source: text("source").notNull().default("agency"),
    /** The client's own Google connection (source 'client'). Encrypted; never readable through the API. */
    encryptedRefreshToken: text("encrypted_refresh_token"),
    googleEmail: text("google_email"),
    /** GA4 property id (digits, without "properties/"). Null until one is picked. */
    propertyId: text("property_id"),
    propertyName: text("property_name"),
    /** The Google Analytics account the property belongs to (for the picker and the page). */
    accountName: text("account_name"),
    /** The property's time zone and currency as Google reports them. */
    timeZone: text("time_zone"),
    currency: text("currency"),
    /** The Measurement ID (G-…) of the property's first web data stream, read when the property is linked. */
    measurementId: text("measurement_id"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "ga_links_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("ga_links_sub_account_key").on(t.subAccountId),
    index("ga_links_agency_idx").on(t.agencyId),
    check("ga_links_source_check", sql`${t.source} in ('agency', 'client')`),
    check("ga_links_property_check", sql`${t.propertyId} is null or ${t.propertyId} ~ '^[0-9]{1,20}$'`),
    check("ga_links_measurement_check", sql`${t.measurementId} is null or ${t.measurementId} ~ '^G-[A-Z0-9]{4,20}$'`),
    check("ga_links_currency_check", sql`${t.currency} is null or ${t.currency} ~ '^[A-Z]{3}$'`),
    check("ga_links_client_token_check", sql`${t.source} = 'client' or ${t.encryptedRefreshToken} is null`),
  ],
);

const count = (name: string) => bigint(name, { mode: "number" }).notNull().default(0);

/**
 * GA4's numbers per property, day and breakdown (docs/GOOGLE_ANALYTICS.md "Daily snapshots"), so Reporting reads the
 * database instead of waiting for Google. `kind` is the breakdown: 'total' (the day itself), 'location' (country / region /
 * city), 'source' (source / medium / campaign), 'landing' (landing page) or 'device' (device category); dim1-3 are its
 * values ('' when unused). Written only by the sync (app.ga_sync_save, the service role); people with Reporting read them.
 */
export const gaDailyMetrics = pgTable(
  "ga_daily_metrics",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    propertyId: text("property_id").notNull(),
    date: date("date").notNull(),
    kind: text("kind").notNull(),
    dim1: text("dim1").notNull().default(""),
    dim2: text("dim2").notNull().default(""),
    dim3: text("dim3").notNull().default(""),
    sessions: count("sessions"),
    totalUsers: count("total_users"),
    newUsers: count("new_users"),
    activeUsers: count("active_users"),
    engagedSessions: count("engaged_sessions"),
    /** userEngagementDuration, in seconds. */
    engagementSeconds: numeric("engagement_seconds", { precision: 18, scale: 2 }).notNull().default("0"),
    /** keyEvents (formerly "conversions"). */
    keyEvents: numeric("key_events", { precision: 18, scale: 2 }).notNull().default("0"),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "ga_daily_metrics_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("ga_daily_metrics_row_key").on(t.subAccountId, t.propertyId, t.date, t.kind, t.dim1, t.dim2, t.dim3),
    index("ga_daily_metrics_sub_kind_date_idx").on(t.subAccountId, t.kind, t.date),
    check("ga_daily_metrics_kind_check", sql`${t.kind} in ('total', 'location', 'source', 'landing', 'device')`),
    check("ga_daily_metrics_property_check", sql`${t.propertyId} ~ '^[0-9]{1,20}$'`),
  ],
);

/**
 * Where the GA4 sync stands for each client account's linked property: when the recent days were last read, how far back
 * the one-time backfill has got, and the last error. Written only by the sync; people with Reporting read it.
 */
export const gaSync = pgTable(
  "ga_sync",
  {
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    propertyId: text("property_id").notNull(),
    syncedAt: timestamp("synced_at", { withTimezone: true }),
    backfilledFrom: date("backfilled_from"),
    backfillDoneAt: timestamp("backfill_done_at", { withTimezone: true }),
    retryAt: timestamp("retry_at", { withTimezone: true }),
    error: text("error"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "ga_sync_pkey", columns: [t.subAccountId] }),
    foreignKey({ name: "ga_sync_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("ga_sync_due_idx").on(t.syncedAt),
    check("ga_sync_property_check", sql`${t.propertyId} ~ '^[0-9]{1,20}$'`),
  ],
);
