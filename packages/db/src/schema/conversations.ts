import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { contacts } from "./crm";
import { profiles, subAccounts } from "./tenancy";

export type MessageAttachment = { path: string; name: string; size: number; type: string };

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

/**
 * A client's own sending account: email over SMTP (their mailbox or sending service) or the
 * WhatsApp Business (Cloud) API on their own Meta account. Secrets are encrypted by the app and
 * aren't readable through the API roles.
 */
export const messagingChannels = pgTable(
  "messaging_channels",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    kind: text("kind").notNull(),
    /** Email: from address. WhatsApp: display phone number. */
    address: text("address").notNull(),
    displayName: text("display_name"),
    /** Non-secret settings: SMTP host/port/user, WhatsApp phone number id. */
    settings: jsonb("settings").$type<Record<string, string | number | boolean>>().notNull().default({}),
    /** SMTP password, or WhatsApp access token (+ app secret) as encrypted JSON. */
    encryptedSecret: text("encrypted_secret").notNull(),
    /** WhatsApp webhook verify token (random; shown to the client for Meta's setup). */
    verifyToken: text("verify_token"),
    lastError: text("last_error"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    /** WhatsApp (QR): the team member whose number this is (one number each; null = the account's shared line). */
    ownerUserId: uuid("owner_user_id").references(() => profiles.id, { onDelete: "set null" }),
    /** WhatsApp (QR): the account's default number (exactly one while it has any), used when nothing else picks one. */
    isDefault: boolean("is_default").notNull().default(false),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "messaging_channels_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("messaging_channels_id_sub_account_key").on(t.id, t.subAccountId),
    // One email / WhatsApp API / mailbox / chat widget per account; WhatsApp (QR) may have several numbers.
    uniqueIndex("messaging_channels_one_per_kind").on(t.subAccountId, t.kind).where(sql`${t.kind} <> 'whatsapp_qr'`),
    uniqueIndex("messaging_channels_qr_owner_key").on(t.subAccountId, t.ownerUserId).where(sql`${t.kind} = 'whatsapp_qr' and ${t.ownerUserId} is not null`),
    uniqueIndex("messaging_channels_qr_default_key").on(t.subAccountId).where(sql`${t.kind} = 'whatsapp_qr' and ${t.isDefault}`),
    uniqueIndex("messaging_channels_qr_phone_key").on(t.subAccountId, t.address).where(sql`${t.kind} = 'whatsapp_qr' and ${t.settings} ->> 'status' = 'connected'`),
    check("messaging_channels_default_check", sql`not ${t.isDefault} or ${t.kind} = 'whatsapp_qr'`),
    check("messaging_channels_owner_check", sql`${t.ownerUserId} is null or ${t.kind} = 'whatsapp_qr'`),
    check("messaging_channels_kind_check", sql`${t.kind} in ('email', 'whatsapp', 'whatsapp_qr', 'imap', 'chat')`),
  ],
);

/** One thread per contact, across channels. */
export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    contactId: uuid("contact_id").notNull(),
    status: text("status").notNull().default("open"),
    unreadCount: integer("unread_count").notNull().default(0),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }).notNull().defaultNow(),
    lastMessagePreview: text("last_message_preview"),
    /** Last time the contact wrote on WhatsApp (replies are free-form for 24 hours after). */
    lastInboundWhatsappAt: timestamp("last_inbound_whatsapp_at", { withTimezone: true }),
    assignedUserId: uuid("assigned_user_id").references(() => profiles.id, { onDelete: "set null" }),
    /** Starred by the team (shared, like GoHighLevel's star) to find it again under "Starred". */
    starred: boolean("starred").notNull().default(false),
    /** WhatsApp (QR): the number this contact last wrote to or was written from ("sticky"); replies go from it. */
    whatsappQrChannelId: uuid("whatsapp_qr_channel_id"),
    /**
     * AI replies (docs/CONVERSATIONS.md "AI replies"): null = the AI may reply, "active" = it is replying,
     * "handed_off" = it passed the conversation to the team, "off" = a team member took over or stopped it.
     */
    aiStatus: text("ai_status"),
    /** How many AI replies this conversation has had (the hand-off limit counts these). */
    aiReplies: integer("ai_replies").notNull().default(0),
    /** An incoming message is waiting for an AI reply (since then). */
    aiPendingAt: timestamp("ai_pending_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    // Foreign keys no other index starts with (migration 1506).
    index("conversations_assigned_user_idx").on(t.assignedUserId),
    foreignKey({ name: "conversations_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "conversations_contact_fk", columns: [t.contactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade"),
    unique("conversations_contact_key").on(t.contactId),
    unique("conversations_id_sub_account_key").on(t.id, t.subAccountId),
    check("conversations_status_check", sql`${t.status} in ('open', 'closed')`),
    check("conversations_ai_status_check", sql`${t.aiStatus} is null or ${t.aiStatus} in ('active', 'handed_off', 'off')`),
    index("conversations_inbox_idx").on(t.subAccountId, t.lastMessageAt.desc()),
    index("conversations_assignee_idx").on(t.subAccountId, t.assignedUserId, t.lastMessageAt.desc()),
    index("conversations_starred_idx").on(t.subAccountId, t.lastMessageAt.desc()).where(sql`${t.starred}`),
    index("conversations_qr_channel_idx").on(t.whatsappQrChannelId).where(sql`${t.whatsappQrChannelId} is not null`),
  ],
);

/** An incoming WhatsApp file waiting to be saved (see messages.pendingMedia). */
export type PendingMedia = {
  kind: "image" | "video" | "audio" | "document" | "sticker";
  mimeType: string;
  filename: string | null;
  /** WhatsApp Cloud API media id. */
  mediaId?: string;
  /** WhatsApp (QR): the media message, sealed by the worker (only the worker can open it). */
  raw?: string;
  tries?: number;
  nextAt?: string;
};

/**
 * A Facebook or Instagram message. Inbound: kind "comment" (on a post), "dm" (Messenger / Instagram Direct),
 * "story_reply" or "story_mention" (Instagram). Outbound: "comment_reply" (public reply under a comment),
 * "private_reply" (a DM answering a comment) or "dm". `accountId`: the connected Page / Instagram account;
 * `commentId`: our social_comments row (comments and replies to them); `tries` / `nextAt`: outbound retries.
 */
export type SocialMessageMeta = {
  kind: "comment" | "dm" | "story_reply" | "story_mention" | "comment_reply" | "private_reply";
  accountId: string;
  commentId?: string | null;
  postExternalId?: string | null;
  permalink?: string | null;
  mediaUrl?: string | null;
  tries?: number;
  nextAt?: string | null;
};

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    conversationId: uuid("conversation_id").notNull(),
    direction: text("direction").notNull(),
    channel: text("channel").notNull(),
    subject: text("subject"),
    /** Outgoing email from the inbox: copies (Cc shown to everyone, Bcc not). */
    cc: text("cc").array(),
    bcc: text("bcc").array(),
    body: text("body").notNull(),
    status: text("status").notNull().default("sent"),
    providerMessageId: text("provider_message_id"),
    error: text("error"),
    /** Built-in email: when the recipient first opened the email and first clicked a link in it (Amazon SES events). */
    openedAt: timestamp("opened_at", { withTimezone: true }),
    clickedAt: timestamp("clicked_at", { withTimezone: true }),
    /**
     * Built-in email sent by an automation: the automation and its "Send email" step, and the email template the step
     * started from (set by app.workflow_email_source). "Email opened or link clicked" triggers can filter by them.
     */
    workflowId: uuid("workflow_id"),
    workflowStepId: text("workflow_step_id"),
    emailTemplateId: uuid("email_template_id"),
    sentBy: uuid("sent_by").references(() => profiles.id, { onDelete: "set null" }),
    /** Files sent with the message: [{ path, name, size, type }] in the private "attachments" bucket (path starts with the sub-account id). */
    attachments: jsonb("attachments").$type<MessageAttachment[]>().notNull().default([]),
    /** Where an outbound message came from when no one sent it from the app: "mailbox" = sent from the connected mailbox itself (its Sent folder); "ai" = an AI reply. */
    origin: text("origin"),
    /** "Send later": when a scheduled message goes out (status "scheduled" until then; "cancelled" if called off). */
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }),
    /** A scheduled WhatsApp template send: { name, language, params, header, urlButtons }. */
    template: jsonb("template").$type<{ name: string; language: string; params: string[]; header: string | null; urlButtons: { index: number; param: string }[] }>(),
    /**
     * An incoming WhatsApp photo, video, voice note or document that is still to be saved into "attachments" (by the
     * every-minute tick): { kind, mimeType, filename, mediaId (Cloud API) | raw (QR: sealed by the worker), tries, nextAt }.
     */
    pendingMedia: jsonb("pending_media").$type<PendingMedia>(),
    /** WhatsApp (QR): the number it came in on or went out from (before sending: the number picked for it, if any). */
    messagingChannelId: uuid("messaging_channel_id"),
    /** Facebook / Instagram: what the message is (a comment, a reply to one, a DM…) and which account and comment it belongs to. */
    social: jsonb("social").$type<SocialMessageMeta>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "messages_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "messages_conversation_fk", columns: [t.conversationId, t.subAccountId], foreignColumns: [conversations.id, conversations.subAccountId] }).onDelete("cascade"),
    unique("messages_provider_id_key").on(t.channel, t.providerMessageId),
    check("messages_direction_check", sql`${t.direction} in ('inbound', 'outbound', 'note')`),
    check("messages_channel_check", sql`${t.channel} in ('email', 'whatsapp', 'whatsapp_qr', 'note', 'chat', 'facebook', 'instagram')`),
    check("messages_social_check", sql`(${t.social} is null or (jsonb_typeof(${t.social}) = 'object' and pg_column_size(${t.social}) <= 2000)) and ((${t.channel} in ('facebook', 'instagram')) = (${t.social} is not null) or ${t.direction} = 'note')`),
    check("messages_status_check", sql`${t.status} in ('queued', 'sent', 'delivered', 'read', 'failed', 'received', 'scheduled', 'cancelled')`),
    check("messages_scheduled_check", sql`(${t.status} = 'scheduled') <= (${t.scheduledFor} is not null)`),
    check("messages_origin_check", sql`${t.origin} is null or ${t.origin} in ('mailbox', 'ai')`),
    index("messages_conversation_idx").on(t.conversationId, t.createdAt),
    // Per-account counts by date (dashboard and reports: messages sent and received).
    index("messages_sub_account_created_idx").on(t.subAccountId, t.createdAt),
    index("messages_scheduled_idx").on(t.scheduledFor).where(sql`${t.status} = 'scheduled'`),
    index("messages_pending_media_idx").on(t.createdAt).where(sql`${t.pendingMedia} is not null`),
    index("messages_chat_inbound_idx").on(t.subAccountId, t.createdAt).where(sql`${t.channel} = 'chat' and ${t.direction} = 'inbound'`),
    index("messages_channel_idx").on(t.messagingChannelId).where(sql`${t.messagingChannelId} is not null`),
  ],
);

/**
 * WhatsApp (QR) login sessions, kept by the always-on worker (apps/worker): the WhatsApp Web
 * credentials and signal keys for each QR channel, encrypted with APP_ENCRYPTION_KEY. Only the
 * server (app_service) reads or writes them, through app.wa_auth_* functions.
 */
export const whatsappQrAuth = pgTable(
  "whatsapp_qr_auth",
  {
    ...tenantColumns,
    channelId: uuid("channel_id")
      .notNull()
      .references(() => messagingChannels.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    encryptedValue: text("encrypted_value").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.channelId, t.key] }),
    foreignKey({ name: "whatsapp_qr_auth_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
  ],
);

export type TemplateButton = { type: "QUICK_REPLY" | "URL" | "PHONE_NUMBER"; text: string; url?: string; phone?: string; example?: string };

/**
 * Folders on the WhatsApp templates page: they only organise templates in the app (nothing changes at Meta), nest 5 levels
 * at most (app.wa_template_folder_check), like the Automations folders. A template in no folder is at the top level.
 */
export const whatsappTemplateFolders = pgTable(
  "whatsapp_template_folders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    parentId: uuid("parent_id"),
    name: text("name").notNull(),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "whatsapp_template_folders_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("whatsapp_template_folders_id_sub_account_key").on(t.id, t.subAccountId),
    foreignKey({ name: "whatsapp_template_folders_parent_fk", columns: [t.parentId, t.subAccountId], foreignColumns: [t.id, t.subAccountId] }),
    check("whatsapp_template_folders_name_check", sql`char_length(${t.name}) between 1 and 40 and ${t.name} = btrim(${t.name})`),
    check("whatsapp_template_folders_parent_check", sql`${t.parentId} is null or ${t.parentId} <> ${t.id}`),
    uniqueIndex("whatsapp_template_folders_name_key").on(t.subAccountId, sql`coalesce(${t.parentId}, '00000000-0000-0000-0000-000000000000'::uuid)`, sql`lower(${t.name})`),
  ],
);

/**
 * WhatsApp message templates (official Cloud API) for a client's WhatsApp Business Account.
 * Written in the app and submitted to Meta, or brought in by a Refresh from Meta. Meta's review
 * result (status, rejection reason) is only set by the server (app.wa_template_* functions).
 */
export const whatsappTemplates = pgTable(
  "whatsapp_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    name: text("name").notNull(),
    language: text("language").notNull().default("en"),
    category: text("category").notNull().default("UTILITY"),
    /** Optional text header (may have one {{1}} variable). */
    headerText: text("header_text"),
    headerExample: text("header_example"),
    /** Body with {{1}}, {{2}}… variables; one sample value per variable (Meta needs them to review). */
    body: text("body").notNull().default(""),
    bodyExamples: jsonb("body_examples").$type<string[]>().notNull().default([]),
    footer: text("footer"),
    buttons: jsonb("buttons").$type<TemplateButton[]>().notNull().default([]),
    status: text("status").notNull().default("draft"),
    metaId: text("meta_id"),
    rejectionReason: text("rejection_reason"),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    /** Its folder on the templates page (null: the top level). Moved with app.wa_template_set_folder. */
    folderId: uuid("folder_id"),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "whatsapp_templates_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("whatsapp_templates_name_key").on(t.subAccountId, t.name, t.language),
    check("whatsapp_templates_status_check", sql`${t.status} in ('draft', 'pending', 'approved', 'rejected', 'paused', 'disabled')`),
    check("whatsapp_templates_category_check", sql`${t.category} in ('MARKETING', 'UTILITY', 'AUTHENTICATION')`),
    check("whatsapp_templates_name_check", sql`${t.name} ~ '^[a-z0-9_]+$' and length(${t.name}) <= 512`),
    foreignKey({ name: "whatsapp_templates_folder_fk", columns: [t.folderId, t.subAccountId], foreignColumns: [whatsappTemplateFolders.id, whatsappTemplateFolders.subAccountId] }),
    index("whatsapp_templates_folder_idx").on(t.subAccountId, t.folderId),
  ],
);

/**
 * Snippets: saved replies the team inserts into a conversation (docs/CONVERSATIONS.md "Snippets"). Merge fields
 * ({{contact.first_name}}, {{custom_values.*}}, {{user.name}}) are filled for the conversation's contact when inserted.
 */
export const messageSnippets = pgTable(
  "message_snippets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    name: text("name").notNull(),
    /** Used as the email subject when the email has none yet. */
    subject: text("subject").notNull().default(""),
    body: text("body").notNull(),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "message_snippets_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("message_snippets_sub_idx").on(t.subAccountId, t.name),
    check("message_snippets_name_check", sql`length(btrim(${t.name})) between 1 and 80`),
    check("message_snippets_subject_check", sql`length(${t.subject}) <= 200`),
    check("message_snippets_body_check", sql`length(btrim(${t.body})) between 1 and 5000`),
  ],
);

/**
 * AI replies (docs/CONVERSATIONS.md "AI replies"): one row per client account. The AI answers website chat and
 * WhatsApp messages with the account's own AI key, and hands the conversation to the team when it can't help.
 */
export const conversationAi = pgTable(
  "conversation_ai",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    enabled: boolean("enabled").notNull().default(false),
    /** Which channels it answers: chat, whatsapp, whatsapp_qr. */
    channels: text("channels").array().notNull().default(sql`'{chat}'::text[]`),
    /** What the assistant calls itself. */
    name: text("name").notNull().default(""),
    /** Its job and tone (what to help with, what to aim for). */
    instructions: text("instructions").notNull().default(""),
    /** The facts it may use: services, prices, hours, links, FAQs. */
    knowledge: text("knowledge").notNull().default(""),
    handoffMessage: text("handoff_message").notNull().default(""),
    /** After this many AI replies in one conversation, it goes to the team. */
    maxReplies: integer("max_replies").notNull().default(10),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "conversation_ai_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("conversation_ai_sub_account_key").on(t.subAccountId),
    check("conversation_ai_channels_check", sql`${t.channels} <@ array['chat', 'whatsapp', 'whatsapp_qr']::text[]`),
    check("conversation_ai_lengths_check", sql`length(${t.name}) <= 60 and length(${t.instructions}) <= 4000 and length(${t.knowledge}) <= 20000 and length(${t.handoffMessage}) <= 500`),
    check("conversation_ai_max_replies_check", sql`${t.maxReplies} between 1 and 50`),
  ],
);
