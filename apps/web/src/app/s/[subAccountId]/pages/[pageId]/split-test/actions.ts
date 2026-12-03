"use server";

import { duplicatePageAsVariant, endAbTest, startAbTest, updateAbTest, UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const UUID = /^[0-9a-f-]{36}$/i;

function refresh(subAccountId: string, pageId: string) {
  revalidatePath(`/s/${subAccountId}/pages/${pageId}/split-test`);
  revalidatePath(`/s/${subAccountId}/pages`);
}

/** Starts a test against another page, or against a new copy of this page ("copy"). */
export async function startAbTestAction(subAccountId: string, pageId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "funnels");
    if (!UUID.test(pageId)) throw new UserFacingError("That page no longer exists.");
    const scope = { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId };
    const choice = formText(form, "variantPageId");
    const copied = await asUser(async (tx) => {
      const variantPageId = choice === "copy" ? (await duplicatePageAsVariant(tx, scope, pageId)).id : choice;
      await startAbTest(tx, scope, { pageId, variantPageId, splitPercent: formText(form, "splitPercent") || 50, goal: formText(form, "goal") || "opt_in" });
      return choice === "copy";
    });
    refresh(subAccountId, pageId);
    return { message: copied ? "Test started with a copy of this page as B. Edit and publish B: until then everyone sees A." : "Test started." };
  });
}

export async function updateAbTestAction(subAccountId: string, pageId: string, testId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "funnels");
    await asUser((tx) => updateAbTest(tx, subAccountId, testId, { splitPercent: formText(form, "splitPercent"), goal: formText(form, "goal") }));
    refresh(subAccountId, pageId);
    return { message: "Test updated." };
  });
}

export async function endAbTestAction(subAccountId: string, pageId: string, testId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "funnels");
    const w = formText(form, "winner");
    const winner = w === "a" || w === "b" ? w : null;
    const promote = winner === "b" && form.get("promote") === "on";
    await asUser((tx) => endAbTest(tx, subAccountId, testId, winner, promote));
    refresh(subAccountId, pageId);
    return { message: promote ? "Test ended. Page A now shows B's design." : "Test ended. Everyone sees page A again." };
  });
}
