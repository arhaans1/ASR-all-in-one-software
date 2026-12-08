import "server-only";
import {
  createSocialPost,
  decideSocialPost,
  deleteSocialPost,
  getSocialPost,
  getSocialSettings,
  listMedia,
  listSocialAccounts,
  listSocialPosts,
  SOCIAL_FORMATS,
  SOCIAL_MAX_MEDIA,
  updateSocialPost,
  UserFacingError,
  type SocialPostItem,
} from "@asr/core";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

/**
 * The social planner (docs/SOCIAL.md): Facebook Pages and Instagram accounts connected in the app. Every change runs as
 * the connected person, so RLS and app.social_post_rules decide what they may do (approval when the account requires
 * it). Posts go out from the planner's publisher at their time; there's no "post now" here.
 */

const DAY = 86_400_000;
const when = z.string().datetime({ offset: true });

/** A post as the connector shows it: the media as library links, and each account's status and link. */
function view(p: SocialPostItem, origin: string, sub: string) {
  return {
    id: p.id,
    status: p.status,
    body: p.body,
    format: p.format,
    firstComment: p.firstComment,
    scheduledAt: p.scheduledAt,
    media: p.media.map((m) => ({ url: m.url, kind: m.kind })),
    approval: p.approvalStatus === "none" ? null : { status: p.approvalStatus, note: p.approvalNote },
    publishedAt: p.publishedAt,
    accounts: p.targets.map((t) => ({ accountId: t.accountId, platform: t.platform, name: t.accountName, text: t.bodyOverride, status: t.status, error: t.lastError, link: t.permalink, insights: t.insights })),
    url: `${origin}/s/${sub}/social`,
  };
}

/** Library ids → the storage paths a post keeps (images and videos that aren't archived). */
async function mediaPaths(tx: UserTx, sub: string, ids: string[]) {
  if (!ids.length) return [];
  const items = await listMedia(tx, sub, { kind: "all" });
  return ids.map((id) => {
    const m = items.find((i) => i.id === id);
    if (!m) throw new UserFacingError(`No file with id ${id} among the media library's 500 newest images and videos (upload_media adds one and returns its id).`);
    return { path: m.path };
  });
}

export function socialTools(tool: ToolFn, ctx: McpCtx) {
  const account = async (sub?: string) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "social");
    return a;
  };
  const postArgs = {
    body: z.string().max(5000).optional().describe("The post's text (Instagram: up to 2,200 characters and 30 hashtags)"),
    media_ids: z.array(z.uuid()).max(SOCIAL_MAX_MEDIA).optional().describe("Media library ids (upload_media) in order: images (several = a carousel) or one video. Instagram needs at least one."),
    format: z.enum(SOCIAL_FORMATS).optional().describe("post (default) or reel (one video)"),
    first_comment: z.string().max(2200).nullable().optional().describe("Posted as the first comment, e.g. hashtags or a link"),
    account_ids: z.array(z.uuid()).max(30).optional().describe("Connected accounts to post to (list_social_accounts)"),
    account_texts: z.record(z.uuid(), z.string().max(5000)).optional().describe("Different text for some accounts: account id → text"),
    scheduled_at: when.nullable().optional().describe("When it goes out, ISO date-time with offset, e.g. 2026-12-20T10:00:00+05:30"),
    action: z
      .enum(["draft", "approval", "schedule"])
      .default("draft")
      .describe("draft: save only; approval: send to an approver (scheduled_at optional: empty = as soon as approved); schedule: goes out at scheduled_at (accounts that need approval refuse this)"),
  };

  tool(
    "list_social_accounts",
    "The Facebook Pages and Instagram accounts connected to the social planner (Social planner → Accounts in the app; connecting happens there), with followers and status, and whether posts need approval before they're scheduled.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const [accounts, settings] = await ctx.as((tx) => Promise.all([listSocialAccounts(tx, sub), getSocialSettings(tx, sub)]));
      return {
        accounts: accounts.map((x) => ({ id: x.id, platform: x.platform, name: x.name, username: x.username, followers: x.followersCount, status: x.status, error: x.lastError })),
        requireApproval: settings.requireApproval,
        url: `${ctx.origin}/s/${sub}/social/accounts`,
      };
    },
    { readOnly: true },
  );

  tool(
    "list_social_posts",
    "Social planner posts planned or posted between from and to (default: the last 7 days to 30 days ahead; at most 120 days), oldest first, with each account's status, link and insights. include_undated adds drafts without a date.",
    { ...subArg, from: when.optional(), to: when.optional(), include_undated: z.boolean().default(true), status: z.enum(["draft", "pending_approval", "scheduled", "publishing", "posted", "partial", "failed"]).optional() },
    async ({ sub_account_id, from, to, include_undated, status }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const start = from ? new Date(from) : new Date(Date.now() - 7 * DAY);
      const end = to ? new Date(to) : new Date(start.getTime() + 37 * DAY);
      if (end <= start) throw new UserFacingError("to must be after from.");
      if (end.getTime() - start.getTime() > 120 * DAY) throw new UserFacingError("Ask for at most 120 days at a time.");
      const posts = await ctx.as((tx) => listSocialPosts(tx, sub, { from: start, to: end, undated: include_undated }));
      return posts.filter((p) => !status || p.status === status).map((p) => view(p, ctx.origin, sub));
    },
    { readOnly: true },
  );

  tool(
    "create_social_post",
    "Create a social planner post for Facebook Pages and Instagram: save it as a draft, send it for approval, or schedule it. The text, media and accounts are checked against Meta's limits first (errors say what to fix). Confirm the text, accounts and time with the user before scheduling.",
    { ...subArg, ...postArgs },
    async ({ sub_account_id, body, media_ids, format, first_comment, account_ids, account_texts, scheduled_at, action }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const post = await ctx.as(async (tx) => {
        const media = await mediaPaths(tx, sub, media_ids ?? []);
        const id = await createSocialPost(tx, a.scope, { body: body ?? "", media, format, firstComment: first_comment ?? null, accountIds: account_ids ?? [], overrides: account_texts ?? {}, scheduledAt: scheduled_at ?? null }, action);
        return getSocialPost(tx, sub, id!);
      });
      return view(post!, ctx.origin, sub);
    },
  );

  tool(
    "update_social_post",
    "Change a post that hasn't gone out (or a failed one): only what you pass changes; action decides its new status (draft, approval or schedule). A failed post scheduled again retries the accounts that failed.",
    { ...subArg, post_id: z.uuid(), ...postArgs },
    async ({ sub_account_id, post_id, body, media_ids, format, first_comment, account_ids, account_texts, scheduled_at, action }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const post = await ctx.as(async (tx) => {
        const cur = await getSocialPost(tx, sub, post_id);
        if (!cur) throw new UserFacingError("No social post with that id (list_social_posts shows them).");
        const media = media_ids ? await mediaPaths(tx, sub, media_ids) : cur.media.map((m) => ({ path: m.path }));
        const accountIds = account_ids ?? cur.targets.map((t) => t.accountId);
        const current = Object.fromEntries(cur.targets.filter((t) => t.bodyOverride).map((t) => [t.accountId, t.bodyOverride!]));
        await updateSocialPost(
          tx,
          a.scope,
          post_id,
          {
            body: body ?? cur.body,
            media,
            format: format ?? cur.format,
            firstComment: first_comment === undefined ? cur.firstComment : first_comment,
            accountIds,
            overrides: account_texts ?? current,
            scheduledAt: scheduled_at === undefined ? cur.scheduledAt : scheduled_at,
          },
          action,
        );
        return getSocialPost(tx, sub, post_id);
      });
      return view(post!, ctx.origin, sub);
    },
  );

  tool(
    "review_social_post",
    "Approve a post that's waiting for approval (it's scheduled for its time, or now if that has passed or it had none), or ask for changes with a note (it goes back to a draft). Only people who can approve posts here.",
    { ...subArg, post_id: z.uuid(), decision: z.enum(["approve", "reject"]), note: z.string().max(1000).optional().describe("Required to ask for changes") },
    async ({ sub_account_id, post_id, decision, note }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const post = await ctx.as(async (tx) => {
        await decideSocialPost(tx, sub, post_id, decision, note ?? null);
        return getSocialPost(tx, sub, post_id);
      });
      return view(post!, ctx.origin, sub);
    },
  );

  tool(
    "delete_social_post",
    "Remove a post from the planner. Anything already published stays on Facebook / Instagram. Ask the user first.",
    { ...subArg, post_id: z.uuid() },
    async ({ sub_account_id, post_id }) => {
      const a = await account(sub_account_id);
      await ctx.as((tx) => deleteSocialPost(tx, a.scope.subAccountId, post_id));
      return { ok: true };
    },
    { destructive: true },
  );
}
