import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, jsonb, pgTable, smallint, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { contacts } from "./crm";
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
    /**
     * The (app-scoped) Facebook user who connected it. Meta's data deletion and deauthorize callbacks name this user;
     * their accounts are then disconnected (app.social_meta_user_disconnect). Not readable by signed-in people.
     */
    metaUserId: text("meta_user_id"),
    /** Followers (Page followers or Instagram followers), refreshed with the insights. */
    followersCount: integer("followers_count"),
    followersAt: timestamp("followers_at", { withTimezone: true }),
    /** Comments and messages: "on" once the Page is subscribed to the app's webhooks, "error" if that failed. */
    webhooksStatus: text("webhooks_status"),
    webhooksError: text("webhooks_error"),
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
    check("social_accounts_webhooks_check", sql`(${t.webhooksStatus} is null or ${t.webhooksStatus} in ('on', 'error')) and (${t.webhooksError} is null or char_length(${t.webhooksError}) <= 500)`),
    check("social_accounts_meta_user_check", sql`${t.metaUserId} is null or ${t.metaUserId} ~ '^[0-9]{1,40}$'`),
    index("social_accounts_meta_user_idx").on(t.metaUserId),
    check("social_accounts_followers_check", sql`${t.followersCount} is null or ${t.followersCount} >= 0`),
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
    /** Reach, impressions, engagement… as far as Meta reports them (see SocialInsights), and when they were read. */
    insights: jsonb("insights").$type<SocialInsights>(),
    insightsAt: timestamp("insights_at", { withTimezone: true }),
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
    index("social_post_targets_insights_idx").on(t.insightsAt).where(sql`${t.status} = 'posted'`),
    index("social_post_targets_external_idx").on(t.accountId, t.externalId).where(sql`${t.externalId} is not null`),
    check("social_post_targets_insights_check", sql`${t.insights} is null or (jsonb_typeof(${t.insights}) = 'object' and pg_column_size(${t.insights}) <= 4000)`),
  ],
);

/** Meta's in-progress ids for one target (an Instagram container still processing, carousel children, a Reel upload). */
export type SocialTargetState = { containerId?: string; children?: string[]; videoId?: string; waitingSince?: string };

/** A published post's numbers (null: Meta doesn't report it for this kind of post). */
export type SocialInsights = {
  reach?: number | null;
  impressions?: number | null;
  /** Reactions / likes + comments + shares (+ saves on Instagram, + clicks on Facebook). */
  engagement?: number | null;
  likes?: number | null;
  comments?: number | null;
  shares?: number | null;
  saves?: number | null;
  clicks?: number | null;
  /** Metrics Meta refused for this post (so the page can say "not available"). */
  unavailable?: string[];
  error?: string | null;
};

/**
 * A person on Facebook or Instagram who commented on or messaged one of the account's Pages / Instagram accounts: their
 * page-scoped id (Messenger PSID or Instagram IGSID for messages, their id on comments) and the contact they belong to.
 * `last_inbound_dm_at` opens the 24-hour messaging window (Meta's rule: no messages outside it, so no cold DMs).
 * Written only by the server (webhooks and sends); people read it under RLS.
 */
export const socialIdentities = pgTable(
  "social_identities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    accountId: uuid("account_id").notNull(),
    externalUserId: text("external_user_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    name: text("name"),
    username: text("username"),
    lastInboundDmAt: timestamp("last_inbound_dm_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "social_identities_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "social_identities_account_fk", columns: [t.accountId, t.subAccountId], foreignColumns: [socialAccounts.id, socialAccounts.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "social_identities_contact_fk", columns: [t.contactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade"),
    unique("social_identities_account_user_key").on(t.accountId, t.externalUserId),
    unique("social_identities_id_sub_account_key").on(t.id, t.subAccountId),
    check("social_identities_user_check", sql`${t.externalUserId} ~ '^[0-9]{1,40}$'`),
    check("social_identities_name_check", sql`(${t.name} is null or char_length(${t.name}) <= 200) and (${t.username} is null or char_length(${t.username}) <= 100)`),
    index("social_identities_contact_idx").on(t.contactId),
  ],
);

/**
 * A comment on one of the account's posts (Facebook Page or Instagram), recorded from the webhook. It's also a message
 * in the contact's conversation (`message_id`). Replies are tracked so a private reply goes out only once per comment
 * (`private_reply_message_id` is claimed before sending) and only within 7 days (Meta's rule).
 */
export const socialComments = pgTable(
  "social_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    accountId: uuid("account_id").notNull(),
    identityId: uuid("identity_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    /** Meta's comment id, the post (or media) it's on, and the comment it answers (a reply in a thread). */
    externalId: text("external_id").notNull(),
    postExternalId: text("post_external_id"),
    parentExternalId: text("parent_external_id"),
    body: text("body").notNull().default(""),
    permalink: text("permalink"),
    commentedAt: timestamp("commented_at", { withTimezone: true }).notNull().defaultNow(),
    messageId: uuid("message_id"),
    repliedAt: timestamp("replied_at", { withTimezone: true }),
    privateReplyMessageId: uuid("private_reply_message_id"),
    privateRepliedAt: timestamp("private_replied_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "social_comments_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "social_comments_account_fk", columns: [t.accountId, t.subAccountId], foreignColumns: [socialAccounts.id, socialAccounts.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "social_comments_identity_fk", columns: [t.identityId, t.subAccountId], foreignColumns: [socialIdentities.id, socialIdentities.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "social_comments_contact_fk", columns: [t.contactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade"),
    unique("social_comments_account_external_key").on(t.accountId, t.externalId),
    unique("social_comments_id_sub_account_key").on(t.id, t.subAccountId),
    check("social_comments_ids_check", sql`${t.externalId} ~ '^[0-9_]{1,100}$' and (${t.postExternalId} is null or ${t.postExternalId} ~ '^[0-9_]{1,100}$') and (${t.parentExternalId} is null or ${t.parentExternalId} ~ '^[0-9_]{1,100}$')`),
    check("social_comments_body_check", sql`char_length(${t.body}) <= 10000`),
    check("social_comments_permalink_check", sql`${t.permalink} is null or (${t.permalink} ~ '^https://' and length(${t.permalink}) <= 2000)`),
    index("social_comments_contact_idx").on(t.contactId, t.commentedAt),
    index("social_comments_message_idx").on(t.messageId).where(sql`${t.messageId} is not null`),
  ],
);

/**
 * A Facebook Lead Ads form submission (docs/SOCIAL.md "Lead forms"): Meta's leadgen webhook names the lead, the server
 * reads its answers with the Page token and records it once per account. The contact is found by email / phone (or
 * added); the answers stay here and in a note, and "Facebook lead form submitted" automations start.
 */
export const socialLeads = pgTable(
  "social_leads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    accountId: uuid("account_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    /** Meta's ids: the lead, its form, the Page, and the ad it came from (when Meta says). */
    leadgenId: text("leadgen_id").notNull(),
    formId: text("form_id").notNull(),
    formName: text("form_name"),
    pageId: text("page_id").notNull(),
    adId: text("ad_id"),
    adName: text("ad_name"),
    campaignName: text("campaign_name"),
    /** The answers as Meta sent them: [{ name, values }]. */
    fields: jsonb("fields").$type<{ name: string; values: string[] }[]>().notNull().default([]),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "social_leads_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "social_leads_account_fk", columns: [t.accountId, t.subAccountId], foreignColumns: [socialAccounts.id, socialAccounts.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "social_leads_contact_fk", columns: [t.contactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade"),
    unique("social_leads_account_leadgen_key").on(t.accountId, t.leadgenId),
    check("social_leads_ids_check", sql`${t.leadgenId} ~ '^[0-9]{1,30}$' and ${t.formId} ~ '^[0-9]{1,30}$' and ${t.pageId} ~ '^[0-9]{1,30}$' and (${t.adId} is null or ${t.adId} ~ '^[0-9]{1,30}$')`),
    check("social_leads_names_check", sql`coalesce(char_length(${t.formName}), 0) <= 300 and coalesce(char_length(${t.adName}), 0) <= 300 and coalesce(char_length(${t.campaignName}), 0) <= 300`),
    check("social_leads_fields_check", sql`jsonb_typeof(${t.fields}) = 'array' and pg_column_size(${t.fields}) <= 60000`),
    index("social_leads_contact_idx").on(t.contactId, t.submittedAt),
    index("social_leads_form_idx").on(t.subAccountId, t.formId),
  ],
);

/**
 * An RSS or Atom feed (docs/SOCIAL.md "RSS feeds"): the jobs tick reads it about once an hour and turns each new item
 * into a post for the chosen accounts: a draft, a post sent for approval, or a scheduled post (as soon as it's found,
 * or at the feed's time of day, one a day). Items already in the feed when it's added are only remembered.
 */
export const socialFeeds = pgTable(
  "social_feeds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    name: text("name").notNull(),
    url: text("url").notNull(),
    accountIds: uuid("account_ids").array().notNull().default(sql`'{}'::uuid[]`),
    /** "draft", "approval" (sent for approval) or "schedule". */
    action: text("action").notNull().default("draft"),
    /** For "approval" and "schedule": null = as soon as it's found; "HH:MM" = that time each day (account time zone), one post a day. */
    postAt: text("post_at"),
    /** The post's text: {{title}}, {{link}}, {{summary}}. */
    template: text("template").notNull().default("{{title}}\n\n{{link}}"),
    active: boolean("active").notNull().default(true),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    nextCheckAt: timestamp("next_check_at", { withTimezone: true }).notNull().defaultNow(),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    lastError: text("last_error"),
    /** Posts made from it so far. */
    postsMade: integer("posts_made").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "social_feeds_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("social_feeds_id_sub_account_key").on(t.id, t.subAccountId),
    unique("social_feeds_url_key").on(t.subAccountId, t.url),
    check("social_feeds_name_check", sql`char_length(${t.name}) between 1 and 100`),
    check("social_feeds_url_check", sql`${t.url} ~ '^https://' and length(${t.url}) <= 1000`),
    check("social_feeds_accounts_check", sql`cardinality(${t.accountIds}) <= 30`),
    check("social_feeds_action_check", sql`${t.action} in ('draft', 'approval', 'schedule')`),
    check("social_feeds_post_at_check", sql`${t.postAt} is null or ${t.postAt} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`),
    check("social_feeds_template_check", sql`char_length(${t.template}) between 1 and 2000`),
    check("social_feeds_error_check", sql`${t.lastError} is null or char_length(${t.lastError}) <= 500`),
    index("social_feeds_due_idx").on(t.nextCheckAt).where(sql`${t.active}`),
  ],
);

/** An item seen in a feed (by its guid or link), so it becomes a post only once. `status`: seen (there when the feed was added), posted or skipped. */
export const socialFeedItems = pgTable(
  "social_feed_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    feedId: uuid("feed_id").notNull(),
    guid: text("guid").notNull(),
    title: text("title").notNull().default(""),
    link: text("link"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    status: text("status").notNull(),
    postId: uuid("post_id").references(() => socialPosts.id, { onDelete: "set null" }),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "social_feed_items_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "social_feed_items_feed_fk", columns: [t.feedId, t.subAccountId], foreignColumns: [socialFeeds.id, socialFeeds.subAccountId] }).onDelete("cascade"),
    unique("social_feed_items_feed_guid_key").on(t.feedId, t.guid),
    check("social_feed_items_status_check", sql`${t.status} in ('seen', 'posted', 'skipped')`),
    check("social_feed_items_text_check", sql`char_length(${t.guid}) between 1 and 500 and char_length(${t.title}) <= 500 and (${t.link} is null or (${t.link} ~ '^https?://' and length(${t.link}) <= 2000)) and (${t.note} is null or char_length(${t.note}) <= 300)`),
    index("social_feed_items_feed_idx").on(t.feedId, t.createdAt.desc()),
    index("social_feed_items_post_idx").on(t.postId).where(sql`${t.postId} is not null`),
  ],
);
