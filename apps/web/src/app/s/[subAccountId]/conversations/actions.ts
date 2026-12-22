"use server";

import {
  bulkUpdateConversations,
  getConversation,
  deleteConversationMessage,
  deleteConversations,
  setContactMessagesBlocked,
  createAiClient,
  loadReplyContext,
  prepareAiRequest,
  recordAiUsage,
  suggestReply,
  summarizeConversation,
  parseConversationBulkAction,
  saveChatWidget,
  saveConversationAi,
  knowledgeFromPage,
  knowledgeFromUrl,
  type KnowledgeImport,
  setConversationAi,
  type AiReplyChannel,
  listChannels,
  cancelScheduledMessage,
  ATTACHMENT_BUCKET,
  checkUpload,
  newAttachmentPath,
  type MessageAttachment,
  assignConversation,
  connectImapChannel,
  canManage,
  connectEmailChannel,
  createWhatsAppQrChannel,
  UserFacingError,
  canManageQrNumber,
  getWhatsAppQrNumber,
  removeWhatsAppQrChannel,
  setDefaultWhatsAppQr,
  setWhatsAppQrCreateContacts,
  setWhatsAppQrOwner,
  setWhatsAppQrCountry,
  listWhatsAppGroups,
  saveWhatsAppGroups,
  turnOffWhatsAppGroup,
  type WhatsAppGroup,
  isCountryCode,
  whatsappQrConfigured,
  workerClient,
  type WorkerSession,
  connectWhatsAppChannel,
  completeEmbeddedSignup,
  releaseEmbeddedChannel,
  retrySubAccountRegistration,
  deliverMessage,
  disconnectChannel,
  markConversationRead,
  openConversation,
  queueMessage,
  setConversationStatus,
  markConversationUnread,
  setConversationStarred,
  type ChannelKind,
  type Weekday,
  createPaymentRequest,
  type PaymentRequest,
} from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { revalidatePath } from "next/cache";
import QRCode from "qrcode";
import { redirect } from "next/navigation";
import { formText, requestOrigin, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const path = (sub: string) => `/s/${sub}/conversations`;

/** What "Send" did, and the thread's messages afterwards (so the sent message shows without a reload). */
export type SendOutcome = { status: "sent" | "failed" | "noted" | "scheduled"; messages: ThreadMessage[] };
type ThreadMessage = NonNullable<Awaited<ReturnType<typeof getConversation>>>["messages"][number];

export async function sendMessageAction(
  subAccountId: string,
  conversationId: string,
  data: {
    channel: "email" | "whatsapp" | "whatsapp_qr" | "note" | "chat" | "facebook" | "instagram";
    /** Facebook / Instagram: a public reply or private reply to a comment, or a DM inside the 24-hour window. */
    social?: { kind: "comment_reply" | "private_reply" | "dm"; commentId?: string; accountId?: string };
    subject?: string;
    /** Email: Cc / Bcc as typed ("a@x.com, b@y.com"). */
    cc?: string;
    bcc?: string;
    body: string;
    template?: { id: string; params: string[]; header?: string; urlButtons?: { index: number; param: string }[] };
    attachments?: MessageAttachment[];
    /** "Send later": "YYYY-MM-DDTHH:mm" in the account's time zone. */
    sendAt?: string;
    /** WhatsApp (QR): the number picked in the composer ("" = automatic). */
    qrChannelId?: string;
    /** Email: add the sender's own signature under it. */
    signature?: boolean;
  },
): Promise<DataResult<SendOutcome>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "conversations");
    // The thread shows what was just sent straight away (no reload): its messages, read back as the person (RLS).
    const thread = async () => (await asUser((tx) => getConversation(tx, subAccountId, conversationId)))?.messages ?? [];
    const queued = await asUser((tx) =>
      queueMessage(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, conversationId, { ...data, timezone: ctx.subAccount.timezone || "Asia/Kolkata" }),
    );
    if (data.sendAt && data.channel !== "note") {
      revalidatePath(path(subAccountId));
      return { status: "scheduled" as const, messages: await thread() };
    }
    if (queued?.attachments?.length) {
      // Read the files as the signed-in person (storage rules apply): bytes for email, short links for WhatsApp.
      const storage = (await createSupabaseServerClient()).storage.from(ATTACHMENT_BUCKET);
      if (queued.channel === "email") {
        queued.files = [];
        for (const a of queued.attachments) {
          const { data: blob } = await storage.download(a.path);
          if (blob) queued.files.push({ filename: a.name, contentType: a.type, content: Buffer.from(await blob.arrayBuffer()) });
        }
      } else {
        queued.media = [];
        for (const a of queued.attachments) {
          const { data: link } = await storage.createSignedUrl(a.path, 3600);
          if (link?.signedUrl) queued.media.push({ url: link.signedUrl, filename: a.name, contentType: a.type });
        }
      }
    }
    const status = queued ? await withService(getDatabase(), (tx) => deliverMessage(tx, queued)) : "noted";
    revalidatePath(path(subAccountId));
    return { status, messages: await thread() };
  });
}

export async function cancelScheduledAction(subAccountId: string, messageId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "conversations");
    await asUser((tx) => cancelScheduledMessage(tx, messageId));
    revalidatePath(path(subAccountId));
    return null;
  });
}

export async function markReadAction(subAccountId: string, conversationId: string): Promise<void> {
  await requireModule(subAccountId, "conversations");
  await asUser((tx) => markConversationRead(tx, subAccountId, conversationId));
}

export async function markUnreadAction(subAccountId: string, conversationId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "conversations");
    await asUser((tx) => markConversationUnread(tx, subAccountId, conversationId));
    revalidatePath(path(subAccountId));
    return null;
  });
}

export async function setStarredAction(subAccountId: string, conversationId: string, starred: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "conversations");
    await asUser((tx) => setConversationStarred(tx, subAccountId, conversationId, starred));
    revalidatePath(path(subAccountId));
    return null;
  });
}

/** "Block messages from this contact" / "Unblock" (docs/CONVERSATIONS.md "Blocking a contact"). */
export async function setContactBlockedAction(subAccountId: string, contactId: string, blocked: boolean): Promise<DataResult<boolean>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "conversations");
    const changed = await asUser((tx) => setContactMessagesBlocked(tx, contactId, blocked));
    revalidatePath(path(subAccountId), "layout");
    revalidatePath(`/s/${subAccountId}/contacts/${contactId}`);
    return changed;
  });
}

/** "Delete message" (docs/CONVERSATIONS.md "Deleting messages and conversations"): from the app only. */
export async function deleteMessageAction(subAccountId: string, messageId: string): Promise<DataResult<boolean>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "conversations");
    const done = await asUser((tx) => deleteConversationMessage(tx, messageId));
    revalidatePath(path(subAccountId));
    return done;
  });
}

/** "Delete conversation": the thread and its messages, from the app only; the contact stays. */
export async function deleteConversationAction(subAccountId: string, conversationId: string): Promise<DataResult<number>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "conversations");
    const n = await asUser((tx) => deleteConversations(tx, subAccountId, [conversationId]));
    revalidatePath(path(subAccountId));
    return n;
  });
}

export async function setConversationStatusAction(subAccountId: string, conversationId: string, status: "open" | "closed"): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "conversations");
    await asUser((tx) => setConversationStatus(tx, subAccountId, conversationId, status));
    revalidatePath(path(subAccountId));
    return null;
  });
}

export async function openConversationAction(subAccountId: string, contactId: string): Promise<void> {
  const ctx = await requireModule(subAccountId, "conversations");
  const id = await asUser((tx) => openConversation(tx, { agencyId: ctx.agency.id, subAccountId }, contactId));
  redirect(`${path(subAccountId)}?c=${id}`);
}

export async function connectEmailAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "conversations");
    await asUser((tx) =>
      connectEmailChannel(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, {
        address: formText(form, "address"),
        displayName: formText(form, "displayName") || null,
        host: formText(form, "host"),
        port: Number(formText(form, "port") || 465),
        user: formText(form, "user"),
        password: String(form.get("password") ?? ""),
      }),
    );
    revalidatePath(`${path(subAccountId)}/channels`);
    return { message: "Email connected." };
  });
}

export async function connectWhatsAppAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "conversations");
    await asUser((tx) =>
      connectWhatsAppChannel(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, {
        phoneNumberId: formText(form, "phoneNumberId"),
        accessToken: formText(form, "accessToken"),
        appSecret: formText(form, "appSecret"),
        wabaId: formText(form, "wabaId"),
      }),
    );
    revalidatePath(`${path(subAccountId)}/channels`);
    return { message: "WhatsApp connected. Now add the webhook in Meta (below)." };
  });
}

/** Embedded Signup's last step: Meta's code and the chosen business account and number (docs/WHATSAPP.md). */
export async function completeEmbeddedSignupAction(
  subAccountId: string,
  input: { code: string; wabaId: string; phoneNumberId: string | null; coexistence: boolean; pin: string; session?: Record<string, string | number | boolean | null> },
): Promise<DataResult<{ address: string; registered: boolean; pendingReason: string | null }>> {
  return runDataAction(async () => {
    const ctx = await requireChannelAdmin(subAccountId);
    // Not one transaction: the channel is committed as soon as Meta gives us the token, before the slower steps.
    const result = await completeEmbeddedSignup(
      { asUser: (fn) => asUser((tx) => fn(tx)), service: (fn) => withService(getDatabase(), fn) },
      { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId },
      input,
    );
    revalidatePath(`${path(subAccountId)}/channels`);
    return result;
  }, "completeEmbeddedSignup");
}

/**
 * The saved WhatsApp (Cloud API) channel, if any: the connect card polls this after Meta's window finishes, so it
 * shows Connected even when the connect request itself answered slowly, timed out or lost its response.
 */
export async function whatsappChannelStateAction(subAccountId: string): Promise<DataResult<{ connected: boolean; address: string | null; registration: string | null }>> {
  return runDataAction(async () => {
    await requireChannelAdmin(subAccountId);
    const wa = (await asUser((tx) => listChannels(tx, subAccountId))).find((c) => c.kind === "whatsapp");
    if (!wa) return { connected: false, address: null, registration: null };
    revalidatePath(`${path(subAccountId)}/channels`);
    return { connected: true, address: wa.address, registration: ((wa.settings as { registration?: string } | null)?.registration ?? null) };
  }, "whatsappChannelState");
}

/** "Retry registration" for an Embedded Signup number that isn't registered yet (admins; optional 6-digit PIN). */
export async function retryWhatsAppRegistrationAction(subAccountId: string, pin: string): Promise<DataResult<{ registered: boolean; reason: string | null }>> {
  return runDataAction(async () => {
    await requireChannelAdmin(subAccountId);
    if (pin && !/^\d{6}$/.test(pin)) throw new UserFacingError("The PIN is 6 digits.");
    const result = await withService(getDatabase(), (s) => retrySubAccountRegistration(s, subAccountId, { pin: pin || null }));
    revalidatePath(`${path(subAccountId)}/channels`);
    return result;
  }, "retryWhatsAppRegistration");
}

export async function disconnectChannelAction(subAccountId: string, kind: Exclude<ChannelKind, "whatsapp_qr">, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "conversations");
    // A number connected with Embedded Signup: stop ASR's app getting its webhooks first (admins only).
    if (kind === "whatsapp" && canManage(ctx.level)) await withService(getDatabase(), (s) => releaseEmbeddedChannel(s, subAccountId));
    await asUser((tx) => disconnectChannel(tx, subAccountId, kind));
    revalidatePath(`${path(subAccountId)}/channels`);
  });
}

// ── WhatsApp (QR) ───────────────────────────────────────────────────────────────────────

export type QrView = WorkerSession & { qrImage: string | null };

async function qrView(s: WorkerSession): Promise<QrView> {
  return { ...s, qrImage: s.qr ? await QRCode.toDataURL(s.qr, { margin: 1, width: 280, errorCorrectionLevel: "L" }) : null };
}

async function requireChannelAdmin(subAccountId: string) {
  const ctx = await requireModule(subAccountId, "conversations");
  if (!canManage(ctx.level)) throw new UserFacingError("Only admins can connect channels.");
  return ctx;
}

/** A number this person may link, reconnect or remove (their own; admins: any). */
async function manageableQrNumber(subAccountId: string, channelId: string) {
  const ctx = await requireModule(subAccountId, "conversations");
  const n = await asUser((tx) => getWhatsAppQrNumber(tx, subAccountId, channelId));
  if (!n) throw new UserFacingError("That WhatsApp number isn't on this account any more.");
  if (!canManageQrNumber(n, { userId: ctx.userId, admin: canManage(ctx.level) })) throw new UserFacingError("You can link and remove only your own WhatsApp number. Ask an admin to change this one.");
  return { ctx, n };
}

/**
 * Asks the worker for a QR (or the linked number): for an existing number (`channelId`: Scan QR / Reconnect), or a new
 * one for `owner` ("me", a team member's id, or "shared"; only admins add numbers for others or a shared one).
 * `country`: picked on the connect screen; numbers saved without a +country code are sent with it from this line.
 */
export async function linkWhatsAppQrAction(subAccountId: string, target: { channelId: string } | { owner: string }, country?: string): Promise<DataResult<QrView & { channelId: string }>> {
  return runDataAction(async () => {
    if (country !== undefined && !isCountryCode(country)) throw new UserFacingError("Pick the number's country.");
    let id: string;
    if ("channelId" in target) {
      id = (await manageableQrNumber(subAccountId, target.channelId)).n.id;
      if (country) await asUser((tx) => setWhatsAppQrCountry(tx, subAccountId, id, country));
    } else {
      const ctx = await requireModule(subAccountId, "conversations");
      const ownerUserId = target.owner === "me" ? ctx.userId : target.owner === "shared" ? null : target.owner;
      if (ownerUserId !== ctx.userId && !canManage(ctx.level)) throw new UserFacingError("Only admins link numbers for other people. Link your own instead.");
      if (ownerUserId !== null && !/^[0-9a-f-]{36}$/i.test(ownerUserId)) throw new UserFacingError("Pick someone on this account's team.");
      id = await asUser((tx) => createWhatsAppQrChannel(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, { ownerUserId, country }));
    }
    const view = await qrView(await workerClient().start(id));
    if (view.status === "connected" || !("channelId" in target)) revalidatePath(`${path(subAccountId)}/channels`);
    return { ...view, channelId: id };
  });
}

export async function whatsAppQrStatusAction(subAccountId: string, channelId: string): Promise<DataResult<QrView>> {
  return runDataAction(async () => {
    const { n } = await manageableQrNumber(subAccountId, channelId);
    return qrView(await workerClient().status(n.id));
  });
}

/** Unlinks a number from WhatsApp and removes it (its owner or an admin). Its owner and the admins are told. */
export async function unlinkWhatsAppQrAction(subAccountId: string, channelId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const { n } = await manageableQrNumber(subAccountId, channelId);
    if (whatsappQrConfigured()) await workerClient().logout(n.id).catch(() => {}); // the worker may be down; forget it here anyway
    await asUser((tx) => removeWhatsAppQrChannel(tx, subAccountId, n.id));
    revalidatePath(`${path(subAccountId)}/channels`);
  });
}

export async function setDefaultWhatsAppQrAction(subAccountId: string, channelId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireChannelAdmin(subAccountId);
    await asUser((tx) => setDefaultWhatsAppQr(tx, subAccountId, channelId));
    revalidatePath(`${path(subAccountId)}/channels`);
    return { message: "Default number changed." };
  });
}

/** Gives a number to a team member, or makes it the shared line (admins). */
export async function setWhatsAppQrOwnerAction(subAccountId: string, channelId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireChannelAdmin(subAccountId);
    const owner = formText(form, "owner");
    await asUser((tx) => setWhatsAppQrOwner(tx, subAccountId, channelId, owner || null));
    revalidatePath(`${path(subAccountId)}/channels`);
    return { message: "Saved." };
  });
}

/** "Create contacts from unknown numbers" on a number's card (its owner or an admin). */
export async function setWhatsAppQrCreateContactsAction(subAccountId: string, channelId: string, on: boolean, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const { n } = await manageableQrNumber(subAccountId, channelId);
    await asUser((tx) => setWhatsAppQrCreateContacts(tx, n.id, on));
    revalidatePath(`${path(subAccountId)}/channels`);
    return { message: on ? "New senders become contacts." : "Only messages from existing contacts are added." };
  });
}

/** "Groups" on a number card: the groups the linked number is in, fresh from WhatsApp, with which are on. */
export async function listWhatsAppGroupsAction(subAccountId: string, channelId: string): Promise<DataResult<WhatsAppGroup[]>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "conversations");
    return asUser((tx) => listWhatsAppGroups(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, channelId));
  });
}

/** Turns on exactly the ticked groups for the number (each is a contact tagged "wa group"); the rest are turned off. */
export async function saveWhatsAppGroupsAction(subAccountId: string, channelId: string, picks: { jid: string; name: string }[]): Promise<DataResult<{ on: number; off: number }>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "conversations");
    const result = await asUser((tx) => saveWhatsAppGroups(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, channelId, picks));
    revalidatePath(`${path(subAccountId)}/channels`);
    revalidatePath(`/s/${subAccountId}/contacts`);
    return result;
  });
}

/** "Turn off" on a group contact's page. */
export async function turnOffWhatsAppGroupAction(subAccountId: string, contactId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "conversations");
    await asUser((tx) => turnOffWhatsAppGroup(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, contactId));
    revalidatePath(`/s/${subAccountId}/contacts/${contactId}`);
    return { message: "Group turned off. Nothing more is sent to it or recorded from it." };
  });
}

export async function assignConversationAction(subAccountId: string, conversationId: string, userId: string | null): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "conversations");
    if (userId !== null && !/^[0-9a-f-]{36}$/i.test(userId)) throw new UserFacingError("Pick a team member.");
    await asUser((tx) => assignConversation(tx, subAccountId, conversationId, userId));
    revalidatePath(path(subAccountId));
    return null;
  }, "assignConversation");
}

export async function connectImapAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "conversations");
    if (!canManage(ctx.level)) throw new UserFacingError("Only admins can connect a mailbox.");
    await asUser((tx) =>
      connectImapChannel(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, {
        address: formText(form, "address"),
        host: formText(form, "host"),
        port: Number(formText(form, "port") || 993),
        user: formText(form, "user"),
        password: String(form.get("password") ?? ""),
        createContacts: form.get("createContacts") === "on",
      }),
    );
    revalidatePath(`${path(subAccountId)}/channels`);
    return { message: "Mailbox connected. New replies will show up in Conversations within a few minutes." };
  }, "connectImap");
}

/** Uploads one file to this account's attachments folder (as the signed-in person). */
export async function uploadAttachmentAction(subAccountId: string, form: FormData): Promise<DataResult<MessageAttachment>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "conversations");
    const file = form.get("file");
    if (!(file instanceof File)) throw new UserFacingError("Choose a file.");
    checkUpload(file);
    const filePath = newAttachmentPath(subAccountId, file.name);
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.storage.from(ATTACHMENT_BUCKET).upload(filePath, new Uint8Array(await file.arrayBuffer()), { contentType: file.type, upsert: false });
    if (error) {
      console.error("attachment upload failed", error.message);
      throw new UserFacingError("Upload failed. Please try again.");
    }
    return { path: filePath, name: file.name.slice(0, 200), size: file.size, type: file.type };
  }, "uploadAttachment");
}

/** Sets up or changes the website chat widget (admins). */
export async function saveChatWidgetAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "conversations");
    if (!canManage(ctx.level)) throw new UserFacingError("Only admins can set up the chat widget.");
    await asUser((tx) =>
      saveChatWidget(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, {
        enabled: form.get("enabled") === "on",
        title: formText(form, "title"),
        greeting: formText(form, "greeting"),
        color: formText(form, "color") || undefined,
        askPhone: form.get("askPhone") === "on",
        hours: {
          on: form.get("hoursOn") === "on",
          days: form.getAll("hoursDays").map(String) as Weekday[],
          from: formText(form, "hoursFrom") || undefined,
          to: formText(form, "hoursTo") || undefined,
        },
        awayMessage: formText(form, "awayMessage"),
        position: formText(form, "position") === "left" ? "left" : "right",
      }),
    );
    revalidatePath(`${path(subAccountId)}/channels`);
    return { message: "Chat widget saved." };
  }, "saveChatWidget");
}

export async function saveConversationAiAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "conversations");
    if (!canManage(ctx.level)) throw new UserFacingError("Only admins can change AI replies.");
    await asUser((tx) =>
      saveConversationAi(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, {
        enabled: form.get("enabled") === "on",
        channels: form.getAll("channels").map(String) as AiReplyChannel[],
        name: formText(form, "name"),
        instructions: formText(form, "instructions"),
        knowledge: formText(form, "knowledge"),
        handoffMessage: formText(form, "handoffMessage"),
        maxReplies: Number(formText(form, "maxReplies") || 10),
      }),
    );
    revalidatePath(`${path(subAccountId)}/channels`);
    return { message: "AI replies saved." };
  }, "saveConversationAi");
}

/** "Add from a page" in the AI replies dialog: the text of one of the account's pages or of a public web page (admins). */
export async function aiKnowledgeImportAction(subAccountId: string, source: { pageId: string } | { url: string }): Promise<DataResult<KnowledgeImport>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "conversations");
    if (!canManage(ctx.level)) throw new UserFacingError("Only admins can change AI replies.");
    if ("pageId" in source) return asUser((tx) => knowledgeFromPage(tx, subAccountId, source.pageId));
    if (!source.url.trim()) throw new UserFacingError("Paste the page's address first.");
    return knowledgeFromUrl(source.url);
  }, "aiKnowledgeImport");
}

/** "Stop AI" / "Let AI reply" on one conversation. */
export async function setConversationAiAction(subAccountId: string, conversationId: string, on: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "conversations");
    await asUser((tx) => setConversationAi(tx, subAccountId, conversationId, on));
    revalidatePath(path(subAccountId));
    return null;
  }, "setConversationAi");
}

/**
 * "Suggest a reply" (docs/CONVERSATIONS.md): the account's AI drafts a reply from the conversation; nothing is sent.
 * The slow model call runs outside any database transaction, like the page builder's AI.
 */
export async function suggestReplyAction(subAccountId: string, conversationId: string, channel: string | null, instruction: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "conversations");
    const scope = { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId };
    const { context, credential, brand } = await asUser(async (tx) => {
      const context = await loadReplyContext(tx, subAccountId, conversationId, channel && !channel.startsWith("dm:") && channel !== "note" ? channel : undefined);
      return { context, ...(await prepareAiRequest(tx, scope)) };
    });
    const ai = createAiClient(credential);
    const result = await suggestReply(ai, brand, context, instruction.slice(0, 500));
    await asUser((tx) => recordAiUsage(tx, scope, { provider: ai.provider, model: ai.model, feature: "suggest_reply", ...result.usage }));
    return result.text;
  }, "suggestReply");
}

/** "Summarise" (docs/CONVERSATIONS.md): the account's AI sums up the conversation; nothing is saved unless the person adds it as a note. */
export async function summarizeConversationAction(subAccountId: string, conversationId: string): Promise<DataResult<{ summary: string; nextStep: string }>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "conversations");
    const scope = { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId };
    const { context, credential, brand } = await asUser(async (tx) => ({ context: await loadReplyContext(tx, subAccountId, conversationId), ...(await prepareAiRequest(tx, scope)) }));
    const ai = createAiClient(credential);
    const { summary, nextStep, usage } = await summarizeConversation(ai, brand, context);
    await asUser((tx) => recordAiUsage(tx, scope, { provider: ai.provider, model: ai.model, feature: "conversation_summary", ...usage }));
    return { summary, nextStep };
  }, "summarizeConversation");
}

/** Bulk actions on the ticked conversations (docs/CONVERSATIONS.md "Bulk actions"). */
export async function bulkConversationsAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "conversations");
    const ids = form.getAll("ids").map(String);
    if (formText(form, "action") === "delete") {
      const n = await asUser((tx) => deleteConversations(tx, subAccountId, ids));
      return { message: n === 1 ? "1 conversation deleted." : `${n} conversations deleted.` };
    }
    const action = parseConversationBulkAction(formText(form, "action"));
    if (!action) throw new UserFacingError("Choose an action.");
    const n = await asUser((tx) => bulkUpdateConversations(tx, subAccountId, ids, action));
    return { message: n === 1 ? "1 conversation updated." : `${n} conversations updated.` };
  });
  if (result?.ok) revalidatePath(path(subAccountId));
  return result;
}

/**
 * "Request payment" (docs/CONVERSATIONS.md "Request a payment"): a one-line invoice for the conversation's contact,
 * marked sent; the reply box gets a message with its link, to check and send on any channel.
 */
export async function requestPaymentAction(
  subAccountId: string,
  contactId: string,
  input: { description: string; amount: string; gstRate: string },
): Promise<DataResult<PaymentRequest>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "conversations");
    if (ctx.level !== "platform_admin" && !ctx.permissions.includes("payments.manage")) throw new UserFacingError("You need permission to manage payments to request one.");
    const scope = { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId };
    const origin = await requestOrigin();
    const request = await asUser((tx) => createPaymentRequest(tx, scope, contactId, input, origin));
    revalidatePath(`/s/${subAccountId}/payments/documents`);
    return request;
  }, "requestPayment");
}
