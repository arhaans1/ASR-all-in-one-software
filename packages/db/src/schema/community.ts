import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { broadcasts } from "./broadcasts";
import { contacts } from "./crm";
import { courses, portals } from "./courses";
import { profiles, subAccounts } from "./tenancy";

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};

/**
 * A community space in a member portal (docs/MULTI-PORTAL.md). Each portal has one "general" space (the Community
 * tab, open to everyone with any access to that portal) and any number of groups. A course's group (course_id) follows the
 * course: enrolling gives the group too, revoking takes it away (database triggers).
 */
export const communities = pgTable(
  "communities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    name: text("name").notNull(),
    description: text("description"),
    status: text("status").notNull().default("draft"),
    /** general (one per sub-account) or group */
    kind: text("kind").notNull().default("group"),
    /** The course this group belongs to (ON DELETE SET NULL in SQL: the group stays when the course goes). */
    courseId: uuid("course_id"),
    coverImageUrl: text("cover_image_url"),
    /** A square icon for the group (280×280) beside its name in the portal (docs/COMMUNITY.md "Group icon"); https only. */
    iconUrl: text("icon_url"),
    position: integer("position").notNull().default(0),
    /** Main community only: members can message each other in the portal (docs/COMMUNITY.md "Member chat"). */
    memberChat: boolean("member_chat").notNull().default(false),
    /** Main community only: who can start group chats in Messages (docs/COMMUNITY.md "Messages"): everyone, team, off. */
    memberGroupChatMode: text("member_group_chat_mode").notNull().default("everyone"),
    /** Members' new posts wait for the team's approval before anyone sees them (docs/COMMUNITY.md "Post approval"). */
    postApproval: boolean("post_approval").notNull().default(false),
    /**
     * Who can join a group from the portal (docs/COMMUNITY.md "Joining groups"): closed (the team adds people, or they
     * buy it), open (any portal member joins with one click) or request (they answer `join_questions`; the team approves).
     * Groups without a course only (a course's group comes with the course), and the main community: signed-out
     * visitors join it from the portal's About page.
     */
    joinMode: text("join_mode").notNull().default("closed"),
    /** Up to 3 questions people answer when they ask to join. */
    joinQuestions: text("join_questions").array().notNull().default(sql`'{}'::text[]`),
    /**
     * A group the member can't open (docs/COMMUNITY.md "Locked groups"): 'show' lists it with a lock that opens its
     * Upgrade page, 'hide' leaves it out of their portal (its address is not found for them).
     */
    lockedVisibility: text("locked_visibility").notNull().default("show"),
    /**
     * The portal it belongs to (docs/MULTI-PORTAL.md). Filled with the account's first portal when left out (the
     * portal_default trigger); a course's group is always in its course's portal.
     */
    portalId: uuid("portal_id").notNull().default(sql`null`),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Foreign keys no other index starts with (migration 1506).
    index("communities_sub_account_idx").on(t.subAccountId),
    foreignKey({ name: "communities_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("communities_id_sub_account_key").on(t.id, t.subAccountId),
    check("communities_status_check", sql`${t.status} in ('draft', 'published')`),
    check("communities_kind_check", sql`${t.kind} = 'group' or (${t.kind} = 'general' and ${t.courseId} is null)`),
    check("communities_member_chat_check", sql`not ${t.memberChat} or ${t.kind} = 'general'`),
    check("communities_member_group_chat_mode_check", sql`${t.memberGroupChatMode} in ('everyone', 'team', 'off')`),
    check("communities_join_mode_check", sql`${t.joinMode} in ('closed', 'open', 'request')`),
    // The main community too (docs/COURSES.md "About page"): signed-out visitors join it from the About page.
    check("communities_join_group_check", sql`${t.joinMode} = 'closed' or ${t.courseId} is null`),
    check("communities_join_questions_check", sql`cardinality(${t.joinQuestions}) <= 3`),
    check("communities_locked_visibility_check", sql`${t.lockedVisibility} in ('show', 'hide')`),
    check("communities_icon_url_check", sql`${t.iconUrl} is null or (${t.iconUrl} ~ '^https://[^[:space:]"<>]+$' and length(${t.iconUrl}) <= 1000)`),
    // One main community per portal.
    uniqueIndex("communities_portal_general_key").on(t.portalId).where(sql`kind = 'general'`),
    index("communities_portal_idx").on(t.portalId),
    foreignKey({ name: "communities_portal_fk", columns: [t.portalId, t.subAccountId], foreignColumns: [portals.id, portals.subAccountId] }).onDelete("cascade"),
    uniqueIndex("communities_course_key").on(t.courseId).where(sql`course_id is not null`),
  ],
);

export const communityChannels = pgTable(
  "community_channels",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    communityId: uuid("community_id").notNull(),
    name: text("name").notNull(),
    position: integer("position").notNull().default(0),
    /** Only the team can start posts here (e.g. Announcements); members can still comment. */
    teamOnly: boolean("team_only").notNull().default(false),
    /** An emoji shown before the channel's name (docs/COMMUNITY.md "Channels"); null shows the # sign. */
    emoji: text("emoji"),
    /** What the channel is for (docs/COMMUNITY.md "Channels"), shown in its header and Info panel; up to 300 characters. */
    description: text("description"),
    /** A Lucide icon name (e.g. "megaphone"); null falls back to the emoji, else the # sign. */
    icon: text("icon"),
    /**
     * Who may start posts (docs/COMMUNITY.md "Posting rules"): 'all' members, members of the tiers in post_tier_ids (or a
     * higher one), or the 'team' only. team_only above stays in step with 'team' (a trigger), for older code.
     */
    postingRule: text("posting_rule").notNull().default("all"),
    postTierIds: uuid("post_tier_ids").array().notNull().default(sql`'{}'::uuid[]`),
    /** Read-only: members read but can't post or comment; the team and moderators still can. */
    readOnly: boolean("read_only").notNull().default(false),
    readOnlyNote: text("read_only_note"),
    /** A post shown on top of the channel (its own pin, besides the feed's pinned posts). FK in the custom migration. */
    pinnedPostId: uuid("pinned_post_id"),
    /**
     * Who may read it: everyone ('none'), members who earned an 'unlock_channel' points reward ('points_reward') or
     * members of the tiers in read_tier_ids (or a higher one) ('tier'). Tiers of the channel's own portal (a trigger).
     */
    readLockMode: text("read_lock_mode").notNull().default("none"),
    readTierIds: uuid("read_tier_ids").array().notNull().default(sql`'{}'::uuid[]`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Foreign keys no other index starts with (migration 1506).
    index("community_channels_community_idx").on(t.communityId),
    index("community_channels_sub_account_idx").on(t.subAccountId),
    check("community_channels_read_lock_check", sql`${t.readLockMode} in ('none', 'points_reward', 'tier')`),
    check("community_channels_read_tiers_check", sql`cardinality(${t.readTierIds}) <= 50 and array_position(${t.readTierIds}, null) is null`),
    check("community_channels_description_check", sql`${t.description} is null or char_length(${t.description}) <= 300`),
    check("community_channels_icon_check", sql`${t.icon} is null or ${t.icon} ~ '^[a-z0-9-]{1,40}$'`),
    check("community_channels_posting_rule_check", sql`${t.postingRule} in ('all', 'tier', 'team')`),
    check("community_channels_read_only_note_check", sql`${t.readOnlyNote} is null or char_length(${t.readOnlyNote}) <= 200`),
    foreignKey({ name: "community_channels_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "community_channels_community_fk", columns: [t.communityId, t.subAccountId], foreignColumns: [communities.id, communities.subAccountId] }).onDelete("cascade"),
    unique("community_channels_id_community_key").on(t.id, t.communityId),
    check("community_channels_emoji_check", sql`${t.emoji} is null or char_length(${t.emoji}) between 1 and 16`),
  ],
);

export const communityMembers = pgTable(
  "community_members",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    communityId: uuid("community_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    status: text("status").notNull().default("active"),
    source: text("source").notNull().default("manual"),
    /** Removed because a payment of this subscription failed; given back when it's paid (docs/PAYMENTS.md "When a recurring payment fails"). */
    pausedSubscriptionId: uuid("paused_subscription_id"),
    /** The invite link they joined by (docs/COURSES.md "Invite links"); null when the link is deleted. FK in 1004. */
    inviteId: uuid("invite_id"),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Foreign keys no other index starts with (migration 1506).
    index("community_members_sub_account_idx").on(t.subAccountId),
    foreignKey({ name: "community_members_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "community_members_community_fk", columns: [t.communityId, t.subAccountId], foreignColumns: [communities.id, communities.subAccountId] }).onDelete("cascade"),
    unique("community_members_contact_key").on(t.communityId, t.contactId),
    check("community_members_status_check", sql`${t.status} in ('active', 'removed')`),
    index("community_members_contact_idx").on(t.contactId),
  ],
);

/** A post by a member (contact) or by the team (user). */
export const communityPosts = pgTable(
  "community_posts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    communityId: uuid("community_id").notNull(),
    channelId: uuid("channel_id").notNull(),
    authorContactId: uuid("author_contact_id"),
    authorUserId: uuid("author_user_id").references(() => profiles.id, { onDelete: "set null" }),
    title: text("title"),
    body: text("body").notNull(),
    /** An image shown with the post (team posts: the media library or an https link). */
    imageUrl: text("image_url"),
    pinned: boolean("pinned").notNull().default(false),
    commentCount: integer("comment_count").notNull().default(0),
    likeCount: integer("like_count").notNull().default(0),
    /** A poll on a team post: 2 to 6 answers members pick one of (docs/COMMUNITY.md "Polls"); null = none. Set when posting. */
    pollOptions: text("poll_options").array(),
    /** When the team closed the poll (no more votes; results stay). */
    pollClosedAt: timestamp("poll_closed_at", { withTimezone: true }),
    /** A team post emailed to members goes out as a broadcast (app.community_announce). */
    broadcastId: uuid("broadcast_id").references(() => broadcasts.id, { onDelete: "set null" }),
    /** When the author last changed the title or text (shown as "edited"; 1151). Likes, comments and pins don't count. */
    editedAt: timestamp("edited_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Foreign keys no other index starts with (migration 1506).
    index("community_posts_sub_account_idx").on(t.subAccountId),
    index("community_posts_author_contact_idx").on(t.authorContactId),
    foreignKey({ name: "community_posts_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "community_posts_channel_fk", columns: [t.channelId, t.communityId], foreignColumns: [communityChannels.id, communityChannels.communityId] }).onDelete("cascade"),
    // A post belongs to its community's account (docs/COMMUNITY.md): nobody can hang one on another account's community.
    foreignKey({ name: "community_posts_community_fk", columns: [t.communityId, t.subAccountId], foreignColumns: [communities.id, communities.subAccountId] }).onDelete("cascade"),
    unique("community_posts_id_sub_account_key").on(t.id, t.subAccountId),
    check("community_posts_author_check", sql`num_nonnulls(${t.authorContactId}, ${t.authorUserId}) <= 1`),
    check("community_posts_image_check", sql`${t.imageUrl} is null or (${t.imageUrl} ~ '^https://[^[:space:]"<>]+$' and length(${t.imageUrl}) <= 1000)`),
    index("community_posts_feed_idx").on(t.communityId, t.pinned.desc(), t.createdAt.desc()),
    check("community_posts_poll_check", sql`${t.pollOptions} is null or cardinality(${t.pollOptions}) between 2 and 6`),
    check("community_posts_poll_closed_check", sql`${t.pollClosedAt} is null or ${t.pollOptions} is not null`),
  ],
);

/**
 * A team post waiting for its time (docs/COMMUNITY.md "Scheduled posts"). The jobs tick turns it into a real
 * `community_posts` row when `publish_at` passes (app.community_publish_due), so members never see it before then.
 */
export const communityScheduledPosts = pgTable(
  "community_scheduled_posts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    communityId: uuid("community_id").notNull(),
    channelId: uuid("channel_id").notNull(),
    authorUserId: uuid("author_user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    title: text("title"),
    body: text("body").notNull(),
    imageUrl: text("image_url"),
    pollOptions: text("poll_options").array(),
    publishAt: timestamp("publish_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "community_scheduled_posts_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "community_scheduled_posts_channel_fk", columns: [t.channelId, t.communityId], foreignColumns: [communityChannels.id, communityChannels.communityId] }).onDelete("cascade"),
    foreignKey({ name: "community_scheduled_posts_community_fk", columns: [t.communityId, t.subAccountId], foreignColumns: [communities.id, communities.subAccountId] }).onDelete("cascade"),
    check("community_scheduled_posts_body_check", sql`char_length(${t.body}) between 1 and 10000`),
    check("community_scheduled_posts_title_check", sql`${t.title} is null or char_length(${t.title}) <= 200`),
    check("community_scheduled_posts_image_check", sql`${t.imageUrl} is null or (${t.imageUrl} ~ '^https://[^[:space:]"<>]+$' and length(${t.imageUrl}) <= 1000)`),
    check("community_scheduled_posts_poll_check", sql`${t.pollOptions} is null or cardinality(${t.pollOptions}) between 2 and 6`),
    index("community_scheduled_posts_due_idx").on(t.publishAt),
    index("community_scheduled_posts_community_idx").on(t.communityId, t.publishAt),
  ],
);

/**
 * A member's post waiting for the team's approval (docs/COMMUNITY.md "Post approval"). Written only by the portal's
 * server function; approving turns it into a real `community_posts` row (app.community_approve_post), so the feed,
 * points, mentions and the bell only ever see approved posts.
 */
export const communityPendingPosts = pgTable(
  "community_pending_posts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    communityId: uuid("community_id").notNull(),
    channelId: uuid("channel_id").notNull(),
    authorContactId: uuid("author_contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    title: text("title"),
    body: text("body").notNull(),
    imageUrl: text("image_url"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "community_pending_posts_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "community_pending_posts_channel_fk", columns: [t.channelId, t.communityId], foreignColumns: [communityChannels.id, communityChannels.communityId] }).onDelete("cascade"),
    foreignKey({ name: "community_pending_posts_community_fk", columns: [t.communityId, t.subAccountId], foreignColumns: [communities.id, communities.subAccountId] }).onDelete("cascade"),
    check("community_pending_posts_body_check", sql`char_length(${t.body}) <= 10000`),
    check("community_pending_posts_title_check", sql`${t.title} is null or char_length(${t.title}) <= 200`),
    check("community_pending_posts_image_check", sql`${t.imageUrl} is null or (${t.imageUrl} ~ '^https://[^[:space:]"<>]+$' and length(${t.imageUrl}) <= 1000)`),
    index("community_pending_posts_community_idx").on(t.communityId, t.createdAt),
    index("community_pending_posts_author_idx").on(t.authorContactId),
  ],
);

/**
 * Someone asking to join a group (docs/COMMUNITY.md "Joining groups"), with their answers to the group's questions.
 * Written only by the portal's server function; the team approves (app.community_approve_join) or declines it.
 */
export const communityJoinRequests = pgTable(
  "community_join_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    communityId: uuid("community_id").notNull(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    /** The questions as they were asked, and the answers, in order. */
    questions: text("questions").array().notNull().default(sql`'{}'::text[]`),
    answers: text("answers").array().notNull().default(sql`'{}'::text[]`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "community_join_requests_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "community_join_requests_community_fk", columns: [t.communityId, t.subAccountId], foreignColumns: [communities.id, communities.subAccountId] }).onDelete("cascade"),
    unique("community_join_requests_contact_key").on(t.communityId, t.contactId),
    check("community_join_requests_answers_check", sql`cardinality(${t.answers}) <= 3 and cardinality(${t.questions}) <= 3`),
    index("community_join_requests_contact_idx").on(t.contactId),
  ],
);

/**
 * Invite links (docs/COURSES.md "Invite links"): anyone with the link joins the main community or a group (not a
 * course's group), whatever its "Who can join". The token is made by the database and never set by the team; `uses`
 * is counted only by the portal's server functions. Optional limits: a date it stops working and a number of uses.
 */
export const communityInvites = pgTable(
  "community_invites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    communityId: uuid("community_id").notNull(),
    token: text("token").notNull().default(sql`replace(gen_random_uuid()::text, '-', '')`),
    label: text("label"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    maxUses: integer("max_uses"),
    uses: integer("uses").notNull().default(0),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "community_invites_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "community_invites_community_fk", columns: [t.communityId, t.subAccountId], foreignColumns: [communities.id, communities.subAccountId] }).onDelete("cascade"),
    unique("community_invites_token_key").on(t.token),
    index("community_invites_community_idx").on(t.communityId),
    check("community_invites_label_check", sql`${t.label} is null or char_length(${t.label}) between 1 and 80`),
    check("community_invites_max_uses_check", sql`${t.maxUses} is null or ${t.maxUses} between 1 and 100000`),
    check("community_invites_uses_check", sql`${t.uses} >= 0`),
  ],
);

export const communityComments = pgTable(
  "community_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    postId: uuid("post_id")
      .notNull()
      .references(() => communityPosts.id, { onDelete: "cascade" }),
    authorContactId: uuid("author_contact_id"),
    authorUserId: uuid("author_user_id").references(() => profiles.id, { onDelete: "set null" }),
    /** A reply: the top-level comment it sits under (one level only; 1153). Deleting that comment removes its replies. */
    parentId: uuid("parent_id"),
    body: text("body").notNull(),
    /** When the author last changed the text (shown as "edited"; 1151). */
    editedAt: timestamp("edited_at", { withTimezone: true }),
    /** Kept in step with community_comment_likes by the counts trigger (1152). */
    likeCount: integer("like_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Foreign keys no other index starts with (migration 1506).
    index("community_comments_sub_account_idx").on(t.subAccountId),
    unique("community_comments_id_sub_account_key").on(t.id, t.subAccountId),
    foreignKey({ name: "community_comments_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "community_comments_post_fk", columns: [t.postId, t.subAccountId], foreignColumns: [communityPosts.id, communityPosts.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "community_comments_parent_fk", columns: [t.parentId, t.subAccountId], foreignColumns: [t.id, t.subAccountId] }).onDelete("cascade"),
    index("community_comments_post_idx").on(t.postId, t.createdAt),
    index("community_comments_parent_idx").on(t.parentId),
    index("community_comments_author_contact_idx").on(t.authorContactId),
  ],
);

/** Members' answers to a post's poll: one per member, which can be changed while the poll is open. Written only by the portal. */
export const communityPollVotes = pgTable(
  "community_poll_votes",
  {
    ...tenantColumns,
    postId: uuid("post_id")
      .notNull()
      .references(() => communityPosts.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").notNull(),
    /** Which answer (0 = the first of the post's poll_options). */
    choice: smallint("choice").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.postId, t.contactId] }),
    foreignKey({ name: "community_poll_votes_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "community_poll_votes_post_fk", columns: [t.postId, t.subAccountId], foreignColumns: [communityPosts.id, communityPosts.subAccountId] }).onDelete("cascade"),
    check("community_poll_votes_choice_check", sql`${t.choice} between 0 and 5`),
  ],
);

/** Likes from members (contacts). */
export const communityLikes = pgTable(
  "community_likes",
  {
    ...tenantColumns,
    postId: uuid("post_id")
      .notNull()
      .references(() => communityPosts.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.postId, t.contactId] }),
    foreignKey({ name: "community_likes_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "community_likes_post_fk", columns: [t.postId, t.subAccountId], foreignColumns: [communityPosts.id, communityPosts.subAccountId] }).onDelete("cascade"),
  ],
);

/** Likes on comments (docs/COMMUNITY.md "Likes on comments"), written only by the portal's app.community_toggle_comment_like. */
export const communityCommentLikes = pgTable(
  "community_comment_likes",
  {
    ...tenantColumns,
    commentId: uuid("comment_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.commentId, t.contactId] }),
    foreignKey({ name: "community_comment_likes_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "community_comment_likes_comment_fk", columns: [t.commentId, t.subAccountId], foreignColumns: [communityComments.id, communityComments.subAccountId] }).onDelete("cascade"),
    index("community_comment_likes_contact_idx").on(t.contactId),
  ],
);

/**
 * A member following a post, or choosing not to (docs/COMMUNITY.md "Following posts", 1154). Members follow the posts they
 * comment on without a row; a row with following = false stops that. `since` is when they last changed it. Written only
 * by the portal's function; the team reads it.
 */
export const communityPostFollows = pgTable(
  "community_post_follows",
  {
    ...tenantColumns,
    postId: uuid("post_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    following: boolean("following").notNull(),
    since: timestamp("since", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.postId, t.contactId] }),
    foreignKey({ name: "community_post_follows_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "community_post_follows_post_fk", columns: [t.postId, t.subAccountId], foreignColumns: [communityPosts.id, communityPosts.subAccountId] }).onDelete("cascade"),
    index("community_post_follows_contact_idx").on(t.contactId),
  ],
);

/**
 * A member's own portal profile and email settings (one per contact). Written only by the member
 * portal (server functions); the team can read it.
 */
export const memberProfiles = pgTable(
  "member_profiles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    contactId: uuid("contact_id").notNull(),
    bio: text("bio"),
    link: text("link"),
    notifyReplies: boolean("notify_replies").notNull().default(true),
    notifyAnnouncements: boolean("notify_announcements").notNull().default(true),
    /** Email me when a new module of my course opens (docs/COURSES.md "When a module opens"). */
    notifyUnlocks: boolean("notify_unlocks").notNull().default(true),
    lastReplyEmailAt: timestamp("last_reply_email_at", { withTimezone: true }),
    /** When the member last opened their notifications (the bell); newer ones count as unread. */
    notificationsSeenAt: timestamp("notifications_seen_at", { withTimezone: true }),
    /** Onboarding (docs/COURSES.md "Onboarding"): first seen with it on (the checklist's week starts here). */
    onboardedAt: timestamp("onboarded_at", { withTimezone: true }),
    /** Closed the welcome pop-up. */
    welcomedAt: timestamp("welcomed_at", { withTimezone: true }),
    /** Accepted the guidelines; before portal_settings.guidelines_updated_at means they changed since. */
    guidelinesAcceptedAt: timestamp("guidelines_accepted_at", { withTimezone: true }),
    /** Hid the first-week checklist. */
    checklistClosedAt: timestamp("checklist_closed_at", { withTimezone: true }),
    /** First opened a live call's link from the portal's Calendar (the checklist's "Join a live call"). */
    firstLiveCallAt: timestamp("first_live_call_at", { withTimezone: true }),
    /** Where they are, shown on their member card (docs/COMMUNITY.md "Members tab"), e.g. "Chennai, India". */
    location: text("location"),
    /** Their profile photo (docs/COMMUNITY.md "Members tab"): a square WebP in the media bucket, stored by the server. */
    avatarUrl: text("avatar_url"),
    /** One line under their name (docs/COMMUNITY.md "Members tab"), e.g. "Yoga teacher in Pune". */
    headline: text("headline"),
    /** Their links, up to 5 web addresses (the first is also `link`, for older readers). */
    links: jsonb("links").$type<string[]>(),
    /** Last portal page load, team included (at most once a minute): "Online now" / "Active 2h ago" on the Members tab. */
    lastActiveAt: timestamp("last_active_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "member_profiles_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("member_profiles_contact_key").on(t.contactId),
    check("member_profiles_bio_check", sql`length(${t.bio}) <= 500`),
    check("member_profiles_link_check", sql`${t.link} ~ '^https?://' and length(${t.link}) <= 300`),
    check("member_profiles_location_check", sql`length(${t.location}) <= 80`),
    check("member_profiles_headline_check", sql`${t.headline} is null or char_length(${t.headline}) <= 80`),
    check("member_profiles_links_check", sql`${t.links} is null or (jsonb_typeof(${t.links}) = 'array' and jsonb_array_length(${t.links}) <= 5)`),
    check("member_profiles_avatar_check", sql`${t.avatarUrl} is null or (${t.avatarUrl} ~ '^https://[^[:space:]"<>]+$' and length(${t.avatarUrl}) <= 1000)`),
  ],
);

/**
 * A live event in a community or group (a call, a Q&A, a meet-up): docs/COMMUNITY.md "Events". Members who can open the
 * space see it on the portal's Calendar tab; the team adds them with "Moderate the community".
 */
export const communityEvents = pgTable(
  "community_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    communityId: uuid("community_id").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    durationMinutes: integer("duration_minutes").notNull().default(60),
    /** A meeting link (Zoom, Meet, a webinar room) or a place. */
    location: text("location"),
    /** Reminder emails to members before it starts: '1d' (a day) and / or '1h' (an hour) (docs/COMMUNITY.md "Event reminders"). */
    reminders: text("reminders").array().notNull().default(sql`'{}'::text[]`),
    /** The app's address when the event was saved, for the link in reminder emails. */
    origin: text("origin"),
    /**
     * Repeating events (docs/COMMUNITY.md "Repeating events"): 'daily', 'weekdays' (Monday to Friday), 'weekly',
     * 'biweekly' (every 2 weeks) or 'monthly' (the same date), on the account's clock from `starts_at`; null: once.
     */
    repeat: text("repeat"),
    /** The last day it can fall on (the account's clock); null: no end. */
    repeatUntil: date("repeat_until"),
    /** Days the series skips (the account's clock). */
    skippedDates: date("skipped_dates").array().notNull().default(sql`'{}'::date[]`),
    // Community Phase 5 (docs/COMMUNITY.md "Event RSVPs and live rooms"): cover, how members join, RSVPs and the replay.
    coverUrl: text("cover_url"),
    joinType: text("join_type").notNull().default("link"),
    youtubeUrl: text("youtube_url"),
    rsvpEnabled: boolean("rsvp_enabled").notNull().default(false),
    rsvpLimit: integer("rsvp_limit"),
    replayUrl: text("replay_url"),
    replayChannelId: uuid("replay_channel_id").references(() => communityChannels.id, { onDelete: "set null" }),
    replayPostedAt: timestamp("replay_posted_at", { withTimezone: true }),
    seriesLabel: text("series_label"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "community_events_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "community_events_community_fk", columns: [t.communityId, t.subAccountId], foreignColumns: [communities.id, communities.subAccountId] }).onDelete("cascade"),
    check("community_events_title_check", sql`char_length(${t.title}) between 1 and 200`),
    check("community_events_description_check", sql`${t.description} is null or char_length(${t.description}) <= 5000`),
    check("community_events_duration_check", sql`${t.durationMinutes} between 5 and 1440`),
    check("community_events_location_check", sql`${t.location} is null or char_length(${t.location}) <= 500`),
    check("community_events_reminders_check", sql`${t.reminders} <@ array['1d', '1h']::text[]`),
    check("community_events_origin_check", sql`${t.origin} is null or ${t.origin} ~ '^https?://[^/]+$'`),
    check("community_events_repeat_check", sql`${t.repeat} is null or ${t.repeat} in ('daily', 'weekdays', 'weekly', 'biweekly', 'monthly')`),
    check("community_events_repeat_until_check", sql`${t.repeatUntil} is null or ${t.repeat} is not null`),
    check("community_events_skipped_check", sql`cardinality(${t.skippedDates}) <= 100`),
    index("community_events_community_idx").on(t.communityId, t.startsAt),
    index("community_events_sub_account_idx").on(t.subAccountId, t.startsAt),
    unique("community_events_id_sub_account_key").on(t.id, t.subAccountId),
    check("community_events_cover_check", sql`${t.coverUrl} is null or (${t.coverUrl} ~ '^https://[^[:space:]"<>]+$' and length(${t.coverUrl}) <= 1000)`),
    check("community_events_join_type_check", sql`${t.joinType} in ('link', 'youtube_live', 'place')`),
    check("community_events_youtube_check", sql`${t.youtubeUrl} is null or (${t.youtubeUrl} ~ '^https://' and length(${t.youtubeUrl}) <= 500)`),
    check("community_events_rsvp_limit_check", sql`${t.rsvpLimit} is null or ${t.rsvpLimit} between 1 and 100000`),
    check("community_events_replay_check", sql`${t.replayUrl} is null or (${t.replayUrl} ~ '^https://' and length(${t.replayUrl}) <= 500)`),
    check("community_events_series_check", sql`${t.seriesLabel} is null or char_length(${t.seriesLabel}) <= 60`),
  ],
);

/** Reminder emails sent for community events, one row per member and kind (docs/COMMUNITY.md "Event reminders"). */
export const communityEventReminders = pgTable(
  "community_event_reminders",
  {
    ...tenantColumns,
    eventId: uuid("event_id")
      .notNull()
      .references(() => communityEvents.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    /** '1d' or '1h'. */
    kind: text("kind").notNull(),
    /** The start it was sent for (a repeating event reminds again for each later one); null: its only start. */
    occursAt: timestamp("occurs_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.eventId, t.contactId, t.kind] }),
    foreignKey({ name: "community_event_reminders_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("community_event_reminders_kind_check", sql`${t.kind} in ('1d', '1h')`),
  ],
);

/**
 * When the jobs tick last found nobody left to remind for an event's start, so it doesn't read the whole audience again
 * every minute (docs/COMMUNITY.md "Events"): one row per event and kind. Written only by app.community_event_reminders_due.
 */
export const communityEventReminderChecks = pgTable(
  "community_event_reminder_checks",
  {
    ...tenantColumns,
    eventId: uuid("event_id")
      .notNull()
      .references(() => communityEvents.id, { onDelete: "cascade" }),
    /** '1d' or '1h'. */
    kind: text("kind").notNull(),
    /** The start everyone was reminded of. */
    occursAt: timestamp("occurs_at", { withTimezone: true }).notNull(),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.eventId, t.kind] }),
    index("community_event_reminder_checks_sub_account_idx").on(t.subAccountId),
    foreignKey({ name: "community_event_reminder_checks_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("community_event_reminder_checks_kind_check", sql`${t.kind} in ('1d', '1h')`),
  ],
);

/**
 * Member chat (docs/COMMUNITY.md "Member chat"): one conversation per pair of portal members, `contact_a` < `contact_b`.
 * Private to the two members: the team can't read it (no RLS policy grants it); the portal functions do the work.
 */
export const memberChats = pgTable(
  "member_chats",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    contactA: uuid("contact_a")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    contactB: uuid("contact_b")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }).notNull().defaultNow(),
    /** When each side last opened the conversation; newer messages from the other side are unread. */
    aReadAt: timestamp("a_read_at", { withTimezone: true }),
    bReadAt: timestamp("b_read_at", { withTimezone: true }),
    /** When the other side was last emailed about unread messages here (at most every 6 hours). */
    aEmailedAt: timestamp("a_emailed_at", { withTimezone: true }),
    bEmailedAt: timestamp("b_emailed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "member_chats_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("member_chats_pair_key").on(t.contactA, t.contactB),
    check("member_chats_pair_check", sql`${t.contactA} < ${t.contactB}`),
    index("member_chats_a_idx").on(t.contactA, t.lastMessageAt),
    index("member_chats_b_idx").on(t.contactB, t.lastMessageAt),
  ],
);

export const memberChatMessages = pgTable(
  "member_chat_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    chatId: uuid("chat_id")
      .notNull()
      .references(() => memberChats.id, { onDelete: "cascade" }),
    senderContactId: uuid("sender_contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "member_chat_messages_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("member_chat_messages_body_check", sql`char_length(${t.body}) between 1 and 2000`),
    index("member_chat_messages_chat_idx").on(t.chatId, t.createdAt),
    index("member_chat_messages_sender_idx").on(t.senderContactId, t.createdAt),
  ],
);

/** A member who blocked another: neither can message the other while it lasts. */
export const memberBlocks = pgTable(
  "member_blocks",
  {
    ...tenantColumns,
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    blockedContactId: uuid("blocked_contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.contactId, t.blockedContactId] }),
    foreignKey({ name: "member_blocks_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("member_blocks_self_check", sql`${t.contactId} <> ${t.blockedContactId}`),
    index("member_blocks_blocked_idx").on(t.blockedContactId),
  ],
);

/**
 * "Courses in this group" (docs/COURSES.md "Courses in a group"): a group gives a course to its members.
 * `included`: everyone in the group gets it (enrolments with source "group" that follow group membership, the way bundles
 * do: leaving the group takes away only what the group gave). `level`: it unlocks for the group's members at `level`
 * (they open it themselves, as with a course's own unlock level). `paid`: the group shows it with its price.
 */
export const communityCourseAccess = pgTable(
  "community_course_access",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    communityId: uuid("community_id").notNull(),
    courseId: uuid("course_id").notNull(),
    mode: text("mode").notNull().default("included"),
    level: integer("level"),
    /** `included` only: members get it this many days after joining the group (docs/COURSES.md "Who gets a course"). */
    afterDays: integer("after_days"),
    /** `included` only: members get it on this date (midnight in the account's time zone). */
    opensOn: date("opens_on"),
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("community_course_access_key").on(t.communityId, t.courseId),
    foreignKey({ name: "community_course_access_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "community_course_access_community_fk", columns: [t.communityId, t.subAccountId], foreignColumns: [communities.id, communities.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "community_course_access_course_fk", columns: [t.courseId, t.subAccountId], foreignColumns: [courses.id, courses.subAccountId] }).onDelete("cascade"),
    check("community_course_access_mode_check", sql`${t.mode} in ('included', 'level', 'paid')`),
    check("community_course_access_level_check", sql`(${t.mode} = 'level') = (${t.level} is not null) and (${t.level} is null or ${t.level} between 2 and 20)`),
    check(
      "community_course_access_schedule_check",
      sql`(${t.afterDays} is null or (${t.mode} = 'included' and ${t.afterDays} between 1 and 365)) and (${t.opensOn} is null or ${t.mode} = 'included') and (${t.afterDays} is null or ${t.opensOn} is null)`,
    ),
    index("community_course_access_course_idx").on(t.courseId),
  ],
);

/**
 * Roles in a community (docs/COMMUNITY.md "Roles and moderation"): `owner`, `admin` or `moderator` of the main community
 * or one group. Members without a row are plain members, except the team: the account owner's portal contact is owner
 * and other team contacts with "Moderate the community" are admins without a row (app.community_role). A row overrides
 * that. Owners, admins and moderators moderate inline in the portal (app.student_mod_*).
 */
export const communityRoles = pgTable(
  "community_roles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    communityId: uuid("community_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    role: text("role").notNull().default("moderator"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("community_roles_key").on(t.communityId, t.contactId),
    foreignKey({ name: "community_roles_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "community_roles_community_fk", columns: [t.communityId, t.subAccountId], foreignColumns: [communities.id, communities.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "community_roles_contact_fk", columns: [t.contactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade"),
    check("community_roles_role_check", sql`${t.role} in ('owner', 'admin', 'moderator')`),
    index("community_roles_contact_idx").on(t.contactId),
  ],
);
