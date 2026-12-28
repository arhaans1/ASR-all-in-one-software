import { assertNoPlaceholders } from "./placeholders";
import { contacts, conversations, messages, messagingChannels, profiles, whatsappTemplates, type UserTx } from "@asr/db";
import { and, asc, desc, eq, ilike, isNull, or, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { decryptSecret, encryptSecret } from "./ai";
import { agencyOtpSendersFor, applyOtpTemplateEvents } from "./agency-otp";
import { isPermissionDenied, UserFacingError } from "./errors";
import { getEmailSignature, withSignature } from "./email-signature";
import { qrRecipient, workerClient } from "./whatsapp-qr";
import { fillTemplate, templateVariables } from "./whatsapp-template-schema";
import { applyTemplateUpdates, checkWhatsAppBusinessAccount } from "./whatsapp-templates";
import {
  ChannelError,
  parseWhatsAppWebhook,
  sendWhatsAppTemplate,
  sendWhatsAppMedia,
  sendWhatsAppText,
  smtpTransport,
  verifyMetaSignature,
  verifyWhatsApp,
  verifyWhatsAppBusinessAccount,
  type SmtpSettings,
  type TransportFactory,
  type WhatsAppWebhook,
  logWhatsAppStatuses,
  type RawWhatsAppStatus,
} from "./messaging-providers";
import { assertWithinMeter, recordUsage } from "./plans";
import { zonedTimeToUtc } from "./availability";
import type { EmailDesign } from "./email-design";
import { attachmentListInput, type MailAttachment, type MediaLink, type MessageAttachment } from "./attachments";
import { builtinEmailReady, deliverEmail, getEmailSettings, setEmailProvider, type EmailDeps } from "./email-service";
import { deliverSocialMessage, socialCommentForReply, socialDmTarget, socialTextLimit, socialThreadState } from "./social-engage";
import { descNullsLast } from "./sql-order";
import { notifyNoteMentions } from "./note-mentions";

export type ChannelKind = "email" | "whatsapp" | "whatsapp_qr" | "imap" | "chat";
type Scope = { agencyId: string; subAccountId: string; userId: string };

// ── Channels (admins) ─────────────────────────────────────────────────────────────────

export const emailChannelInput = z.object({
  address: z.email("Enter the address emails come from").max(200),
  displayName: z.string().trim().max(100).nullable(),
  host: z.string().trim().min(3, "Enter the SMTP server").max(200).regex(/^[a-z0-9.-]+$/i, "Enter a server name like smtp.gmail.com"),
  port: z.coerce.number().int().min(1).max(65535),
  user: z.string().trim().min(1, "Enter the SMTP username").max(200),
  password: z.string().min(1, "Enter the SMTP password").max(500),
});

export const whatsappChannelInput = z.object({
  phoneNumberId: z.string().trim().regex(/^\d{6,30}$/, "The phone number ID is a long number from Meta's WhatsApp setup page"),
  accessToken: z.string().trim().min(20, "Paste the permanent access token").max(1000),
  appSecret: z.string().trim().min(16, "Paste the Meta app secret").max(200),
  /** Needed for message templates (create, submit, refresh). */
  wabaId: z.union([z.literal(""), z.string().trim().regex(/^\d{6,30}$/, "The WhatsApp Business Account ID is a long number from WhatsApp Manager")]).optional(),
});

export async function listChannels(tx: UserTx, subAccountId: string) {
  return tx
    .select({
      id: messagingChannels.id,
      kind: messagingChannels.kind,
      address: messagingChannels.address,
      displayName: messagingChannels.displayName,
      verifyToken: messagingChannels.verifyToken,
      lastError: messagingChannels.lastError,
      settings: messagingChannels.settings,
      ownerUserId: messagingChannels.ownerUserId,
      isDefault: messagingChannels.isDefault,
    })
    .from(messagingChannels)
    .where(eq(messagingChannels.subAccountId, subAccountId))
    .orderBy(desc(messagingChannels.isDefault), asc(messagingChannels.createdAt));
}

/**
 * Whether email can be sent from this account, as `sendMessage` decides it: built-in email (the
 * default, no channel row) once the service is set up, or the account's own SMTP channel.
 */
export async function canSendEmail(tx: UserTx, subAccountId: string, channels?: { kind: string }[]): Promise<boolean> {
  // In a savepoint: people who can't read email settings get "no", and the page's transaction carries on.
  const settings = await tx.transaction((sp) => getEmailSettings(sp as unknown as UserTx, subAccountId)).catch(() => null);
  if (!settings) return false;
  if (settings.provider !== "custom_smtp") return builtinEmailReady();
  return (channels ?? (await listChannels(tx, subAccountId))).some((c) => c.kind === "email");
}

/** The partial unique index on (sub_account_id, kind): one of each kind per account, except WhatsApp (QR). */
export const ONE_PER_KIND = sql`kind <> 'whatsapp_qr'`;

async function saveChannel(tx: UserTx, scope: Scope, kind: ChannelKind, values: { address: string; displayName: string | null; settings: Record<string, string | number | boolean>; encryptedSecret: string; verifyToken: string | null }) {
  try {
    await tx
      .insert(messagingChannels)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, kind, createdBy: scope.userId, lastError: null, ...values })
      .onConflictDoUpdate({ target: [messagingChannels.subAccountId, messagingChannels.kind], targetWhere: ONE_PER_KIND, set: { ...values, lastError: null } });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can connect channels.");
    throw error;
  }
}

export async function connectEmailChannel(tx: UserTx, scope: Scope, input: z.input<typeof emailChannelInput>, transport: TransportFactory = smtpTransport) {
  const d = emailChannelInput.parse(input);
  const settings: SmtpSettings = { host: d.host, port: d.port, secure: d.port === 465, user: d.user };
  try {
    await transport(settings, d.password).verify();
  } catch (error) {
    throw new UserFacingError(`Couldn't sign in to the mail server: ${(error as Error).message?.slice(0, 160) ?? "unknown error"}`);
  }
  await saveChannel(tx, scope, "email", { address: d.address.toLowerCase(), displayName: d.displayName || null, settings, encryptedSecret: encryptSecret(d.password), verifyToken: null });
  // Connecting a mailbox means "send from it" (switch back under Email services).
  await setEmailProvider(tx, scope.subAccountId, "custom_smtp");
}

export async function connectWhatsAppChannel(tx: UserTx, scope: Scope, input: z.input<typeof whatsappChannelInput>, f: typeof fetch = fetch) {
  const d = whatsappChannelInput.parse(input);
  let display: string;
  try {
    display = await verifyWhatsApp(d.phoneNumberId, d.accessToken, f);
    if (d.wabaId) await verifyWhatsAppBusinessAccount(d.wabaId, d.accessToken, f);
  } catch (error) {
    throw new UserFacingError(error instanceof ChannelError ? `WhatsApp rejected these details: ${error.message}` : "Couldn't reach WhatsApp. Try again in a minute.");
  }
  await saveChannel(tx, scope, "whatsapp", {
    address: display,
    displayName: null,
    settings: d.wabaId ? { phoneNumberId: d.phoneNumberId, wabaId: d.wabaId } : { phoneNumberId: d.phoneNumberId },
    encryptedSecret: encryptSecret(JSON.stringify({ accessToken: d.accessToken, appSecret: d.appSecret })),
    verifyToken: randomBytes(18).toString("base64url"),
  });
}

/** Saves a messaging channel as the signed-in admin (also used by WhatsApp Embedded Signup). */
export const saveMessagingChannel = saveChannel;

/** Adds (or changes) the WhatsApp Business Account ID on the API connection, after checking it with Meta. */
export async function setWhatsAppBusinessAccount(userTx: UserTx, serviceCheck: (wabaId: string) => Promise<string>, subAccountId: string, wabaId: string) {
  const id = wabaId.trim();
  const name = await serviceCheck(id);
  const rows = await userTx
    .update(messagingChannels)
    .set({ settings: sql`${messagingChannels.settings} || jsonb_build_object('wabaId', ${id}::text)` })
    .where(and(eq(messagingChannels.subAccountId, subAccountId), eq(messagingChannels.kind, "whatsapp")))
    .returning({ id: messagingChannels.id });
  if (!rows.length) throw new UserFacingError("Only admins can change channels.");
  return name;
}
export { checkWhatsAppBusinessAccount };

export async function disconnectChannel(tx: UserTx, subAccountId: string, kind: Exclude<ChannelKind, "whatsapp_qr">) {
  await tx.delete(messagingChannels).where(and(eq(messagingChannels.subAccountId, subAccountId), eq(messagingChannels.kind, kind)));
  if (kind === "email") await setEmailProvider(tx, subAccountId, "builtin_ses");
}

// ── Inbox ───────────────────────────────────────────────────────────────────────────────

const assigneeName = sql<string | null>`(select coalesce(nullif(p.full_name, ''), p.email) from ${profiles} p where p.id = ${conversations.assignedUserId})`;
const contactName = sql<string>`coalesce(nullif(trim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), ''), ${contacts.email}, ${contacts.phone}, 'Unknown')`;

export type ConversationFilter = "open" | "closed" | "unread" | "starred" | "mine" | "unassigned";

/** Inbox list. "mine" and "unassigned" are open threads assigned to the given user / to nobody. */
/**
 * The inbox's channel filter (docs/CONVERSATIONS.md "Filter by channel"): a conversation shows under a channel when any
 * message in it (not internal notes) went that way. WhatsApp covers the official API and the QR numbers.
 */
export const CONVERSATION_CHANNELS = {
  email: { label: "Email", channels: ["email"] },
  whatsapp: { label: "WhatsApp", channels: ["whatsapp", "whatsapp_qr"] },
  chat: { label: "Website chat", channels: ["chat"] },
  social: { label: "Facebook / Instagram", channels: ["facebook", "instagram"] },
} as const;
export type ConversationChannel = keyof typeof CONVERSATION_CHANNELS;
export const isConversationChannel = (v: unknown): v is ConversationChannel => typeof v === "string" && Object.hasOwn(CONVERSATION_CHANNELS, v);

export async function listConversations(tx: UserTx, subAccountId: string, opts: { q?: string; status?: ConversationFilter; userId?: string; channel?: ConversationChannel } = {}) {
  // Blocked contacts' threads leave the inbox (docs/CONVERSATIONS.md "Blocking a contact"); the contact page still opens them.
  const where = [eq(conversations.subAccountId, subAccountId), isNull(contacts.messagesBlockedAt)];
  if (opts.channel && isConversationChannel(opts.channel)) {
    const kinds = sql.join(CONVERSATION_CHANNELS[opts.channel].channels.map((c) => sql`${c}`), sql`, `);
    where.push(sql`exists (select 1 from ${messages} m where m.conversation_id = ${conversations.id} and m.sub_account_id = ${conversations.subAccountId} and m.channel in (${kinds}))`);
  }
  if (opts.status === "unread") where.push(sql`${conversations.unreadCount} > 0`);
  else if (opts.status === "starred") where.push(eq(conversations.starred, true));
  else if (opts.status === "mine") {
    if (!opts.userId) throw new UserFacingError("Sign in to see your conversations.");
    where.push(eq(conversations.status, "open"), eq(conversations.assignedUserId, opts.userId));
  } else if (opts.status === "unassigned") where.push(eq(conversations.status, "open"), isNull(conversations.assignedUserId));
  else if (opts.status) where.push(eq(conversations.status, opts.status));
  if (opts.q?.trim()) {
    const q = opts.q.trim().replace(/\s+/g, " ");
    const like = `%${q.replace(/[%_\\]/g, "\\$&")}%`;
    // "98450 77777" or "+91-98450-77777" finds +919845077777.
    const digits = q.replace(/[\s\-().+]/g, "");
    const byPhone = /^\d{4,15}$/.test(digits) ? sql`regexp_replace(coalesce(${contacts.phone}, ''), '[^0-9]', '', 'g') like ${`%${digits}%`}` : sql`false`;
    where.push(
      or(
        // "Kavya Iyer": first and last name together.
        sql`concat_ws(' ', ${contacts.firstName}, ${contacts.lastName}) ilike ${like}`,
        ilike(contacts.email, like),
        ilike(contacts.phone, like),
        byPhone,
        ilike(conversations.lastMessagePreview, like),
        // Any message in the thread, not only the latest (scheduled-then-cancelled ones aside).
        sql`exists (select 1 from ${messages} m where m.conversation_id = ${conversations.id} and m.sub_account_id = ${conversations.subAccountId} and m.status is distinct from 'cancelled' and (m.body ilike ${like} or m.subject ilike ${like}))`,
      )!,
    );
  }
  return tx
    .select({
      id: conversations.id,
      contactId: conversations.contactId,
      name: contactName,
      status: conversations.status,
      unreadCount: conversations.unreadCount,
      lastMessageAt: conversations.lastMessageAt,
      lastMessagePreview: conversations.lastMessagePreview,
      /** The channel of the latest message that isn't a note (the inbox row's channel badge), or null. */
      lastChannel: sql<string | null>`(select m.channel from ${messages} m where m.conversation_id = ${conversations.id} and m.sub_account_id = ${conversations.subAccountId} and m.channel <> 'note' order by m.created_at desc limit 1)`,
      assignedUserId: conversations.assignedUserId,
      assignedName: assigneeName,
      starred: conversations.starred,
    })
    .from(conversations)
    .innerJoin(contacts, eq(contacts.id, conversations.contactId))
    .where(and(...where))
    .orderBy(descNullsLast(conversations.lastMessageAt))
    .limit(100);
}

/** How many conversations have something unread: the ones the inbox's Unread filter lists (blocked contacts' left out). */
export async function countUnreadConversations(tx: UserTx, subAccountId: string): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(conversations)
    .innerJoin(contacts, eq(contacts.id, conversations.contactId))
    .where(and(eq(conversations.subAccountId, subAccountId), isNull(contacts.messagesBlockedAt), sql`${conversations.unreadCount} > 0`));
  return row?.n ?? 0;
}

export async function getConversation(tx: UserTx, subAccountId: string, conversationId: string) {
  const [conv] = await tx
    .select({
      id: conversations.id,
      contactId: conversations.contactId,
      status: conversations.status,
      unreadCount: conversations.unreadCount,
      starred: conversations.starred,
      /** AI replies (docs/CONVERSATIONS.md "AI replies"): null, "active", "handed_off" or "off". */
      aiStatus: conversations.aiStatus,
      aiPending: sql<boolean>`${conversations.aiPendingAt} is not null`,
      lastInboundWhatsappAt: conversations.lastInboundWhatsappAt,
      assignedUserId: conversations.assignedUserId,
      assignedName: assigneeName,
      name: contactName,
      email: contacts.email,
      phone: contacts.phone,
      dndChannels: contacts.dndChannels,
      /** WhatsApp (QR): the number this thread sticks to. */
      whatsappQrChannelId: conversations.whatsappQrChannelId,
      contactOwnerId: contacts.ownerUserId,
      /** A WhatsApp group contact (docs/CONVERSATIONS.md "WhatsApp groups"): its id, and the number in it (null when off). */
      waGroupJid: contacts.waGroupJid,
      waGroupChannelId: contacts.waGroupChannelId,
      /** "Block messages from this contact" (docs/CONVERSATIONS.md "Blocking a contact"): when, or null. */
      messagesBlockedAt: contacts.messagesBlockedAt,
    })
    .from(conversations)
    .innerJoin(contacts, eq(contacts.id, conversations.contactId))
    .where(and(eq(conversations.subAccountId, subAccountId), eq(conversations.id, conversationId)));
  if (!conv) return null;
  const thread = await tx
    .select({
      id: messages.id,
      direction: messages.direction,
      channel: messages.channel,
      subject: messages.subject,
      cc: messages.cc,
      bcc: messages.bcc,
      body: messages.body,
      status: messages.status,
      error: messages.error,
      attachments: messages.attachments,
      origin: messages.origin,
      scheduledFor: messages.scheduledFor,
      sentBy: messages.sentBy,
      createdAt: messages.createdAt,
      sentByName: profiles.fullName,
      /** WhatsApp (QR): the number it came in on or went out from. */
      messagingChannelId: messages.messagingChannelId,
      /** Facebook / Instagram: comment, DM, reply… and its account. */
      social: messages.social,
    })
    .from(messages)
    .leftJoin(profiles, eq(profiles.id, messages.sentBy))
    .where(eq(messages.conversationId, conversationId))
    .orderBy(asc(messages.createdAt))
    .limit(500);
  // Facebook / Instagram: who they are on each account, the 24-hour window, and what can be done with each comment.
  const social = thread.some((m) => m.channel === "facebook" || m.channel === "instagram")
    ? await socialThreadState(tx, subAccountId, conv.contactId)
    : { identities: [], comments: {} };
  return { ...conv, messages: thread, social };
}

/** The contact's thread, created if needed (e.g. "Message" on a contact page). */
export async function openConversation(tx: UserTx, scope: Omit<Scope, "userId">, contactId: string) {
  const [row] = await tx
    .insert(conversations)
    .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, contactId })
    .onConflictDoUpdate({ target: conversations.contactId, set: { updatedAt: sql`${conversations.updatedAt}` } })
    .returning({ id: conversations.id });
  return row!.id;
}

/** Assigns a thread to a team member who works in this account (null = unassigned). */
export async function assignConversation(tx: UserTx, subAccountId: string, conversationId: string, userId: string | null) {
  let rows: { id: string }[];
  try {
    rows = await tx
      .update(conversations)
      .set({ assignedUserId: userId })
      .where(and(eq(conversations.subAccountId, subAccountId), eq(conversations.id, conversationId)))
      .returning({ id: conversations.id });
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code === "23514") throw new UserFacingError("That person doesn't work in this account.");
    throw error;
  }
  if (!rows.length) throw new UserFacingError("Conversation not found.");
}

export async function markConversationRead(tx: UserTx, subAccountId: string, conversationId: string) {
  await tx
    .update(conversations)
    .set({ unreadCount: 0 })
    .where(and(eq(conversations.subAccountId, subAccountId), eq(conversations.id, conversationId), sql`${conversations.unreadCount} > 0`));
}

/** "Mark as unread": the thread shows as unread again (bold, with a count) until someone opens it. */
export async function markConversationUnread(tx: UserTx, subAccountId: string, conversationId: string) {
  const rows = await tx
    .update(conversations)
    .set({ unreadCount: sql`greatest(${conversations.unreadCount}, 1)` })
    .where(and(eq(conversations.subAccountId, subAccountId), eq(conversations.id, conversationId)))
    .returning({ id: conversations.id });
  if (!rows.length) throw new UserFacingError("Conversation not found.");
}

/** Stars or unstars a thread for the whole team ("Starred" filter). */
export async function setConversationStarred(tx: UserTx, subAccountId: string, conversationId: string, starred: boolean) {
  const rows = await tx
    .update(conversations)
    .set({ starred: z.boolean().parse(starred) })
    .where(and(eq(conversations.subAccountId, subAccountId), eq(conversations.id, conversationId)))
    .returning({ id: conversations.id });
  if (!rows.length) throw new UserFacingError("Conversation not found.");
}

export async function setConversationStatus(tx: UserTx, subAccountId: string, conversationId: string, status: "open" | "closed") {
  await tx
    .update(conversations)
    .set({ status: z.enum(["open", "closed"]).parse(status) })
    .where(and(eq(conversations.subAccountId, subAccountId), eq(conversations.id, conversationId)));
}

// ── Sending: step 1 as the user (permissions + limits), step 2 on the server ────────────

export const messageInput = z.object({
  channel: z.enum(["email", "whatsapp", "whatsapp_qr", "note", "chat", "facebook", "instagram"]),
  /**
   * Facebook / Instagram: a public reply under a comment, a private reply (a DM answering a comment: once per comment,
   * within 7 days) or a DM (only within 24 hours of their last message). docs/SOCIAL.md.
   */
  social: z.object({ kind: z.enum(["comment_reply", "private_reply", "dm"]), commentId: z.uuid().optional(), accountId: z.uuid().optional() }).optional(),
  /** Files already uploaded to this account's attachments folder. */
  attachments: z.array(z.object({ path: z.string(), name: z.string(), size: z.number(), type: z.string() })).max(10).default([]),
  subject: z.string().trim().max(200).optional(),
  /** Email only: copies, addresses separated by commas, semicolons or spaces (see parseCopies). */
  cc: z.string().trim().max(2_000).optional(),
  bcc: z.string().trim().max(2_000).optional(),
  body: z.string().trim().max(10_000).default(""),
  /** WhatsApp API only: send this approved template (works outside the 24-hour window). */
  template: z
    .object({
      id: z.string().uuid(),
      params: z.array(z.string().trim().max(500)).max(20).default([]),
      header: z.string().trim().max(500).default(""),
      urlButtons: z.array(z.object({ index: z.number().int().min(0).max(9), param: z.string().trim().max(500) })).max(2).default([]),
    })
    .optional(),
  /** "Send later": when to send it (an ISO time with offset, or "YYYY-MM-DDTHH:mm" in the account's time zone with `timezone`). */
  sendAt: z.string().trim().max(40).optional(),
  timezone: z.string().max(64).optional(),
  /** WhatsApp (QR): send from this number (the inbox's number picker). Empty: picked automatically. */
  qrChannelId: z.union([z.literal(""), z.uuid()]).optional(),
  /** Email only: add the sender's own email signature under the message (docs/CONVERSATIONS.md "Email signature"). */
  signature: z.boolean().default(false),
});

export type QueuedMessage = {
  messageId: string;
  subAccountId: string;
  channel: ChannelKind | "facebook" | "instagram";
  to: string;
  /** Email only: copies (Cc shown to everyone, Bcc not). */
  cc?: string[];
  bcc?: string[];
  subject: string | null;
  body: string;
  /** WhatsApp only: send this approved template instead of free text. */
  template?: { name: string; language: string; params: string[]; header?: string | null; urlButtons?: { index: number; param: string }[] };
  /** Email only: extra headers. */
  headers?: Record<string, string>;
  /**
   * Email only: marketing mail (broadcasts, automations) gets the unsubscribe footer and one-click headers. The links open on
   * the account's own working domain (client-origin.ts); `origin` is preferred while it's one. `publicOrigin`: already looked up.
   */
  marketing?: { contactId: string; origin?: string | null; publicOrigin?: string | null };
  /** The files saved with the message (paths in Storage). The sender reads them before delivery: */
  attachments?: MessageAttachment[];
  /** Email: the files' bytes. */
  files?: MailAttachment[];
  /** WhatsApp API: short-lived links to the files. */
  media?: MediaLink[];
  /** Email only: a designed email (merge tags filled), sent as HTML. */
  design?: EmailDesign;
  /** Email only: structured card (details and button). Not stored; the text version stays `body`. */
  presentation?: import("./email-layout").EmailPresentation | null;
  /** The person asked for this message just now (a sign-in link): it goes out even with Do not disturb on. */
  requested?: boolean;
  /** Email only: from the member portal (sign-in links, notices, reminders): the portal's name, logo and colour. */
  portal?: boolean;
  /**
   * WhatsApp (QR): which number to send from (app.whatsapp_qr_route). channelId: this number; userId: this person's
   * number (a booking's team member, or an automation's booked closer); ownerFirst: then the contact owner's number.
   * Otherwise the conversation's number, the contact owner's, the sender's, then the default.
   */
  qr?: { channelId?: string | null; userId?: string | null; ownerFirst?: boolean };
};

/** Cc and Bcc together: at most this many addresses on one email. */
export const EMAIL_COPIES_MAX = 10;

/**
 * Cc / Bcc as typed in the inbox ("a@x.com, b@y.com"): lower-cased, repeats dropped. Throws a readable error for an
 * address that isn't valid or too many of them.
 */
export function parseCopies(raw: string | undefined, label: "Cc" | "Bcc"): string[] {
  const out: string[] = [];
  for (const part of (raw ?? "").split(/[,;\s]+/)) {
    const a = part.trim().replace(/^<|>$/g, "").toLowerCase();
    if (!a) continue;
    if (!z.email().safeParse(a).success) throw new UserFacingError(`${label}: "${part.trim().slice(0, 80)}" isn't a valid email address.`);
    if (!out.includes(a)) out.push(a);
  }
  return out;
}

/** Do not disturb works per channel; both WhatsApp channels count as "whatsapp". */
export const DND_CHANNELS = ["email", "whatsapp"] as const;
export type DndChannel = (typeof DND_CHANNELS)[number];
export const dndChannelOf = (channel: string): DndChannel | null => (channel === "email" ? "email" : channel === "whatsapp" || channel === "whatsapp_qr" ? "whatsapp" : null);
export const dndLabel = (c: DndChannel) => (c === "email" ? "email" : "WhatsApp");

const WHATSAPP_WINDOW_MS = 24 * 3_600_000;

/** "Send later" goes up to this many days ahead. */
export const SCHEDULE_MAX_DAYS = 90;

/** An ISO time with an offset, or "YYYY-MM-DDTHH:mm" read in `tz` (the account's time zone). */
export function parseSendAt(raw: string, tz = "Asia/Kolkata"): Date | null {
  const v = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?([zZ]|[+-]\d{2}:?\d{2})$/.test(v)) {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})$/.exec(v);
  if (!m) return null;
  const [y, mo, d] = m[1]!.split("-").map(Number) as [number, number, number];
  const check = new Date(Date.UTC(y, mo - 1, d));
  const [h, mi] = m[2]!.split(":").map(Number) as [number, number];
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d || h > 23 || mi > 59) return null;
  return zonedTimeToUtc(m[1]!, m[2]!, tz);
}

/** Saves the message (as the user, under RLS) and checks plan limits. Notes are done here. */
export async function queueMessage(tx: UserTx, scope: Scope, conversationId: string, input: z.input<typeof messageInput>): Promise<QueuedMessage | null> {
  const d = messageInput.parse(input);
  const attachments = attachmentListInput(scope.subAccountId).parse(d.attachments);
  if (d.template && d.channel !== "whatsapp") throw new UserFacingError("Templates are for the WhatsApp API channel.");
  if (attachments.length && d.template) throw new UserFacingError("Send files separately from a template.");
  if (!d.template && !d.body && !attachments.length) throw new UserFacingError("Write a message");
  // Copy that was never finished ("[EDIT]", "[Your name]", a template's [bracket placeholders]) never goes out.
  if (d.channel !== "note") assertNoPlaceholders(d.subject, d.body, d.template?.params, d.template?.header);
  if (d.channel === "facebook" || d.channel === "instagram") return queueSocialMessage(tx, scope, conversationId, d.channel, d, attachments.length > 0);
  let template: QueuedMessage["template"];
  if (d.template) {
    const [t] = await tx.select().from(whatsappTemplates).where(and(eq(whatsappTemplates.subAccountId, scope.subAccountId), eq(whatsappTemplates.id, d.template.id)));
    if (!t || t.status !== "approved") throw new UserFacingError("Pick an approved template.");
    const n = templateVariables(t.body).length;
    if (d.template.params.slice(0, n).filter(Boolean).length < n) throw new UserFacingError("Fill in every variable of the template.");
    template = { name: t.name, language: t.language, params: d.template.params.slice(0, n), header: templateVariables(t.headerText).length ? d.template.header || null : null, urlButtons: d.template.urlButtons };
    d.body = [t.headerText ? fillTemplate(t.headerText, [d.template.header]) : null, fillTemplate(t.body, template.params), t.footer].filter(Boolean).join("\n\n");
  }
  let sendAt: Date | null = null;
  if (d.sendAt) {
    if (d.channel === "note") throw new UserFacingError("Notes are saved straight away. Pick email or WhatsApp to send later.");
    if (attachments.length) throw new UserFacingError("Messages with files can't be scheduled yet. Send them now, or schedule the text on its own.");
    sendAt = parseSendAt(d.sendAt, d.timezone);
    if (!sendAt) throw new UserFacingError("Pick a valid date and time to send it.");
    if (sendAt.getTime() < Date.now() + 60_000) throw new UserFacingError("Pick a time at least a minute from now.");
    if (sendAt.getTime() > Date.now() + SCHEDULE_MAX_DAYS * 86_400_000) throw new UserFacingError(`Messages can be scheduled up to ${SCHEDULE_MAX_DAYS} days ahead.`);
  }
  const conv = await getConversation(tx, scope.subAccountId, conversationId);
  if (!conv) throw new UserFacingError("Conversation not found.");
  const dnd = dndChannelOf(d.channel);
  if (dnd && conv.dndChannels.includes(dnd)) {
    throw new UserFacingError(`Do not disturb is on for ${dndLabel(dnd)} for this contact. If they've asked to hear from you again, turn it off on their contact page.`);
  }
  if (d.channel === "email" && d.signature) d.body = withSignature(d.body, await getEmailSignature(tx));
  // A WhatsApp group goes only from the number in it.
  if (conv.waGroupJid && d.channel !== "note") {
    if (d.channel !== "whatsapp_qr") throw new UserFacingError("WhatsApp groups are sent from your linked WhatsApp (QR) number. Pick WhatsApp (QR).");
    if (!conv.waGroupChannelId) throw new UserFacingError("This group is turned off. Turn it on under Conversations → Channels → Groups.");
    d.qrChannelId = conv.waGroupChannelId;
  }
  const qrPick = d.channel === "whatsapp_qr" && d.qrChannelId ? d.qrChannelId : null;
  const cc = d.channel === "email" ? parseCopies(d.cc, "Cc") : [];
  const bcc = d.channel === "email" ? parseCopies(d.bcc, "Bcc").filter((a) => !cc.includes(a)) : [];
  if (cc.length + bcc.length > EMAIL_COPIES_MAX) throw new UserFacingError(`Add up to ${EMAIL_COPIES_MAX} Cc and Bcc addresses in all.`);
  if ((cc.length || bcc.length) && sendAt) throw new UserFacingError("Emails with Cc or Bcc can't be scheduled yet. Send it now, or schedule it without them.");
  const insert = (status: "queued" | "sent" | "scheduled", subject: string | null) =>
    tx
      .insert(messages)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        conversationId,
        direction: d.channel === "note" ? "note" : "outbound",
        channel: d.channel,
        subject,
        body: d.body,
        status,
        sentBy: scope.userId,
        attachments,
        ...(cc.length ? { cc } : {}),
        ...(bcc.length ? { bcc } : {}),
        ...(qrPick ? { messagingChannelId: qrPick } : {}),
        ...(status === "scheduled" ? { scheduledFor: sendAt, template: template ? { ...template, header: template.header ?? null, urlButtons: template.urlButtons ?? [] } : null } : {}),
      })
      .returning({ id: messages.id });
  if (d.channel === "note") {
    const [note] = await insert("sent", null);
    // "@Name" alerts that teammate (docs/CONVERSATIONS.md "Mention a teammate in a note").
    if (note) await notifyNoteMentions(tx, scope.subAccountId, note.id, d.body);
    return null;
  }
  // The website chat widget: the visitor's widget picks the reply up (nothing to deliver).
  if (d.channel === "chat") {
    if (sendAt) throw new UserFacingError("Chat replies go straight away. Pick email or WhatsApp to send later.");
    if (attachments.length) throw new UserFacingError("Files can't be sent in the website chat. Send them by email or WhatsApp.");
    const [chat] = await tx.select({ id: messagingChannels.id }).from(messagingChannels).where(and(eq(messagingChannels.subAccountId, scope.subAccountId), eq(messagingChannels.kind, "chat")));
    if (!chat) throw new UserFacingError("Set up the chat widget under Conversations → Channels first.");
    await insert("sent", null);
    return null;
  }
  // Email goes out with the built-in service unless the client chose their own SMTP.
  const needsChannel = d.channel !== "email" || (await getEmailSettings(tx, scope.subAccountId)).provider === "custom_smtp";
  if (!needsChannel && !builtinEmailReady()) throw new UserFacingError("The built-in email service isn't switched on yet. Connect an email account under Conversations → Channels to send now.");
  const [channel] = needsChannel
    ? await tx
        .select({ id: messagingChannels.id })
        .from(messagingChannels)
        .where(and(eq(messagingChannels.subAccountId, scope.subAccountId), eq(messagingChannels.kind, d.channel), qrPick ? eq(messagingChannels.id, qrPick) : undefined))
        .limit(1)
    : [{ id: null }];
  if (!channel && qrPick) throw new UserFacingError("That WhatsApp number isn't on this account any more. Pick another.");
  if (!channel) throw new UserFacingError(d.channel === "email" ? "Connect an email account under Conversations → Channels first, or switch to the built-in email service." : d.channel === "whatsapp_qr" ? "Link WhatsApp (QR) under Conversations → Channels first." : "Connect WhatsApp under Conversations → Channels first.");
  let to: string;
  let subject: string | null = null;
  if (d.channel === "email") {
    if (!conv.email) throw new UserFacingError("This contact has no email address.");
    to = conv.email;
    if (cc.includes(to.toLowerCase()) || bcc.includes(to.toLowerCase())) throw new UserFacingError("The contact already gets this email. Take their address out of Cc / Bcc.");
    subject = d.subject?.trim() || "Message from us";
  } else if (conv.waGroupJid) {
    to = conv.waGroupJid;
  } else {
    if (!conv.phone || conv.phone.replace(/\D/g, "").length < 8) throw new UserFacingError("This contact has no phone number with a country code.");
    // The official API only allows free text within 24 hours of their last message; a linked (QR) WhatsApp has no such window.
    if (d.channel === "whatsapp" && !template && (!conv.lastInboundWhatsappAt || (sendAt ?? new Date()).getTime() - conv.lastInboundWhatsappAt.getTime() > WHATSAPP_WINDOW_MS)) {
      throw new UserFacingError(
        sendAt
          ? "The 24-hour WhatsApp window will have closed by then. Schedule an approved template instead."
          : "WhatsApp only allows free-form replies within 24 hours of the customer's last message. Send an approved template instead.",
      );
    }
    to = conv.phone;
  }
  const meter = d.channel === "email" ? "email" : "whatsapp";
  // Email is limited when it's sent (built-in sends only, from email_usage); WhatsApp here.
  if (meter !== "email") await assertWithinMeter(tx, scope.agencyId, meter);
  if (sendAt) {
    // Sent by the tick (runScheduledMessages); usage is recorded then.
    await insert("scheduled", subject);
    return null;
  }
  const [row] = await insert("queued", subject);
  await recordUsage(tx, { agencyId: scope.agencyId, subAccountId: scope.subAccountId, meter, metadata: { message_id: row!.id } });
  return { messageId: row!.id, subAccountId: scope.subAccountId, channel: d.channel, to, ...(cc.length ? { cc } : {}), ...(bcc.length ? { bcc } : {}), subject, body: d.body, template, attachments, ...(qrPick ? { qr: { channelId: qrPick } } : {}) };
}

const DAY_MS = 86_400_000;

/** Facebook / Instagram from the inbox: checks Meta's rules as the person (RLS), then saves the message queued. */
async function queueSocialMessage(
  tx: UserTx,
  scope: Scope,
  conversationId: string,
  channel: "facebook" | "instagram",
  d: z.infer<typeof messageInput>,
  hasFiles: boolean,
): Promise<QueuedMessage> {
  if (hasFiles) throw new UserFacingError("Files can't be sent to Facebook or Instagram from here yet.");
  if (d.sendAt) throw new UserFacingError("Facebook and Instagram replies go straight away.");
  if (!d.body) throw new UserFacingError("Write a message");
  const s = d.social;
  if (!s) throw new UserFacingError("Pick a comment to reply to, or send a DM.");
  const [conv] = await tx.select({ contactId: conversations.contactId }).from(conversations).where(and(eq(conversations.subAccountId, scope.subAccountId), eq(conversations.id, conversationId)));
  if (!conv) throw new UserFacingError("Conversation not found.");
  let accountId: string;
  let commentId: string | null = null;
  if (s.kind === "dm") {
    const target = await socialDmTarget(tx, scope.subAccountId, conv.contactId, s.accountId ?? null);
    if (!target || target.platform !== channel) {
      throw new UserFacingError(
        "Facebook and Instagram only allow messages within 24 hours of the person's last message to you. Reply to one of their comments (a private reply works for 7 days), or wait for them to message you.",
      );
    }
    accountId = target.accountId;
  } else {
    const c = s.commentId ? await socialCommentForReply(tx, scope.subAccountId, conv.contactId, s.commentId) : null;
    if (!c || c.platform !== channel) throw new UserFacingError("That comment isn't in this conversation.");
    if (s.kind === "private_reply") {
      if (c.privateReplyMessageId) throw new UserFacingError("A private reply was already sent for this comment (Meta allows one per comment).");
      if (Date.now() - new Date(c.commentedAt).getTime() > 7 * DAY_MS) throw new UserFacingError("Private replies can only be sent within 7 days of the comment.");
    }
    accountId = c.accountId;
    commentId = c.id;
  }
  const limit = socialTextLimit(channel, s.kind);
  if (d.body.length > limit) throw new UserFacingError(`That's too long for ${channel === "facebook" ? "Facebook" : "Instagram"} (up to ${limit} characters).`);
  const [row] = await tx
    .insert(messages)
    .values({
      agencyId: scope.agencyId,
      subAccountId: scope.subAccountId,
      conversationId,
      direction: "outbound",
      channel,
      body: d.body,
      status: "queued",
      sentBy: scope.userId,
      social: { kind: s.kind, accountId, ...(commentId ? { commentId } : {}) },
    })
    .returning({ id: messages.id });
  return { messageId: row!.id, subAccountId: scope.subAccountId, channel, to: "", subject: null, body: d.body };
}

export type ChannelRow = { id: string; kind: ChannelKind; address: string; display_name: string | null; settings: Record<string, unknown>; encrypted_secret: string; verify_token: string | null; sub_account_id: string };

async function channelFor(tx: UserTx, opts: { id?: string; subAccountId?: string; kind?: ChannelKind }): Promise<ChannelRow | null> {
  const [row] = await tx.execute<ChannelRow>(sql`select * from app.get_messaging_channel(${opts.id ?? null}::uuid, ${opts.subAccountId ?? null}::uuid, ${opts.kind ?? null})`);
  return row ?? null;
}

/** Sends a queued message with the client's channel (run withService). Never throws. */
export async function deliverMessage(tx: UserTx, m: QueuedMessage, deps: { fetch?: typeof fetch; transport?: TransportFactory; ses?: EmailDeps["ses"] } = {}): Promise<"sent" | "failed"> {
  // Do not disturb: nothing goes out on that channel, whoever or whatever sent it.
  if (!m.requested) {
    const [d] = await tx.execute<{ dnd: boolean }>(sql`select app.message_dnd(${m.messageId}::uuid) as dnd`);
    if (d?.dnd) {
      const label = dndLabel(dndChannelOf(m.channel) ?? "email");
      await tx.execute(sql`select app.set_message_status(${m.messageId}, 'failed', null, ${`Not sent: Do not disturb is on for ${label}`})`);
      return "failed";
    }
  }
  // Facebook / Instagram: Meta's rules are checked again on the server; busy or rate-limited sends are retried.
  if (m.channel === "facebook" || m.channel === "instagram") return (await deliverSocialMessage(tx, m.messageId, { fetch: deps.fetch })) === "failed" ? "failed" : "sent";
  if (m.channel === "email") {
    if (m.attachments?.length && (m.files?.length ?? 0) < m.attachments.length) {
      await tx.execute(sql`select app.set_message_status(${m.messageId}, 'failed', null, ${"Couldn't read the attached files. Try again."})`);
      return "failed";
    }
    const r = await deliverEmail(tx, { messageId: m.messageId, subAccountId: m.subAccountId, to: m.to, cc: m.cc, bcc: m.bcc, subject: m.subject ?? "", body: m.body, headers: m.headers, marketing: m.marketing, attachments: m.files, design: m.design, presentation: m.presentation, portal: m.portal }, deps);
    await tx.execute(sql`select app.set_message_status(${m.messageId}, ${r.ok ? "sent" : "failed"}, ${r.ok ? r.providerId : null}, ${r.ok ? null : r.error})`);
    return r.ok ? "sent" : "failed";
  }
  if (m.channel === "whatsapp_qr") return deliverWhatsAppQr(tx, m, deps);
  const ch = await channelFor(tx, { subAccountId: m.subAccountId, kind: m.channel });
  const finish = async (status: "sent" | "failed", providerId: string | null, error: string | null) => {
    await tx.execute(sql`select app.set_message_status(${m.messageId}, ${status}, ${providerId}, ${error})`);
    if (ch) await tx.execute(sql`select app.set_channel_error(${ch.id}, ${status === "failed" ? error : null})`);
    return status;
  };
  if (!ch) return finish("failed", null, "Channel not connected");
  // Embedded Signup number still waiting for WhatsApp registration (e.g. display name in Meta's review).
  if (ch.kind === "whatsapp" && ch.settings.registration === "pending") {
    await tx.execute(sql`select app.set_message_status(${m.messageId}, 'failed', null, ${"This WhatsApp number isn't registered with WhatsApp yet. See Conversations → Channels."})`);
    return "failed";
  }
  try {
    const secret = JSON.parse(decryptSecret(ch.encrypted_secret)) as { accessToken: string };
    const phoneId = String(ch.settings.phoneNumberId);
    if (m.attachments?.length) {
      // One WhatsApp message per file; the text goes with the first as its caption.
      if ((m.media?.length ?? 0) < m.attachments.length) return finish("failed", null, "Couldn't read the attached files. Try again.");
      let id = "";
      for (const [i, file] of m.media!.entries()) id = await sendWhatsAppMedia(phoneId, secret.accessToken, m.to, file, i === 0 ? m.body.slice(0, 1024) : "", deps.fetch);
      return finish("sent", id, null);
    }
    const id = m.template
      ? await sendWhatsAppTemplate(phoneId, secret.accessToken, m.to, m.template, deps.fetch)
      : await sendWhatsAppText(phoneId, secret.accessToken, m.to, m.body, deps.fetch);
    return finish("sent", id, null);
  } catch (error) {
    console.error("message delivery failed", error);
    return finish("failed", null, friendlySendError(error));
  }
}

function friendlySendError(error: unknown) {
  const text = (error as Error).message ?? "";
  return /fetch failed|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|getaddrinfo/i.test(text) ? "Couldn't reach WhatsApp. Try again in a minute." : text.slice(0, 300) || "Sending failed";
}

type QrRoute = { channel_id: string | null; default_id: string | null; default_linked: boolean };

/**
 * WhatsApp (QR): sends from the first linked number that fits (app.whatsapp_qr_route: the picked number, the booked
 * team member's, the conversation's, the contact owner's, the sender's, the default). If that send fails, the default
 * number tries once ("include all failures"). The message keeps the number it went from; the conversation sticks to it.
 */
async function deliverWhatsAppQr(tx: UserTx, m: QueuedMessage, deps: { fetch?: typeof fetch }): Promise<"sent" | "failed"> {
  const status = (s: "sent" | "failed", providerId: string | null, error: string | null) => tx.execute(sql`select app.set_message_status(${m.messageId}, ${s}, ${providerId}, ${error})`);
  // A WhatsApp group: only the number in the group can post there (no other number, no default).
  const [group] = await tx.execute<{ jid: string; channel_id: string | null }>(sql`select * from app.wa_group_target(${m.messageId}::uuid)`);
  if (group) {
    if (!group.channel_id) {
      await status("failed", null, "This WhatsApp group is turned off. Turn it on under Conversations → Channels → Groups.");
      return "failed";
    }
    m = { ...m, to: group.jid };
  }
  const [r] = group
    ? [null]
    : await tx.execute<QrRoute>(
        sql`select * from app.whatsapp_qr_route(${m.messageId}::uuid, ${m.qr?.channelId || null}::uuid, ${m.qr?.userId || null}::uuid, ${m.qr?.ownerFirst ?? false})`,
      );
  // Nothing linked fits: the default still gets a try (its status may be out of date; the worker knows).
  const first = group ? group.channel_id : (r?.channel_id ?? r?.default_id ?? null);
  const tries = [first, !group && r?.default_linked && r.default_id !== first ? r.default_id : null].filter((id): id is string => !!id);
  if (!tries.length) {
    await status("failed", null, "No WhatsApp (QR) number is linked. Scan the QR code under Conversations → Channels.");
    return "failed";
  }
  if (m.attachments?.length && (m.media?.length ?? 0) < m.attachments.length) {
    await status("failed", null, "Couldn't read the attached files. Try again.");
    return "failed";
  }
  let lastError = "Sending failed";
  for (const id of tries) {
    try {
      const worker = workerClient(deps.fetch);
      // A number saved without a +country code gets the line's country (picked when it was linked).
      const to = m.to.trim().startsWith("+") ? m.to : qrRecipient(m.to, (await channelFor(tx, { id }))?.settings.country);
      const { id: providerId } = m.attachments?.length ? await worker.sendFiles(id, to, m.body.slice(0, 1024), m.media!) : await worker.send(id, to, m.body);
      await tx.execute(sql`select app.whatsapp_qr_used(${m.messageId}::uuid, ${id}::uuid, true)`);
      await tx.execute(sql`select app.set_channel_error(${id}, null)`);
      await status("sent", providerId, null);
      return "sent";
    } catch (error) {
      console.error("WhatsApp (QR) send failed", error instanceof Error ? error.message : "error");
      lastError = friendlySendError(error);
      await tx.execute(sql`select app.whatsapp_qr_used(${m.messageId}::uuid, ${id}::uuid, false)`);
      await tx.execute(sql`select app.set_channel_error(${id}, ${lastError})`);
    }
  }
  const rescan = /scan/i.test(lastError) ? "" : " If the phone was unlinked, scan its QR code again under Conversations → Channels.";
  await status("failed", null, `${lastError}${tries.length > 1 ? " (the default number couldn't send it either)" : ""}${rescan}`.slice(0, 500));
  return "failed";
}

// ── WhatsApp webhooks (run withService) ─────────────────────────────────────────────────

/** Meta's one-time webhook check: echo the challenge if the verify token matches. */
export async function whatsappChallenge(tx: UserTx, channelId: string, mode: string | null, token: string | null): Promise<boolean> {
  if (mode !== "subscribe" || !token || !/^[0-9a-f-]{36}$/i.test(channelId)) return false;
  const ch = await channelFor(tx, { id: channelId });
  return !!ch && ch.kind === "whatsapp" && ch.verify_token === token;
}

/**
 * The app secret that signs a WhatsApp channel's webhooks: the client's own app (manual setup), or ASR's
 * Meta app for numbers connected with Embedded Signup (META_APP_SECRET).
 */
export function whatsappAppSecret(ch: Pick<ChannelRow, "settings" | "encrypted_secret">): string | null {
  if (ch.settings.mode === "embedded") return process.env.META_APP_SECRET || null;
  return (JSON.parse(decryptSecret(ch.encrypted_secret)) as { appSecret?: string }).appSecret ?? null;
}

/** Stores a channel's incoming messages, receipts and template reviews (signature already checked). */
export async function applyWhatsAppEvents(tx: UserTx, ch: Pick<ChannelRow, "id" | "sub_account_id">, parsed: WhatsAppWebhook) {
  for (const m of parsed.messages) {
    await tx.execute(sql`select app.record_inbound_message(${ch.id}, ${m.from}, ${m.name}, ${m.body}, ${m.id})`);
    // The file itself is saved by the tick (runInboundMedia).
    if (m.media) await tx.execute(sql`select app.set_inbound_media(${ch.id}::uuid, ${m.id}, ${JSON.stringify({ kind: m.media.kind, mimeType: m.media.mimeType, filename: m.media.filename, mediaId: m.media.mediaId })}::jsonb)`);
  }
  for (const s of parsed.statuses) {
    await tx.execute(sql`select app.update_message_status('whatsapp', ${s.id}, ${s.status}, ${s.error})`);
  }
  await applyTemplateUpdates(tx, ch.sub_account_id, parsed.templates);
  // The setup guide shows the webhook (and, with a real incoming message, Live mode) as working.
  await tx.execute(sql`select app.whatsapp_webhook_seen(${ch.id}::uuid, ${parsed.messages.length > 0})`);
}

/** Incoming messages and delivery receipts. False when the signature doesn't check out. */
export async function handleWhatsAppWebhook(tx: UserTx, channelId: string, rawBody: string, signature: string | null) {
  if (!/^[0-9a-f-]{36}$/i.test(channelId)) return false;
  const ch = await channelFor(tx, { id: channelId });
  if (!ch || ch.kind !== "whatsapp") return false;
  try {
    const secret = whatsappAppSecret(ch);
    if (!secret) return false;
    verifyMetaSignature(secret, rawBody, signature);
  } catch {
    return false;
  }
  let parsed;
  try {
    parsed = parseWhatsAppWebhook(rawBody);
  } catch {
    return false;
  }
  // The number an agency picked for its sign-in codes: their delivery is logged, like on ASR's own webhook.
  const otp = (await agencyOtpSendersFor(tx, String(ch.settings.phoneNumberId ?? ""), null)).filter((o) => o.channel_id === ch.id);
  if (otp.length) {
    const body = JSON.parse(rawBody) as { entry?: { changes?: { value?: { metadata?: { phone_number_id?: string }; statuses?: RawWhatsAppStatus[] } }[] }[] };
    for (const change of (body.entry ?? []).flatMap((e) => e.changes ?? [])) logWhatsAppStatuses(change.value?.metadata?.phone_number_id ?? null, change.value?.statuses, otp.map((o) => o.agency_id));
    await applyOtpTemplateEvents(tx, { wabaId: null, channelId: ch.id }, parsed.templates);
  }
  await applyWhatsAppEvents(tx, ch, parsed);
  return true;
}

// ── Send later ─────────────────────────────────────────────────────────────────────

type ScheduledDue = {
  id: string;
  agency_id: string;
  sub_account_id: string;
  channel: "email" | "whatsapp" | "whatsapp_qr";
  subject: string | null;
  body: string;
  template: QueuedMessage["template"] | null;
  email: string | null;
  phone: string | null;
  last_inbound_whatsapp_at: Date | string | null;
};

/**
 * Sends scheduled messages that are due (every-minute tick, withService). The contact's current email or phone is used;
 * Do not disturb is checked by deliverMessage. A message that can't go out is marked failed with the reason.
 */
export async function runScheduledMessages(
  run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>,
  opts: { limit?: number; deps?: Parameters<typeof deliverMessage>[2] } = {},
): Promise<{ claimed: number; sent: number; failed: number }> {
  const due = await run((tx) => tx.execute<ScheduledDue>(sql`select * from app.messages_scheduled_due(${opts.limit ?? 50})`));
  const out = { claimed: due.length, sent: 0, failed: 0 };
  for (const m of due) {
    const fail = async (error: string) => {
      await run((tx) => tx.execute(sql`select app.set_message_status(${m.id}, 'failed', null, ${error})`));
      out.failed += 1;
    };
    // A WhatsApp group contact has no phone: its group id (the number in the group is checked when it's sent).
    const group = m.channel === "whatsapp_qr" && !m.phone ? (await run((tx) => tx.execute<{ jid: string }>(sql`select jid from app.wa_group_target(${m.id}::uuid)`)))[0]?.jid : null;
    const to = m.channel === "email" ? m.email : (group ?? m.phone);
    if (!to || (m.channel !== "email" && to.replace(/\D/g, "").length < 8)) {
      await fail(m.channel === "email" ? "Not sent: the contact has no email address now." : "Not sent: the contact has no phone number with a country code now.");
      continue;
    }
    const last = m.last_inbound_whatsapp_at ? new Date(m.last_inbound_whatsapp_at).getTime() : 0;
    if (m.channel === "whatsapp" && !m.template && Date.now() - last > WHATSAPP_WINDOW_MS) {
      await fail("Not sent: the 24-hour WhatsApp window had closed. Send an approved template instead.");
      continue;
    }
    try {
      const q: QueuedMessage = { messageId: m.id, subAccountId: m.sub_account_id, channel: m.channel, to, subject: m.subject, body: m.body, template: m.template ?? undefined };
      const r = await run((tx) => deliverMessage(tx, q, opts.deps));
      if (r === "sent") out.sent += 1;
      else out.failed += 1;
    } catch (error) {
      console.error("scheduled message failed", m.id, error instanceof Error ? error.message : "error");
      await fail("Not sent: something went wrong. Try sending it again.");
    }
  }
  return out;
}

/** Calls off a scheduled message (whoever scheduled it, or an admin). */
export async function cancelScheduledMessage(tx: UserTx, messageId: string): Promise<void> {
  const id = z.uuid().parse(messageId);
  const [row] = await tx.execute<{ ok: boolean }>(sql`select app.cancel_scheduled_message(${id}::uuid) as ok`);
  if (!row?.ok) throw new UserFacingError("That message has already gone out, was cancelled, or isn't yours to cancel.");
}
