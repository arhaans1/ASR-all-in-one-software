import "server-only";
import { AUTHOR_KINDS, canPostAs, changeCommunityAuthor, communityTeamAuthors, communityTeamWriters, transferCommunityPosts, transferSummary } from "@asr/core";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

/**
 * "Post as" and "Change author" (docs/COMMUNITY.md "Post as and changing authors"), as the person (RLS and the
 * database's own checks): owners and admins of the account (with the Community module) write as anyone on its team,
 * change who one post, comment / reply or scheduled post is by, and move everything one team member wrote to another.
 * Only the author changes; nobody is notified, nothing is posted again and no points move. Every change is in the
 * account's activity log (get_activity_log).
 */
export function communityAuthorTools(tool: ToolFn, ctx: McpCtx) {
  const account = async (sub: string | undefined) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "community");
    return a;
  };

  tool(
    "list_community_team_members",
    "The account's team (its own people and agency-wide staff) that community posts and comments can be written as: userId (pass as post_as_user_id to create_community_post, create_rich_community_post and comment_on_community_post, or to change_community_post_author / transfer_community_posts), name, and isMe. canPostAs says whether the connected person may post as someone else (owners and admins only). writers lists everyone who has written team posts, comments or scheduled posts here, with how many (people who left the team included).",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const [members, can, writers] = await Promise.all([communityTeamAuthors(tx, sub), canPostAs(tx, sub), communityTeamWriters(tx, sub)]);
        return {
          canPostAs: can,
          members,
          writers: writers.map((w) => ({ ...w, onTeam: members.some((m) => m.userId === w.userId) })),
        };
      });
    },
    { readOnly: true },
  );

  tool(
    "change_community_post_author",
    "Owners and admins: change who one team-written community item is by. kind: post, comment (a comment or a reply) or scheduled (a scheduled post; list_community_posts → scheduled). to_user_id must be on the account's team (list_community_team_members). Only the author changes: text, images, date, pin, likes, comments and schedule stay; nobody is notified and no points move. A member's own post can't change author. Logged in the activity log. Confirm with the user first.",
    { ...subArg, kind: z.enum(AUTHOR_KINDS), id: z.uuid(), to_user_id: z.uuid() },
    async ({ sub_account_id, kind, id, to_user_id }) => {
      const a = await account(sub_account_id);
      return ctx.as((tx) => changeCommunityAuthor(tx, a.scope.subAccountId, kind, id, to_user_id));
    },
  );

  tool(
    "transfer_community_posts",
    "Owners and admins: move everything one team member wrote (team posts, comments and replies, scheduled posts) to another team member, in the whole account or only one community or group (community_id). from_user_id may have left the team (list_community_team_members → writers); to_user_id must be on it. preview (default true) only counts, exactly what a transfer would move now: show the user the counts and run it again with preview false once they agree. Only the author changes; nobody is notified, nothing is posted again and no points move. Logged in the activity log.",
    { ...subArg, from_user_id: z.uuid(), to_user_id: z.uuid(), community_id: z.uuid().optional(), preview: z.boolean().optional() },
    async ({ sub_account_id, from_user_id, to_user_id, community_id, preview }) => {
      const a = await account(sub_account_id);
      const r = await ctx.as((tx) => transferCommunityPosts(tx, a.scope.subAccountId, { fromUserId: from_user_id, toUserId: to_user_id, communityId: community_id ?? null, preview: preview !== false }));
      return { ...r, preview: preview !== false, summary: transferSummary(r) };
    },
  );
}
