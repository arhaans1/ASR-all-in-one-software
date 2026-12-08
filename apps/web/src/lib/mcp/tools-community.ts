import "server-only";
import {
  accountTimeZone,
  createTeamPost,
  deleteCommunityEvent,
  deleteScheduledPost,
  eventInputValue,
  getCommunity,
  listCommunityEvents,
  listPosts,
  listScheduledPosts,
  saveCommunityEvent,
  scheduleTeamPost,
  setPostPinned,
  UserFacingError,
} from "@asr/core";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

/**
 * Community team posts and events (docs/COMMUNITY.md), as the connected person: RLS decides (Community module; events
 * need "Moderate the community", pinning is admin-only). Emailing a post to members stays in the app (Email members).
 */

const localTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Use YYYY-MM-DDTHH:MM");

export function communityTools(tool: ToolFn, ctx: McpCtx) {
  const account = async (sub?: string) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "community");
    return a;
  };
  /** The community in this account, with its channels. */
  const community = async (tx: UserTx, sub: string, id: string) => {
    const c = await getCommunity(tx, sub, id);
    if (!c) throw new UserFacingError("No community with that id (list_communities shows them).");
    return c;
  };
  const adminUrl = (sub: string, id: string) => `${ctx.origin}/s/${sub}/community/${id}`;

  tool(
    "list_community_posts",
    "A community's newest posts (pinned first, up to 100), optionally in one channel: title, text, image, author, likes, comments and poll results; plus the scheduled team posts waiting to go out (times in the account's time zone) and the channels.",
    { ...subArg, community_id: z.uuid(), channel_id: z.uuid().optional() },
    async ({ sub_account_id, community_id, channel_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const c = await community(tx, sub, community_id);
        const [posts, scheduled, tz] = await Promise.all([listPosts(tx, community_id, channel_id), listScheduledPosts(tx, sub, community_id), accountTimeZone(tx, sub)]);
        return {
          channels: c.channels.map((ch) => ({ id: ch.id, name: ch.name, teamOnly: ch.teamOnly })),
          posts: posts.map((p) => ({
            id: p.id,
            channelId: p.channelId,
            title: p.title,
            body: p.body,
            imageUrl: p.imageUrl,
            pinned: p.pinned,
            likes: p.likeCount,
            comments: p.commentCount,
            author: p.authorName,
            byTeam: p.authorIsTeam,
            poll: p.pollOptions ? { answers: p.pollOptions, votes: p.pollCounts, closed: !!p.pollClosedAt } : null,
            createdAt: p.createdAt,
          })),
          scheduled: scheduled.map((s) => ({ id: s.id, channelId: s.channelId, title: s.title, body: s.body, publishAt: eventInputValue(s.publishAt, tz), author: s.authorName })),
          timeZone: tz,
          url: adminUrl(sub, community_id),
        };
      });
    },
    { readOnly: true },
  );

  tool(
    "create_community_post",
    "Post in a community as the team (anyone with the Community module): channel (id or name), title, text, optional image (https, e.g. from upload_media) and poll (2-6 answers). With publish_at (YYYY-MM-DDTHH:MM on the account's clock) it waits and goes live then. Members aren't emailed; the team can use Email members on the post in the app.",
    {
      ...subArg,
      community_id: z.uuid(),
      channel: z.string().min(1).max(80).describe("The channel's id or name (list_community_posts shows them)"),
      title: z.string().max(200).optional(),
      body: z.string().min(1).max(10_000),
      image_url: z.string().max(1000).optional(),
      poll_answers: z.array(z.string().min(1).max(80)).max(6).optional(),
      publish_at: localTime.optional(),
    },
    async ({ sub_account_id, community_id, channel, title, body, image_url, poll_answers, publish_at }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const c = await community(tx, sub, community_id);
        const ch = c.channels.find((x) => x.id === channel) ?? c.channels.find((x) => x.name.toLowerCase() === channel.trim().toLowerCase());
        if (!ch) throw new UserFacingError(`No channel "${channel}" in this community. Channels: ${c.channels.map((x) => x.name).join(", ")}.`);
        const input = { channelId: ch.id, title: title ?? "", body, imageUrl: image_url ?? null, pollOptions: poll_answers?.join("\n") ?? null };
        if (publish_at) {
          const s = await scheduleTeamPost(tx, a.scope, community_id, { ...input, publishAt: publish_at });
          return { scheduledId: s.id, publishAt: s.publishAt.toISOString(), url: adminUrl(sub, community_id) };
        }
        const id = await createTeamPost(tx, a.scope, community_id, input);
        return { id, url: adminUrl(sub, community_id) };
      });
    },
  );

  tool(
    "delete_scheduled_community_post",
    "Delete a scheduled community post before it goes out (its author or a moderator).",
    { ...subArg, scheduled_id: z.uuid() },
    async ({ sub_account_id, scheduled_id }) => {
      const a = await account(sub_account_id);
      await ctx.as((tx) => deleteScheduledPost(tx, a.scope.subAccountId, scheduled_id));
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "pin_community_post",
    "Pin a post to the top of its community, or unpin it (admins).",
    { ...subArg, post_id: z.uuid(), pinned: z.boolean() },
    async ({ sub_account_id, post_id, pinned }) => {
      const a = await account(sub_account_id);
      await ctx.as((tx) => setPostPinned(tx, a.scope.subAccountId, post_id, pinned));
      return { ok: true, pinned };
    },
  );

  tool(
    "list_community_events",
    "A community's events (live calls, meet-ups) on the portal's Calendar tab: upcoming (default) or past, with start times on the account's clock.",
    { ...subArg, community_id: z.uuid(), when: z.enum(["upcoming", "past"]).default("upcoming") },
    async ({ sub_account_id, community_id, when }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        await community(tx, sub, community_id);
        const [events, tz] = await Promise.all([listCommunityEvents(tx, community_id, when), accountTimeZone(tx, sub)]);
        return {
          timeZone: tz,
          events: events.map((e) => ({ id: e.id, title: e.title, description: e.description, startsAt: eventInputValue(e.startsAt, tz), durationMinutes: e.durationMinutes, location: e.location, reminders: e.reminders })),
          url: adminUrl(sub, community_id),
        };
      });
    },
    { readOnly: true },
  );

  tool(
    "save_community_event",
    'Add an event to a community, or change one (event_id; send every field again). Needs "Moderate the community". starts_at is on the account\'s clock (YYYY-MM-DDTHH:MM); location is a place or a link (e.g. a Zoom or Meet link); reminders "1d" / "1h" email members a day / an hour before.',
    {
      ...subArg,
      community_id: z.uuid(),
      event_id: z.uuid().optional(),
      title: z.string().min(1).max(200),
      description: z.string().max(5000).optional(),
      starts_at: localTime,
      duration_minutes: z.number().int().min(5).max(1440),
      location: z.string().max(500).optional(),
      reminders: z.array(z.enum(["1d", "1h"])).max(2).optional(),
    },
    async ({ sub_account_id, community_id, event_id, title, description, starts_at, duration_minutes, location, reminders }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const id = await ctx.as(async (tx) => {
        await community(tx, sub, community_id);
        return saveCommunityEvent(tx, a.scope, community_id, {
          id: event_id,
          title,
          description: description ?? "",
          startsAt: starts_at,
          durationMinutes: duration_minutes,
          location: location ?? "",
          reminders,
          origin: new URL(ctx.origin).origin,
        });
      });
      return { id, url: adminUrl(sub, community_id) };
    },
  );

  tool(
    "delete_community_event",
    'Delete a community event (needs "Moderate the community"). Ask the user first.',
    { ...subArg, event_id: z.uuid() },
    async ({ sub_account_id, event_id }) => {
      const a = await account(sub_account_id);
      await ctx.as((tx) => deleteCommunityEvent(tx, a.scope.subAccountId, event_id));
      return { ok: true };
    },
    { destructive: true },
  );
}
