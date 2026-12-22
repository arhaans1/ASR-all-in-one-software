import "server-only";
import {
  createCommunityTag,
  createRichTeamPost,
  deleteCommunityTag,
  fetchLinkPreview,
  firstVideoLink,
  getCommunity,
  getFeedSettings,
  listCommunityReports,
  listCommunityTags,
  listPostMedia,
  parseBlockedWords,
  postReactionCounts,
  reorderCommunityTags,
  POST_REPORT_REASON_LABELS,
  resolveCommunityReport,
  searchCommunityContent,
  setCommunityHidden,
  setCommunityPostTags,
  setFeedSettings,
  TAG_COLORS,
  textLinks,
  updateCommunityTag,
  UserFacingError,
} from "@asr/core";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";
import { postAsArg } from "./tools-community";
import { portalArg, usePortal } from "./tools-portals";

/**
 * Community Phase 2 for the team (docs/COMMUNITY.md "Rich posts", "Tags", "Reports"): tags, rich posts with several
 * images, a link card and poll settings, reactions, a post's media, reports and hiding, searching posts and comments,
 * and the posting rules. As the connected person: RLS decides (Community module to read; account admins or staff with
 * "Moderate the community" to change tags, rules, reports and hiding). Changes are logged by the tables' audit triggers.
 * Members' saved posts are private and have no tool.
 */
export function communityFeedTools(tool: ToolFn, ctx: McpCtx) {
  const account = async (sub?: string) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "community");
    return a;
  };
  type Acc = Awaited<ReturnType<typeof account>>;
  const inPortal = <T>(a: Acc, portalId: string | undefined, fn: (tx: UserTx, portal: string) => Promise<T>) =>
    ctx.as(async (tx) => fn(tx, await usePortal(tx, a.scope.subAccountId, portalId)));
  const color = z.enum(TAG_COLORS).describe("The tag's colour from the community's theme: primary, secondary, success, warning, danger, link or muted");
  const reportsUrl = (sub: string) => `${ctx.origin}/s/${sub}/learning/reports`;

  tool(
    "list_community_tags",
    "A community's tags (members pick up to 3 per post and filter the feed by them), in order, with how many posts carry each.",
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) => {
      const a = await account(sub_account_id);
      return inPortal(a, portal_id, async (tx, p) => ({ tags: await listCommunityTags(tx, a.scope.subAccountId, p), manage_url: reportsUrl(a.scope.subAccountId) }));
    },
    { readOnly: true },
  );

  tool(
    "create_community_tag",
    "Add a tag to a community (account admins and moderators; up to 50). Idempotent by name: a tag with the same name (or slug) is returned as it is.",
    { ...subArg, ...portalArg, name: z.string().min(1).max(30), color: color.optional() },
    async ({ sub_account_id, portal_id, name, color: c }) => {
      const a = await account(sub_account_id);
      return inPortal(a, portal_id, async (tx, p) => ({ tag: await createCommunityTag(tx, { ...a.scope, portalId: p }, { name, color: c ?? "primary" }) }));
    },
  );

  tool(
    "update_community_tag",
    "Rename a tag or change its colour (account admins and moderators). Posts keep the tag.",
    { ...subArg, tag_id: z.uuid(), name: z.string().min(1).max(30).optional(), color: color.optional() },
    async ({ sub_account_id, tag_id, name, color: c }) => {
      const a = await account(sub_account_id);
      if (!name && !c) throw new UserFacingError("Pass a new name or color.");
      return ctx.as(async (tx) => ({ tag: await updateCommunityTag(tx, a.scope.subAccountId, tag_id, { name, color: c }) }));
    },
  );

  tool(
    "delete_community_tag",
    "Delete a tag (account admins and moderators). It comes off every post; the posts stay.",
    { ...subArg, tag_id: z.uuid() },
    async ({ sub_account_id, tag_id }) => {
      const a = await account(sub_account_id);
      await ctx.as((tx) => deleteCommunityTag(tx, a.scope.subAccountId, tag_id));
      return { deleted: true };
    },
    { destructive: true },
  );

  tool(
    "reorder_community_tags",
    "Put a community's tags in this order (tag ids, first first). Tags left out keep their place after these.",
    { ...subArg, ...portalArg, tag_ids: z.array(z.uuid()).min(1).max(50) },
    async ({ sub_account_id, portal_id, tag_ids }) => {
      const a = await account(sub_account_id);
      return inPortal(a, portal_id, async (tx, p) => ({ order: await reorderCommunityTags(tx, a.scope.subAccountId, p, tag_ids) }));
    },
  );

  tool(
    "set_post_tags",
    "Set a post's tags (replaces them; up to 3, of the post's own community; an empty list takes them all off). The post's team author, account admins and moderators.",
    { ...subArg, post_id: z.uuid(), tag_ids: z.array(z.uuid()).max(3) },
    async ({ sub_account_id, post_id, tag_ids }) => {
      const a = await account(sub_account_id);
      return ctx.as(async (tx) => ({ tags: await setCommunityPostTags(tx, a.scope, post_id, tag_ids) }));
    },
  );

  tool(
    "create_rich_community_post",
    "Post in a community as the team with up to 10 images (https links, e.g. from upload_media; the first shows largest), up to 3 tags (ids or names), a poll (2-6 answers; multiple: several answers each; closes_at: ISO time with offset) and a preview card for the first non-video link in the text (fetched now; link_preview false skips it). post_as_user_id (owners and admins only; list_community_team_members) writes it as that team member. Members aren't emailed. For a single image or a scheduled post, create_community_post does it.",
    {
      ...subArg,
      community_id: z.uuid(),
      channel: z.string().min(1).max(80).describe("The channel's id or name"),
      title: z.string().max(200).optional(),
      body: z.string().min(1).max(10_000),
      images: z.array(z.string().max(1000)).max(10).optional(),
      tags: z.array(z.string().min(1).max(40)).max(3).optional().describe("Tag ids or names (list_community_tags)"),
      poll: z.object({ answers: z.array(z.string().min(1).max(80)).min(2).max(6), multiple: z.boolean().optional(), closes_at: z.iso.datetime({ offset: true }).optional() }).optional(),
      link_preview: z.boolean().optional(),
      post_as_user_id: postAsArg,
    },
    async ({ sub_account_id, community_id, channel, title, body, images, tags, poll, link_preview, post_as_user_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const video = firstVideoLink(body)?.url;
      const first = link_preview === false ? null : textLinks(body).find((l) => l !== video);
      const link = first ? await fetchLinkPreview(first) : null;
      return ctx.as(async (tx) => {
        const c = await getCommunity(tx, sub, community_id);
        if (!c) throw new UserFacingError("No community with that id (list_communities shows them).");
        const ch = c.channels.find((x) => x.id === channel) ?? c.channels.find((x) => x.name.toLowerCase() === channel.trim().toLowerCase());
        if (!ch) throw new UserFacingError(`No channel "${channel}" in this community. Channels: ${c.channels.map((x) => x.name).join(", ")}.`);
        let tagIds: string[] = [];
        if (tags?.length) {
          const all = await listCommunityTags(tx, sub, c.portalId);
          tagIds = tags.map((t) => {
            const hit = all.find((x) => x.id === t) ?? all.find((x) => x.name.toLowerCase() === t.trim().toLowerCase() || x.slug === t.trim().toLowerCase());
            if (!hit) throw new UserFacingError(`No tag "${t}" in this community. Tags: ${all.map((x) => x.name).join(", ") || "none yet (create_community_tag)"}.`);
            return hit.id;
          });
        }
        const id = await createRichTeamPost(tx, a.scope, community_id, {
          channelId: ch.id,
          title: title ?? "",
          body,
          images,
          tagIds,
          poll: poll ? { options: poll.answers, multiple: poll.multiple, closesAt: poll.closes_at ? new Date(poll.closes_at) : null } : null,
          link,
          postAs: post_as_user_id ?? null,
        });
        return { id, link_card: link ? { url: link.url, title: link.title } : null, url: `${ctx.origin}/s/${sub}/learning/community/${community_id}/p/${id}` };
      });
    },
  );

  tool(
    "get_post_reactions",
    "How many of each reaction a post has (like, love, celebrate, laugh, insightful, support) and the total. Who reacted stays in the portal.",
    { ...subArg, post_id: z.uuid() },
    async ({ sub_account_id, post_id }) => {
      const a = await account(sub_account_id);
      return ctx.as((tx) => postReactionCounts(tx, a.scope.subAccountId, post_id));
    },
    { readOnly: true },
  );

  tool(
    "list_post_media",
    "A post's images (https links) and files (name, type, size and storage path; members open files through a 10-minute link in the portal), in order.",
    { ...subArg, post_id: z.uuid() },
    async ({ sub_account_id, post_id }) => {
      const a = await account(sub_account_id);
      return ctx.as(async (tx) => ({ media: await listPostMedia(tx, a.scope.subAccountId, post_id) }));
    },
    { readOnly: true },
  );

  tool(
    "list_community_reports",
    "Reports members made on posts, comments and members (newest first): reason (spam, harassment, inappropriate, other), their note, who reported, what was reported and whether it's hidden. status: open (default), resolved, dismissed or all.",
    { ...subArg, ...portalArg, status: z.enum(["open", "resolved", "dismissed", "all"]).optional(), limit: z.number().int().min(1).max(200).optional() },
    async ({ sub_account_id, portal_id, status, limit }) => {
      const a = await account(sub_account_id);
      return inPortal(a, portal_id, async (tx, p) => {
        const rows = await listCommunityReports(tx, a.scope.subAccountId, { status: status ?? "open", portalId: portal_id ? p : undefined, limit: limit ?? 50 });
        return { reports: rows.map((r) => ({ ...r, reasonLabel: POST_REPORT_REASON_LABELS[r.reason] })), url: reportsUrl(a.scope.subAccountId) };
      });
    },
    { readOnly: true },
  );

  tool(
    "resolve_community_report",
    "Close a report as resolved (dealt with) or dismissed (nothing wrong). Account admins and moderators. To hide what was reported use hide_community_post or hide_community_comment.",
    { ...subArg, report_id: z.uuid(), status: z.enum(["resolved", "dismissed"]) },
    async ({ sub_account_id, report_id, status }) => {
      const a = await account(sub_account_id);
      await ctx.as((tx) => resolveCommunityReport(tx, a.scope.subAccountId, a.scope.userId, report_id, status));
      return { report_id, status };
    },
  );

  const hide = (type: "post" | "comment", hidden: boolean) => async ({ sub_account_id, id }: { sub_account_id?: string; id: string }) => {
    const a = await account(sub_account_id);
    await ctx.as((tx) => setCommunityHidden(tx, a.scope, { type, id }, hidden));
    return { [`${type}_id`]: id, hidden };
  };
  tool(
    "hide_community_post",
    "Hide a post from members (account admins and moderators). Moderators still see it, marked hidden, and can unhide it. Nothing is deleted.",
    { ...subArg, post_id: z.uuid() },
    ({ sub_account_id, post_id }) => hide("post", true)({ sub_account_id, id: post_id }),
  );
  tool(
    "unhide_community_post",
    "Show a hidden post to members again (account admins and moderators).",
    { ...subArg, post_id: z.uuid() },
    ({ sub_account_id, post_id }) => hide("post", false)({ sub_account_id, id: post_id }),
  );
  tool(
    "hide_community_comment",
    "Hide a comment from members, or with hidden false show it again (account admins and moderators). Nothing is deleted.",
    { ...subArg, comment_id: z.uuid(), hidden: z.boolean().optional() },
    ({ sub_account_id, comment_id, hidden }) => hide("comment", hidden ?? true)({ sub_account_id, id: comment_id }),
  );

  tool(
    "search_portal_content",
    "Search a client account's community posts and comments (the team's view), newest first: words (2+ letters) and/or a tag slug, optionally in one community (group) or portal.",
    { ...subArg, ...portalArg, q: z.string().max(100).optional(), community_id: z.uuid().optional(), tag: z.string().max(40).optional(), limit: z.number().int().min(1).max(50).optional() },
    async ({ sub_account_id, portal_id, q, community_id, tag, limit }) => {
      const a = await account(sub_account_id);
      return inPortal(a, portal_id, async (tx, p) => ({ results: await searchCommunityContent(tx, a.scope.subAccountId, q ?? "", { communityId: community_id, portalId: portal_id ? p : null, tag: tag?.trim().toLowerCase() || null, limit }) }));
    },
    { readOnly: true },
  );

  tool(
    "get_member_poll_settings",
    "A community's posting rules: whether members can add polls to their posts, and the blocked words that send a member's post to the moderators for approval.",
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) => {
      const a = await account(sub_account_id);
      return inPortal(a, portal_id, (tx, p) => getFeedSettings(tx, a.scope.subAccountId, p));
    },
    { readOnly: true },
  );

  tool(
    "set_member_poll_settings",
    "Change a community's posting rules (account admins and moderators): member_polls (members can add polls) and blocked_words (replaces the list; up to 200; a member's post containing one waits for a moderator).",
    { ...subArg, ...portalArg, member_polls: z.boolean().optional(), blocked_words: z.array(z.string().max(60)).max(200).optional() },
    async ({ sub_account_id, portal_id, member_polls, blocked_words }) => {
      const a = await account(sub_account_id);
      if (member_polls === undefined && !blocked_words) throw new UserFacingError("Pass member_polls or blocked_words.");
      return inPortal(a, portal_id, (tx, p) => setFeedSettings(tx, { ...a.scope, portalId: p }, { memberPolls: member_polls, blockedWords: blocked_words ? parseBlockedWords(blocked_words) : undefined }));
    },
  );
}
