import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, jsonb, pgTable, smallint, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { profiles, subAccounts } from "./tenancy";

/**
 * Social planner (docs/SOCIAL.md): Facebook Pages and Instagram professional accounts a client account connected, posts
 * written in the composer, and one "target" per post and account that the worker publishes.
 */

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};

/** One media file on a post: a file in the public "media" bucket (its path) and its public address. */
export type SocialMedia = { path: string; url: string; mime: string; kind: "image" | "video"; width?: number | null; height?: number | null };

/** The account's planner settings. */
export const socialSettings = pgTable(
  "social_settings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    /** Every post needs someone with social.approve (the client) before it goes live. Agency staff can override. */
    requireApproval: boolean("require_approval").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "social_settings_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("social_settings_sub_account_key").on(t.subAccountId),
  ],
);

/**
 * A connected Facebook Page or Instagram professional (Business or Creator) account. Instagram accounts are reached
 * through their linked Page, so both rows carry the Page's id and the Page access token (encrypted; never selectable
 * by signed-in people: the worker reads it through app.social_publish_claim).
 */
export const socialAccounts = pgTable(
  "social_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    platform: text("platform").notNull(),
    /** The Page id (facebook) or the Instagram user id (instagram). */
    externalId: text("external_id").notNull(),
    /** The Facebook Page (for Instagram: the Page it's linked to). */
    pageId: text("page_id").notNull(),
    name: text("name").notNull(),
    username: text("username"),
    pictureUrl: text("picture_url"),
    encryptedToken: text("encrypted_token").notNull(),
    status: text("status").notNull().default("connected"),
    lastError: text("last_error"),
    connectedBy: uuid("connected_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "social_accounts_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("social_accounts_external_key").on(t.subAccountId, t.platform, t.externalId),
    unique("social_accounts_id_sub_account_key").on(t.id, t.subAccountId),
    check("social_accounts_platform_check", sql`${t.platform} in ('facebook', 'instagram')`),
    check("social_accounts_status_check", sql`${t.status} in ('connected', 'error')`),
    check("social_accounts_ids_check", sql`${t.externalId} ~ '^[0-9]{1,30}$' and ${t.pageId} ~ '^[0-9]{1,30}$'`),
    check("social_accounts_name_check", sql`char_length(${t.name}) between 1 and 200 and (${t.username} is null or char_length(${t.username}) <= 100)`),
    check("social_accounts_picture_check", sql`${t.pictureUrl} is null or (${t.pictureUrl} ~ '^https://' and length(${t.pictureUrl}) <= 2000)`),
    check("social_accounts_error_check", sql`${t.lastError} is null or char_length(${t.lastError}) <= 500`),
  ],
);

/**
 * A post. `status`: draft → (pending_approval →) scheduled → publishing → posted / partial (some accounts failed) /
 * failed. `approval_status`: none, pending, approved, rejected, or overridden (agency staff published without the
 * client's approval). `created_by` is the post's owner: they get the failure and approval alerts.
 */
export const socialPosts = pgTable(
  "social_posts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    status: text("status").notNull().default("draft"),
    body: text("body").notNull().default(""),
    media: jsonb("media").$type<SocialMedia[]>().notNull().default([]),
    /** "post" (feed: text, photo, carousel or video) or "reel" (one video). */
    format: text("format").notNull().default("post"),
    firstComment: text("first_comment"),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
    approvalStatus: text("approval_status").notNull().default("none"),
    approvalNote: text("approval_note"),
    approvalRequestedAt: timestamp("approval_requested_at", { withTimezone: true }),
    approvedBy: uuid("approved_by").references(() => profiles.id, { onDelete: "set null" }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "social_posts_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("social_posts_id_sub_account_key").on(t.id, t.subAccountId),
    check("social_posts_status_check", sql`${t.status} in ('draft', 'pending_approval', 'scheduled', 'publishing', 'posted', 'partial', 'failed')`),
    check("social_posts_approval_check", sql`${t.approvalStatus} in ('none', 'pending', 'approved', 'rejected', 'overridden')`),
    check("social_posts_format_check", sql`${t.format} in ('post', 'reel')`),
    check("social_posts_body_check", sql`char_length(${t.body}) <= 5000`),
    check("social_posts_comment_check", sql`${t.firstComment} is null or char_length(${t.firstComment}) <= 2200`),
    check("social_posts_note_check", sql`${t.approvalNote} is null or char_length(${t.approvalNote}) <= 1000`),
    check("social_posts_media_check", sql`jsonb_typeof(${t.media}) = 'array' and jsonb_array_length(${t.media}) <= 10`),
    check("social_posts_scheduled_check", sql`${t.status} in ('draft', 'pending_approval') or ${t.scheduledAt} is not null`),
    index("social_posts_calendar_idx").on(t.subAccountId, t.scheduledAt),
    index("social_posts_due_idx").on(t.scheduledAt).where(sql`${t.status} in ('scheduled', 'publishing')`),
  ],
);

/**
 * One post on one account. The worker claims due targets (app.social_publish_claim), publishes them and records the
 * result (app.social_target_result). `state` keeps Meta's in-progress ids (an Instagram container still processing).
 */
export const socialPostTargets = pgTable(
  "social_post_targets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    postId: uuid("post_id").notNull(),
    accountId: uuid("account_id").notNull(),
    /** This account's own text (empty: the post's text). */
    bodyOverride: text("body_override"),
    status: text("status").notNull().default("pending"),
    attempts: smallint("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    lastError: text("last_error"),
    state: jsonb("state").$type<Record<string, unknown>>().notNull().default({}),
    externalId: text("external_id"),
    permalink: text("permalink"),
    commentStatus: text("comment_status"),
    postedAt: timestamp("posted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "social_post_targets_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "social_post_targets_post_fk", columns: [t.postId, t.subAccountId], foreignColumns: [socialPosts.id, socialPosts.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "social_post_targets_account_fk", columns: [t.accountId, t.subAccountId], foreignColumns: [socialAccounts.id, socialAccounts.subAccountId] }).onDelete("cascade"),
    unique("social_post_targets_post_account_key").on(t.postId, t.accountId),
    check("social_post_targets_status_check", sql`${t.status} in ('pending', 'publishing', 'posted', 'failed')`),
    check("social_post_targets_comment_check", sql`${t.commentStatus} is null or ${t.commentStatus} in ('posted', 'failed')`),
    check("social_post_targets_body_check", sql`${t.bodyOverride} is null or char_length(${t.bodyOverride}) <= 5000`),
    check("social_post_targets_error_check", sql`${t.lastError} is null or char_length(${t.lastError}) <= 500`),
    check("social_post_targets_attempts_check", sql`${t.attempts} between 0 and 50`),
    index("social_post_targets_due_idx").on(t.nextAttemptAt).where(sql`${t.status} in ('pending', 'publishing')`),
    index("social_post_targets_account_idx").on(t.accountId, t.postedAt),
  ],
);

/** Meta's in-progress ids for one target (an Instagram container still processing, carousel children, a Reel upload). */
export type SocialTargetState = { containerId?: string; children?: string[]; videoId?: string; waitingSince?: string };
