import { sql } from "drizzle-orm";
import { bigint, boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { mediaAssets } from "./ai-gen";
import { projects, projectTasks } from "./projects";
import { teamTasks } from "./team-workspace";
import { agencies, profiles, subAccounts } from "./tenancy";

/**
 * The Communication Hub (docs/COMM-HUB.md): one chat per client account shared by the agency team and the client's
 * users, split into topic channels with threads; the agency's own Internal Team chat, groups the owner makes, and
 * 1:1 messages between teammates. Reads go through row-level security (app.comm_can_read_conversation); every write
 * goes through the app.comm_* functions (migration 1454).
 *
 * Team Chat's "My team" (docs/COMM-HUB.md "My team") uses the same tables with two kinds of its own, account_group
 * and account_dm: private to the client account's own people. The agency's team never reads them.
 */

/** One chat space: a client account's chat, the agency's Internal Team, an internal group, or a DM between two teammates. */
export const commConversations = pgTable(
  "comm_conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    /** The client account (client, client_dm, account_group and account_dm). */
    subAccountId: uuid("sub_account_id"),
    /** An internal group's or a My team channel's name. */
    name: text("name"),
    /** The two people in a DM, stored in order (a < b). */
    dmUserA: uuid("dm_user_a").references(() => profiles.id, { onDelete: "cascade" }),
    dmUserB: uuid("dm_user_b").references(() => profiles.id, { onDelete: "cascade" }),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    /** Internal groups and My team channels only. */
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    /** The newest message (kept by a trigger): the rail's order. */
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "comm_conversations_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    // client_dm: one person on the agency's team and one of the client's people, private to the two (sub_account_id set).
    // account_group and account_dm: "My team", only the client account's own people (never the agency's team).
    check("comm_conversations_kind_check", sql`${t.kind} in ('client', 'internal_team', 'internal_group', 'dm', 'client_dm', 'account_group', 'account_dm')`),
    check("comm_conversations_client_check", sql`(${t.kind} in ('client', 'client_dm', 'account_group', 'account_dm')) = (${t.subAccountId} is not null)`),
    check("comm_conversations_name_check", sql`(${t.kind} in ('internal_group', 'account_group')) = (${t.name} is not null) and (${t.name} is null or (length(${t.name}) between 1 and 60 and ${t.name} = btrim(${t.name})))`),
    check("comm_conversations_dm_check", sql`(${t.kind} in ('dm', 'client_dm', 'account_dm')) = (${t.dmUserA} is not null and ${t.dmUserB} is not null) and (${t.dmUserA} is null or ${t.dmUserA} < ${t.dmUserB})`),
    check("comm_conversations_archived_check", sql`${t.archivedAt} is null or ${t.kind} in ('internal_group', 'account_group')`),
    uniqueIndex("comm_conversations_client_key").on(t.subAccountId).where(sql`${t.kind} = 'client'`),
    uniqueIndex("comm_conversations_team_key").on(t.agencyId).where(sql`${t.kind} = 'internal_team'`),
    uniqueIndex("comm_conversations_dm_key").on(t.agencyId, t.dmUserA, t.dmUserB).where(sql`${t.kind} = 'dm'`),
    uniqueIndex("comm_conversations_client_dm_key").on(t.subAccountId, t.dmUserA, t.dmUserB).where(sql`${t.kind} = 'client_dm'`),
    uniqueIndex("comm_conversations_account_dm_key").on(t.subAccountId, t.dmUserA, t.dmUserB).where(sql`${t.kind} = 'account_dm'`),
    index("comm_conversations_agency_idx").on(t.agencyId, t.kind),
    index("comm_conversations_sub_account_idx").on(t.subAccountId, t.kind),
  ],
);

/** The people in an internal group (and per-person settings such as mute for any conversation). */
export const commConversationMembers = pgTable(
  "comm_conversation_members",
  {
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => commConversations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    /** 'member' (in the group) or 'setting' (only this person's settings for a conversation they're in another way). */
    role: text("role").notNull().default("member"),
    muted: boolean("muted").notNull().default(false),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.conversationId, t.userId] }),
    check("comm_conversation_members_role_check", sql`${t.role} in ('member', 'manager', 'setting')`),
    index("comm_conversation_members_user_idx").on(t.userId),
  ],
);

/** A topic channel in a conversation (# General is the default one; DMs have only that one, not shown). */
export const commTopics = pgTable(
  "comm_topics",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => commConversations.id, { onDelete: "cascade" }),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    /** Without the '#'. */
    name: text("name").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    position: integer("position").notNull().default(0),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("comm_topics_name_check", sql`length(${t.name}) between 1 and 40 and ${t.name} = btrim(${t.name}) and left(${t.name}, 1) <> '#' and strpos(${t.name}, '/') = 0`),
    uniqueIndex("comm_topics_name_key").on(t.conversationId, sql`lower(${t.name})`).where(sql`${t.archivedAt} is null`),
    uniqueIndex("comm_topics_default_key").on(t.conversationId).where(sql`${t.isDefault}`),
    index("comm_topics_conversation_idx").on(t.conversationId, t.position),
  ],
);

/** A message (or a system line such as "moved a message") in a topic; replies point at their thread's root. */
export const commMessages = pgTable(
  "comm_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => commConversations.id, { onDelete: "cascade" }),
    topicId: uuid("topic_id")
      .notNull()
      .references(() => commTopics.id, { onDelete: "cascade" }),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    subAccountId: uuid("sub_account_id"),
    /** Null for system lines. */
    authorUserId: uuid("author_user_id").references(() => profiles.id, { onDelete: "set null" }),
    kind: text("kind").notNull().default("user"),
    /** What was written, as plain text: formatting is apart, so previews, pushes and search never see markers. */
    body: text("body").notNull().default(""),
    /** Where the body is bold, italic, underlined or struck through: [{s, e, k}] (docs/COMM-HUB.md "Formatting"). Null: plain. */
    bodyFormat: jsonb("body_format"),
    /** The thread's root (one level deep). */
    parentId: uuid("parent_id").references((): AnyPgColumn => commMessages.id, { onDelete: "cascade" }),
    /** A thread reply also shown in the topic ("Also send to #Topic"). */
    alsoInTopic: boolean("also_in_topic").notNull().default(false),
    /** The message this one quotes (an inline reply in the chat, not a thread; docs/COMM-HUB.md "Quoted replies"). */
    replyToId: uuid("reply_to_id").references((): AnyPgColumn => commMessages.id, { onDelete: "set null" }),
    /** People @mentioned (always notified, even when they muted the conversation). */
    mentions: uuid("mentions").array().notNull().default(sql`'{}'::uuid[]`),
    systemEvent: jsonb("system_event"),
    movedFromTopicId: uuid("moved_from_topic_id"),
    movedBy: uuid("moved_by").references(() => profiles.id, { onDelete: "set null" }),
    movedAt: timestamp("moved_at", { withTimezone: true }),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /** The last time a reaction was added or taken back, so open chats pick it up. */
    reactedAt: timestamp("reacted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "comm_messages_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("comm_messages_kind_check", sql`${t.kind} in ('user', 'system')`),
    check("comm_messages_body_check", sql`length(${t.body}) <= 5000`),
    check("comm_messages_format_check", sql`${t.bodyFormat} is null or jsonb_typeof(${t.bodyFormat}) = 'array'`),
    check("comm_messages_author_check", sql`${t.kind} = 'user' or ${t.authorUserId} is null`),
    index("comm_messages_topic_idx").on(t.topicId, t.createdAt).where(sql`${t.parentId} is null`),
    index("comm_messages_parent_idx").on(t.parentId, t.createdAt),
    index("comm_messages_conversation_idx").on(t.conversationId, t.createdAt.desc()),
    index("comm_messages_reply_to_idx").on(t.replyToId).where(sql`${t.replyToId} is not null`),
    index("comm_messages_moved_idx").on(t.topicId, t.movedAt).where(sql`${t.movedAt} is not null`),
    index("comm_messages_search_idx").using("gin", sql`to_tsvector('simple', ${t.body})`),
  ],
);

/**
 * A file on a message. In a client's chat it is a Library file (media_asset_id, filed under "Chat Uploads / # Topic");
 * in the agency's internal chats it lives only here, under the agency's own prefix. Where it is kept is copied here so
 * the people in the chat can open it without Library access.
 */
export const commAttachments = pgTable(
  "comm_attachments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    messageId: uuid("message_id")
      .notNull()
      .references(() => commMessages.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => commConversations.id, { onDelete: "cascade" }),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    subAccountId: uuid("sub_account_id"),
    mediaAssetId: uuid("media_asset_id").references(() => mediaAssets.id, { onDelete: "set null" }),
    /** 'media' (public images and videos) or 'library' (private documents and internal files). */
    bucket: text("bucket").notNull(),
    storage: text("storage").notNull(),
    path: text("path").notNull(),
    fileName: text("file_name").notNull(),
    mime: text("mime").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull().default(0),
    width: integer("width"),
    height: integer("height"),
    /** The Library file was deleted. */
    removedAt: timestamp("removed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "comm_attachments_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("comm_attachments_bucket_check", sql`${t.bucket} in ('media', 'library')`),
    check("comm_attachments_storage_check", sql`${t.storage} in ('supabase', 'r2')`),
    check("comm_attachments_name_check", sql`length(${t.fileName}) between 1 and 200`),
    uniqueIndex("comm_attachments_path_key").on(t.bucket, t.path),
    index("comm_attachments_message_idx").on(t.messageId),
    index("comm_attachments_conversation_idx").on(t.conversationId, t.createdAt.desc()),
    index("comm_attachments_media_idx").on(t.mediaAssetId),
  ],
);

/** Each person's read marker per topic (unread counts). */
export const commReads = pgTable(
  "comm_reads",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    topicId: uuid("topic_id")
      .notNull()
      .references(() => commTopics.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => commConversations.id, { onDelete: "cascade" }),
    lastReadAt: timestamp("last_read_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.topicId] }), index("comm_reads_conversation_idx").on(t.userId, t.conversationId), index("comm_reads_people_idx").on(t.conversationId, t.topicId)],
);

/**
 * When someone's read marker passed new messages (docs/COMM-HUB.md "Ticks and message info"): one row each time, not one
 * per message. A message's read time is the person's first mark at or after it. Written by a trigger on comm_reads only.
 */
export const commReadMarks = pgTable(
  "comm_read_marks",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    topicId: uuid("topic_id")
      .notNull()
      .references(() => commTopics.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => commConversations.id, { onDelete: "cascade" }),
    readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
    /** False for the markers copied when this table was added: read by then, the time itself isn't known. */
    exact: boolean("exact").notNull().default(true),
  },
  (t) => [
    primaryKey({ columns: [t.topicId, t.userId, t.readAt] }),
    index("comm_read_marks_user_idx").on(t.userId),
    index("comm_read_marks_conversation_idx").on(t.conversationId),
  ],
);

/** Who is online (a heartbeat every 60 s while the chats are open and visible) and which topic they're looking at. */
export const commPresence = pgTable("comm_presence", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => profiles.id, { onDelete: "cascade" }),
  agencyId: uuid("agency_id")
    .notNull()
    .references(() => agencies.id, { onDelete: "cascade" }),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  activeTopicId: uuid("active_topic_id"),
});

/** New messages waiting for their push notifications (sent by the every-minute tick: app.comm_push_due). */
export const commPushQueue = pgTable(
  "comm_push_queue",
  {
    messageId: uuid("message_id")
      .primaryKey()
      .references(() => commMessages.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
  },
  (t) => [index("comm_push_queue_due_idx").on(t.createdAt).where(sql`${t.claimedAt} is null`)],
);

/**
 * A ticket made from a client chat message (Phase B, docs/COMM-HUB.md "Tickets"): the agency's work item for it, kept
 * apart from support tickets. With a project it is a team task in that project's "Tickets" phase (the assignee's My
 * board card comes with it); without one it is a card straight on the assignee's board. Its status follows that card
 * (app.comm_ticket_sync_*). The client sees it under the message only when `show_to_client` is on.
 */
export const commTickets = pgTable(
  "comm_tickets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    subAccountId: uuid("sub_account_id").notNull(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => commConversations.id, { onDelete: "cascade" }),
    /** The chat message it was made from (it can move topics; it stays linked). */
    messageId: uuid("message_id").references(() => commMessages.id, { onDelete: "set null" }),
    /** Per agency, shown as #TK-<number>. */
    number: integer("number").notNull(),
    title: text("title").notNull(),
    priority: text("priority").notNull().default("medium"),
    status: text("status").notNull().default("open"),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    projectTaskId: uuid("project_task_id").references(() => projectTasks.id, { onDelete: "set null" }),
    /** The board card when there's no project task. */
    teamTaskId: uuid("team_task_id").references(() => teamTasks.id, { onDelete: "set null" }),
    assigneeId: uuid("assignee_id").references(() => profiles.id, { onDelete: "set null" }),
    showToClient: boolean("show_to_client").notNull().default(false),
    /** The message's files and thread were copied into the card's notes. */
    includeContext: boolean("include_context").notNull().default(false),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "comm_tickets_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    uniqueIndex("comm_tickets_number_idx").on(t.agencyId, t.number),
    index("comm_tickets_message_idx").on(t.messageId),
    index("comm_tickets_conversation_idx").on(t.conversationId, t.createdAt),
    index("comm_tickets_sub_account_idx").on(t.subAccountId, t.createdAt),
    index("comm_tickets_project_task_idx").on(t.projectTaskId),
    index("comm_tickets_team_task_idx").on(t.teamTaskId),
    check("comm_tickets_priority_check", sql`${t.priority} in ('low', 'medium', 'high', 'urgent')`),
    check("comm_tickets_status_check", sql`${t.status} in ('open', 'in_progress', 'done')`),
    check("comm_tickets_title_check", sql`length(${t.title}) between 1 and 200`),
  ],
);

/**
 * A meeting scheduled in a chat (Phase B, docs/COMM-HUB.md "Meetings"): posted as a message in the topic (the card
 * under it), with the agency's and the client's guests. The event (with a Google Meet link and invites from Google)
 * is made in the organiser's own connected calendar; without one, the card offers an .ics file and Add to calendar.
 */
export const commMeetings = pgTable(
  "comm_meetings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => commConversations.id, { onDelete: "cascade" }),
    topicId: uuid("topic_id").references(() => commTopics.id, { onDelete: "set null" }),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    /** The client account (client chats only). */
    subAccountId: uuid("sub_account_id"),
    messageId: uuid("message_id").references(() => commMessages.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    notes: text("notes").notNull().default(""),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    timeZone: text("time_zone").notNull().default("Asia/Kolkata"),
    agencyGuestIds: uuid("agency_guest_ids").array().notNull().default(sql`'{}'::uuid[]`),
    clientGuestIds: uuid("client_guest_ids").array().notNull().default(sql`'{}'::uuid[]`),
    wantMeet: boolean("want_meet").notNull().default(true),
    /** The meeting notetaker records it (docs/NOTETAKER.md "Client Hub meetings"). */
    notetaker: boolean("notetaker").notNull().default(false),
    meetUrl: text("meet_url"),
    calendarEventId: text("calendar_event_id"),
    calendarLink: text("calendar_link"),
    /** pending → sent (the organiser's calendar sent the invites), no_calendar (none connected), failed. */
    inviteStatus: text("invite_status").notNull().default("pending"),
    inviteError: text("invite_error"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "comm_meetings_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("comm_meetings_message_idx").on(t.messageId),
    index("comm_meetings_conversation_idx").on(t.conversationId, t.startsAt),
    check("comm_meetings_times_check", sql`${t.endsAt} > ${t.startsAt} and ${t.endsAt} <= ${t.startsAt} + interval '12 hours'`),
    check("comm_meetings_title_check", sql`length(${t.title}) between 1 and 200`),
    check("comm_meetings_invite_status_check", sql`${t.inviteStatus} in ('pending', 'sent', 'no_calendar', 'failed')`),
    check("comm_meetings_meet_url_check", sql`${t.meetUrl} is null or ${t.meetUrl} like 'https://%'`),
  ],
);

/** An emoji reaction on a message (one row per person and emoji). */
export const commReactions = pgTable(
  "comm_reactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    /** Null in the agency's own chats (Internal Team, groups, teammates' DMs), like the message's. */
    subAccountId: uuid("sub_account_id"),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => commConversations.id, { onDelete: "cascade" }),
    messageId: uuid("message_id")
      .notNull()
      .references(() => commMessages.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    emoji: text("emoji").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "comm_reactions_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    uniqueIndex("comm_reactions_key").on(t.messageId, t.userId, t.emoji),
    index("comm_reactions_conversation_idx").on(t.conversationId),
    check("comm_reactions_emoji_check", sql`length(${t.emoji}) between 1 and 16`),
  ],
);
