import { sql } from "drizzle-orm";
import { type AnyPgColumn, boolean, check, foreignKey, index, integer, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { contacts } from "./crm";
import { portals } from "./courses";
import { profiles, subAccounts } from "./tenancy";

/**
 * Messages (docs/COMMUNITY.md "Messages"): portal members' one-to-one and group conversations. Private to the people
 * in them: no policy lets the team (or anyone signed in) read threads, members, messages or attachments; the portal's
 * functions (app_service, after the signed student session) do the work and check membership themselves. Members'
 * reports are the one thing the team reads (the community module). Policies, triggers and functions are in the custom
 * migrations next to this one (1447, 1448). The older member_chats / member_chat_messages tables were copied in and
 * are no longer written; their functions read and write these tables now.
 */

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};
const subFk = (name: string, t: { subAccountId: AnyPgColumn; agencyId: AnyPgColumn }) =>
  foreignKey({ name, columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade");

/**
 * A conversation in one portal: a 'dm' between two members (contact_a < contact_b, one per pair per portal) or a named
 * 'group'. realtime_topic is random and unguessable: the database pings it (no content) when something changes, and it
 * changes when someone leaves or is removed.
 */
export const memberThreads = pgTable(
  "member_threads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    kind: text("kind").notNull(),
    contactA: uuid("contact_a"),
    contactB: uuid("contact_b"),
    title: text("title"),
    /** A group's photo: a key in the private member-messages bucket, served through the portal after a membership check. */
    photoKey: text("photo_key"),
    createdByContactId: uuid("created_by_contact_id").references(() => contacts.id, { onDelete: "set null" }),
    realtimeTopic: text("realtime_topic").notNull().default(sql`replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')`),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    subFk("member_threads_sub_account_fk", t),
    foreignKey({ name: "member_threads_portal_fk", columns: [t.portalId, t.subAccountId], foreignColumns: [portals.id, portals.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "member_threads_contact_a_fk", columns: [t.contactA, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "member_threads_contact_b_fk", columns: [t.contactB, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade"),
    unique("member_threads_id_sub_account_key").on(t.id, t.subAccountId),
    unique("member_threads_topic_key").on(t.realtimeTopic),
    uniqueIndex("member_threads_dm_key").on(t.portalId, t.contactA, t.contactB).where(sql`kind = 'dm'`),
    check("member_threads_kind_check", sql`${t.kind} in ('dm', 'group')`),
    check(
      "member_threads_shape_check",
      sql`(${t.kind} = 'dm' and ${t.contactA} is not null and ${t.contactB} is not null and ${t.contactA} < ${t.contactB} and ${t.title} is null)
        or (${t.kind} = 'group' and ${t.contactA} is null and ${t.contactB} is null and length(btrim(${t.title})) between 1 and 80)`,
    ),
    check("member_threads_photo_check", sql`${t.photoKey} is null or length(${t.photoKey}) <= 300`),
    index("member_threads_sub_account_idx").on(t.subAccountId, t.lastMessageAt),
    index("member_threads_contact_b_idx").on(t.contactB),
  ],
);

/** Who is in a conversation, and their own settings for it (last read, muted, pinned, archived). left_at: gone. */
export const memberThreadMembers = pgTable(
  "member_thread_members",
  {
    ...tenantColumns,
    threadId: uuid("thread_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    role: text("role").notNull().default("member"),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
    lastReadAt: timestamp("last_read_at", { withTimezone: true }),
    muted: boolean("muted").notNull().default(false),
    pinned: boolean("pinned").notNull().default(false),
    archived: boolean("archived").notNull().default(false),
    leftAt: timestamp("left_at", { withTimezone: true }),
    /** The last "sent you a message" email to this member about this conversation (at most one every 6 hours). */
    emailedAt: timestamp("emailed_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ name: "member_thread_members_pkey", columns: [t.threadId, t.contactId] }),
    subFk("member_thread_members_sub_account_fk", t),
    foreignKey({ name: "member_thread_members_thread_fk", columns: [t.threadId, t.subAccountId], foreignColumns: [memberThreads.id, memberThreads.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "member_thread_members_contact_fk", columns: [t.contactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade"),
    check("member_thread_members_role_check", sql`${t.role} in ('owner', 'admin', 'member')`),
    index("member_thread_members_contact_idx").on(t.contactId),
  ],
);

/** One message. body is null when it's only an attachment; deleted_at keeps the place ("Message deleted"). */
export const memberThreadMessages = pgTable(
  "member_thread_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    threadId: uuid("thread_id").notNull(),
    senderContactId: uuid("sender_contact_id").notNull(),
    body: text("body"),
    replyToId: uuid("reply_to_id").references((): AnyPgColumn => memberThreadMessages.id, { onDelete: "set null" }),
    kind: text("kind").notNull().default("text"),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    subFk("member_thread_messages_sub_account_fk", t),
    foreignKey({ name: "member_thread_messages_thread_fk", columns: [t.threadId, t.subAccountId], foreignColumns: [memberThreads.id, memberThreads.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "member_thread_messages_sender_fk", columns: [t.senderContactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade"),
    unique("member_thread_messages_id_thread_key").on(t.id, t.threadId),
    check("member_thread_messages_kind_check", sql`${t.kind} in ('text', 'image', 'file', 'voice', 'system')`),
    check("member_thread_messages_body_check", sql`${t.body} is null or char_length(${t.body}) between 1 and 2000`),
    check("member_thread_messages_content_check", sql`${t.body} is not null or ${t.kind} in ('image', 'file', 'voice') or ${t.deletedAt} is not null`),
    index("member_thread_messages_thread_idx").on(t.threadId, t.createdAt),
    index("member_thread_messages_sender_idx").on(t.senderContactId, t.createdAt),
  ],
);

/** A file on a message, in the private member-messages bucket (`<account>/<thread>/<contact>/<random>.<ext>`). */
export const memberMessageAttachments = pgTable(
  "member_message_attachments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    threadId: uuid("thread_id").notNull(),
    messageId: uuid("message_id").notNull(),
    kind: text("kind").notNull(),
    storageKey: text("storage_key").notNull(),
    fileName: text("file_name").notNull(),
    mime: text("mime").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    width: integer("width"),
    height: integer("height"),
    durationMs: integer("duration_ms"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    subFk("member_message_attachments_sub_account_fk", t),
    foreignKey({ name: "member_message_attachments_message_fk", columns: [t.messageId, t.threadId], foreignColumns: [memberThreadMessages.id, memberThreadMessages.threadId] }).onDelete("cascade"),
    foreignKey({ name: "member_message_attachments_thread_fk", columns: [t.threadId, t.subAccountId], foreignColumns: [memberThreads.id, memberThreads.subAccountId] }).onDelete("cascade"),
    unique("member_message_attachments_key_key").on(t.storageKey),
    check("member_message_attachments_kind_check", sql`${t.kind} in ('image', 'file', 'voice')`),
    check("member_message_attachments_name_check", sql`length(${t.fileName}) between 1 and 200`),
    check("member_message_attachments_size_check", sql`${t.sizeBytes} between 1 and 26214400`),
    index("member_message_attachments_message_idx").on(t.messageId),
    index("member_message_attachments_thread_idx").on(t.threadId),
  ],
);

/**
 * A member's report of a conversation or one message. The team (community module) reads them in Settings → Member
 * chat and on MCP; the snapshot is only what the reporter chose to share, never the rest of the conversation.
 */
export const memberMessageReports = pgTable(
  "member_message_reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    reporterContactId: uuid("reporter_contact_id").notNull(),
    reportedContactId: uuid("reported_contact_id"),
    threadId: uuid("thread_id").notNull(),
    messageId: uuid("message_id").references(() => memberThreadMessages.id, { onDelete: "set null" }),
    reason: text("reason").notNull(),
    note: text("note"),
    snapshot: text("snapshot"),
    status: text("status").notNull().default("open"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: uuid("resolved_by").references(() => profiles.id, { onDelete: "set null" }),
    resolutionNote: text("resolution_note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    subFk("member_message_reports_sub_account_fk", t),
    foreignKey({ name: "member_message_reports_portal_fk", columns: [t.portalId, t.subAccountId], foreignColumns: [portals.id, portals.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "member_message_reports_thread_fk", columns: [t.threadId, t.subAccountId], foreignColumns: [memberThreads.id, memberThreads.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "member_message_reports_reporter_fk", columns: [t.reporterContactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "member_message_reports_reported_fk", columns: [t.reportedContactId], foreignColumns: [contacts.id] }).onDelete("set null"),
    check("member_message_reports_reason_check", sql`${t.reason} in ('spam', 'harassment', 'inappropriate', 'scam', 'other')`),
    check("member_message_reports_status_check", sql`${t.status} in ('open', 'resolved', 'dismissed')`),
    check("member_message_reports_note_check", sql`${t.note} is null or char_length(${t.note}) <= 1000`),
    check("member_message_reports_snapshot_check", sql`${t.snapshot} is null or char_length(${t.snapshot}) <= 2000`),
    check("member_message_reports_resolution_check", sql`${t.resolutionNote} is null or char_length(${t.resolutionNote}) <= 1000`),
    index("member_message_reports_sub_account_idx").on(t.subAccountId, t.status, t.createdAt),
    index("member_message_reports_thread_idx").on(t.threadId),
  ],
);

/** Each member's own Realtime topic for their inbox (list updates), random and unguessable. */
export const memberInboxes = pgTable(
  "member_inboxes",
  {
    contactId: uuid("contact_id").primaryKey(),
    ...tenantColumns,
    realtimeTopic: text("realtime_topic").notNull().default(sql`replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    subFk("member_inboxes_sub_account_fk", t),
    foreignKey({ name: "member_inboxes_contact_fk", columns: [t.contactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade"),
    unique("member_inboxes_topic_key").on(t.realtimeTopic),
  ],
);
