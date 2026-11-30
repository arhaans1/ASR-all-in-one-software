"use server";

import { canManage, createCustomValue, deleteCustomValue, updateCustomValue, UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireSubAccount } from "@/lib/session";

const path = (subAccountId: string) => `/s/${subAccountId}/custom-values`;

async function requireManager(subAccountId: string) {
  const ctx = await requireSubAccount(subAccountId);
  if (!canManage(ctx.level)) throw new UserFacingError("Only admins can change custom values.");
  return ctx;
}

const fromForm = (form: FormData) => ({ name: formText(form, "name"), value: formText(form, "value"), folder: formText(form, "folder") });

export async function createCustomValueAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireManager(subAccountId);
    await asUser((tx) => createCustomValue(tx, { agencyId: ctx.agency.id, subAccountId }, fromForm(form)));
    revalidatePath(path(subAccountId));
    return { message: "Custom value added." };
  });
}

export async function updateCustomValueAction(subAccountId: string, id: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireManager(subAccountId);
    await asUser((tx) => updateCustomValue(tx, subAccountId, id, fromForm(form)));
    revalidatePath(path(subAccountId));
    return { message: "Saved. Every message using it now shows the new value." };
  });
}

export async function deleteCustomValueAction(subAccountId: string, id: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireManager(subAccountId);
    await asUser((tx) => deleteCustomValue(tx, subAccountId, id));
    revalidatePath(path(subAccountId));
    return { message: "Custom value deleted." };
  });
}
