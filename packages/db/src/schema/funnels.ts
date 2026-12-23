import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { contacts } from "./crm";
import { pages } from "./sites";
import { profiles, subAccounts } from "./tenancy";

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};

/** What a funnel template created, so the funnel can publish, update and list them. */
export type FunnelAssets = {
  formIds?: string[];
  workflowIds?: string[];
  /** Template workflow key → workflow id (to rebuild a workflow when settings change). */
  workflows?: Record<string, string>;
  forms?: Record<string, string>;
  /** Forms added to the funnel later (create_form with funnel_id) that its form automations also start on. */
  linkedFormIds?: string[];
  pipelineId?: string | null;
  stageIds?: Record<string, string>;
  webinarId?: string | null;
  tags?: string[];
  customValueKeys?: string[];
  /** Paid VSL: the product the template made (archived until the funnel is published). */
  productId?: string | null;
};

/**
 * A funnel: a type (free webinar, paid webinar, …), its settings (event time, links, host, price)
 * and the pages, forms, automations, pipeline and webinar its template created (see @asr/core
 * funnel-templates). Everything starts as a draft; publishing switches it all on together.
 */
export const funnels = pgTable(
  "funnels",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    name: text("name").notNull(),
    type: text("type").notNull(),
    status: text("status").notNull().default("draft"),
    settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
    assets: jsonb("assets").$type<FunnelAssets>().notNull().default({}),
    /** Setup checklist items the user ticked off by hand: key → true. */
    checklist: jsonb("checklist").$type<Record<string, boolean>>().notNull().default({}),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    /** Its folder on the Funnels list (asset_folders, kind 'funnel'); FK ON DELETE SET NULL (folder_id) in migration 0950. */
    folderId: uuid("folder_id"),
    /** The site domain its pages' links use; null = automatic. FK with sub_account_id, ON DELETE SET NULL (domain_id), in migration 1499. */
    domainId: uuid("domain_id"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("funnels_folder_idx").on(t.subAccountId, t.folderId),
    foreignKey({ name: "funnels_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("funnels_id_sub_account_key").on(t.id, t.subAccountId),
    unique("funnels_name_key").on(t.subAccountId, t.name),
    check("funnels_type_check", sql`${t.type} in ('free_webinar', 'paid_webinar', 'long_form_call', 'paid_long_form_call', 'vsl_call', 'paid_vsl_call', 'cam', 'lead_magnet', 'lead_gen', 'blank')`),
    check("funnels_status_check", sql`${t.status} in ('draft', 'published')`),
  ],
);

/**
 * The steps of a funnel in order: a page, a form, a booking calendar, a checkout, the webinar room
 * or an outside link. The next step is the one with the next position.
 */
export const funnelSteps = pgTable(
  "funnel_steps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    funnelId: uuid("funnel_id").notNull(),
    position: integer("position").notNull(),
    /** Template step key, e.g. "registration", "thank_you". */
    key: text("key").notNull(),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    pageId: uuid("page_id").references(() => pages.id, { onDelete: "set null" }),
    /** The form, calendar, product or webinar the step shows (by kind). */
    refId: uuid("ref_id"),
    /** An outside link (offer page, Zoom or Meet), or a funnel setting holding one, e.g. "{{funnel.offer_link}}". */
    url: text("url"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Foreign keys no other index starts with (migration 1506).
    index("funnel_steps_sub_account_idx").on(t.subAccountId),
    foreignKey({ name: "funnel_steps_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "funnel_steps_funnel_fk", columns: [t.funnelId, t.subAccountId], foreignColumns: [funnels.id, funnels.subAccountId] }).onDelete("cascade"),
    unique("funnel_steps_key").on(t.funnelId, t.key),
    index("funnel_steps_page_idx").on(t.pageId),
    check("funnel_steps_kind_check", sql`${t.kind} in ('page', 'form', 'calendar', 'checkout', 'webinar', 'link')`),
  ],
);

/**
 * Watch progress on a page's locked video (the "VSL watch" section, docs/FUNNELS.md "Paid VSL call booking"): seconds
 * actually watched (counted by the page while it plays and is in view, capped per beat by app.vsl_watch), where they
 * got to (to resume there) and when the booking button unlocked. One row per page and contact. Written only by
 * app.vsl_watch (app_service, after checking the signed watch link); people read it (RLS).
 */
export const vslWatchProgress = pgTable(
  "vsl_watch_progress",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    pageId: uuid("page_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    watchedSeconds: integer("watched_seconds").notNull().default(0),
    positionSeconds: integer("position_seconds").notNull().default(0),
    lastBeatAt: timestamp("last_beat_at", { withTimezone: true }).notNull().defaultNow(),
    unlockedAt: timestamp("unlocked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "vsl_watch_progress_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "vsl_watch_progress_page_fk", columns: [t.pageId, t.subAccountId], foreignColumns: [pages.id, pages.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "vsl_watch_progress_contact_fk", columns: [t.contactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade"),
    unique("vsl_watch_progress_page_contact_key").on(t.pageId, t.contactId),
    index("vsl_watch_progress_contact_idx").on(t.contactId),
    check("vsl_watch_progress_seconds_check", sql`${t.watchedSeconds} >= 0 and ${t.positionSeconds} >= 0`),
  ],
);
