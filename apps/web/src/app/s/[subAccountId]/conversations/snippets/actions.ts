"use server";

import { createSnippet, deleteSnippet, fillSnippet, updateSnippet } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const refresh = (sub: string) => revalidatePath(`/s/${sub}/conversations`, "layout");
const fromForm = (form: FormData) => ({ name: formText(form, "name"), subject: formText(form, "subject"), body: formText(form, "body") });

export async function createSnippetAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "conversations");
    await asUser((tx) => createSnippet(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, fromForm(form)));
  });
  if (result?.ok) refresh(subAccountId);
  return result;
}

export async function updateSnippetAction(subAccountId: string, id: string, _: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "conversations");
    await asUser((tx) => updateSnippet(tx, subAccountId, id, fromForm(form)));
  });
  if (result?.ok) refresh(subAccountId);
  return result;
}

export async function deleteSnippetAction(subAccountId: string, id: string): Promise<ActionState> {
  const result = await runAction(async () => {
    await requireModule(subAccountId, "conversations");
    await asUser((tx) => deleteSnippet(tx, subAccountId, id));
  });
  if (result?.ok) refresh(subAccountId);
  return result;
}

/** The snippet with merge fields filled for this contact, to drop into the message box. */
export async function fillSnippetAction(subAccountId: string, snippetId: string, contactId: string | null): Promise<DataResult<{ subject: string; body: string }>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "conversations");
    return asUser((tx) => fillSnippet(tx, subAccountId, snippetId, { contactId, userId: ctx.userId }));
  });
}
