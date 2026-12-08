"use server";

import { deleteProspectAudit, runProspectAudit } from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireAgency } from "@/lib/session";

/** "New audit": reads the prospect's website, saves the audit for the agency (RLS) and opens the report. */
export async function runProspectAuditAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const ctx = await requireAgency(agencyId);
    id = await asUser((tx) => runProspectAudit(tx, { agencyId, userId: ctx.userId }, { businessName: formText(form, "businessName"), url: formText(form, "url") }));
    revalidatePath(`/agency/${agencyId}/prospecting`);
  });
  if (state?.error) return state;
  redirect(`/agency/${agencyId}/prospecting/${id}`);
}

/** Deletes an audit: the person who ran it, or an admin who manages the team (RLS). */
export async function deleteProspectAuditAction(agencyId: string, auditId: string, _: ActionState, _form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireAgency(agencyId);
    await asUser((tx) => deleteProspectAudit(tx, agencyId, auditId));
    revalidatePath(`/agency/${agencyId}/prospecting`);
  });
}
