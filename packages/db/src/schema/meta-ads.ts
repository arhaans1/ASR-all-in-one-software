import { sql } from "drizzle-orm";
import { check, foreignKey, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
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
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "meta_ad_links_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("meta_ad_links_sub_account_key").on(t.subAccountId),
    check("meta_ad_links_account_check", sql`${t.adAccountId} ~ '^act_[0-9]{5,20}$'`),
    check("meta_ad_links_result_type_check", sql`${t.resultType} in ('purchase', 'schedule', 'auto')`),
  ],
);
