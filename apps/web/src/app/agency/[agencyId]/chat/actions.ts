"use server";

import { createTeamNote, deleteTeamNote, markTeamChatRead, postTeamChat, saveTeamNote, UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { sendCommWebhooksSoon } from "@/lib/comm-webhooks";
import { asUser, assertAgencySection } from "@/lib/session";

async function scoped(agencyId: string, subAccountId: string) {
  const ctx = await assertAgencySection(agencyId, "chat");
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId)) throw new UserFacingError("Pick a client account.");
  return { agencyId, subAccountId, userId: ctx.userId };
}
const path = (a: string) => `/agency/${a}/chat`;

export async function postTeamChatAction(agencyId: string, subAccountId: string, body: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const scope = await scoped(agencyId, subAccountId);
    await asUser((tx) => postTeamChat(tx, scope, body));
    sendCommWebhooksSoon();
    revalidatePath(path(agencyId));
    return null;
  });
}

export async function markTeamChatReadAction(agencyId: string, subAccountId: string): Promise<void> {
  const scope = await scoped(agencyId, subAccountId);
  await asUser((tx) => markTeamChatRead(tx, scope.userId, subAccountId));
}

export async function newTeamNoteAction(agencyId: string, subAccountId: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const scope = await scoped(agencyId, subAccountId);
    const id = await asUser((tx) => createTeamNote(tx, scope));
    revalidatePath(path(agencyId));
    return id;
  });
}

export async function saveTeamNoteAction(agencyId: string, subAccountId: string, id: string, title: string, content: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const scope = await scoped(agencyId, subAccountId);
    await asUser((tx) => saveTeamNote(tx, scope.userId, subAccountId, id, { title, content }));
    return null;
  });
}

export async function deleteTeamNoteAction(agencyId: string, subAccountId: string, id: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scoped(agencyId, subAccountId);
    await asUser((tx) => deleteTeamNote(tx, subAccountId, id));
    revalidatePath(path(agencyId));
    return null;
  });
}
