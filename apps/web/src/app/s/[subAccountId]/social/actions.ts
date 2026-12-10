"use server";

import {
  createAiClient,
  createSocialPost,
  prepareAiRequest,
  recordAiUsage,
  writeSocialPostText,
  SOCIAL_AI_PLATFORMS,
  checkSocialFeedNow,
  deleteSocialFeed,
  saveSocialFeed,
  setSocialFeedActive,
  type SocialFeedInput,
  decideSocialPost,
  deleteSocialPost,
  publishSocialPostNow,
  removeSocialAccount,
  getSocialPost,
  importSocialPosts,
  rescheduleSocialPost,
  retrySocialPost,
  runSocialInsights,
  subscribeSocialWebhooks,
  UserFacingError,
  saveSocialSettings,
  updateSocialPost,
  type SocialImportResult,
  type SocialImportRow,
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

const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(getDatabase(), fn);

/** "Turn on comments and messages": subscribes the accounts' Pages to the app's webhooks (Stage 2, docs/SOCIAL.md). */
export async function turnOnSocialWebhooksAction(subAccountId: string, accountIds: string[] | null): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "social");
    if (ctx.level !== "platform_admin" && !ctx.permissions.includes("social.manage")) throw new UserFacingError("You don't have permission to manage social accounts.");
    const ids = accountIds?.filter((id) => /^[0-9a-f-]{36}$/i.test(id)).slice(0, 50) ?? undefined;
    const r = await subscribeSocialWebhooks(service, subAccountId, { accountIds: ids });
    revalidatePath(plannerPath(subAccountId), "layout");
    if (!r.on && r.failed) throw new UserFacingError(`Facebook said: ${r.errors[0]?.slice(0, 200) ?? "it didn't work"}. Reconnect the account and try again.`);
    return null;
  }, "turnOnSocialWebhooks");
}

/** "Refresh numbers" on a published post: reads its insights now (at most every 2 minutes per post). */
export async function refreshSocialInsightsAction(subAccountId: string, postId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "social");
    // Only someone who can see the post (RLS) can ask for its numbers.
    const post = await asUser((tx) => getSocialPost(tx, subAccountId, postId));
    if (!post) throw new UserFacingError("Post not found.");
    await runSocialInsights(service, { postId, limit: 10, subAccountId });
    revalidatePath(plannerPath(subAccountId), "layout");
    return null;
  }, "refreshSocialInsights");
}

/** Bulk upload (CSV): one post per row, as drafts, sent for approval or scheduled (docs/SOCIAL.md "Bulk upload (CSV)"). */
export async function importSocialPostsAction(subAccountId: string, rows: SocialImportRow[], accountIds: string[], action: "draft" | "approval" | "schedule"): Promise<DataResult<SocialImportResult>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "social");
    const scope = { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId };
    const result = await asUser((tx) => importSocialPosts(tx, scope, { rows, accountIds, action }, ctx.subAccount.timezone || "Asia/Kolkata"));
    revalidatePath(plannerPath(subAccountId), "layout");
    return result;
  }, "importSocialPosts");
}

/** "Write with AI" (docs/SOCIAL.md): drafts or rewrites the post text with the account's AI; nothing is saved. */
export async function writeSocialPostAction(subAccountId: string, input: { idea: string; platform: string; current: string }): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "social");
    const platform = (SOCIAL_AI_PLATFORMS as readonly string[]).includes(input.platform) ? (input.platform as (typeof SOCIAL_AI_PLATFORMS)[number]) : "both";
    if (!input.idea.trim()) throw new UserFacingError(input.current.trim() ? "Say how to change the text." : "Say what the post should be about.");
    const scope = { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId };
    const { credential, brand } = await asUser((tx) => prepareAiRequest(tx, scope));
    const ai = createAiClient(credential);
    const result = await writeSocialPostText(ai, brand, { idea: input.idea, platform, current: input.current });
    await asUser((tx) => recordAiUsage(tx, scope, { provider: ai.provider, model: ai.model, feature: "social_post", ...result.usage }));
    return result.text;
  }, "writeSocialPost");
}

/** RSS feeds (docs/SOCIAL.md "RSS feeds"): add, change, check now, turn on or off, remove. */
export async function saveSocialFeedAction(subAccountId: string, feedId: string | null, input: SocialFeedInput): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "social");
    const id = await asUser((tx) => saveSocialFeed(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, feedId, input));
    revalidatePath(`${plannerPath(subAccountId)}/feeds`);
    return id;
  }, "saveSocialFeed");
}

export async function socialFeedAction(subAccountId: string, feedId: string, what: "check" | "on" | "off" | "delete"): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "social");
    await asUser((tx) =>
      what === "check" ? checkSocialFeedNow(tx, subAccountId, feedId) : what === "delete" ? deleteSocialFeed(tx, subAccountId, feedId) : setSocialFeedActive(tx, subAccountId, feedId, what === "on"),
    );
    revalidatePath(`${plannerPath(subAccountId)}/feeds`);
    return null;
  }, "socialFeed");
}
