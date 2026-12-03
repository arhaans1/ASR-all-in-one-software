import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { agencies, profiles, subAccounts } from "./tenancy";

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

/**
 * A client's own AI key (bring your own key): AI usage is billed to them by their provider.
 * The key is encrypted by the app (AES-256-GCM, APP_ENCRYPTION_KEY) before it reaches the
 * database, and the encrypted column isn't readable through the API roles at all; the server
 * fetches it through app.get_ai_credential(), which checks the caller may use AI here.
 */
export const aiCredentials = pgTable(
  "ai_credentials",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    encryptedKey: text("encrypted_key").notNull(),
    /** Last 4 characters, to recognise the key in the UI. */
    keyHint: text("key_hint").notNull(),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "ai_credentials_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    unique("ai_credentials_provider_key").on(t.subAccountId, t.provider),
    check("ai_credentials_provider_check", sql`${t.provider} in ('anthropic', 'openai', 'xai', 'openrouter')`),
  ],
);

/**
 * A web page built from typed sections (see @asr/core page-schema). `content` is the draft
 * being edited; `published_content` is what visitors see, copied on publish.
 */
export const pages = pgTable(
  "pages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    title: text("title").notNull(),
    slug: text("slug").notNull(),
    content: jsonb("content").$type<Record<string, unknown>>().notNull(),
    publishedContent: jsonb("published_content").$type<Record<string, unknown>>(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "pages_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    unique("pages_slug_key").on(t.subAccountId, t.slug),
    check("pages_slug_check", sql`${t.slug} ~ '^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$'`),
    index("pages_sub_account_idx").on(t.subAccountId, t.updatedAt.desc()),
  ],
);

/**
 * Web addresses a page used to have. Renaming a page's slug records the old one here (a trigger on
 * pages), and visitors to the old address get a 308 to the page's current address
 * (app.page_slug_redirect). A live page that takes an old address wins over the redirect.
 */
export const pageSlugHistory = pgTable(
  "page_slug_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    pageId: uuid("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    oldSlug: text("old_slug").notNull(),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "page_slug_history_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    unique("page_slug_history_slug_key").on(t.subAccountId, t.oldSlug),
    index("page_slug_history_page_idx").on(t.pageId),
  ],
);

/**
 * Personal access keys for the MCP server (building pages from Claude, ChatGPT or Grok).
 * A key acts as the person who created it, limited to one client account; only its SHA-256
 * hash is stored, and app.resolve_api_token() is the only way to look one up.
 */
export const apiTokens = pgTable(
  "api_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "api_tokens_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    index("api_tokens_sub_account_idx").on(t.subAccountId),
  ],
);

/**
 * A client's own domain (e.g. offers.drmehta.com) serving its published pages. The home page
 * is shown at "/", other pages at "/<slug>". Hostnames are globally unique; visitors' requests
 * are matched through app.resolve_domain().
 */
export const domains = pgTable(
  "domains",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    hostname: text("hostname").notNull().unique(),
    homePageId: uuid("home_page_id").references(() => pages.id, { onDelete: "set null" }),
    /** pending: added here; active: DNS verified and HTTPS ready; error: see statusDetail. */
    status: text("status").notNull().default("pending"),
    statusDetail: text("status_detail"),
    /** Extra DNS records the host asked for (e.g. a TXT record proving ownership). */
    verification: jsonb("verification").$type<{ type: string; name: string; value: string }[]>().notNull().default([]),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "domains_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    check("domains_status_check", sql`${t.status} in ('pending', 'active', 'error')`),
    check("domains_hostname_check", sql`${t.hostname} ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$'`),
    index("domains_sub_account_idx").on(t.subAccountId),
  ],
);

/**
 * A lead form: a list of fields (contact fields, contact custom fields or free questions) and
 * settings (button text, thank-you message or redirect, tags to add). Visitors submit through
 * app.submit_form(), which creates or updates the contact in the form's client account.
 */
export const forms = pgTable(
  "forms",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    name: text("name").notNull(),
    fields: jsonb("fields").$type<Record<string, unknown>[]>().notNull().default([]),
    settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
    status: text("status").notNull().default("active"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "forms_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    unique("forms_id_sub_account_key").on(t.id, t.subAccountId),
    check("forms_status_check", sql`${t.status} in ('active', 'paused')`),
    index("forms_sub_account_idx").on(t.subAccountId),
  ],
);

/** One submitted form: the answers as shown to the visitor, and the contact it created/updated. */
export const formSubmissions = pgTable(
  "form_submissions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    formId: uuid("form_id").notNull(),
    contactId: uuid("contact_id"),
    answers: jsonb("answers").$type<{ label: string; value: string }[]>().notNull().default([]),
    /** An answer matched one of the form's disqualify rules. */
    disqualified: boolean("disqualified").notNull().default(false),
    /** Page, referrer and UTM parameters. */
    meta: jsonb("meta").$type<Record<string, string>>().notNull().default({}),
    /** The visitor's tracking when they submitted (TRACKING_FIELDS keys in packages/core/src/tracking-fields.ts). */
    tracking: jsonb("tracking").$type<Record<string, string>>().notNull().default({}),
    /** When the form's team notification was sent (or claimed for sending). */
    notifiedAt: timestamp("notified_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "form_submissions_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    foreignKey({ name: "form_submissions_form_fk", columns: [t.formId, t.subAccountId], foreignColumns: [forms.id, forms.subAccountId] }).onDelete("cascade"),
    index("form_submissions_form_idx").on(t.formId, t.createdAt.desc()),
    index("form_submissions_contact_idx").on(t.contactId),
  ],
);

/**
 * Lead validation (docs/FORMS.md): an agency's optional paid mailbox checker (ZeroBounce or
 * NeverBounce), used on its client accounts' public forms. Off until a key is added and it's
 * switched on. The key is encrypted by the app; the column isn't readable through the API roles.
 */
export const agencyMailboxCheckers = pgTable(
  "agency_mailbox_checkers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .unique()
      .references(() => agencies.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    encryptedKey: text("encrypted_key").notNull(),
    keyHint: text("key_hint").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("agency_mailbox_checkers_provider_check", sql`${t.provider} in ('zerobounce', 'neverbounce')`)],
);
