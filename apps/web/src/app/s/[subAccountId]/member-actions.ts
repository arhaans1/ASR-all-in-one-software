"use server";

import { removedMemberMessage, removeMember, unblockMember } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runAction, type ActionState } from "@/lib/actions";
import { asUser, requireSubAccount } from "@/lib/session";

// "Remove member" and "Unblock" (docs/COURSES.md "Remove a member"), from the community's Members list, a course's
// Students tab and the contact page. app.remove_member / app.unblock_member check "Edit courses and give access" and
// "Moderate the community" for the signed-in person.
const pages = (sub: string, contactId: string, back?: string) =>
  [`/s/${sub}/contacts/${contactId}`, ...(back && back.startsWith(`/s/${sub}/`) ? [back] : [])];

export async function removeMemberAction(sub: string, contactId: string, back: string | undefined, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireSubAccount(sub);
    const r = await asUser((tx) => removeMember(tx, contactId, { block: form.get("block") === "on" }));
    for (const p of pages(sub, contactId, back)) revalidatePath(p);
    return { message: removedMemberMessage(r) };
  });
}

export async function unblockMemberAction(sub: string, contactId: string, back: string | undefined, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireSubAccount(sub);
    const done = await asUser((tx) => unblockMember(tx, contactId));
    for (const p of pages(sub, contactId, back)) revalidatePath(p);
    return { message: done ? "Unblocked. Nothing was given back: give access again if you want them back." : "They weren't blocked." };
  });
}
