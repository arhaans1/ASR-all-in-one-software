"use server";

import { createTeamNote, deleteTeamNote, markTeamChatRead, postTeamChat, saveTeamNote, UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import type { NoteSave, TeamNote } from "@/components/team-notes/panel";
import { runDataAction, type DataResult } from "@/lib/actions";
import { sendCommWebhooksSoon } from "@/lib/comm-webhooks";
import { asUser, assertAgencySection } from "@/lib/session";
import { loadTeamNotes } from "@/lib/team-notes";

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

/** The notes as they are now, for the open editor (it asks on opening and now and then while it's looked at). */
export async function teamNotesAction(agencyId: string, subAccountId: string): Promise<DataResult<TeamNote[]>> {
  return runDataAction(async () => {
    await scoped(agencyId, subAccountId);
    return asUser((tx) => loadTeamNotes(tx, subAccountId));
  });
}

export async function newTeamNoteAction(agencyId: string, subAccountId: string): Promise<DataResult<TeamNote>> {
  return runDataAction(async () => {
    const scope = await scoped(agencyId, subAccountId);
    return asUser(async (tx) => {
      const id = await createTeamNote(tx, scope);
      return (await loadTeamNotes(tx, subAccountId)).find((n) => n.id === id)!;
    });
  });
}

/** Saves as you type; `base` is the version it was typed on, so a colleague's newer one comes back instead of being lost. */
export async function saveTeamNoteAction(agencyId: string, subAccountId: string, id: string, title: string, content: string, base: string): Promise<DataResult<NoteSave>> {
  return runDataAction(async () => {
    const scope = await scoped(agencyId, subAccountId);
    return asUser(async (tx): Promise<NoteSave> => {
      const r = await saveTeamNote(tx, scope.userId, subAccountId, id, { title, content }, base);
      if (!r.saved) return { saved: false, current: { title: r.current.title, content: r.current.content, updatedAt: r.current.updatedAt.toISOString(), updatedBy: r.current.updatedBy } };
      return { ...r, updatedAt: r.updatedAt.toISOString() };
    });
  });
}

export async function deleteTeamNoteAction(agencyId: string, subAccountId: string, id: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scoped(agencyId, subAccountId);
    await asUser((tx) => deleteTeamNote(tx, subAccountId, id));
    return null;
  });
}
