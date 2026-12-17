import { sql } from "drizzle-orm";
import { bigint, boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { mediaAssets } from "./ai-gen";
import { agencies, profiles, subAccounts } from "./tenancy";

/**
 * The Communication Hub (docs/COMM-HUB.md): one chat per client account shared by the agency team and the client's
 * users, split into topic channels with threads; the agency's own Internal Team chat, groups the owner makes, and
 * 1:1 messages between teammates. Reads go through row-level security (app.comm_can_read_conversation); every write
 * goes through the app.comm_* functions (migration 1454).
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
    /** The client account (kind = 'client' only). */
    subAccountId: uuid("sub_account_id"),
    /** An internal group's name. */
    name: text("name"),
    /** The two people in a DM, stored in order (a < b). */
    dmUserA: uuid("dm_user_a").references(() => profiles.id, { onDelete: "cascade" }),
    dmUserB: uuid("dm_user_b").references(() => profiles.id, { onDelete: "cascade" }),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    /** Internal groups only. */
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    /** The newest message (kept by a trigger): the rail's order. */
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "comm_conversations_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("comm_conversations_kind_check", sql`${t.kind} in ('client', 'internal_team', 'internal_group', 'dm')`),
    check("comm_conversations_client_check", sql`(${t.kind} = 'client') = (${t.subAccountId} is not null)`),
    check("comm_conversations_name_check", sql`(${t.kind} = 'internal_group') = (${t.name} is not null) and (${t.name} is null or (length(${t.name}) between 1 and 60 and ${t.name} = btrim(${t.name})))`),
    check("comm_conversations_dm_check", sql`(${t.kind} = 'dm') = (${t.dmUserA} is not null and ${t.dmUserB} is not null) and (${t.dmUserA} is null or ${t.dmUserA} < ${t.dmUserB})`),
    check("comm_conversations_archived_check", sql`${t.archivedAt} is null or ${t.kind} = 'internal_group'`),
    uniqueIndex("comm_conversations_client_key").on(t.subAccountId).where(sql`${t.kind} = 'client'`),
    uniqueIndex("comm_conversations_team_key").on(t.agencyId).where(sql`${t.kind} = 'internal_team'`),
    uniqueIndex("comm_conversations_dm_key").on(t.agencyId, t.dmUserA, t.dmUserB).where(sql`${t.kind} = 'dm'`),
    index("comm_conversations_agency_idx").on(t.agencyId, t.kind),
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
    body: text("body").notNull().default(""),
    /** The thread's root (one level deep). */
    parentId: uuid("parent_id").references((): AnyPgColumn => commMessages.id, { onDelete: "cascade" }),
    /** A thread reply also shown in the topic ("Also send to #Topic"). */
    alsoInTopic: boolean("also_in_topic").notNull().default(false),
    /** People @mentioned (always notified, even when they muted the conversation). */
    mentions: uuid("mentions").array().notNull().default(sql`'{}'::uuid[]`),
    systemEvent: jsonb("system_event"),
    movedFromTopicId: uuid("moved_from_topic_id"),
    movedBy: uuid("moved_by").references(() => profiles.id, { onDelete: "set null" }),
    movedAt: timestamp("moved_at", { withTimezone: true }),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "comm_messages_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("comm_messages_kind_check", sql`${t.kind} in ('user', 'system')`),
    check("comm_messages_body_check", sql`length(${t.body}) <= 5000`),
    check("comm_messages_author_check", sql`${t.kind} = 'user' or ${t.authorUserId} is null`),
    index("comm_messages_topic_idx").on(t.topicId, t.createdAt).where(sql`${t.parentId} is null`),
    index("comm_messages_parent_idx").on(t.parentId, t.createdAt),
    index("comm_messages_conversation_idx").on(t.conversationId, t.createdAt.desc()),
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
  (t) => [primaryKey({ columns: [t.userId, t.topicId] }), index("comm_reads_conversation_idx").on(t.userId, t.conversationId)],
);

/** Who is online (a heartbeat every 30 s while the hub is open) and which topic they're looking at (no push for it). */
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
