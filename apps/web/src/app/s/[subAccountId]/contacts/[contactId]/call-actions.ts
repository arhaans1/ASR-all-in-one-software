"use server";

import { deleteCall, logCall, pinNote } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";
import { fromLocalInput } from "@/lib/zone-time";

const contactPath = (subAccountId: string, contactId: string) => `/s/${subAccountId}/contacts/${contactId}`;

/** "Log a call" on the contact page (docs/CONTACTS.md "Call log"). */
export async function logCallAction(subAccountId: string, contactId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    const minutes = formText(form, "durationMinutes");
    const when = formText(form, "calledAt");
    await asUser((tx) =>
      logCall(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, contactId, {
        direction: formText(form, "direction") === "inbound" ? "inbound" : "outbound",
        outcome: formText(form, "outcome") as "connected",
        durationMinutes: minutes ? Number(minutes) : undefined,
        notes: formText(form, "notes") || undefined,
        calledAt: when ? fromLocalInput(when, ctx.subAccount.timezone) || undefined : undefined,
      }),
    );
  });
  if (result?.ok) revalidatePath(contactPath(subAccountId, contactId));
  return result;
}

export async function deleteCallAction(subAccountId: string, contactId: string, callId: string, _: ActionState): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "contacts");
    await asUser((tx) => deleteCall(tx, subAccountId, callId));
  });
  if (result?.ok) revalidatePath(contactPath(subAccountId, contactId));
  return result;
}

/** Pin a note to the top of the contact's notes, or unpin it (docs/CONTACTS.md "Pinned notes"). */
export async function pinNoteAction(subAccountId: string, contactId: string, noteId: string, pinned: boolean, _: ActionState): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "contacts");
    await asUser((tx) => pinNote(tx, subAccountId, noteId, pinned));
  });
  if (result?.ok) revalidatePath(contactPath(subAccountId, contactId));
  return result;
}
