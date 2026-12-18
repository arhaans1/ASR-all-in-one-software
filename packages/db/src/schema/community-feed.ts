import { sql } from "drizzle-orm";
import { type AnyPgColumn, boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { communityComments, communityPendingPosts, communityPosts } from "./community";
import { contacts } from "./crm";
import { portals } from "./courses";
import { profiles, subAccounts } from "./tenancy";

/**
 * Community Phase 2 (docs/COMMUNITY.md "Rich posts", "Reactions", "Tags", "Reports and hiding", "Saved posts"): what a
 * post carries besides its text (images, files, a link card, tags, poll settings), members' emoji reactions, reports,
 * hidden and saved posts, and each portal's feed settings. Kept in tables of their own so the post and comment tables
 * stay as they are. Policies, triggers and functions are in the custom migration next to this one.
 */

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};
const subFk = (name: string, t: { subAccountId: AnyPgColumn; agencyId: AnyPgColumn }) =>
  foreignKey({ name, columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade");
const postFk = (name: string, t: { postId: AnyPgColumn; subAccountId: AnyPgColumn }) =>
  foreignKey({ name, columns: [t.postId, t.subAccountId], foreignColumns: [communityPosts.id, communityPosts.subAccountId] }).onDelete("cascade");
const contactFk = (name: string, column: AnyPgColumn, t: { subAccountId: AnyPgColumn }) =>
  foreignKey({ name, columns: [column, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade");
/** The fixed set of reactions (docs/COMMUNITY.md "Reactions"); "like" is the heart and keeps community_likes in step. */
export const REACTION_SQL = sql`'like', 'love', 'celebrate', 'laugh', 'insightful', 'support'`;

/**
 * An image, file or voice note on a post, in order. Images are public https addresses in the media bucket (the
 * account's community folder); files are paths in the private `community-files` bucket, opened with a short signed
 * link after the reader's own check. The post's `image_url` keeps the first image for older readers.
 */
export const communityPostMedia = pgTable(
  "community_post_media",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    postId: uuid("post_id").notNull(),
    kind: text("kind").notNull(),
    url: text("url").notNull(),
    name: text("name"),
    sizeBytes: integer("size_bytes"),
    mime: text("mime"),
    width: integer("width"),
    height: integer("height"),
    position: smallint("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    subFk("community_post_media_sub_account_fk", t),
    postFk("community_post_media_post_fk", t),
    check("community_post_media_kind_check", sql`${t.kind} in ('image', 'file', 'audio')`),
    check(
      "community_post_media_url_check",
      sql`(${t.kind} = 'image' and ${t.url} ~ '^https://[^[:space:]"<>]+$' and length(${t.url}) <= 1000)
        or (${t.kind} <> 'image' and ${t.url} ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\\.[a-z0-9]{1,5}$')`,
    ),
    check("community_post_media_name_check", sql`${t.name} is null or char_length(${t.name}) between 1 and 200`),
    check("community_post_media_size_check", sql`${t.sizeBytes} is null or ${t.sizeBytes} between 1 and 26214400`),
    check("community_post_media_position_check", sql`${t.position} between 0 and 20`),
    index("community_post_media_post_idx").on(t.postId, t.position),
  ],
);

/** The preview card of the first link in a post (Open Graph, fetched once by the server when posting). */
export const communityPostLinks = pgTable(
  "community_post_links",
  {
    postId: uuid("post_id").primaryKey(),
    ...tenantColumns,
    url: text("url").notNull(),
    title: text("title"),
    description: text("description"),
    imageUrl: text("image_url"),
    siteName: text("site_name"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    subFk("community_post_links_sub_account_fk", t),
    postFk("community_post_links_post_fk", t),
    check("community_post_links_url_check", sql`${t.url} ~ '^https?://[^[:space:]"<>]+$' and length(${t.url}) <= 2000`),
    check("community_post_links_title_check", sql`${t.title} is null or char_length(${t.title}) <= 300`),
    check("community_post_links_description_check", sql`${t.description} is null or char_length(${t.description}) <= 600`),
    check("community_post_links_image_check", sql`${t.imageUrl} is null or (${t.imageUrl} ~ '^https://[^[:space:]"<>]+$' and length(${t.imageUrl}) <= 1000)`),
    check("community_post_links_site_check", sql`${t.siteName} is null or char_length(${t.siteName}) <= 100`),
  ],
);

/** A tag of one portal's posts (Wins, Questions, Resources…), managed by the team. */
export const communityTags = pgTable(
  "community_tags",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    portalId: uuid("portal_id").notNull().default(sql`null`),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    /** A theme colour token: primary, secondary, success, warning, danger, link or muted. */
    color: text("color").notNull().default("primary"),
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    subFk("community_tags_sub_account_fk", t),
    foreignKey({ name: "community_tags_portal_fk", columns: [t.portalId, t.subAccountId], foreignColumns: [portals.id, portals.subAccountId] }).onDelete("cascade"),
    unique("community_tags_id_sub_account_key").on(t.id, t.subAccountId),
    unique("community_tags_slug_key").on(t.portalId, t.slug),
    check("community_tags_name_check", sql`char_length(btrim(${t.name})) between 1 and 40`),
    check("community_tags_slug_check", sql`${t.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(${t.slug}) <= 40`),
    check("community_tags_color_check", sql`${t.color} in ('primary', 'secondary', 'success', 'warning', 'danger', 'link', 'muted')`),
    check("community_tags_position_check", sql`${t.position} between 0 and 1000`),
  ],
);

/** Tags on a post: up to 3, from the post's own portal (checked by a trigger). */
export const communityPostTags = pgTable(
  "community_post_tags",
  {
    ...tenantColumns,
    postId: uuid("post_id").notNull(),
    tagId: uuid("tag_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "community_post_tags_pkey", columns: [t.postId, t.tagId] }),
    subFk("community_post_tags_sub_account_fk", t),
    postFk("community_post_tags_post_fk", t),
    foreignKey({ name: "community_post_tags_tag_fk", columns: [t.tagId, t.subAccountId], foreignColumns: [communityTags.id, communityTags.subAccountId] }).onDelete("cascade"),
    index("community_post_tags_tag_idx").on(t.tagId),
  ],
);

/**
 * A member's emoji reaction to a post or a comment: one per member and target (choosing another replaces it). A
 * heart ("like") also writes the matching community_likes / community_comment_likes row, so like counts, points and
 * older tools keep working.
 */
export const communityReactions = pgTable(
  "community_reactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    postId: uuid("post_id"),
    commentId: uuid("comment_id"),
    contactId: uuid("contact_id").notNull(),
    emoji: text("emoji").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    subFk("community_reactions_sub_account_fk", t),
    postFk("community_reactions_post_fk", t),
    foreignKey({ name: "community_reactions_comment_fk", columns: [t.commentId, t.subAccountId], foreignColumns: [communityComments.id, communityComments.subAccountId] }).onDelete("cascade"),
    contactFk("community_reactions_contact_fk", t.contactId, t),
    check("community_reactions_target_check", sql`num_nonnulls(${t.postId}, ${t.commentId}) = 1`),
    check("community_reactions_emoji_check", sql`${t.emoji} in (${REACTION_SQL})`),
    uniqueIndex("community_reactions_post_key").on(t.postId, t.contactId).where(sql`${t.postId} is not null`),
    uniqueIndex("community_reactions_comment_key").on(t.commentId, t.contactId).where(sql`${t.commentId} is not null`),
    index("community_reactions_contact_idx").on(t.contactId),
  ],
);

/**
 * A member's report about a post, a comment or another member, for the portal's moderators and the team. One open
 * report per reporter and target.
 */
export const communityReports = pgTable(
  "community_reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    portalId: uuid("portal_id").notNull().default(sql`null`),
    reporterContactId: uuid("reporter_contact_id").notNull(),
    targetType: text("target_type").notNull(),
    postId: uuid("post_id"),
    commentId: uuid("comment_id"),
    memberContactId: uuid("member_contact_id"),
    reason: text("reason").notNull(),
    note: text("note"),
    status: text("status").notNull().default("open"),
    resolvedByUserId: uuid("resolved_by_user_id").references(() => profiles.id, { onDelete: "set null" }),
    resolvedByContactId: uuid("resolved_by_contact_id"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    subFk("community_reports_sub_account_fk", t),
    foreignKey({ name: "community_reports_portal_fk", columns: [t.portalId, t.subAccountId], foreignColumns: [portals.id, portals.subAccountId] }).onDelete("cascade"),
    contactFk("community_reports_reporter_fk", t.reporterContactId, t),
    postFk("community_reports_post_fk", t),
    foreignKey({ name: "community_reports_comment_fk", columns: [t.commentId, t.subAccountId], foreignColumns: [communityComments.id, communityComments.subAccountId] }).onDelete("cascade"),
    contactFk("community_reports_member_fk", t.memberContactId, t),
    foreignKey({ name: "community_reports_resolver_fk", columns: [t.resolvedByContactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("set null"),
    check(
      "community_reports_target_check",
      sql`(${t.targetType} = 'post' and ${t.postId} is not null and num_nonnulls(${t.commentId}, ${t.memberContactId}) = 0)
        or (${t.targetType} = 'comment' and ${t.commentId} is not null and num_nonnulls(${t.postId}, ${t.memberContactId}) = 0)
        or (${t.targetType} = 'member' and ${t.memberContactId} is not null and num_nonnulls(${t.postId}, ${t.commentId}) = 0)`,
    ),
    check("community_reports_reason_check", sql`${t.reason} in ('spam', 'harassment', 'inappropriate', 'other')`),
    check("community_reports_note_check", sql`${t.note} is null or char_length(${t.note}) <= 500`),
    check("community_reports_status_check", sql`${t.status} in ('open', 'resolved', 'dismissed')`),
    uniqueIndex("community_reports_open_key")
      .on(t.reporterContactId, t.targetType, sql`coalesce(${t.postId}, ${t.commentId}, ${t.memberContactId})`)
      .where(sql`${t.status} = 'open'`),
    index("community_reports_portal_idx").on(t.portalId, t.status, t.createdAt.desc()),
  ],
);

/** A post a member hid from their own feed. */
export const communityHiddenPosts = pgTable(
  "community_hidden_posts",
  {
    ...tenantColumns,
    postId: uuid("post_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "community_hidden_posts_pkey", columns: [t.postId, t.contactId] }),
    subFk("community_hidden_posts_sub_account_fk", t),
    postFk("community_hidden_posts_post_fk", t),
    contactFk("community_hidden_posts_contact_fk", t.contactId, t),
    index("community_hidden_posts_contact_idx").on(t.contactId),
  ],
);

/** A post a member saved (bookmarked) for later: their Saved page. Private to the member. */
export const communitySavedPosts = pgTable(
  "community_saved_posts",
  {
    ...tenantColumns,
    postId: uuid("post_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "community_saved_posts_pkey", columns: [t.postId, t.contactId] }),
    subFk("community_saved_posts_sub_account_fk", t),
    postFk("community_saved_posts_post_fk", t),
    contactFk("community_saved_posts_contact_fk", t.contactId, t),
    index("community_saved_posts_contact_idx").on(t.contactId, t.createdAt.desc()),
  ],
);

/** A post or comment a moderator (or the team) hid from everyone; moderators still see it, marked, with Unhide. */
export const communityModerationHides = pgTable(
  "community_moderation_hides",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    postId: uuid("post_id"),
    commentId: uuid("comment_id"),
    hiddenByUserId: uuid("hidden_by_user_id").references(() => profiles.id, { onDelete: "set null" }),
    hiddenByContactId: uuid("hidden_by_contact_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    subFk("community_moderation_hides_sub_account_fk", t),
    postFk("community_moderation_hides_post_fk", t),
    foreignKey({ name: "community_moderation_hides_comment_fk", columns: [t.commentId, t.subAccountId], foreignColumns: [communityComments.id, communityComments.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "community_moderation_hides_contact_fk", columns: [t.hiddenByContactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("set null"),
    check("community_moderation_hides_target_check", sql`num_nonnulls(${t.postId}, ${t.commentId}) = 1`),
    uniqueIndex("community_moderation_hides_post_key").on(t.postId).where(sql`${t.postId} is not null`),
    uniqueIndex("community_moderation_hides_comment_key").on(t.commentId).where(sql`${t.commentId} is not null`),
  ],
);

/** How many times members opened a post. */
export const communityPostStats = pgTable(
  "community_post_stats",
  {
    postId: uuid("post_id").primaryKey(),
    ...tenantColumns,
    viewCount: integer("view_count").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [subFk("community_post_stats_sub_account_fk", t), postFk("community_post_stats_post_fk", t), check("community_post_stats_views_check", sql`${t.viewCount} >= 0`)],
);

/** A poll's settings beyond its answers: several answers per member, and when it closes by itself. */
export const communityPollSettings = pgTable(
  "community_poll_settings",
  {
    postId: uuid("post_id").primaryKey(),
    ...tenantColumns,
    multiple: boolean("multiple").notNull().default(false),
    closesAt: timestamp("closes_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [subFk("community_poll_settings_sub_account_fk", t), postFk("community_poll_settings_post_fk", t)],
);

/** The answers a member picked on a multiple-choice poll (single-choice votes stay in community_poll_votes). */
export const communityPollChoices = pgTable(
  "community_poll_choices",
  {
    ...tenantColumns,
    postId: uuid("post_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    choice: smallint("choice").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "community_poll_choices_pkey", columns: [t.postId, t.contactId, t.choice] }),
    subFk("community_poll_choices_sub_account_fk", t),
    postFk("community_poll_choices_post_fk", t),
    contactFk("community_poll_choices_contact_fk", t.contactId, t),
    check("community_poll_choices_choice_check", sql`${t.choice} between 0 and 5`),
  ],
);

/** What a post waiting for approval carries besides its text (images, files, link card, poll, tags), applied on approval. */
export const communityPendingPostExtras = pgTable(
  "community_pending_post_extras",
  {
    pendingId: uuid("pending_id")
      .primaryKey()
      .references(() => communityPendingPosts.id, { onDelete: "cascade" }),
    ...tenantColumns,
    extras: jsonb("extras").notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [subFk("community_pending_post_extras_sub_account_fk", t)],
);

/** A portal's feed settings: whether members can add polls, and words that send a post or comment to approval. */
export const communityFeedSettings = pgTable(
  "community_feed_settings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    portalId: uuid("portal_id").notNull().default(sql`null`),
    memberPolls: boolean("member_polls").notNull().default(true),
    blockedWords: text("blocked_words").array().notNull().default(sql`'{}'::text[]`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    subFk("community_feed_settings_sub_account_fk", t),
    foreignKey({ name: "community_feed_settings_portal_fk", columns: [t.portalId, t.subAccountId], foreignColumns: [portals.id, portals.subAccountId] }).onDelete("cascade"),
    unique("community_feed_settings_portal_key").on(t.portalId),
    check("community_feed_settings_words_check", sql`cardinality(${t.blockedWords}) <= 200`),
  ],
);
