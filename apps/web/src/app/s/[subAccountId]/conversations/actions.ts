"use server";

import {
  saveChatWidget,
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
  whatsAppQrChannelId,
  whatsappQrConfigured,
  workerClient,
  type WorkerSession,
  connectWhatsAppChannel,
  completeEmbeddedSignup,
  embeddedNumberTaken,
  releaseEmbeddedChannel,
  deliverMessage,
  disconnectChannel,
  markConversationRead,
  openConversation,
  queueMessage,
  setConversationStatus,
  markConversationUnread,
  setConversationStarred,
  type ChannelKind,
} from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { revalidatePath } from "next/cache";
import QRCode from "qrcode";
import { redirect } from "next/navigation";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const path = (sub: string) => `/s/${sub}/conversations`;

export async function sendMessageAction(
  subAccountId: string,
  conversationId: string,
  data: {
    channel: "email" | "whatsapp" | "whatsapp_qr" | "note" | "chat";
    subject?: string;
    body: string;
    template?: { id: string; params: string[]; header?: string; urlButtons?: { index: number; param: string }[] };
    attachments?: MessageAttachment[];
    /** "Send later": "YYYY-MM-DDTHH:mm" in the account's time zone. */
    sendAt?: string;
  },
): Promise<DataResult<"sent" | "failed" | "noted" | "scheduled">> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "conversations");
    const queued = await asUser((tx) =>
      queueMessage(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, conversationId, { ...data, timezone: ctx.subAccount.timezone || "Asia/Kolkata" }),
    );
    if (data.sendAt && data.channel !== "note") {
      revalidatePath(path(subAccountId));
      return "scheduled" as const;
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
    const result = queued ? await withService(getDatabase(), (tx) => deliverMessage(tx, queued)) : "noted";
    revalidatePath(path(subAccountId));
    return result;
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
  input: { code: string; wabaId: string; phoneNumberId: string; coexistence: boolean; pin: string },
): Promise<DataResult<{ address: string }>> {
  return runDataAction(async () => {
    const ctx = await requireChannelAdmin(subAccountId);
    const result = await asUser((tx) =>
      completeEmbeddedSignup(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, input, {
        numberTaken: (phoneNumberId) => withService(getDatabase(), (s) => embeddedNumberTaken(s, subAccountId, phoneNumberId)),
      }),
    );
    revalidatePath(`${path(subAccountId)}/channels`);
    return result;
  }, "completeEmbeddedSignup");
}

export async function disconnectChannelAction(subAccountId: string, kind: ChannelKind, _: ActionState): Promise<ActionState> {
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

/** Creates the channel if needed and asks the worker for a QR (or the linked number). */
export async function linkWhatsAppQrAction(subAccountId: string): Promise<DataResult<QrView>> {
  return runDataAction(async () => {
    const ctx = await requireChannelAdmin(subAccountId);
    const id = await asUser((tx) => createWhatsAppQrChannel(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }));
    const view = await qrView(await workerClient().start(id));
    if (view.status === "connected") revalidatePath(`${path(subAccountId)}/channels`);
    return view;
  });
}

export async function whatsAppQrStatusAction(subAccountId: string): Promise<DataResult<QrView>> {
  return runDataAction(async () => {
    await requireChannelAdmin(subAccountId);
    const id = await asUser((tx) => whatsAppQrChannelId(tx, subAccountId));
    if (!id) return { status: "disconnected", qr: null, phone: null, error: null, qrImage: null } satisfies QrView;
    return qrView(await workerClient().status(id));
  });
}

export async function unlinkWhatsAppQrAction(subAccountId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireChannelAdmin(subAccountId);
    const id = await asUser((tx) => whatsAppQrChannelId(tx, subAccountId));
    if (id && whatsappQrConfigured()) await workerClient().logout(id).catch(() => {}); // the worker may be down; forget it here anyway
    await asUser((tx) => disconnectChannel(tx, subAccountId, "whatsapp_qr"));
    revalidatePath(`${path(subAccountId)}/channels`);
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
      }),
    );
    revalidatePath(`${path(subAccountId)}/channels`);
    return { message: "Chat widget saved." };
  }, "saveChatWidget");
}
