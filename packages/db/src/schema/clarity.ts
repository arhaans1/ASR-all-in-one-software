import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { profiles, subAccounts } from "./tenancy";

/**
 * Microsoft Clarity (docs/CLARITY.md): a client account's Clarity project, whose tracking script loads on its published
 * pages, and its Data Export API token, which the server uses once a day to read the project's UX numbers. Clarity's
 * export API allows 10 requests a day per project, so every call goes through app.clarity_sync_claim (a daily cap and a
 * cooldown on manual refreshes) and the answers are kept here.
 */

/**
 * One per client account. The token is encrypted with APP_ENCRYPTION_KEY and never readable through the API (column
 * grants); `token_key` (a SHA-256 of the token, also unreadable) counts the calls made with it. The sync's own columns
 * (synced_at … error) are written only by the service role.
 */
export const claritySettings = pgTable(
  "clarity_settings",
  {
    subAccountId: uuid("sub_account_id").primaryKey(),
    agencyId: uuid("agency_id").notNull(),
    /** Clarity → Settings → Overview → Project ID. Letters and digits only (it goes into the page's script). */
    projectId: text("project_id").notNull(),
    /** Whether the script loads on published pages and the daily sync runs. */
    enabled: boolean("enabled").notNull().default(true),
    /** Clarity → Settings → Data Export → API token, encrypted. Optional: without it only the script loads. */
    encryptedToken: text("encrypted_token"),
    /** The token's last 4 characters, to show which one is saved. */
    tokenHint: text("token_hint"),
    /** SHA-256 (hex) of the token: the key of its daily call count (clarity_api_usage). */
    tokenKey: text("token_key"),
    /** Last successful read of the export API. */
    syncedAt: timestamp("synced_at", { withTimezone: true }),
    /** Last call made (successful or not), and last one asked for by a person ("Refresh"). */
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    lastManualAt: timestamp("last_manual_at", { withTimezone: true }),
    /** The daily sync doesn't try again before this (after an error). */
    retryAt: timestamp("retry_at", { withTimezone: true }),
    error: text("error"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "clarity_settings_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("clarity_settings_agency_idx").on(t.agencyId),
    check("clarity_settings_project_check", sql`${t.projectId} ~ '^[A-Za-z0-9]{6,24}$'`),
    check("clarity_settings_hint_check", sql`${t.tokenHint} is null or length(${t.tokenHint}) <= 8`),
    check("clarity_settings_token_key_check", sql`${t.tokenKey} is null or ${t.tokenKey} ~ '^[0-9a-f]{64}$'`),
    check("clarity_settings_token_check", sql`(${t.encryptedToken} is null) = (${t.tokenKey} is null)`),
  ],
);

/**
 * What the export API returned (the last 24 hours), one row per client account, project and day it was read (UTC): the
 * UX numbers and the top pages, devices, browsers, systems and countries, as cleaned by `parseClarityInsights`. Written only
 * by the sync (app.clarity_sync_save); people with Reporting read them.
 */
export const claritySnapshots = pgTable(
  "clarity_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    projectId: text("project_id").notNull(),
    day: date("day").notNull(),
    /** How many days the numbers cover (the API's numOfDays: 1 to 3). */
    numDays: integer("num_days").notNull().default(1),
    metrics: jsonb("metrics").notNull(),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "clarity_snapshots_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("clarity_snapshots_day_key").on(t.subAccountId, t.projectId, t.day),
    index("clarity_snapshots_sub_day_idx").on(t.subAccountId, t.day),
    check("clarity_snapshots_days_check", sql`${t.numDays} between 1 and 3`),
    check("clarity_snapshots_metrics_check", sql`jsonb_typeof(${t.metrics}) = 'object'`),
  ],
);

/**
 * Calls made to the export API per token and day (UTC), so the server never spends Clarity's 10 a day. Keyed by the
 * token's hash, not by client account: disconnecting and connecting again doesn't reset it, and nobody can use up
 * another account's calls. Only the service role's functions read or write it.
 */
export const clarityApiUsage = pgTable(
  "clarity_api_usage",
  {
    tokenKey: text("token_key").notNull(),
    day: date("day").notNull(),
    calls: integer("calls").notNull().default(0),
  },
  (t) => [primaryKey({ name: "clarity_api_usage_pkey", columns: [t.tokenKey, t.day] }), check("clarity_api_usage_key_check", sql`${t.tokenKey} ~ '^[0-9a-f]{64}$'`)],
);
