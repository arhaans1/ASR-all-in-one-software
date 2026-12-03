"use server";

import { createForm, deleteForm, saveForm, setFormStatus, type FormField, type FormSettings } from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const base = (subAccountId: string) => `/s/${subAccountId}/forms`;

export async function createFormAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const ctx = await requireModule(subAccountId, "funnels");
    id = await asUser((tx) => createForm(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, formText(form, "name")));
  });
  if (state?.error) return state;
  redirect(`${base(subAccountId)}/${id}`);
}

export async function saveFormAction(
  subAccountId: string,
  formId: string,
  data: { name: string; fields: FormField[]; settings: FormSettings },
): Promise<DataResult<FormField[]>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "funnels");
    const fields = await asUser((tx) => saveForm(tx, subAccountId, formId, data));
    revalidatePath(base(subAccountId));
    return fields;
  });
}

export async function setFormStatusAction(subAccountId: string, formId: string, status: "active" | "paused"): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "funnels");
    await asUser((tx) => setFormStatus(tx, subAccountId, formId, status));
    revalidatePath(base(subAccountId));
    return null;
  });
}

export async function deleteFormAction(subAccountId: string, formId: string, _: ActionState): Promise<ActionState> {
  const state = await runAction(async () => {
    await requireModule(subAccountId, "funnels");
    await asUser((tx) => deleteForm(tx, subAccountId, formId));
  });
  if (state?.error) return state;
  revalidatePath(base(subAccountId));
  redirect(base(subAccountId));
}
