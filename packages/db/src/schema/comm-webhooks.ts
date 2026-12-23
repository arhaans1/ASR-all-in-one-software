import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { agencies, profiles } from "./tenancy";

/**
 * Outbound webhooks for new Team Chat / Client Hub messages (docs/COMM-HUB.md "Webhooks"). An agency-level record:
 * owner_user_id set = one teammate's own webhook (only chats they can read), null = the agency's (managed by its
 * owners). The sealed signing secret can't be selected by anyone signed in; app.comm_webhook_* (app_service) reads it.
 */
export const commHubWebhooks = pgTable(
  "comm_hub_webhooks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    /** Cascade, never "set null": a personal webhook must not turn into an agency-wide one. */
    ownerUserId: uuid("owner_user_id").references(() => profiles.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    url: text("url").notNull(),
    /** Sealed with APP_ENCRYPTION_KEY (encryptSecret). */
    signingSecret: text("signing_secret").notNull(),
    secretLast4: text("secret_last4").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    clientFilterMode: text("client_filter_mode").notNull().default("all"),
    includedSubAccountIds: uuid("included_sub_account_ids").array().notNull().default(sql`'{}'::uuid[]`),
    excludedSubAccountIds: uuid("excluded_sub_account_ids").array().notNull().default(sql`'{}'::uuid[]`),
    chatTypes: text("chat_types").array().notNull().default(sql`'{client}'::text[]`),
    skipOwnMessages: boolean("skip_own_messages").notNull().default(true),
    /** The last attempt (delivered or not), its HTTP status (null when nothing answered) and what went wrong. */
    lastDeliveredAt: timestamp("last_delivered_at", { withTimezone: true }),
    lastStatusCode: integer("last_status_code"),
    lastError: text("last_error"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("comm_hub_webhooks_name_check", sql`length(btrim(${t.name})) between 1 and 80`),
    check("comm_hub_webhooks_url_check", sql`${t.url} like 'https://%' and length(${t.url}) <= 2000`),
    check("comm_hub_webhooks_mode_check", sql`${t.clientFilterMode} in ('all', 'selected')`),
    check("comm_hub_webhooks_types_check", sql`cardinality(${t.chatTypes}) >= 1 and ${t.chatTypes} <@ '{client,internal_team,group,dm}'::text[]`),
    // Direct messages are private to their two people, so only a person's own webhook can carry them.
    check("comm_hub_webhooks_agency_dm_check", sql`${t.ownerUserId} is not null or not ('dm' = any (${t.chatTypes}))`),
    check("comm_hub_webhooks_clients_check", sql`cardinality(${t.includedSubAccountIds}) <= 500 and cardinality(${t.excludedSubAccountIds}) <= 500`),
    index("comm_hub_webhooks_agency_idx").on(t.agencyId),
    index("comm_hub_webhooks_owner_idx").on(t.ownerUserId),
    index("comm_hub_webhooks_created_by_idx").on(t.createdBy),
  ],
);

/** New messages waiting to go to webhooks (a trigger adds them, only when the agency has a webhook on). Server only. */
export const commWebhookQueue = pgTable(
  "comm_webhook_queue",
  {
    /** A comm_messages or (the team's earlier chat about a client) team_chat_messages id. */
    messageId: uuid("message_id").primaryKey(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("comm_webhook_queue_created_idx").on(t.createdAt)],
);
