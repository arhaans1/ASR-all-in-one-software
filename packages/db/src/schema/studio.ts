import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { profiles, subAccounts } from "./tenancy";

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};

/** A block of reviewable content: text, or an image (comments anchor to a text range or an image region). */
export type StudioBlock = { type: "text"; text: string } | { type: "image"; url: string; alt?: string };
export type StudioContent = { blocks: StudioBlock[] };

/**
 * Hierarchy phase 6: Project Studio rails. A piece of work for a client (a document for now;
 * generated pages and other items hook in through item_type + item_id on reviews). Staff switch into
 * the client account to work on it. Downstream builders consume only approved content.
 */
export const studioItems = pgTable(
  "studio_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    itemType: text("item_type").notNull().default("doc"),
    title: text("title").notNull(),
    status: text("status").notNull().default("draft"),
    content: jsonb("content").$type<StudioContent>().notNull().default({ blocks: [] }),
    /** Structured version of a generated document (e.g. sales_page_copy: headline, modules, faq…); content is its readable view. */
    data: jsonb("data").$type<Record<string, unknown>>(),
    /** The funnel (CAM project) this item belongs to, if any. */
    funnelId: uuid("funnel_id"),
    /** The review whose (frozen) content was approved: what downstream builders use. */
    approvedReviewId: uuid("approved_review_id"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "studio_items_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("studio_items_id_sub_account_key").on(t.id, t.subAccountId),
    check("studio_items_status_check", sql`${t.status} in ('draft', 'in_review', 'changes_requested', 'approved')`),
    check("studio_items_type_check", sql`${t.itemType} ~ '^[a-z_]{2,40}$'`),
    index("studio_items_sub_account_idx").on(t.subAccountId, t.updatedAt.desc()),
  ],
);

/** Every saved version of an item (written by a trigger before each change), for history and restore. */
export const studioItemVersions = pgTable(
  "studio_item_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    itemId: uuid("item_id").notNull(),
    version: integer("version").notNull(),
    title: text("title").notNull(),
    content: jsonb("content").$type<StudioContent>().notNull(),
    data: jsonb("data").$type<Record<string, unknown>>(),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "studio_item_versions_item_fk", columns: [t.itemId, t.subAccountId], foreignColumns: [studioItems.id, studioItems.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "studio_item_versions_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("studio_item_versions_key").on(t.itemId, t.version),
  ],
);

/** One send-for-review: the content is frozen here; copy edits in review change this copy only. */
export const reviewRequests = pgTable(
  "review_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    itemType: text("item_type").notNull(),
    itemId: uuid("item_id").notNull(),
    title: text("title").notNull(),
    content: jsonb("content").$type<StudioContent>().notNull(),
    /** The structured version, frozen with the content (what downstream builders read once approved). */
    data: jsonb("data").$type<Record<string, unknown>>(),
    status: text("status").notNull().default("in_review"),
    message: text("message"),
    requestedBy: uuid("requested_by").references(() => profiles.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decidedBy: uuid("decided_by").references(() => profiles.id, { onDelete: "set null" }),
    decidedByGuest: text("decided_by_guest"),
    decisionNote: text("decision_note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "review_requests_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("review_requests_id_sub_account_key").on(t.id, t.subAccountId),
    check("review_requests_status_check", sql`${t.status} in ('in_review', 'changes_requested', 'approved', 'cancelled')`),
    index("review_requests_item_idx").on(t.itemType, t.itemId, t.createdAt.desc()),
  ],
);

/** A no-login review link: token (hash only), optional password, 14-day expiry, revocable. */
export const reviewLinks = pgTable(
  "review_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    reviewRequestId: uuid("review_request_id").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    passwordSalt: text("password_salt"),
    passwordHash: text("password_hash"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "review_links_request_fk", columns: [t.reviewRequestId, t.subAccountId], foreignColumns: [reviewRequests.id, reviewRequests.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "review_links_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("review_links_request_idx").on(t.reviewRequestId),
  ],
);

/** Comments and decisions on a review, by a signed-in person or a guest (through a review link). */
export const reviewComments = pgTable(
  "review_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    reviewRequestId: uuid("review_request_id").notNull(),
    kind: text("kind").notNull().default("comment"),
    authorUserId: uuid("author_user_id").references(() => profiles.id, { onDelete: "set null" }),
    guestName: text("guest_name"),
    reviewLinkId: uuid("review_link_id"),
    body: text("body").notNull().default(""),
    /** { type: "text", block, start, end, quote } or { type: "region", block, x, y, w, h } (percent). */
    anchor: jsonb("anchor").$type<Record<string, unknown>>(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "review_comments_request_fk", columns: [t.reviewRequestId, t.subAccountId], foreignColumns: [reviewRequests.id, reviewRequests.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "review_comments_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("review_comments_kind_check", sql`${t.kind} in ('comment', 'approved', 'changes_requested', 'copy_edit')`),
    index("review_comments_request_idx").on(t.reviewRequestId, t.createdAt),
  ],
);
