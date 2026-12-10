import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { profiles, subAccounts } from "./tenancy";

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};

/** An email campaign to everyone or to contacts with certain tags. */
export const broadcasts = pgTable(
  "broadcasts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    name: text("name").notNull(),
    /** "email", or "whatsapp" (an approved template through the official API). */
    channel: text("channel").notNull().default("email"),
    /** WhatsApp only: { name, language, params } (params may use merge fields). */
    template: jsonb("template").$type<{ name: string; language: string; params: string[] }>(),
    subject: text("subject").notNull().default(""),
    body: text("body").notNull().default(""),
    /** Email only: a designed (HTML) email (blocks; see @asr/core email-design). Null = plain text. */
    design: jsonb("design").$type<Record<string, unknown>>(),
    /** Email only: the email template it started from, if any ("Email opened or link clicked" triggers can filter by it). */
    templateId: uuid("template_id"),
    /** { tags: string[] (any of; empty = everyone), excludeTags: string[] } */
    audience: jsonb("audience").$type<{ tags: string[]; excludeTags: string[]; smartListId?: string | null; resend?: { broadcastId: string; who: "not_opened" | "not_clicked" } | null; contactIds?: string[] | null }>().notNull().default({ tags: [], excludeTags: [] }),
    /**
     * Email only: GHL's A/B test. `subject` (and optionally `body`, plain-text emails only) is version B; `testPercent` of
     * the audience gets A or B (half each), then after `waitHours` the version with more opens (or clicks) goes to the rest.
     */
    abTest: jsonb("ab_test").$type<{ subject: string; body: string; testPercent: number; winnerBy: "opens" | "clicks"; waitHours: number }>(),
    /** "a" or "b" once the test picked its winner. */
    abWinner: text("ab_winner"),
    /** When the test's winner is picked (set when sending starts). */
    abDecideAt: timestamp("ab_decide_at", { withTimezone: true }),
    status: text("status").notNull().default("draft"),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
    /** The app's address when sending started (for unsubscribe links). */
    origin: text("origin"),
    recipients: integer("recipients").notNull().default(0),
    sentCount: integer("sent_count").notNull().default(0),
    failedCount: integer("failed_count").notNull().default(0),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "broadcasts_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("broadcasts_id_sub_account_key").on(t.id, t.subAccountId),
    check("broadcasts_channel_check", sql`${t.channel} in ('email', 'whatsapp')`),
    check("broadcasts_ab_winner_check", sql`${t.abWinner} in ('a', 'b')`),
    check("broadcasts_status_check", sql`${t.status} in ('draft', 'scheduled', 'sending', 'sent', 'cancelled')`),
    index("broadcasts_sub_account_idx").on(t.subAccountId, t.createdAt.desc()),
  ],
);

/** One contact in a broadcast. Written only by the server functions. */
export const broadcastRecipients = pgTable(
  "broadcast_recipients",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    broadcastId: uuid("broadcast_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    /** Where it goes: the email address, or the phone number for WhatsApp broadcasts. */
    email: text("email").notNull(),
    status: text("status").notNull().default("queued"),
    /** A/B test: the version this contact got ("a" or "b"); null when there's no test or they wait for the winner. */
    variant: text("variant"),
    messageId: uuid("message_id"),
    error: text("error"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "broadcast_recipients_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "broadcast_recipients_broadcast_fk", columns: [t.broadcastId, t.subAccountId], foreignColumns: [broadcasts.id, broadcasts.subAccountId] }).onDelete("cascade"),
    unique("broadcast_recipients_contact_key").on(t.broadcastId, t.contactId),
    check("broadcast_recipients_variant_check", sql`${t.variant} in ('a', 'b')`),
    check("broadcast_recipients_status_check", sql`${t.status} in ('queued', 'held', 'sending', 'sent', 'failed', 'skipped')`),
    index("broadcast_recipients_queue_idx").on(t.broadcastId, t.status),
  ],
);

/** A saved email design (subject + blocks) the team starts broadcasts and automation emails from. */
export const emailTemplates = pgTable(
  "email_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    name: text("name").notNull(),
    subject: text("subject").notNull().default(""),
    /** A designed email (see @asr/core email-design). */
    design: jsonb("design").$type<Record<string, unknown>>().notNull(),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "email_templates_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("email_templates_name_key").on(t.subAccountId, t.name),
    index("email_templates_sub_account_idx").on(t.subAccountId, t.updatedAt.desc()),
  ],
);
