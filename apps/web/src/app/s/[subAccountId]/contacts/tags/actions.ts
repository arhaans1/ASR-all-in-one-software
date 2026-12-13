"use server";

import { canManage, createTag, deleteTag, renameTag, UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

/** Tags show on contacts, smart lists, automations, broadcasts and forms: refresh the whole client account. */
const refresh = (subAccountId: string) => revalidatePath(`/s/${subAccountId}`, "layout");
const tagsPath = (subAccountId: string, tag?: string) => `/s/${subAccountId}/contacts/tags${tag ? `?tag=${encodeURIComponent(tag)}` : ""}`;

async function requireTagManager(subAccountId: string) {
  const ctx = await requireModule(subAccountId, "contacts");
  if (!canManage(ctx.level)) throw new UserFacingError("Only admins can rename or delete tags.");
  return ctx;
}

/** Contacts › Tags › New tag: lists a tag before any contact has it (createTag; "Edit contacts" by RLS). */
export async function createTagAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  let tag = "";
  const state = await runAction(async () => {
    const ctx = await requireTagManager(subAccountId);
    tag = (await asUser((tx) => createTag(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, formText(form, "name")))).tag;
    refresh(subAccountId);
  });
  if (state?.error) return state;
  redirect(tagsPath(subAccountId, tag));
}

export async function renameTagAction(subAccountId: string, from: string, _: ActionState, form: FormData): Promise<ActionState> {
  const to = formText(form, "name").trim();
  const state = await runAction(async () => {
    await requireTagManager(subAccountId);
    await asUser((tx) => renameTag(tx, subAccountId, from, to));
    refresh(subAccountId);
  });
  if (state?.error) return state;
  redirect(tagsPath(subAccountId, to));
}

export async function deleteTagAction(subAccountId: string, tag: string, _: ActionState): Promise<ActionState> {
  const state = await runAction(async () => {
    await requireTagManager(subAccountId);
    await asUser((tx) => deleteTag(tx, subAccountId, tag));
    refresh(subAccountId);
  });
  if (state?.error) return state;
  redirect(tagsPath(subAccountId));
}
