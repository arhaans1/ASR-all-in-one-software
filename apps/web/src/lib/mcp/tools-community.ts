import "server-only";
import {
  accountTimeZone,
  getPortalSettings,
  PORTAL_FONTS,
  savePortalSettings,
  listBlockedMembers,
  removedMemberMessage,
  removeMember,
  unblockMember,
  addMemberByEmail,
  addTeamComment,
  postAuthorName,
  approveJoinRequest,
  joinRequestTarget,
  aboutStats,
  approvePendingPost,
  createTeamPost,
  removeCommunityImage,
  updatePost,
  declineJoinRequest,
  declinePendingPost,
  deleteChannel,
  deleteComment,
  deleteCommunity,
  deleteCommunityEvent,
  deleteScheduledPost,
  eventInputValue,
  EVENT_REPEATS,
  repeatLabel,
  getCommunity,
  getPost,
  listComments,
  postFollowerCount,
  listCommunityEvents,
  listJoinRequests,
  listMembers,
  listPendingPosts,
  listPosts,
  FEED_SORTS,
  listScheduledPosts,
  saveCommunityEvent,
  setJoinSettings,
  listGroupCourses,
  setGroupCourse,
  setMemberChat,
  setPollClosed,
  setPostApproval,
  scheduleTeamPost,
  sendReplyNotice,
  setMemberStatus,
  setPostPinned,
  portalRouteTag,
  portalShareLinks,
  portalSlug,
  portalUrl,
  directoryFilter,
  teamMember,
  teamMemberDirectory,
  setPortalSlug,
  UserFacingError,
  listCommunityRoles,
  setCommunityRole,
  makeCoursePrivate,
  listCourseGroups,
  addContactsToGroup,
  announcePost,
  giveCourseToContacts,
  LEARNING_BULK_MAX,
  postScheduledNow,
  removePostImage,
  rescheduleTeamPost,
  listInvites,
  createInvite,
  updateInvite,
  deleteInvite,
  inviteUrl,
  recentInviteJoins,
  type CommunityInvite,
} from "@asr/core";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { emailPortalLink } from "@/lib/portal-link";
import { purgePublicCache } from "@/lib/public-cache";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";
import { portalArg, usePortal } from "./tools-portals";

/**
 * Community team posts and events (docs/COMMUNITY.md), as the connected person: RLS decides (Community module; events
 * need "Moderate the community", pinning is admin-only). email_community_post is the app's "Email members" (admins, once
 * per post); a removed post image's file is removed with the server key only once RLS removed it from the post.
 */

const localTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Use YYYY-MM-DDTHH:MM");
/** "Post as" (docs/COMMUNITY.md "Post as and changing authors"): owners and admins write as someone else on the team. */
export const postAsArg = z.uuid().optional().describe("Owners and admins: write it as this team member (list_community_team_members); default the connected person");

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
  const adminUrl = (sub: string, id: string) => `${ctx.origin}/s/${sub}/learning/community/${id}`;

  tool(
    "list_community_posts",
    "A community's posts, up to 100 at a time, optionally in one channel: title, text, image, author, likes, comments, latest activity and poll results; plus the scheduled team posts waiting to go out (times in the account's time zone) and the channels. sort: new (default: pinned first, then newest), active (pinned first, then the latest post or comment) or top (most likes, then comments). For older posts pass offset (e.g. 100) while hasMore is true.",
    {
      ...subArg,
      community_id: z.uuid(),
      channel_id: z.uuid().optional(),
      sort: z.enum(FEED_SORTS).optional(),
      offset: z.number().int().min(0).max(10_000).optional(),
    },
    async ({ sub_account_id, community_id, channel_id, sort, offset }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const c = await community(tx, sub, community_id);
        const [posts, scheduled, tz] = await Promise.all([listPosts(tx, community_id, channel_id, { sort, offset, limit: 101 }), listScheduledPosts(tx, sub, community_id), accountTimeZone(tx, sub)]);
        return {
          channels: c.channels.map((ch) => ({ id: ch.id, name: ch.name, teamOnly: ch.teamOnly })),
          sort: sort ?? "new",
          offset: offset ?? 0,
          hasMore: posts.length > 100,
          posts: posts.slice(0, 100).map((p) => ({
            id: p.id,
            channelId: p.channelId,
            title: p.title,
            body: p.body,
            imageUrl: p.imageUrl,
            pinned: p.pinned,
            likes: p.likeCount,
            comments: p.commentCount,
            author: p.authorName,
            authorUserId: p.authorUserId,
            byTeam: p.authorIsTeam,
            poll: p.pollOptions ? { answers: p.pollOptions, votes: p.pollCounts, closed: !!p.pollClosedAt } : null,
            createdAt: p.createdAt,
            activeAt: p.activeAt,
          })),
          scheduled: scheduled.map((s) => ({ id: s.id, channelId: s.channelId, title: s.title, body: s.body, publishAt: eventInputValue(s.publishAt, tz), author: s.authorName, authorUserId: s.authorUserId })),
          timeZone: tz,
          url: adminUrl(sub, community_id),
        };
      });
    },
    { readOnly: true },
  );

  tool(
    "create_community_post",
    "Post in a community as the team (anyone with the Community module): channel (id or name), title, text, optional image (https, e.g. from upload_media) and poll (2-6 answers). With publish_at (YYYY-MM-DDTHH:MM on the account's clock) it waits and goes live then. post_as_user_id (owners and admins only; list_community_team_members shows who) writes it as that team member: their name, photo and Team badge. Members aren't emailed; the team can use Email members on the post in the app.",
    {
      ...subArg,
      community_id: z.uuid(),
      channel: z.string().min(1).max(80).describe("The channel's id or name (list_community_posts shows them)"),
      title: z.string().max(200).optional(),
      body: z.string().min(1).max(10_000),
      image_url: z.string().max(1000).optional(),
      poll_answers: z.array(z.string().min(1).max(80)).max(6).optional(),
      publish_at: localTime.optional(),
      post_as_user_id: postAsArg,
    },
    async ({ sub_account_id, community_id, channel, title, body, image_url, poll_answers, publish_at, post_as_user_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const c = await community(tx, sub, community_id);
        const ch = c.channels.find((x) => x.id === channel) ?? c.channels.find((x) => x.name.toLowerCase() === channel.trim().toLowerCase());
        if (!ch) throw new UserFacingError(`No channel "${channel}" in this community. Channels: ${c.channels.map((x) => x.name).join(", ")}.`);
        const input = { channelId: ch.id, title: title ?? "", body, imageUrl: image_url ?? null, pollOptions: poll_answers?.join("\n") ?? null, postAs: post_as_user_id ?? null };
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
    "update_community_post",
    "Edit a community post (moderators, account admins, or the team member who wrote it): title, text (body), image (image_url: https, e.g. from upload_media or pick_library_media; \"\" removes it) or channel (id or name, in the same community). Only what's passed changes. Members aren't notified of the edit.",
    {
      ...subArg,
      post_id: z.uuid(),
      title: z.string().max(200).optional().describe("\"\" removes the title"),
      body: z.string().min(1).max(10_000).optional(),
      image_url: z.string().max(1000).optional(),
      channel: z.string().min(1).max(80).optional().describe("Move it to this channel (id or name)"),
    },
    async ({ sub_account_id, post_id, title, body, image_url, channel }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const replaced = await ctx.as(async (tx) => {
        const post = await getPost(tx, sub, post_id);
        if (!post) throw new UserFacingError("No post with that id (list_community_posts shows them).");
        let channelId: string | undefined;
        if (channel) {
          const c = await community(tx, sub, post.communityId);
          const ch = c.channels.find((x) => x.id === channel) ?? c.channels.find((x) => x.name.toLowerCase() === channel.trim().toLowerCase());
          if (!ch) throw new UserFacingError(`No channel "${channel}" in this community. Channels: ${c.channels.map((x) => x.name).join(", ")}.`);
          channelId = ch.id;
        }
        return updatePost(tx, sub, post_id, { title, body, imageUrl: image_url, channelId });
      });
      // A member's uploaded image that the edit replaced is removed from storage (as delete_community_post does).
      await removeCommunityImage(replaced, sub);
      const post = await ctx.as((tx) => getPost(tx, sub, post_id));
      return { post: post && { id: post.id, communityId: post.communityId, channelId: post.channelId, title: post.title, body: post.body, imageUrl: post.imageUrl, pinned: post.pinned }, url: post ? adminUrl(sub, post.communityId) : null };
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
    "reschedule_community_post",
    "Move a scheduled community post (list_community_posts → scheduled) to another time: publish_at as YYYY-MM-DDTHH:MM on the account's clock (its author or a moderator).",
    { ...subArg, scheduled_id: z.uuid(), publish_at: localTime },
    async ({ sub_account_id, scheduled_id, publish_at }) => {
      const a = await account(sub_account_id);
      const at = await ctx.as((tx) => rescheduleTeamPost(tx, a.scope.subAccountId, scheduled_id, publish_at));
      return { scheduledId: scheduled_id, publishAt: at.toISOString() };
    },
  );

  tool(
    "post_scheduled_community_post_now",
    "Post a scheduled community post right away instead of at its time. It keeps its author when the connected person is an owner or admin (and the author is still on the team); otherwise the connected person becomes its author. Members aren't emailed (email_community_post does that).",
    { ...subArg, scheduled_id: z.uuid() },
    async ({ sub_account_id, scheduled_id }) => {
      const a = await account(sub_account_id);
      const id = await ctx.as((tx) => postScheduledNow(tx, a.scope, scheduled_id));
      return { id };
    },
  );

  tool(
    "remove_community_post_image",
    "Remove a post's image and keep the post (moderators). Ask the user first.",
    { ...subArg, post_id: z.uuid() },
    async ({ sub_account_id, post_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const image = await ctx.as((tx) => removePostImage(tx, sub, post_id));
      if (image) await removeCommunityImage(image, sub);
      return { removed: !!image };
    },
    { destructive: true },
  );

  tool(
    "email_community_post",
    "Email a live community post to the members (\"Email members\" in the app): to members with an email address and announcement emails on, as a broadcast tracked under Broadcasts. Admins only; once per post; needs email sending set up. Ask the user first.",
    { ...subArg, post_id: z.uuid() },
    async ({ sub_account_id, post_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const recipients = await ctx.as((tx) => announcePost(tx, sub, post_id, ctx.origin));
      return { recipients, url: `${ctx.origin}/s/${sub}/broadcasts` };
    },
  );

  tool(
    "add_contacts_to_group",
    `Add existing contacts (up to ${LEARNING_BULK_MAX}) to the main community or a group, as Members & access → Add to group does. No email is sent: send_portal_link sends a sign-in link.`,
    { ...subArg, community_id: z.uuid(), contact_ids: z.array(z.uuid()).min(1).max(LEARNING_BULK_MAX) },
    async ({ sub_account_id, community_id, contact_ids }) => {
      const a = await account(sub_account_id);
      const added = await ctx.as((tx) => addContactsToGroup(tx, { agencyId: a.scope.agencyId, subAccountId: a.scope.subAccountId }, community_id, contact_ids));
      return { added };
    },
  );

  tool(
    "give_course_to_contacts",
    `Give a course to existing contacts (up to ${LEARNING_BULK_MAX}), as Members & access → Give course does (needs Courses with "Edit courses and give access"). No email is sent: send_portal_link sends a sign-in link; enroll_student does one person by email with the invite.`,
    { ...subArg, course_id: z.uuid(), contact_ids: z.array(z.uuid()).min(1).max(LEARNING_BULK_MAX) },
    async ({ sub_account_id, course_id, contact_ids }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "courses");
      const given = await ctx.as((tx) => giveCourseToContacts(tx, { agencyId: a.scope.agencyId, subAccountId: a.scope.subAccountId }, course_id, contact_ids));
      return { given };
    },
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
    "A community's events (live calls, meet-ups) on the portal's Calendar tab: upcoming (default) or past, with start times on the account's clock. A repeating event is listed once: repeat (daily, weekdays, weekly, biweekly, monthly), repeatsLabel, repeatUntil, skippedDates and nextStartsAt (its next date; \"past\" lists repeating events that have ended).",
    { ...subArg, community_id: z.uuid(), when: z.enum(["upcoming", "past"]).default("upcoming") },
    async ({ sub_account_id, community_id, when }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        await community(tx, sub, community_id);
        const [events, tz] = await Promise.all([listCommunityEvents(tx, community_id, when), accountTimeZone(tx, sub)]);
        return {
          timeZone: tz,
          events: events.map((e) => ({
            id: e.id,
            title: e.title,
            description: e.description,
            startsAt: eventInputValue(e.startsAt, tz),
            nextStartsAt: e.nextStartsAt ? eventInputValue(e.nextStartsAt, tz) : null,
            durationMinutes: e.durationMinutes,
            location: e.location,
            reminders: e.reminders,
            repeat: e.repeat,
            repeatsLabel: repeatLabel(e, tz),
            repeatUntil: e.repeatUntil,
            skippedDates: e.skippedDates,
          })),
          url: adminUrl(sub, community_id),
        };
      });
    },
    { readOnly: true },
  );

  tool(
    "save_community_event",
    'Add an event to a community, or change one (event_id; send every field again). Needs "Moderate the community". starts_at is on the account\'s clock (YYYY-MM-DDTHH:MM); location is a place or a link (e.g. a Zoom or Meet link); reminders "1d" / "1h" email members a day / an hour before (each date of a repeating event). repeat makes it repeat on the account\'s clock from starts_at: daily, weekdays (Monday to Friday), weekly, biweekly (every 2 weeks), monthly (the same date) or "none"; repeat_until is the last day (YYYY-MM-DD, null for no end); skipped_dates are days it skips (YYYY-MM-DD, replaces the list). Leave repeat out to keep how it repeats.',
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
      repeat: z.enum([...EVENT_REPEATS, "none"]).optional(),
      repeat_until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      skipped_dates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(100).optional(),
    },
    async ({ sub_account_id, community_id, event_id, title, description, starts_at, duration_minutes, location, reminders, repeat, repeat_until, skipped_dates }) => {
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
          ...(repeat === undefined ? {} : { repeat: repeat === "none" ? "" : repeat, repeatUntil: repeat_until ?? "" }),
          ...(skipped_dates === undefined ? {} : { skippedDates: skipped_dates }),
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

  // ── Waiting posts and join requests (docs/COMMUNITY.md "Post approval", "Joining groups") ──
  tool(
    "list_community_waiting",
    "What's waiting for a moderator in a community: members' posts held for approval (oldest first) and requests to join (with their answers to the group's questions).",
    { ...subArg, community_id: z.uuid() },
    async ({ sub_account_id, community_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const c = await community(tx, sub, community_id);
        const [posts, requests] = await Promise.all([listPendingPosts(tx, sub, community_id), listJoinRequests(tx, sub, community_id)]);
        const channel = new Map(c.channels.map((ch) => [ch.id, ch.name]));
        return {
          posts: posts.map((p) => ({ id: p.id, channel: channel.get(p.channelId) ?? null, title: p.title, body: p.body, imageUrl: p.imageUrl, author: p.authorName, createdAt: p.createdAt })),
          joinRequests: requests.map((r) => ({ id: r.id, name: r.name, email: r.email, answers: r.questions.map((q, i) => ({ question: q, answer: r.answers[i] ?? "" })), createdAt: r.createdAt })),
          url: adminUrl(sub, community_id),
        };
      });
    },
    { readOnly: true },
  );

  tool(
    "decide_community_post",
    "Approve a member's waiting post (it goes up in the feed as theirs) or decline it (it's deleted). Admins and moderators. A declined post with a picture is declined in the app instead, so its picture is removed too.",
    { ...subArg, community_id: z.uuid(), pending_id: z.uuid(), decision: z.enum(["approve", "decline"]) },
    async ({ sub_account_id, community_id, pending_id, decision }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        if (decision === "approve") return { postId: await approvePendingPost(tx, sub, pending_id) };
        const waiting = (await listPendingPosts(tx, sub, community_id)).find((p) => p.id === pending_id);
        if (!waiting) throw new UserFacingError("That post isn't waiting any more (list_community_waiting shows what is).");
        if (waiting.imageUrl) throw new UserFacingError(`This post has a picture: decline it in the app (${adminUrl(sub, community_id)}) so the picture is removed too.`);
        await declinePendingPost(tx, sub, pending_id);
        return { ok: true };
      });
    },
  );

  tool(
    "decide_join_request",
    "Approve a request to join a group or the main community (they become a member) or decline it. Admins and moderators. Approving a request from the portal's About page (the main community) also emails them a sign-in link (invite.status).",
    { ...subArg, request_id: z.uuid(), decision: z.enum(["approve", "decline"]) },
    async ({ sub_account_id, request_id, decision }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const target = await ctx.as(async (tx) => {
        const t = await joinRequestTarget(tx, sub, request_id);
        if (decision === "approve") await approveJoinRequest(tx, sub, request_id);
        else await declineJoinRequest(tx, sub, request_id);
        return t;
      });
      // A request from the portal's About page (the main community): approving emails them a sign-in link.
      if (decision === "approve" && target?.kind === "general" && target.email) {
        const invite = await emailPortalLink(ctx.as, sub, target.email, { communityId: target.communityId }, { invite: true, origin: ctx.origin });
        return { ok: true, decision, invite };
      }
      return { ok: true, decision };
    },
  );

  // ── Members and comments (docs/COMMUNITY.md "Members", "Comments") ──
  tool(
    "list_community_members",
    "A community's members (newest first, up to 1,000): name, email, active or removed, how they joined (source; invite is the name of the invite link they joined by), when, and how many posts they wrote. Optionally only active or removed ones, or a name / email search.",
    { ...subArg, community_id: z.uuid(), status: z.enum(["active", "removed"]).optional(), query: z.string().max(100).optional() },
    async ({ sub_account_id, community_id, status, query }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        await community(tx, sub, community_id);
        const q = query?.trim().toLowerCase();
        const members = (await listMembers(tx, community_id)).filter((m) => (!status || m.status === status) && (!q || m.name.toLowerCase().includes(q) || (m.email ?? "").toLowerCase().includes(q)));
        return { members, url: `${adminUrl(sub, community_id)}?tab=members` };
      });
    },
    { readOnly: true },
  );

  tool(
    "list_portal_members",
    "The member portal's Members tab as members see it (docs/COMMUNITY.md \"Members tab\"): everyone who can open the main community, the team included. counts: members (the About card's number), admins (owners, admins, moderators and the team: the \"Admins\" chip; team is the same number) and online (a portal page in the last 5 minutes). Each person: full name, @handle, role (owner, admin, moderator, team or null), headline, bio, link, links (up to 5 web addresses), location, avatar_url (their photo, or null), joined_at, last_active, online, level and points. filter all / admins / online (team works as admins), search by name, @handle, headline or place, sort recent (last active, the default) / newest / name, and pages (limit up to 100, offset). get_portal_member shows one person's profile page; get_contact their CRM details.",
    {
      ...subArg,
      filter: z.enum(["all", "admins", "team", "online"]).default("all"),
      query: z.string().max(60).optional(),
      sort: z.enum(["recent", "newest", "name"]).default("recent"),
      limit: z.number().int().min(1).max(100).default(30),
      offset: z.number().int().min(0).max(100_000).default(0),
      ...portalArg,
    },
    async ({ sub_account_id, filter, query, sort, limit, offset, portal_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const portal = await usePortal(tx, sub, portal_id);
        const dir = await teamMemberDirectory(tx, sub, { q: query, filter: directoryFilter(filter), sort, limit, offset });
        const { community: _community, ...rest } = dir ?? { counts: { members: 0, admins: 0, team: 0, online: 0 }, total: 0, members: [], community: null };
        const members = rest.members.map(({ me: _me, ...m }) => m);
        return { ...rest, members, has_more: offset + members.length < rest.total, portalUrl: `${await portalUrl(tx, portal, ctx.origin)}/members` };
      });
    },
    { readOnly: true },
  );

  tool(
    "get_portal_member",
    "One person's profile page in the member portal (docs/COMMUNITY.md \"Members tab\"), by contact_id from list_portal_members: their card (full name, @handle, role, photo, headline, bio, links, location, joined_at, last_active, online, level, points), the main community and groups they're in, their courses, their 10 latest posts (with community, likes and comments) and post_count, comment_count and likes_received. Members see only the groups and courses they share with the person; the team sees all. Null when they aren't on the Members tab.",
    { ...subArg, contact_id: z.uuid(), ...portalArg },
    async ({ sub_account_id, contact_id, portal_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const portal = await usePortal(tx, sub, portal_id);
        const m = await teamMember(tx, sub, contact_id);
        if (!m) return { member: null };
        const { me: _me, ...member } = m;
        return { member, portalUrl: `${await portalUrl(tx, portal, ctx.origin)}/members/${contact_id}` };
      });
    },
    { readOnly: true },
  );

  tool(
    "add_community_member",
    "Add someone to a community by email (a contact is made if there's none; a removed member comes back). By default they get an email from the account with a sign-in link to the student portal that works for 7 days (send_invite false to skip it). invite.status: sent, blocked (the community, or its course, is a draft: invite.reason says what to publish), no_access, invalid or failed. Admins and moderators.",
    { ...subArg, community_id: z.uuid(), email: z.string().max(254), name: z.string().max(120).optional(), send_invite: z.boolean().default(true) },
    async ({ sub_account_id, community_id, email, name, send_invite }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const { contactId, portalId } = await ctx.as(async (tx) => {
        const c = await community(tx, sub, community_id);
        return { contactId: await addMemberByEmail(tx, a.scope, community_id, { email, name }), portalId: c.portalId };
      });
      const invite = send_invite ? await emailPortalLink(ctx.as, sub, email, { communityId: community_id }, { invite: true, origin: ctx.origin }) : null;
      const link = invite?.portalUrl ?? (await ctx.as((tx) => portalUrl(tx, portalId, ctx.origin)));
      return { contactId, invite, portalUrl: link, url: `${adminUrl(sub, community_id)}?tab=members` };
    },
  );

  tool(
    "send_portal_link",
    "Email a student or community member a fresh sign-in link to the student portal (works 24 hours), the same email the portal's sign-in form sends. Pass the course_id or community_id they belong to. status: sent, blocked (a draft: reason says what to publish), no_access (no active access in this account), invalid or failed. Ask the user before sending.",
    { ...subArg, email: z.string().max(254), course_id: z.uuid().optional(), community_id: z.uuid().optional() },
    async ({ sub_account_id, email, course_id, community_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      if (!course_id === !community_id) throw new UserFacingError("Pass either course_id or community_id.");
      return emailPortalLink(ctx.as, sub, email, course_id ? { courseId: course_id } : { communityId: community_id! }, { invite: false, origin: ctx.origin });
    },
  );

  tool(
    "set_community_member_status",
    "Remove a member from a community (they lose access; their posts stay) or bring a removed member back. Admins and moderators. Ask the user before removing someone.",
    { ...subArg, member_id: z.uuid(), status: z.enum(["active", "removed"]) },
    async ({ sub_account_id, member_id, status }) => {
      const a = await account(sub_account_id);
      await ctx.as((tx) => setMemberStatus(tx, a.scope.subAccountId, member_id, status));
      return { ok: true, status };
    },
  );

  tool(
    "remove_member",
    "Remove someone from ALL of this account's courses and communities in one go (any source: payment, the team, an automation, a bundle). Nothing is refunded and subscriptions aren't cancelled. With block: true, no later purchase, automation, join request or team action gives them access until unblock_member. Adds a note to the contact. Needs Edit courses and Moderate the community. Ask the user before calling.",
    { ...subArg, contact_id: z.uuid(), block: z.boolean().default(false) },
    async ({ sub_account_id, contact_id, block }) => {
      await account(sub_account_id);
      const r = await ctx.as((tx) => removeMember(tx, contact_id, { block }));
      return { ok: true, ...r, message: removedMemberMessage(r) };
    },
    { destructive: true },
  );

  tool(
    "unblock_member",
    "Unblock someone blocked by remove_member, so purchases, automations and the team can give them access again. Nothing is given back by itself. Needs Edit courses and Moderate the community.",
    { ...subArg, contact_id: z.uuid() },
    async ({ sub_account_id, contact_id }) => {
      await account(sub_account_id);
      return { ok: true, unblocked: await ctx.as((tx) => unblockMember(tx, contact_id)) };
    },
  );

  tool(
    "list_blocked_members",
    "People blocked from this account's courses and community (name, email, when, by whom).",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await account(sub_account_id);
      return { blocked: await ctx.as((tx) => listBlockedMembers(tx, a.scope.subAccountId)) };
    },
    { readOnly: true },
  );

  tool(
    "get_community_post",
    "One community post with its author (authorUserId for a team post) and its comments (oldest first: author, authorUserId for the team's, team or member, text, time, likes, editedAt; a reply has parentId, the comment it sits under) and how many members follow it.",
    { ...subArg, post_id: z.uuid() },
    async ({ sub_account_id, post_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const post = await getPost(tx, sub, post_id);
        if (!post) throw new UserFacingError("No post with that id (list_community_posts shows them).");
        const comments = await listComments(tx, post_id);
        return {
          post: {
            id: post.id,
            communityId: post.communityId,
            channelId: post.channelId,
            title: post.title,
            body: post.body,
            imageUrl: post.imageUrl,
            pinned: post.pinned,
            likeCount: post.likeCount,
            author: await postAuthorName(tx, post),
            authorUserId: post.authorUserId,
            byTeam: !!post.authorUserId,
            createdAt: post.createdAt,
            editedAt: post.editedAt,
            followers: await postFollowerCount(tx, post_id),
          },
          comments,
          url: `${adminUrl(sub, post.communityId)}/p/${post.id}`,
        };
      });
    },
    { readOnly: true },
  );

  tool(
    "comment_on_community_post",
    "Comment on a community post as the connected person (the team), or with reply_to_comment_id reply under that comment (get_community_post lists them). post_as_user_id (owners and admins only; list_community_team_members) writes it as that team member. The member who wrote the post, or the comment answered, gets the usual reply email if they want it. Show the user the comment before posting.",
    { ...subArg, post_id: z.uuid(), text: z.string().min(1).max(5000), reply_to_comment_id: z.uuid().optional(), post_as_user_id: postAsArg },
    async ({ sub_account_id, post_id, text, reply_to_comment_id, post_as_user_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const id = await ctx.as(async (tx) => {
        if (!(await getPost(tx, sub, post_id))) throw new UserFacingError("No post with that id (list_community_posts shows them).");
        return addTeamComment(tx, a.scope, post_id, text, reply_to_comment_id, post_as_user_id);
      });
      // Same as the app: a failed reply email never fails the comment.
      try {
        await ctx.service((tx) => sendReplyNotice(tx, id, new URL(ctx.origin).origin));
      } catch (error) {
        console.error("reply email failed", error);
      }
      return { id };
    },
  );

  tool(
    "delete_community_comment",
    "Delete a comment on a community post (moderators, or your own). Ask the user first.",
    { ...subArg, comment_id: z.uuid() },
    async ({ sub_account_id, comment_id }) => {
      const a = await account(sub_account_id);
      await ctx.as((tx) => deleteComment(tx, a.scope.subAccountId, comment_id));
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "delete_community_channel",
    "Delete a channel of a community together with every post, scheduled post and waiting post in it (admins). This can't be undone: ask the user first, and say how many posts go. A community keeps at least one channel.",
    { ...subArg, community_id: z.uuid(), channel_id: z.uuid() },
    async ({ sub_account_id, community_id, channel_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const c = await community(tx, sub, community_id);
        const ch = c.channels.find((x) => x.id === channel_id);
        if (!ch) throw new UserFacingError("No channel with that id in this community (list_communities shows them).");
        if (c.channels.length === 1) throw new UserFacingError("A community needs at least one channel; add another first.");
        await deleteChannel(tx, sub, channel_id);
        if ((await community(tx, sub, community_id)).channels.some((x) => x.id === channel_id)) throw new UserFacingError("Only admins can delete channels.");
        return { ok: true, deleted: ch.name };
      });
    },
    { destructive: true },
  );

  tool(
    "set_community_settings",
    "Change a community's member settings (admins); pass only what changes. post_approval: members' new posts wait for an admin or moderator (list_community_waiting, decide_community_post). join_mode (groups without a course, and the main community): closed (added by the team or a product), open (a group: join with one click in the portal; the main community: anyone joins from the portal's About page with name and email and gets a sign-in link, see set_portal_branding about_page) or request (they answer up to 3 join_questions; approve with decide_join_request). member_chat (main community only): members can message each other one to one.",
    {
      ...subArg,
      community_id: z.uuid(),
      post_approval: z.boolean().optional(),
      join_mode: z.enum(["closed", "open", "request"]).optional(),
      join_questions: z.array(z.string().trim().min(1).max(200)).max(3).optional(),
      member_chat: z.boolean().optional(),
    },
    async ({ sub_account_id, community_id, post_approval, join_mode, join_questions, member_chat }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const c = await ctx.as((tx) => getCommunity(tx, sub, community_id));
      if (!c) throw new UserFacingError("No community with that id in this client account.");
      if (member_chat !== undefined && c.kind !== "general") throw new UserFacingError("Member chat is a setting of the main community.");
      await ctx.as(async (tx) => {
        if (post_approval !== undefined) await setPostApproval(tx, sub, community_id, post_approval);
        if (join_mode !== undefined || join_questions !== undefined) {
          await setJoinSettings(tx, sub, community_id, { mode: join_mode ?? c.joinMode, questions: (join_questions ?? c.joinQuestions).join("\n") });
        }
        if (member_chat !== undefined) await setMemberChat(tx, sub, member_chat);
      });
      const now = (await ctx.as((tx) => getCommunity(tx, sub, community_id)))!;
      return { id: now.id, postApproval: now.postApproval, joinMode: now.joinMode, joinQuestions: now.joinQuestions, memberChat: now.kind === "general" ? now.memberChat : undefined };
    },
  );

  // ── Invite links (docs/COURSES.md "Invite links") ──
  const inviteOut = (i: CommunityInvite, portal: string) => ({
    id: i.id,
    label: i.label,
    url: inviteUrl(portal, i.token),
    state: i.state,
    uses: i.uses,
    maxUses: i.maxUses,
    expiresAt: i.expiresAt?.toISOString() ?? null,
    createdAt: i.createdAt.toISOString(),
  });

  tool(
    "list_invite_links",
    "The invite links of the main community or a group without a course (docs/COURSES.md \"Invite links\"): name, link, state (ok, off, expired, used_up), joins so far, the latest people who joined by it (latest, up to 3), most joins and the last moment it works. Anyone with a working link joins, even when joining is closed or by request; removed and blocked people can't.",
    { ...subArg, community_id: z.uuid() },
    async ({ sub_account_id, community_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const c = await community(tx, sub, community_id);
        const portal = await portalUrl(tx, c.portalId, ctx.origin);
        const latest = await recentInviteJoins(tx, sub, community_id);
        return { links: (await listInvites(tx, sub, community_id)).map((i) => ({ ...inviteOut(i, portal), latest: latest[i.id] ?? [] })) };
      });
    },
  );

  tool(
    "create_invite_link",
    "Make an invite link to the main community or a group without a course (admins). Share the returned url: new people enter their name and email and get a sign-in link by email; members join with one click. Optional label (only the team sees it), expires_on (YYYY-MM-DD, the last day it works in the account's time zone) and max_uses (1-100,000).",
    { ...subArg, community_id: z.uuid(), label: z.string().max(80).optional(), expires_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), max_uses: z.number().int().min(1).max(100000).optional() },
    async ({ sub_account_id, community_id, label, expires_on, max_uses }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const c = await community(tx, sub, community_id);
        const i = await createInvite(tx, sub, community_id, { label, expiresOn: expires_on, maxUses: max_uses });
        return inviteOut(i, await portalUrl(tx, c.portalId, ctx.origin));
      });
    },
  );

  tool(
    "update_invite_link",
    "Change an invite link (admins); pass only what changes. label (\"\" clears it), expires_on (YYYY-MM-DD, \"\" for no end), max_uses (null for no limit), off (true stops the link working until turned on again; people who joined stay).",
    {
      ...subArg,
      invite_id: z.uuid(),
      label: z.string().max(80).optional(),
      expires_on: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal("")]).optional(),
      max_uses: z.number().int().min(1).max(100000).nullable().optional(),
      off: z.boolean().optional(),
    },
    async ({ sub_account_id, invite_id, label, expires_on, max_uses, off }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const changes: Parameters<typeof updateInvite>[3] = {};
      if (label !== undefined) changes.label = label;
      if (expires_on !== undefined) changes.expiresOn = expires_on;
      if (max_uses !== undefined) changes.maxUses = max_uses ?? "";
      if (off !== undefined) changes.off = off;
      await ctx.as((tx) => updateInvite(tx, sub, invite_id, changes));
      return { ok: true, invite_id };
    },
  );

  tool(
    "delete_invite_link",
    "Delete an invite link (admins): it stops working for good. People who joined by it stay members. To pause a link instead, use update_invite_link with off.",
    { ...subArg, invite_id: z.uuid() },
    async ({ sub_account_id, invite_id }) => {
      const a = await account(sub_account_id);
      await ctx.as((tx) => deleteInvite(tx, a.scope.subAccountId, invite_id));
      return { ok: true, invite_id };
    },
  );

  tool(
    "list_group_courses",
    "The courses a group gives its members (docs/COURSES.md \"Courses in a group\"): mode included (everyone in the group gets it straight away), after_days (that many days after joining the group), on_date (from opens_on), level (unlocks at that community level) or paid (shown in the group with its price).",
    { ...subArg, community_id: z.uuid() },
    async ({ sub_account_id, community_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const c = await getCommunity(tx, sub, community_id);
        if (!c || c.kind !== "group") throw new UserFacingError("No group with that id in this client account (list_communities shows them).");
        return { courses: (await listGroupCourses(tx, community_id)).map((g) => ({ courseId: g.courseId, title: g.courseTitle, status: g.courseStatus, mode: g.rule, level: g.level, afterDays: g.afterDays, opensOn: g.opensOn })) };
      });
    },
  );

  tool(
    "set_group_course",
    "Set how a group gives a course (needs courses edit and community moderate). mode included: everyone in the group is enrolled while they're in it, and leaving removes only that access (not a purchase, another group or a bundle); level: unlocks when the member reaches level 2-20; paid: shows in the group with its price (Buy now); after_days: everyone in the group, after_days (1-365) days after they joined it; on_date: everyone in the group from opens_on (YYYY-MM-DD, midnight in the account's time zone); null: the group stops giving it. Not the group's own course.",
    {
      ...subArg,
      community_id: z.uuid(),
      course_id: z.uuid(),
      mode: z.enum(["included", "after_days", "on_date", "level", "paid"]).nullable(),
      level: z.number().int().min(2).max(20).optional(),
      after_days: z.number().int().min(1).max(365).optional(),
      opens_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    },
    async ({ sub_account_id, community_id, course_id, mode, level, after_days, opens_on }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const c = await getCommunity(tx, sub, community_id);
        if (!c || c.kind !== "group") throw new UserFacingError("No group with that id in this client account (list_communities shows them).");
        await setGroupCourse(tx, a.scope, { communityId: community_id, courseId: course_id, mode, level: level ?? null, afterDays: after_days ?? null, opensOn: opens_on ?? null });
        return { courses: (await listGroupCourses(tx, community_id)).map((g) => ({ courseId: g.courseId, title: g.courseTitle, mode: g.rule, level: g.level, afterDays: g.afterDays, opensOn: g.opensOn })) };
      });
    },
  );

  tool(
    "make_course_private",
    "Make a course private (docs/COURSES.md \"Who gets a course\"): no group gives, shows or unlocks it any more and its community unlock level is turned off, so only people you add (or who buy through a link, a subscription or an automation) get it. People who got it only through a group lose it; everyone else keeps it. Needs courses edit and community moderate.",
    { ...subArg, course_id: z.uuid() },
    async ({ sub_account_id, course_id }) => {
      const a = await account(sub_account_id);
      return ctx.as(async (tx) => {
        await makeCoursePrivate(tx, a.scope.subAccountId, course_id);
        return { ok: true, groups: await listCourseGroups(tx, course_id) };
      });
    },
  );

  tool(
    "list_community_roles",
    "Who moderates a community or group (docs/COMMUNITY.md \"Roles and moderation\"): people made a moderator or admin there by hand. Without a role set, the account owner is owner and team members who can moderate the community are admins of every community and group. Owners, admins and moderators moderate in the member portal.",
    { ...subArg, community_id: z.uuid() },
    async ({ sub_account_id, community_id }) => {
      const a = await account(sub_account_id);
      return ctx.as(async (tx) => ({ roles: await listCommunityRoles(tx, a.scope.subAccountId, community_id) }));
    },
  );

  tool(
    "set_community_role",
    "Make contacts moderators (or admins) of the main community or one group, or take the role away with role null (admins and people who can moderate the community). Moderators pin and delete members' posts, remove comments, approve waiting posts and join requests and close polls, in the member portal. Only works while they're members there.",
    { ...subArg, community_id: z.uuid(), contact_ids: z.array(z.uuid()).min(1).max(500), role: z.enum(["moderator", "admin"]).nullable() },
    async ({ sub_account_id, community_id, contact_ids, role }) => {
      const a = await account(sub_account_id);
      return ctx.as(async (tx) => {
        const changed = await setCommunityRole(tx, a.scope, community_id, contact_ids, role);
        return { changed, roles: await listCommunityRoles(tx, a.scope.subAccountId, community_id) };
      });
    },
  );

  tool(
    "close_community_poll",
    "Close a post's poll (members can no longer vote; results stay), or open it again with closed false. Admins and moderators.",
    { ...subArg, post_id: z.uuid(), closed: z.boolean().default(true) },
    async ({ sub_account_id, post_id, closed }) => {
      const a = await account(sub_account_id);
      await ctx.as((tx) => setPollClosed(tx, a.scope.subAccountId, post_id, closed));
      return { ok: true, closed };
    },
  );

  tool(
    "delete_community",
    "Delete a group with its channels, posts and members' place in it (admins). The main community can't be deleted (set it to draft with update_community). Ask the user first.",
    { ...subArg, community_id: z.uuid() },
    async ({ sub_account_id, community_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      if (!(await ctx.as((tx) => getCommunity(tx, sub, community_id)))) throw new UserFacingError("No community with that id in this client account.");
      await ctx.as((tx) => deleteCommunity(tx, sub, community_id));
      if (await ctx.as((tx) => getCommunity(tx, sub, community_id))) throw new UserFacingError("Only admins can delete a group.");
      return { ok: true };
    },
    { destructive: true },
  );

  // ── Portal branding (docs/COURSES.md "Portal branding") ─────────────────────────────────────
  /** Courses or Community: the portal serves both. */
  const portalAccount = async (sub: string | undefined, admin?: string) => {
    const a = await ctx.account(sub);
    try {
      requireModuleAccess(a, "community", { admin });
    } catch {
      requireModuleAccess(a, "courses", { admin });
    }
    return a;
  };
  const image = z.union([z.url().startsWith("https://").max(1000), z.literal(""), z.null()]).optional();
  const color = z.union([z.string().regex(/^#[0-9a-fA-F]{6}$/), z.literal(""), z.null()]).optional();
  const text = (max: number) => z.union([z.string().max(max), z.null()]).optional();

  tool(
    "get_portal_branding",
    "A community's member portal branding (Courses & Community → Branding; portal_id picks the community, the first one when left out): portal name, tagline, logos, app icon, cover, welcome banner, sign-in background, link preview image, colours, theme, font, what members and the team are called, the welcome message, the About page for signed-out visitors (aboutPage, aboutText; aboutStats: its visits, joins and join requests in the last 30 days) and onboarding (welcomePopup, welcomeTitle, welcomeText, guidelines with guidelinesUpdatedAt, checklist). Empty fields fall back to the brand kit, then the agency.",
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) => {
      const a = await portalAccount(sub_account_id);
      const sub = a.scope.subAccountId;
      const [portal, settings, portalAddress, link, aboutStatsNow] = await ctx.as(async (tx) => {
        const p = await usePortal(tx, sub, portal_id);
        return [p, await getPortalSettings(tx, sub, p), await portalSlug(tx, p), await portalUrl(tx, p, ctx.origin), await aboutStats(tx, sub)] as const;
      });
      return { portalId: portal, settings, aboutStats: aboutStatsNow, portalAddress, portalUrl: link, adminUrl: `${ctx.origin}/s/${sub}/learning/branding` };
    },
  );

  tool(
    "list_portal_links",
    "A community's member portal share links (Courses & Community → Overview → Share links; portal_id picks the community, the first one when left out): the portal's own link, then one for each published course, live group and upcoming event (with its start time). Someone who opens one while signed out signs in first, then lands on that page. Good for emails, posts and QR codes.",
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) => {
      const a = await portalAccount(sub_account_id);
      const sub = a.scope.subAccountId;
      const [link, links] = await ctx.as(async (tx) => {
        const p = await usePortal(tx, sub, portal_id);
        return [await portalUrl(tx, p, ctx.origin), await portalShareLinks(tx, sub)] as const;
      });
      return { portalUrl: link, links: links.map((l) => ({ kind: l.kind, id: l.id, name: l.name, url: `${link}${l.path}`, note: l.note, startsAt: l.startsAt ?? null })) };
    },
  );

  tool(
    "set_portal_address",
    "Set a community's member portal address name (account admins; portal_id picks the community, the first one when left out; Courses & Community → Domain → Portal address): without its own domain the portal's link becomes <app address>/learn/<name> instead of a long code, and old links keep working. 3–32 lowercase letters, numbers and hyphens, unique across all accounts; \"\" goes back to the code. A live portal domain (add_domain with purpose portal) still comes first.",
    { ...subArg, name: z.string().max(40), ...portalArg },
    async ({ sub_account_id, name, portal_id }) => {
      const a = await portalAccount(sub_account_id, "Only account admins can change the portal's address.");
      const sub = a.scope.subAccountId;
      const { portal, slug, old } = await ctx.as(async (tx) => {
        const p = await usePortal(tx, sub, portal_id);
        return { portal: p, ...(await setPortalSlug(tx, { ...a.scope, portalId: p }, name)) };
      });
      purgePublicCache([portal, ...(old ? [old] : []), ...(slug ? [slug] : [])].map(portalRouteTag));
      return { portalId: portal, portalAddress: slug, portalUrl: await ctx.as((tx) => portalUrl(tx, portal, ctx.origin)) };
    },
  );

  tool(
    "set_portal_branding",
    `Change a community's member portal branding (account admins; portal_id picks the community, the first one when left out); pass only what changes, "" or null clears a field (it then falls back to the brand kit). Images are https addresses (upload_media or the Library give one); sizes: logo about 480×120, app icon 512×512 square, cover 1600×500, welcome banner 1680×600, sign-in background 1920×1080, link preview 1200×630. Colours are #rrggbb (with no custom theme set, the portal's theme is drawn from them). theme (light, dark or system) is still accepted and saved but has no visual effect: a portal has one custom theme and no light/dark modes (set_portal_theme, apply_portal_theme_preset). font: one of ${PORTAL_FONTS.join(", ")}, or "" for the app's own. welcome_message: {first_name} becomes the member's first name.`,
    {
      ...subArg,
      portal_name: text(80),
      tagline: text(160),
      logo_url: image,
      logo_dark_url: image,
      icon_url: image,
      cover_url: image,
      welcome_banner_url: image,
      login_background_url: image,
      og_image_url: image,
      brand_color: color,
      accent_color: color,
      theme: z.union([z.enum(["light", "dark", "system"]), z.null()]).optional(),
      font: z.union([z.enum(PORTAL_FONTS), z.literal(""), z.null()]).optional(),
      member_alias: text(40),
      team_alias: text(40),
      welcome_message: text(2000),
      about_page: z.boolean().optional().describe("Signed-out visitors to the portal see the About page (what's inside, member count, joining the main community by its join_mode) instead of only a sign-in form"),
      about_text: text(4000).describe("The About page's text (plain), under the business name and tagline"),
      welcome_popup: z.boolean().optional().describe("Onboarding: each member sees a welcome pop-up once when they open the portal"),
      welcome_title: text(120).describe("The welcome pop-up's title; {first_name} becomes the member's first name"),
      welcome_text: text(2000).describe("The welcome pop-up's text (empty: the welcome_message); {first_name} becomes the member's first name"),
      guidelines: text(4000).describe("Community guidelines every member accepts once before carrying on; changing the text asks everyone to accept again"),
      checklist: z.boolean().optional().describe("A first-week checklist on the portal's Community tab (accept the guidelines, finish your profile, introduce yourself, start your first course, join a live call)"),
      ...portalArg,
    },
    async (args) => {
      const a = await portalAccount(args.sub_account_id, "Only account admins can change the portal's branding.");
      const settings = await ctx.as(async (tx) =>
        savePortalSettings(tx, { ...a.scope, portalId: await usePortal(tx, a.scope.subAccountId, args.portal_id) }, {
          portalName: args.portal_name,
          tagline: args.tagline,
          logoUrl: args.logo_url,
          logoDarkUrl: args.logo_dark_url,
          iconUrl: args.icon_url,
          coverUrl: args.cover_url,
          welcomeBannerUrl: args.welcome_banner_url,
          loginBackgroundUrl: args.login_background_url,
          ogImageUrl: args.og_image_url,
          brandColor: args.brand_color,
          accentColor: args.accent_color,
          defaultTheme: args.theme,
          font: args.font,
          memberAlias: args.member_alias,
          teamAlias: args.team_alias,
          welcomeMessage: args.welcome_message,
          aboutPage: args.about_page,
          aboutText: args.about_text,
          welcomePopup: args.welcome_popup,
          welcomeTitle: args.welcome_title,
          welcomeText: args.welcome_text,
          guidelines: args.guidelines,
          checklist: args.checklist,
        }),
      );
      return { settings };
    },
  );
}
