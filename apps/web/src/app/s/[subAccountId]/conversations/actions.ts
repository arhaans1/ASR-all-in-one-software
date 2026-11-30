"use server";

import {
  connectEmailChannel,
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
import { redirect } from "next/navigation";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const path = (sub: string) => `/s/${sub}/conversations`;

export async function sendMessageAction(subAccountId: string, conversationId: string, data: { channel: "email" | "whatsapp" | "note"; subject?: string; body: string }): Promise<DataResult<"sent" | "failed" | "noted">> {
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
