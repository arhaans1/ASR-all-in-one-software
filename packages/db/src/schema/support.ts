import { sql } from "drizzle-orm";
import { bigint, boolean, check, customType, foreignKey, index, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { agencies, profiles, subAccounts } from "./tenancy";

const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

/**
 * Help center articles (docs/SUPPORT.md): platform records, not tenant data. Everyone signed in reads published
 * agency / account articles; admin articles, drafts and every write are for platform support staff
 * (app.is_support_staff()). Built-in articles come from packages/core/kb (seed_hash: the built-in text last synced).
 */
export const kbArticles = pgTable(
  "kb_articles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug").notNull().unique(),
    title: text("title").notNull(),
    summary: text("summary").notNull().default(""),
    audience: text("audience").notNull(),
    area: text("area").notNull().default("general"),
    position: integer("position").notNull().default(1000),
    bodyMd: text("body_md").notNull().default(""),
    bodyHtml: text("body_html").notNull().default(""),
    published: boolean("published").notNull().default(true),
    seedHash: text("seed_hash"),
    search: tsvector("search").generatedAlwaysAs(
      sql`setweight(to_tsvector('english', coalesce(title, '')), 'A') || setweight(to_tsvector('english', coalesce(summary, '')), 'B') || setweight(to_tsvector('english', coalesce(body_md, '')), 'C')`,
    ),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    updatedBy: uuid("updated_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("kb_articles_search_idx").using("gin", t.search),
    index("kb_articles_audience_idx").on(t.audience, t.position),
    check("kb_articles_audience_check", sql`${t.audience} in ('agency', 'account', 'admin')`),
    check("kb_articles_slug_check", sql`${t.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(${t.slug}) <= 80`),
    check("kb_articles_area_check", sql`${t.area} ~ '^[a-z_]{1,40}$'`),
    check("kb_articles_title_check", sql`length(${t.title}) between 1 and 200`),
  ],
);

/**
 * Support tickets and chats (docs/SUPPORT.md): written by an agency's or client account's people *to* ASR's support
 * staff. Platform records shared with the customer: the requester, the agency's managers (team.manage) and, for a client
 * account's thread, its admins read them; support staff read and answer every thread. All writes go through
 * SECURITY DEFINER functions (app.support_*), never straight into the tables.
 */
export const supportThreads = pgTable(
  "support_threads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** The ticket number people see (#1042). */
    number: bigint("number", { mode: "number" }).notNull().generatedAlwaysAsIdentity({ startWith: 1001 }),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    subAccountId: uuid("sub_account_id"),
    requesterId: uuid("requester_id").references(() => profiles.id, { onDelete: "set null" }),
    kind: text("kind").notNull().default("ticket"),
    status: text("status").notNull().default("open"),
    priority: text("priority").notNull().default("normal"),
    subject: text("subject").notNull(),
    channel: text("channel").notNull().default("app"),
    assignedTo: uuid("assigned_to").references(() => profiles.id, { onDelete: "set null" }),
    lastCustomerAt: timestamp("last_customer_at", { withTimezone: true }),
    lastStaffAt: timestamp("last_staff_at", { withTimezone: true }),
    customerReadAt: timestamp("customer_read_at", { withTimezone: true }),
    staffReadAt: timestamp("staff_read_at", { withTimezone: true }),
    solvedAt: timestamp("solved_at", { withTimezone: true }),
    /** Who answers: ASR's support staff ('asr'), or the agency's own team ('agency': raised by a client account's own people). */
    desk: text("desk").notNull().default("asr"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "support_threads_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("support_threads_number_key").on(t.number),
    index("support_threads_inbox_idx").on(t.status, t.updatedAt.desc()),
    index("support_threads_agency_idx").on(t.agencyId, t.updatedAt.desc()),
    index("support_threads_requester_idx").on(t.requesterId, t.updatedAt.desc()),
    index("support_threads_assigned_idx").on(t.assignedTo, t.status),
    index("support_threads_desk_idx").on(t.agencyId, t.desk, t.updatedAt.desc()),
    check("support_threads_desk_check", sql`${t.desk} in ('asr', 'agency')`),
    check("support_threads_kind_check", sql`${t.kind} in ('chat', 'ticket')`),
    check("support_threads_status_check", sql`${t.status} in ('bot', 'open', 'pending', 'solved')`),
    check("support_threads_priority_check", sql`${t.priority} in ('normal', 'high')`),
    check("support_threads_channel_check", sql`${t.channel} in ('app', 'chat', 'email', 'mcp')`),
    check("support_threads_subject_check", sql`length(${t.subject}) between 1 and 200`),
  ],
);

export const supportMessages = pgTable(
  "support_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => supportThreads.id, { onDelete: "cascade" }),
    authorKind: text("author_kind").notNull(),
    authorId: uuid("author_id").references(() => profiles.id, { onDelete: "set null" }),
    body: text("body").notNull(),
    /** Staff notes: never shown to the customer or emailed. */
    internal: boolean("internal").notNull().default(false),
    via: text("via").notNull().default("app"),
    /** The email's Message-ID (ours when sent, theirs when received): threads mail and stops duplicates. */
    emailMessageId: text("email_message_id"),
    articleSlugs: text("article_slugs").array().notNull().default(sql`'{}'::text[]`),
    /** Staff replies: when the customer was emailed (null = still to send). */
    emailedAt: timestamp("emailed_at", { withTimezone: true }),
    /** The agency's desk: when the agency's support email was told about this customer message (null = still to send). */
    agencyEmailedAt: timestamp("agency_emailed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("support_messages_thread_idx").on(t.threadId, t.createdAt),
    index("support_messages_agency_email_idx")
      .on(t.createdAt)
      .where(sql`${t.agencyEmailedAt} is null and ${t.authorKind} = 'customer'`),
    unique("support_messages_email_key").on(t.emailMessageId),
    check("support_messages_author_check", sql`${t.authorKind} in ('customer', 'staff', 'ai', 'system')`),
    check("support_messages_via_check", sql`${t.via} in ('app', 'email', 'mcp', 'chat')`),
    check("support_messages_body_check", sql`length(${t.body}) between 1 and 20000`),
  ],
);

/** What support staff are told about (in the panel, and by email). */
export const supportNotifications = pgTable(
  "support_notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    staffId: uuid("staff_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => supportThreads.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    readAt: timestamp("read_at", { withTimezone: true }),
    emailedAt: timestamp("emailed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("support_notifications_staff_idx").on(t.staffId, t.readAt),
    index("support_notifications_email_idx").on(t.emailedAt, t.createdAt),
    check("support_notifications_kind_check", sql`${t.kind} in ('new_ticket', 'handoff', 'customer_reply', 'assigned')`),
  ],
);

/**
 * An agency's support for its client accounts: their tickets come to the agency ('agency', default; 'asr' is the old
 * value and means the same) or they can't raise any ('off'); where the agency is told (support_email, else its owners);
 * and whether they get a help chat on the agency's own AI key (client_chat).
 */
export const agencySupportSettings = pgTable(
  "agency_support_settings",
  {
    agencyId: uuid("agency_id")
      .primaryKey()
      .references(() => agencies.id, { onDelete: "cascade" }),
    clientSupport: text("client_support").notNull().default("agency"),
    supportEmail: text("support_email"),
    clientChat: boolean("client_chat").notNull().default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("agency_support_settings_client_check", sql`${t.clientSupport} in ('asr', 'agency', 'off')`),
    check(
      "agency_support_settings_email_check",
      sql`${t.supportEmail} is null or (char_length(${t.supportEmail}) <= 254 and ${t.supportEmail} ~ '^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$')`,
    ),
  ],
);

/**
 * Client accounts an agency has left out of its client help chat (agency_support_settings.client_chat): with the chat on,
 * every client account gets it except these. They keep the help articles and tickets.
 */
export const supportClientChatOff = pgTable(
  "support_client_chat_off",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    subAccountId: uuid("sub_account_id").notNull(),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "support_client_chat_off_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("support_client_chat_off_sub_account_key").on(t.subAccountId),
    index("support_client_chat_off_agency_idx").on(t.agencyId),
  ],
);

/**
 * ASR's help chat AI (one row): the provider, model and encrypted key the assistant answers agencies with, set by the
 * platform owner or an admin in the super admin panel. Never readable by API roles; only the server reads the key.
 */
export const platformSupportAi = pgTable(
  "platform_support_ai",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    oneRow: boolean("one_row").notNull().default(true),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    encryptedKey: text("encrypted_key").notNull(),
    keyHint: text("key_hint").notNull(),
    updatedBy: uuid("updated_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("platform_support_ai_one_row_key").on(t.oneRow),
    check("platform_support_ai_one_row", sql`${t.oneRow}`),
    check("platform_support_ai_provider_check", sql`${t.provider} in ('anthropic', 'openai', 'xai', 'openrouter')`),
    check("platform_support_ai_model_check", sql`char_length(${t.model}) between 2 and 100`),
  ],
);
