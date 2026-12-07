import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, pgTable, primaryKey, smallint, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { broadcasts } from "./broadcasts";
import { contacts } from "./crm";
import { profiles, subAccounts } from "./tenancy";

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};

/**
 * A sub-account's community space. The portal has one "general" space (the Community tab, open to
 * everyone with any access) and any number of groups. A course's group (course_id) follows the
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
    position: integer("position").notNull().default(0),
    /** Main community only: members can message each other in the portal (docs/COMMUNITY.md "Member chat"). */
    memberChat: boolean("member_chat").notNull().default(false),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "communities_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("communities_id_sub_account_key").on(t.id, t.subAccountId),
    check("communities_status_check", sql`${t.status} in ('draft', 'published')`),
    check("communities_kind_check", sql`${t.kind} = 'group' or (${t.kind} = 'general' and ${t.courseId} is null)`),
    check("communities_member_chat_check", sql`not ${t.memberChat} or ${t.kind} = 'general'`),
    uniqueIndex("communities_general_key").on(t.subAccountId).where(sql`kind = 'general'`),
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
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "community_channels_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "community_channels_community_fk", columns: [t.communityId, t.subAccountId], foreignColumns: [communities.id, communities.subAccountId] }).onDelete("cascade"),
    unique("community_channels_id_community_key").on(t.id, t.communityId),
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
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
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
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "community_posts_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "community_posts_channel_fk", columns: [t.channelId, t.communityId], foreignColumns: [communityChannels.id, communityChannels.communityId] }).onDelete("cascade"),
    check("community_posts_author_check", sql`num_nonnulls(${t.authorContactId}, ${t.authorUserId}) <= 1`),
    check("community_posts_image_check", sql`${t.imageUrl} is null or (${t.imageUrl} ~ '^https://[^[:space:]"<>]+$' and length(${t.imageUrl}) <= 1000)`),
    index("community_posts_feed_idx").on(t.communityId, t.pinned.desc(), t.createdAt.desc()),
    check("community_posts_poll_check", sql`${t.pollOptions} is null or cardinality(${t.pollOptions}) between 2 and 6`),
    check("community_posts_poll_closed_check", sql`${t.pollClosedAt} is null or ${t.pollOptions} is not null`),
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
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "community_comments_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("community_comments_post_idx").on(t.postId, t.createdAt),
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
    lastReplyEmailAt: timestamp("last_reply_email_at", { withTimezone: true }),
    /** When the member last opened their notifications (the bell); newer ones count as unread. */
    notificationsSeenAt: timestamp("notifications_seen_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "member_profiles_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("member_profiles_contact_key").on(t.contactId),
    check("member_profiles_bio_check", sql`length(${t.bio}) <= 500`),
    check("member_profiles_link_check", sql`${t.link} ~ '^https?://' and length(${t.link}) <= 300`),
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
    index("community_events_community_idx").on(t.communityId, t.startsAt),
    index("community_events_sub_account_idx").on(t.subAccountId, t.startsAt),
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
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.eventId, t.contactId, t.kind] }),
    foreignKey({ name: "community_event_reminders_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("community_event_reminders_kind_check", sql`${t.kind} in ('1d', '1h')`),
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
