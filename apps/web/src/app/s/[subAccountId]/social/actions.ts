"use server";

import {
  createSocialPost,
  decideSocialPost,
  deleteSocialPost,
  publishSocialPostNow,
  removeSocialAccount,
  rescheduleSocialPost,
  retrySocialPost,
  saveSocialSettings,
  updateSocialPost,
  type SocialPostInput,
  type SocialSaveAction,
} from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { revalidatePath } from "next/cache";
import { runAction, runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

/** The social planner (docs/SOCIAL.md). Every change runs as the signed-in person; RLS and app.social_post_rules decide what they may do. */

const plannerPath = (sub: string) => `/s/${sub}/social`;

/** "Post now": publishes what it can straight away (the worker carries on with anything slower, like videos). */
async function publishNow(postId: string) {
  await publishSocialPostNow((fn) => withService(getDatabase(), fn), postId).catch((error) => {
    // Not lost: the post is scheduled for now, so the worker picks it up on its next pass.
    console.error("social: post now failed", error instanceof Error ? error.message : "error");
  });
}

export async function saveSocialPostAction(subAccountId: string, postId: string | null, input: SocialPostInput, action: SocialSaveAction): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "social");
    const scope = { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId };
    const id = postId ? (await asUser((tx) => updateSocialPost(tx, scope, postId, input, action)), postId) : await asUser((tx) => createSocialPost(tx, scope, input, action));
    if (action === "now") await publishNow(id!);
    revalidatePath(plannerPath(subAccountId), "layout");
    return id!;
  }, "saveSocialPost");
}

export async function rescheduleSocialPostAction(subAccountId: string, postId: string, scheduledAt: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "social");
    await asUser((tx) => rescheduleSocialPost(tx, subAccountId, postId, scheduledAt));
    revalidatePath(plannerPath(subAccountId), "layout");
    return null;
  }, "rescheduleSocialPost");
}

export async function decideSocialPostAction(subAccountId: string, postId: string, decision: "approve" | "reject", note: string | null): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "social");
    await asUser((tx) => decideSocialPost(tx, subAccountId, postId, decision, note));
    revalidatePath(plannerPath(subAccountId), "layout");
    return null;
  }, "decideSocialPost");
}

export async function retrySocialPostAction(subAccountId: string, postId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "social");
    await asUser((tx) => retrySocialPost(tx, subAccountId, postId));
    await publishNow(postId);
    revalidatePath(plannerPath(subAccountId), "layout");
    return null;
  }, "retrySocialPost");
}

export async function deleteSocialPostAction(subAccountId: string, postId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "social");
    await asUser((tx) => deleteSocialPost(tx, subAccountId, postId));
    revalidatePath(plannerPath(subAccountId), "layout");
    return null;
  }, "deleteSocialPost");
}

export async function removeSocialAccountAction(subAccountId: string, accountId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "social");
    await asUser((tx) => removeSocialAccount(tx, subAccountId, accountId));
    revalidatePath(plannerPath(subAccountId), "layout");
    return null;
  }, "removeSocialAccount");
}

export async function saveSocialSettingsAction(subAccountId: string, _prev: unknown, form: FormData) {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "social");
    await asUser((tx) => saveSocialSettings(tx, { agencyId: ctx.agency.id, subAccountId }, { requireApproval: form.get("requireApproval") === "on" }));
    revalidatePath(plannerPath(subAccountId), "layout");
    return { message: "Saved." };
  }, "saveSocialSettings");
}
