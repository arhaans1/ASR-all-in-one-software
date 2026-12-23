import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { profiles, subAccounts } from "./tenancy";

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};
const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

/**
 * A Meta dataset (pixel) a client account sends events to: the pixel id (public, used by the
 * browser Pixel) and a Conversions API access token, encrypted with APP_ENCRYPTION_KEY like AI
 * keys. Users can't read the token back (column grants); the server reads it only through
 * app.get_meta_dataset() as app_service.
 */
export const metaDatasets = pgTable(
  "meta_datasets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    name: text("name").notNull(),
    pixelId: text("pixel_id").notNull(),
    encryptedToken: text("encrypted_token"),
    tokenHint: text("token_hint"),
    testEventCode: text("test_event_code"),
    enabled: boolean("enabled").notNull().default(true),
    lastTestAt: timestamp("last_test_at", { withTimezone: true }),
    lastTestStatus: text("last_test_status"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "meta_datasets_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("meta_datasets_pixel_key").on(t.subAccountId, t.pixelId),
    unique("meta_datasets_id_sub_account_key").on(t.id, t.subAccountId),
    check("meta_datasets_pixel_check", sql`${t.pixelId} ~ '^[0-9]{5,20}$'`),
    check("meta_datasets_name_check", sql`char_length(${t.name}) between 1 and 60`),
    check("meta_datasets_test_code_check", sql`${t.testEventCode} is null or ${t.testEventCode} ~ '^[A-Za-z0-9_-]{1,40}$'`),
  ],
);

/**
 * Site-wide tracking for a client account (one row): the default Meta dataset for pages that
 * aren't in a funnel with its own, and head / body code added to every published page (on the
 * client's own domain; see docs/FUNNELS.md "Tracking").
 */
export const siteTrackingSettings = pgTable(
  "site_tracking_settings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    /** Same client account only: composite FK (meta_dataset_id, sub_account_id), set to null when the dataset goes (custom SQL). */
    metaDatasetId: uuid("meta_dataset_id"),
    headCode: text("head_code").notNull().default(""),
    bodyCode: text("body_code").notNull().default(""),
    /** Automatic Meta events for things outside funnels (T7): { lead, schedule, purchase, subscription, registration } -> boolean; a missing key is on when there's a dataset. */
    autoEvents: jsonb("auto_events").$type<Record<string, unknown>>().notNull().default({}),
    /**
     * The GA4 Measurement ID (G-…) whose gtag.js loads on published pages of the client's own domains (docs/GOOGLE_ANALYTICS.md
     * "Tag on funnel pages"). Null: the linked GA4 property's own (ga_links.measurement_id). Not custom code: a fixed snippet.
     */
    ga4MeasurementId: text("ga4_measurement_id"),
    ...timestamps,
  },
  (t) => [
    check("site_tracking_settings_ga4_check", sql`${t.ga4MeasurementId} is null or ${t.ga4MeasurementId} ~ '^G-[A-Z0-9]{4,20}$'`),
    foreignKey({ name: "site_tracking_settings_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("site_tracking_settings_sub_account_key").on(t.subAccountId),
    check("site_tracking_settings_code_check", sql`char_length(${t.headCode}) <= 20000 and char_length(${t.bodyCode}) <= 20000`),
  ],
);

/**
 * Every Conversions API event we sent, skipped or failed (90 days, pruned by the tick job). Written
 * only by the server (app.record_meta_event); never holds hashes, the token or the payload: just which
 * kinds of customer information were matched (match_keys, e.g. em, ph, fbc).
 */
export const metaEventLog = pgTable(
  "meta_event_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    /** Same client account only (composite FK in custom SQL); the row stays when the dataset goes. */
    datasetId: uuid("dataset_id"),
    workflowId: uuid("workflow_id"),
    stepId: text("step_id"),
    contactId: uuid("contact_id"),
    enrollmentId: uuid("enrollment_id"),
    source: text("source").notNull(),
    eventName: text("event_name").notNull(),
    eventId: text("event_id"),
    actionSource: text("action_source"),
    status: text("status").notNull(),
    /** Sent with the dataset's test event code (Events Manager → Test events). */
    test: boolean("test").notNull().default(false),
    httpStatus: integer("http_status"),
    eventsReceived: integer("events_received"),
    fbtraceId: text("fbtrace_id"),
    error: text("error"),
    /** Meta's error code on a failed send (190: the token was rejected), for Tracking health. */
    errorCode: integer("error_code"),
    /** Meta's warnings and messages from the reply (at most 10, 300 characters each). */
    messages: text("messages").array().notNull().default(sql`'{}'::text[]`),
    matchKeys: text("match_keys").array().notNull().default(sql`'{}'::text[]`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "meta_event_log_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("meta_event_log_source_check", sql`${t.source} in ('workflow', 'auto', 'browser_relay')`),
    check("meta_event_log_status_check", sql`${t.status} in ('sent', 'failed', 'skipped')`),
    check("meta_event_log_error_check", sql`${t.error} is null or char_length(${t.error}) <= 500`),
    index("meta_event_log_dataset_idx").on(t.datasetId, t.createdAt.desc()),
    index("meta_event_log_contact_idx").on(t.contactId, t.createdAt.desc()),
    index("meta_event_log_enrollment_idx").on(t.enrollmentId, t.stepId),
    index("meta_event_log_created_idx").on(t.createdAt),
    index("meta_event_log_event_idx").on(t.datasetId, t.eventName, t.eventId),
  ],
);

/**
 * Automatic Meta events waiting to be sent (T7): written by database triggers when a form is
 * submitted, a booking made, an order paid, a subscription or trial started or a webinar
 * registration made, in a funnel (or site) that has the event switched on. The tick job sends them
 * through the Conversions API and records the result in meta_event_log. Never readable by API roles
 * except managers (select); rows are cleared two days after they're done.
 */
export const metaEventQueue = pgTable(
  "meta_event_queue",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    /** Same client account only (composite FK in custom SQL); null when the dataset goes (the send is then skipped). */
    datasetId: uuid("dataset_id"),
    /** lead | schedule | purchase | subscription | registration: the switch that queued it. */
    kind: text("kind").notNull(),
    eventName: text("event_name").notNull(),
    /** form | site_form | appointment | order | subscription | webinar_registration */
    recordType: text("record_type").notNull(),
    recordId: uuid("record_id").notNull(),
    contactId: uuid("contact_id"),
    /** Known up front for some records (order id, website form's event id); else read from the record when sent. */
    eventId: text("event_id"),
    eventTime: timestamp("event_time", { withTimezone: true }).notNull().defaultNow(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull().defaultNow(),
    attempts: integer("attempts").notNull().default(0),
    doneAt: timestamp("done_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Foreign keys no other index starts with (migration 1506).
    index("meta_event_queue_sub_account_idx").on(t.subAccountId),
    index("meta_event_queue_contact_idx").on(t.contactId),
    index("meta_event_queue_dataset_idx").on(t.datasetId),
    foreignKey({ name: "meta_event_queue_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("meta_event_queue_kind_check", sql`${t.kind} in ('lead', 'schedule', 'purchase', 'subscription', 'registration')`),
    check("meta_event_queue_record_check", sql`${t.recordType} in ('form', 'site_form', 'appointment', 'order', 'subscription', 'webinar_registration')`),
    check("meta_event_queue_event_name_check", sql`${t.eventName} ~ '^[A-Za-z][A-Za-z0-9_]{0,39}$'`),
    unique("meta_event_queue_record_key").on(t.recordType, t.recordId, t.eventName),
    index("meta_event_queue_due_idx").on(t.dueAt).where(sql`${t.doneAt} is null`),
    index("meta_event_queue_done_idx").on(t.doneAt),
  ],
);
