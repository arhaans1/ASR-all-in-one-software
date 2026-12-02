"use server";

import {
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
  deliverMessage,
  disconnectChannel,
  markConversationRead,
  openConversation,
  queueMessage,
  setConversationStatus,
  type ChannelKind,
} from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { revalidatePath } from "next/cache";
import QRCode from "qrcode";
import { redirect } from "next/navigation";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const path = (sub: string) => `/s/${sub}/conversations`;

export async function sendMessageAction(
  subAccountId: string,
  conversationId: string,
  data: { channel: "email" | "whatsapp" | "whatsapp_qr" | "note"; subject?: string; body: string; template?: { id: string; params: string[]; header?: string; urlButtons?: { index: number; param: string }[] } },
): Promise<DataResult<"sent" | "failed" | "noted">> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "conversations");
    const queued = await asUser((tx) => queueMessage(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, conversationId, data));
    const result = queued ? await withService(getDatabase(), (tx) => deliverMessage(tx, queued)) : "noted";
    revalidatePath(path(subAccountId));
    return result;
  });
}

export async function markReadAction(subAccountId: string, conversationId: string): Promise<void> {
  await requireModule(subAccountId, "conversations");
  await asUser((tx) => markConversationRead(tx, subAccountId, conversationId));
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

export async function disconnectChannelAction(subAccountId: string, kind: ChannelKind, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "conversations");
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
