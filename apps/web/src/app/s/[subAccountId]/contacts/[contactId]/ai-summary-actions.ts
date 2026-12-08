"use server";

import { addNote, summarizeContact } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

/** "Summarise with AI" on the contact page (docs/CONTACTS.md "Summarise with AI"). Nothing is saved. */
export async function summarizeContactAction(sub: string, contactId: string): Promise<DataResult<{ summary: string; nextStep: string }>> {
  return runDataAction(async () => {
    const ctx = await requireModule(sub, "contacts");
    return summarizeContact(asUser, { agencyId: ctx.agency.id, subAccountId: sub }, contactId);
  });
}

/** "Save as note": the summary becomes a note on the contact, written by the person. */
export async function saveSummaryNoteAction(sub: string, contactId: string, body: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const ctx = await requireModule(sub, "contacts");
    await asUser((tx) => addNote(tx, { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId }, contactId, { body }));
    revalidatePath(`/s/${sub}/contacts/${contactId}`);
    return null;
  });
}
