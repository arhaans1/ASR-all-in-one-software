import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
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
    /**
     * The website the page belongs to (docs/FUNNELS.md "Websites"): its pages share the site's menu and footer.
     * Null for funnel pages and pages in no site. Composite FK to websites(id, sub_account_id), ON DELETE SET NULL
     * (website_id), is added in migration 0950's SQL (drizzle can't say SET NULL for one column).
     */
    websiteId: uuid("website_id"),
    /** The folder inside its website (an asset_folders row of kind 'page'); null = the site's top level. */
    siteFolderId: uuid("site_folder_id"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    // Foreign keys no other index starts with (migration 1506).
    index("pages_created_by_idx").on(t.createdBy),
    index("pages_website_idx").on(t.websiteId),
    foreignKey({
      name: "pages_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    unique("pages_slug_key").on(t.subAccountId, t.slug),
    unique("pages_id_sub_account_key").on(t.id, t.subAccountId),
    check("pages_slug_check", sql`${t.slug} ~ '^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$'`),
    index("pages_sub_account_idx").on(t.subAccountId, t.updatedAt.desc()),
  ],
);

/**
 * A page's earlier versions (docs/FUNNELS.md "Version history"), written only by the app.page_version trigger on
 * pages: the draft as it was before an edit (at most one every 10 minutes, or always before a restore) and each
 * published copy. The newest 50 per page are kept. Restoring copies one back into the draft.
 */
export const pageVersions = pgTable(
  "page_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    pageId: uuid("page_id").notNull(),
    title: text("title").notNull(),
    content: jsonb("content").$type<Record<string, unknown>>().notNull(),
    /** save: the draft before an edit; publish: what went live; restore: the draft before a version was restored. */
    kind: text("kind").notNull(),
    /** When this content was saved (for a draft, its last save before it was replaced). */
    savedAt: timestamp("saved_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "page_versions_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "page_versions_page_fk", columns: [t.pageId, t.subAccountId], foreignColumns: [pages.id, pages.subAccountId] }).onDelete("cascade"),
    index("page_versions_page_idx").on(t.pageId, t.createdAt.desc()),
    index("page_versions_sub_account_idx").on(t.subAccountId),
    check("page_versions_kind_check", sql`${t.kind} in ('save', 'publish', 'restore')`),
  ],
);

/**
 * A global section (docs/FUNNELS.md "Global sections"; GHL's global sections): a page section saved once and used on
 * several pages. Pages hold a copy with `globalId` set; saving a page that changed it updates this row and the drafts
 * of every other page using it, and publishing pushes it to their live versions too.
 *
 * `kind` "template" is a saved section (docs/FUNNELS.md "Saved sections"): a part of a page (a page-tree node: a
 * section, row, column, element or ready-made block) kept to copy onto pages. Copies are the page's own; nothing syncs.
 */
export const globalSections = pgTable(
  "global_sections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    name: text("name").notNull(),
    /** "global" (synced to every page using it) or "template" (copied, see above). */
    kind: text("kind").notNull().default("global"),
    /** The section as stored on pages, without its per-page `id` and `globalId`; for a template, the page-tree node. */
    section: jsonb("section").$type<Record<string, unknown>>().notNull(),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "global_sections_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    check("global_sections_name_check", sql`char_length(btrim(${t.name})) between 1 and 80`),
    check("global_sections_kind_check", sql`${t.kind} in ('global', 'template')`),
    check("global_sections_section_check", sql`jsonb_typeof(${t.section}) = 'object' and ${t.section} ? 'type' and pg_column_size(${t.section}) <= 200000`),
    index("global_sections_sub_account_idx").on(t.subAccountId, t.name),
  ],
);

/**
 * A split test (A/B test) on a published page (docs/FUNNELS.md "A/B tests"): visitors to the page's
 * address are split between the page itself (A) and another page of the same kind (B), at the same
 * address. Each visitor keeps their variant (page_ab_visits). One running test per page.
 */
export const pageAbTests = pgTable(
  "page_ab_tests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    pageId: uuid("page_id").notNull(),
    variantPageId: uuid("variant_page_id").notNull(),
    /** Share of new visitors shown B, in percent. */
    splitPercent: integer("split_percent").notNull().default(50),
    /** What counts as a win: an opt-in (form or webinar registration), a booking or a purchase. */
    goal: text("goal").notNull().default("opt_in"),
    status: text("status").notNull().default("running"),
    winner: text("winner"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "page_ab_tests_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "page_ab_tests_page_fk", columns: [t.pageId, t.subAccountId], foreignColumns: [pages.id, pages.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "page_ab_tests_variant_fk", columns: [t.variantPageId, t.subAccountId], foreignColumns: [pages.id, pages.subAccountId] }).onDelete("cascade"),
    unique("page_ab_tests_id_sub_account_key").on(t.id, t.subAccountId),
    uniqueIndex("page_ab_tests_running_key").on(t.pageId).where(sql`${t.status} = 'running'`),
    index("page_ab_tests_sub_account_idx").on(t.subAccountId, t.createdAt.desc()),
    index("page_ab_tests_variant_idx").on(t.variantPageId),
    check("page_ab_tests_pages_check", sql`${t.pageId} <> ${t.variantPageId}`),
    check("page_ab_tests_split_check", sql`${t.splitPercent} between 1 and 99`),
    check("page_ab_tests_goal_check", sql`${t.goal} in ('opt_in', 'booking', 'purchase')`),
    check("page_ab_tests_status_check", sql`${t.status} in ('running', 'ended')`),
    check("page_ab_tests_winner_check", sql`${t.winner} is null or ${t.winner} in ('a', 'b')`),
  ],
);

/**
 * Which variant each visitor (the first-party `_asr_vid` id) saw in a split test, written by the server
 * on their first view (app.page_ab_variant). Their form submissions, webinar registrations, bookings and
 * orders carry the same visitor id, which is how the results count conversions.
 */
export const pageAbVisits = pgTable(
  "page_ab_visits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    testId: uuid("test_id").notNull(),
    visitorId: uuid("visitor_id").notNull(),
    variant: text("variant").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "page_ab_visits_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "page_ab_visits_test_fk", columns: [t.testId, t.subAccountId], foreignColumns: [pageAbTests.id, pageAbTests.subAccountId] }).onDelete("cascade"),
    unique("page_ab_visits_visitor_key").on(t.testId, t.visitorId),
    check("page_ab_visits_variant_check", sql`${t.variant} in ('a', 'b')`),
  ],
);

/**
 * Page views for funnel stats (docs/FUNNELS.md "Stats"): one row per page, visitor and day (the account's
 * time zone), with how many times they viewed it that day. Written only by app.record_page_view from the
 * page's tracker beacon; rows older than 100 days are removed by the jobs tick.
 */
export const pageVisits = pgTable(
  "page_visits",
  {
    ...tenantColumns,
    pageId: uuid("page_id").notNull(),
    visitorId: uuid("visitor_id").notNull(),
    day: date("day").notNull(),
    views: integer("views").notNull().default(1),
    firstAt: timestamp("first_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "page_visits_pkey", columns: [t.pageId, t.day, t.visitorId] }),
    foreignKey({ name: "page_visits_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "page_visits_page_fk", columns: [t.pageId, t.subAccountId], foreignColumns: [pages.id, pages.subAccountId] }).onDelete("cascade"),
    index("page_visits_day_idx").on(t.day),
    check("page_visits_views_check", sql`${t.views} > 0`),
  ],
);

/**
 * Pop-up numbers (docs/FUNNELS.md "Pop-up numbers"): one row per page, pop-up, visitor and day (the account's time
 * zone), with how many times the pop-up opened for them that day and whether they sent its form or booked in it.
 * Written only by app.record_popup_event from the page's tracker; rows older than 100 days are removed by the jobs tick.
 */
export const pagePopupVisits = pgTable(
  "page_popup_visits",
  {
    ...tenantColumns,
    pageId: uuid("page_id").notNull(),
    popupId: text("popup_id").notNull(),
    visitorId: uuid("visitor_id").notNull(),
    day: date("day").notNull(),
    opens: integer("opens").notNull().default(1),
    converted: boolean("converted").notNull().default(false),
    firstAt: timestamp("first_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "page_popup_visits_pkey", columns: [t.pageId, t.popupId, t.day, t.visitorId] }),
    foreignKey({ name: "page_popup_visits_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "page_popup_visits_page_fk", columns: [t.pageId, t.subAccountId], foreignColumns: [pages.id, pages.subAccountId] }).onDelete("cascade"),
    index("page_popup_visits_day_idx").on(t.day),
    check("page_popup_visits_popup_check", sql`${t.popupId} ~ '^(main|pp-[a-z0-9]{4,20})$'`),
    check("page_popup_visits_opens_check", sql`${t.opens} > 0`),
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
    /** pending: waiting for DNS; issuing_ssl: DNS verified, no valid certificate yet; active: DNS verified and HTTPS ready; error: see statusDetail. */
    status: text("status").notNull().default("pending"),
    statusDetail: text("status_detail"),
    /** Extra DNS records the host asked for (e.g. a TXT record proving ownership). */
    verification: jsonb("verification").$type<{ type: string; name: string; value: string }[]>().notNull().default([]),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    /** Certificate attempts since DNS was verified (docs/FUNNELS.md "Connecting a domain"); 0 once connected. */
    sslAttempts: integer("ssl_attempts").notNull().default(0),
    sslLastAttemptAt: timestamp("ssl_last_attempt_at", { withTimezone: true }),
    /** When the background check tries again; null = at its next run. */
    sslNextRetryAt: timestamp("ssl_next_retry_at", { withTimezone: true }),
    /** The last attempt's raw problem, for us; people see statusDetail. */
    sslLastError: text("ssl_last_error"),
    /** The agency was emailed about this domain's certificate (once per problem). */
    sslAlertedAt: timestamp("ssl_alerted_at", { withTimezone: true }),
    /** The domain's own robots.txt (docs/FUNNELS.md "Sitemap, robots.txt and redirects"); null = allow all. */
    robotsTxt: text("robots_txt"),
    /** Shown at addresses with nothing on them, with status 404 (docs/FUNNELS.md "Site settings"). */
    notFoundPageId: uuid("not_found_page_id").references(() => pages.id, { onDelete: "set null" }),
    /** The browser tab icon for pages on this domain: an https image link. */
    faviconUrl: text("favicon_url"),
    /** site: published pages (the default); portal: the member portal at the domain's root (docs/COURSES.md "Portal domain"). */
    purpose: text("purpose").notNull().default("site"),
    /**
     * A portal domain's portal (docs/MULTI-PORTAL.md); null for site domains. Filled with the account's first portal
     * when left out (the portal_default trigger); the foreign key to portals is in SQL (1413).
     */
    portalId: uuid("portal_id"),
    ...timestamps,
  },
  (t) => [
    unique("domains_id_sub_account_key").on(t.id, t.subAccountId),
    check("domains_purpose_check", sql`${t.purpose} in ('site', 'portal')`),
    // At most one domain per portal.
    uniqueIndex("domains_portal_idx").on(t.portalId).where(sql`${t.purpose} = 'portal'`),
    check("domains_portal_check", sql`(${t.purpose} = 'portal') = (${t.portalId} is not null)`),
    check("domains_robots_txt_check", sql`${t.robotsTxt} is null or length(${t.robotsTxt}) <= 10000`),
    check("domains_favicon_url_check", sql`${t.faviconUrl} is null or (length(${t.faviconUrl}) <= 1000 and ${t.faviconUrl} ~ '^https://[^[:space:]/?#][^[:space:]]*$')`),
    foreignKey({
      name: "domains_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    check("domains_status_check", sql`${t.status} in ('pending', 'issuing_ssl', 'active', 'error')`),
    check("domains_hostname_check", sql`${t.hostname} ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$'`),
    index("domains_sub_account_idx").on(t.subAccountId),
  ],
);

/**
 * A redirect on a client's domain (GoHighLevel's URL redirects): visitors to `path` there go to `target` (a full
 * http(s) address or a path on the same domain), permanently (301) or temporarily (302). Only for addresses where
 * no page is live. Matched without regard to case or a trailing slash; the visitor's query string is kept when the
 * target has none. Visitors are redirected through app.domain_redirect.
 */
export const siteRedirects = pgTable(
  "site_redirects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    domainId: uuid("domain_id")
      .notNull()
      .references(() => domains.id, { onDelete: "cascade" }),
    /** Lowercase, starting with "/", no trailing slash, not "/" itself. */
    path: text("path").notNull(),
    target: text("target").notNull(),
    permanent: boolean("permanent").notNull().default(true),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "site_redirects_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("site_redirects_path_key").on(t.domainId, t.path),
    index("site_redirects_sub_account_idx").on(t.subAccountId),
    check("site_redirects_path_check", sql`${t.path} ~ '^/[a-z0-9._~!*+,=:@%/()-]+$' and length(${t.path}) <= 501 and ${t.path} !~ '/$' and ${t.path} !~ '//'`),
    check("site_redirects_target_check", sql`length(${t.target}) <= 2000 and (${t.target} ~ '^https?://[^[:space:]/?#][^[:space:]]*$' or ${t.target} ~ '^/[^[:space:]]*$') and ${t.target} !~ '^//'`),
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

/**
 * Form analytics (docs/FORMS.md "Analytics"): one row per form, visitor and day (the account's time zone), written by
 * the forms' beacon through app.record_form_event: how often they saw it, whether they started filling it in, the
 * furthest step they reached and whether they sent it. Kept 100 days.
 */
export const formVisits = pgTable(
  "form_visits",
  {
    ...tenantColumns,
    formId: uuid("form_id").notNull(),
    visitorId: uuid("visitor_id").notNull(),
    day: date("day").notNull(),
    views: integer("views").notNull().default(1),
    started: boolean("started").notNull().default(false),
    maxStep: integer("max_step").notNull().default(1),
    submitted: boolean("submitted").notNull().default(false),
    firstAt: timestamp("first_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "form_visits_pkey", columns: [t.formId, t.day, t.visitorId] }),
    foreignKey({ name: "form_visits_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "form_visits_form_fk", columns: [t.formId, t.subAccountId], foreignColumns: [forms.id, forms.subAccountId] }).onDelete("cascade"),
    index("form_visits_day_idx").on(t.day),
    check("form_visits_counts_check", sql`${t.views} >= 0 and ${t.maxStep} between 1 and 50`),
  ],
);

/** A file on a form response's "File upload" answer (docs/FORMS.md "File upload"). */
type FormSubmissionFile = { path: string; name: string; size: number; type: string };

/** One submitted form: the answers as shown to the visitor, and the contact it created/updated. */
export const formSubmissions = pgTable(
  "form_submissions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    formId: uuid("form_id").notNull(),
    contactId: uuid("contact_id"),
    answers: jsonb("answers").$type<{ label: string; value: string; file?: FormSubmissionFile; files?: FormSubmissionFile[] }[]>().notNull().default([]),
    /** An answer matched one of the form's disqualify rules. */
    disqualified: boolean("disqualified").notNull().default(false),
    /** Page, referrer and UTM parameters. */
    meta: jsonb("meta").$type<Record<string, string>>().notNull().default({}),
    /** The visitor's tracking when they submitted (TRACKING_FIELDS keys in packages/core/src/tracking-fields.ts). */
    tracking: jsonb("tracking").$type<Record<string, string>>().notNull().default({}),
    /** When the form's team notification was sent (or claimed for sending). */
    notifiedAt: timestamp("notified_at", { withTimezone: true }),
    /** When the form's confirmation email to the person was claimed (sent or skipped). */
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    /**
     * AI answer check (docs/FORMS.md "AI answer check"): null when the form doesn't use it; "pending" while it runs;
     * "skipped" let the lead through without a verdict (no AI key, an error, too slow).
     */
    aiCheck: text("ai_check").$type<"pending" | "approved" | "rejected" | "skipped">(),
    /** What to fix, per question (label null: about the answers as a whole). */
    aiReasons: jsonb("ai_reasons").$type<{ label: string | null; reason: string }[]>().notNull().default([]),
    /** How many times the person fixed their answers (at most 3). */
    aiAttempts: integer("ai_attempts").notNull().default(0),
    /** Why the check was skipped (no_key, limit, timeout, error, interrupted, off), or "team": the team turned them down. */
    aiNote: text("ai_note"),
    aiCheckedAt: timestamp("ai_checked_at", { withTimezone: true }),
    /** "Approve anyway": who let a rejected lead through, and when. */
    aiApprovedBy: uuid("ai_approved_by").references(() => profiles.id, { onDelete: "set null" }),
    aiApprovedAt: timestamp("ai_approved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("form_submissions_ai_check_check", sql`${t.aiCheck} in ('pending', 'approved', 'rejected', 'skipped')`),
    index("form_submissions_ai_pending_idx").on(t.createdAt).where(sql`${t.aiCheck} = 'pending'`),
    foreignKey({
      name: "form_submissions_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    foreignKey({ name: "form_submissions_form_fk", columns: [t.formId, t.subAccountId], foreignColumns: [forms.id, forms.subAccountId] }).onDelete("cascade"),
    index("form_submissions_form_idx").on(t.formId, t.createdAt.desc()),
    // Per-account counts by date (dashboard and reports: form submissions).
    index("form_submissions_sub_account_created_idx").on(t.subAccountId, t.createdAt),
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
    /** Which subaccounts use it: "selected" (subAccountLeadChecks) or "all", new ones included. */
    scope: text("scope").notNull().default("selected"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("agency_mailbox_checkers_provider_check", sql`${t.provider} in ('zerobounce', 'neverbounce')`),
    check("agency_mailbox_checkers_scope_check", sql`${t.scope} in ('selected', 'all')`),
  ],
);

/**
 * Lead validation (docs/FORMS.md): an agency's optional paid phone checker (Twilio Lookup v2, Line Type
 * Intelligence), used on its client accounts' public forms. Off until the credentials are added and it's
 * switched on. Both credentials are encrypted by the app; their columns aren't readable through the API roles.
 */
export const agencyPhoneCheckers = pgTable(
  "agency_phone_checkers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .unique()
      .references(() => agencies.id, { onDelete: "cascade" }),
    provider: text("provider").notNull().default("twilio"),
    encryptedSid: text("encrypted_sid").notNull(),
    sidHint: text("sid_hint").notNull(),
    encryptedToken: text("encrypted_token").notNull(),
    tokenHint: text("token_hint").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    /** Which subaccounts use it: "selected" (subAccountLeadChecks) or "all", new ones included. */
    scope: text("scope").notNull().default("selected"),
    blockNonFixedVoip: boolean("block_non_fixed_voip").notNull().default(true),
    blockFixedVoip: boolean("block_fixed_voip").notNull().default(false),
    blockLandline: boolean("block_landline").notNull().default(false),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("agency_phone_checkers_provider_check", sql`${t.provider} in ('twilio')`),
    check("agency_phone_checkers_scope_check", sql`${t.scope} in ('selected', 'all')`),
  ],
);

/**
 * Lead validation (docs/FORMS.md "Which subaccounts use the paid checks"): the agency's choice per subaccount while a
 * checker's scope is "selected". No row, or null, is the default: on for the agency's own workspace (kind "internal"),
 * off for clients. Written only by app.save_lead_check_accounts.
 */
export const subAccountLeadChecks = pgTable(
  "sub_account_lead_checks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    email: boolean("email"),
    phone: boolean("phone"),
    /** The AI answer check (agencyAiLeadChecks); written only by app.save_ai_lead_check_accounts. */
    ai: boolean("ai"),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "sub_account_lead_checks_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("sub_account_lead_checks_sub_account_key").on(t.subAccountId),
    index("sub_account_lead_checks_agency_idx").on(t.agencyId),
  ],
);

/**
 * Who may use the forms' AI answer check (docs/FORMS.md "Who may use it"): the super admin turns it on per agency (no row
 * is off), the agency then picks its subaccounts: `scope` "selected" (subAccountLeadChecks.ai) or "all".
 */
export const agencyAiLeadChecks = pgTable(
  "agency_ai_lead_checks",
  {
    agencyId: uuid("agency_id")
      .primaryKey()
      .references(() => agencies.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(false),
    scope: text("scope").$type<"selected" | "all">().notNull().default("selected"),
    updatedBy: uuid("updated_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [check("agency_ai_lead_checks_scope_check", sql`${t.scope} in ('selected', 'all')`)],
);

/**
 * AI qualification training (docs/FORMS.md "AI qualification training"): verdicts the team corrected, kept as labelled
 * examples per form. The latest ones go along with every check. Added only by app.form_ai_correct and "Approve anyway".
 */
export const formAiCorrections = pgTable(
  "form_ai_corrections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    formId: uuid("form_id").notNull(),
    /** The response it came from; the example stays when that's deleted. One example per response. */
    submissionId: uuid("submission_id").references(() => formSubmissions.id, { onDelete: "set null" }),
    /** The answers as they were, without names and contact details. */
    answers: jsonb("answers").$type<{ label: string; value: string }[]>().notNull().default([]),
    /** What the AI had decided. */
    aiVerdict: text("ai_verdict").$type<"approved" | "rejected" | "skipped">().notNull(),
    shouldBe: text("should_be").$type<"approved" | "rejected">().notNull(),
    reason: text("reason").notNull().default(""),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "form_ai_corrections_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "form_ai_corrections_form_fk", columns: [t.formId, t.subAccountId], foreignColumns: [forms.id, forms.subAccountId] }).onDelete("cascade"),
    unique("form_ai_corrections_submission_key").on(t.submissionId),
    index("form_ai_corrections_form_idx").on(t.formId, t.updatedAt.desc()),
    check("form_ai_corrections_verdict_check", sql`${t.aiVerdict} in ('approved', 'rejected', 'skipped')`),
    check("form_ai_corrections_should_check", sql`${t.shouldBe} in ('approved', 'rejected')`),
    check("form_ai_corrections_reason_check", sql`length(${t.reason}) <= 500`),
  ],
);

/**
 * Folders that organise the Funnels and Websites lists and the pages inside a website (docs/FUNNELS.md "Folders"),
 * like GHL's funnel and website folders. kind 'funnel' and 'website' hold funnels.folder_id / websites.folder_id;
 * kind 'page' belongs to one website (website_id) and holds pages.site_folder_id. Deleting a folder keeps what's in
 * it: those rows go to no folder (ON DELETE SET NULL on each folder column, migration 0950). parent_id is for
 * nesting later; folders are one level today.
 */
export const assetFolders = pgTable(
  "asset_folders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    kind: text("kind").notNull(),
    websiteId: uuid("website_id"),
    parentId: uuid("parent_id"),
    name: text("name").notNull(),
    position: integer("position").notNull().default(0),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "asset_folders_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("asset_folders_id_sub_account_key").on(t.id, t.subAccountId),
    check("asset_folders_kind_check", sql`${t.kind} in ('funnel', 'website', 'page')`),
    check("asset_folders_website_check", sql`(${t.kind} = 'page') = (${t.websiteId} is not null)`),
    check("asset_folders_name_check", sql`char_length(${t.name}) between 1 and 60 and ${t.name} = btrim(${t.name})`),
    check("asset_folders_parent_check", sql`${t.parentId} is null or ${t.parentId} <> ${t.id}`),
    uniqueIndex("asset_folders_name_key").on(
      t.subAccountId,
      t.kind,
      sql`coalesce(${t.websiteId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      sql`coalesce(${t.parentId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      sql`lower(${t.name})`,
    ),
  ],
);

/** A website's menu item: a page of the site or a link, with sub-items one level down (docs/FUNNELS.md "Websites"). */
export type SiteNavItem = { id: string; label: string; pageId?: string | null; href?: string | null; newTab?: boolean; children?: SiteNavItem[] };
export type SiteNav = { items: SiteNavItem[]; cta: { label: string; pageId?: string | null; href?: string | null } | null };
export type SiteFooter = { text?: string | null; links?: { id: string; label: string; pageId?: string | null; href?: string | null }[]; showMenu?: boolean };
export type SiteTheme = { primaryColor?: string | null; style?: "light" | "dark" | null; logoUrl?: string | null; font?: "sans" | "serif" | null };
export type SiteChrome = { name: string; nav: SiteNav; footer: SiteFooter; theme: SiteTheme };

/**
 * A website (docs/FUNNELS.md "Websites"; GHL's websites): pages (pages.website_id) in folders, one menu and footer
 * shown on every page of the site, and optionally a domain whose root opens the home page. nav / footer / theme are
 * the draft; publish_website copies them to published_chrome, which is what visitors see (app.page_site_chrome).
 */
export const websites = pgTable(
  "websites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    name: text("name").notNull(),
    /** Composite FK to domains(id, sub_account_id), ON DELETE SET NULL (domain_id), in migration 0950. */
    domainId: uuid("domain_id"),
    /** Composite FK to pages(id, sub_account_id), ON DELETE SET NULL (home_page_id), in migration 0950. */
    homePageId: uuid("home_page_id"),
    nav: jsonb("nav").$type<SiteNav>().notNull().default({ items: [], cta: null }),
    footer: jsonb("footer").$type<SiteFooter>().notNull().default({}),
    theme: jsonb("theme").$type<SiteTheme>().notNull().default({}),
    folderId: uuid("folder_id"),
    status: text("status").notNull().default("draft"),
    publishedChrome: jsonb("published_chrome").$type<SiteChrome>(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "websites_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("websites_id_sub_account_key").on(t.id, t.subAccountId),
    unique("websites_domain_key").on(t.domainId),
    check("websites_status_check", sql`${t.status} in ('draft', 'published')`),
    check("websites_name_check", sql`char_length(${t.name}) between 1 and 80 and ${t.name} = btrim(${t.name})`),
    check("websites_nav_check", sql`jsonb_typeof(${t.nav}) = 'object' and pg_column_size(${t.nav}) <= 100000`),
    check("websites_footer_check", sql`jsonb_typeof(${t.footer}) = 'object' and pg_column_size(${t.footer}) <= 50000`),
    check("websites_theme_check", sql`jsonb_typeof(${t.theme}) = 'object' and pg_column_size(${t.theme}) <= 10000`),
    uniqueIndex("websites_name_key").on(t.subAccountId, sql`lower(${t.name})`),
  ],
);
