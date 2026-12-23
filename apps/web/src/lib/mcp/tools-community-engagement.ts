import "server-only";
import {
  accountTimeZone,
  adjustMemberPoints,
  awardBadge,
  BADGE_CRITERIA,
  BOARD_FILTERS,
  BOARD_PERIODS,
  CHALLENGE_STATUSES,
  deleteBadge,
  deleteChallenge,
  deleteCommunityTeam,
  deleteLevel,
  engagementAnalytics,
  EVENT_JOIN_TYPES,
  feedWidgetsInput,
  changeRail,
  RAIL_BOX_LABELS,
  RAIL_BOXES,
  railItems,
  getChallenge,
  getEngagementSettings,
  getLevels,
  getPointsRules,
  LEVEL_BADGE_KEYS,
  LEVEL_BADGES,
  LEVEL_UNLOCK_MODES,
  listBadges,
  listChallengeProgress,
  listChallenges,
  listCommunityTeamMembers,
  listCommunityTeams,
  listEventAttendance,
  listEventRsvps,
  memberBadges,
  memberPointsLog,
  moderationQueue,
  POINTS_RULE_KEYS,
  revokeBadge,
  saveBadge,
  saveChallenge,
  saveCommunityTeam,
  saveLevel,
  setChallengeStatus,
  setChallengeTasks,
  setCommunityTeamMembers,
  setEngagementSettings,
  setLevels,
  setPointsRules,
  teamBoard,
  updateEventLive,
  upgradeFunnelAnalytics,
  UserFacingError,
  type LevelInput,
} from "@asr/core";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { argDates, rangeArgs } from "./date-args";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";
import { portalArg, usePortal } from "./tools-portals";

/**
 * Community Phases 4 and 5 (docs/COMMUNITY.md "Points", "Levels and badges", "Teams", "Leaderboard", "Event RSVPs and
 * live rooms", "Challenges", "Feed widgets", "Engagement analytics", "Moderation queue"): the portal's points rules and
 * log, levels, badges, teams, leaderboard, event extras, challenges, feed widgets, analytics and the moderation queue.
 * Everything runs as the person (RLS): reads need the Community module, changes community.moderate or an account admin.
 */
export function communityEngagementTools(tool: ToolFn, ctx: McpCtx) {
  const account = async (sub: string | undefined) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "community");
    return a;
  };
  type Acc = Awaited<ReturnType<typeof account>>;
  const inPortal = <T>(a: Acc, portalId: string | undefined, fn: (tx: UserTx, scope: Acc["scope"] & { portalId: string }) => Promise<T>) =>
    ctx.as(async (tx) => {
      const p = await usePortal(tx, a.scope.subAccountId, portalId);
      return fn(tx, { ...a.scope, portalId: p });
    });
  const run = async <T>(sub: string | undefined, portalId: string | undefined, fn: (tx: UserTx, scope: Acc["scope"] & { portalId: string }) => Promise<T>) =>
    inPortal(await account(sub), portalId, fn);
  const adminUrl = (sub: string, tab: string) => `${ctx.origin}/s/${sub}/learning/engagement?tab=${tab}`;

  const icon = z.string().max(40).optional().nullable().describe("A Lucide icon name (trophy, flame, star…) or an emoji");
  const color = z.string().max(20).optional().nullable().describe("#rrggbb");

  // ── Points ─────────────────────────────────────────────────────────────────────────────────────────────────────

  tool(
    "get_community_points_rules",
    `A community's points rules: what each activity earns (${POINTS_RULE_KEYS.join(", ")}), its daily cap and whether it's on. intro_post: a member's very first post in the portal; module_completed / course_completed: once per module or course finished; replay_watched: once per event replay opened from the portal. A post in a channel with its own rule (list_community_channel_points) earns that instead of post; custom point actions (list_community_point_actions) are given by the team. isDefault: not changed yet. Points start at zero for each community from the day this feature went live; nothing earlier is counted.`,
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) =>
      run(sub_account_id, portal_id, async (tx, s) => ({ portalId: s.portalId, rules: await getPointsRules(tx, s.subAccountId, s.portalId), adminUrl: adminUrl(s.subAccountId, "points") })),
    { readOnly: true },
  );

  tool(
    "set_community_points_rules",
    "Changes some of a community's points rules (others keep their values). New values apply from now on: points already earned are not recounted. daily_cap null or 0: no cap (counted per day on the account's clock).",
    {
      ...subArg,
      ...portalArg,
      rules: z
        .array(
          z.object({
            key: z.enum(POINTS_RULE_KEYS),
            label: z.string().max(60).optional(),
            points: z.number().int().min(0).max(1000).optional(),
            daily_cap: z.number().int().min(0).max(100000).nullable().optional(),
            enabled: z.boolean().optional(),
          }),
        )
        .min(1),
    },
    async ({ sub_account_id, portal_id, rules }) =>
      run(sub_account_id, portal_id, async (tx, s) => {
        await setPointsRules(
          tx,
          s,
          rules.map((r) => ({ key: r.key, label: r.label, points: r.points, dailyCap: r.daily_cap, enabled: r.enabled })),
        );
        return { saved: true, rules: await getPointsRules(tx, s.subAccountId, s.portalId) };
      }),
  );

  tool(
    "get_member_points_log",
    "A member's points in a community: their total and a dated log of what earned (or took away) points, newest first. Page with before (the last entry's id).",
    { ...subArg, ...portalArg, contact_id: z.uuid(), before: z.number().int().optional(), limit: z.number().int().min(1).max(200).optional() },
    async ({ sub_account_id, portal_id, contact_id, before, limit }) =>
      run(sub_account_id, portal_id, (tx, s) => memberPointsLog(tx, s.subAccountId, contact_id, { portalId: s.portalId, before, limit })),
    { readOnly: true },
  );

  tool(
    "adjust_member_points",
    "Adds points to a member (or takes them away with a negative number), with a note the member sees in their points log. Recorded in the activity log. Returns the new total.",
    { ...subArg, ...portalArg, contact_id: z.uuid(), points: z.number().int(), note: z.string().max(200).optional() },
    async ({ sub_account_id, portal_id, contact_id, points, note }) =>
      run(sub_account_id, portal_id, (tx, s) => adjustMemberPoints(tx, s, { contactId: contact_id, points, note })),
  );

  // ── Levels ─────────────────────────────────────────────────────────────────────────────────────────────────────

  tool(
    "list_community_levels",
    "A community's levels (up to 20): number, name, icon, badge (a ready-made badge's key, null: picked by the level's place), badgeImageUrl (the team's own), description, reward, the points they start at, unlockMode (points, steps or both: steps are listed by list_community_level_steps) and requiredTierId (a paid-programme level: only members holding that tier or a higher one reach it). custom false: the default nine. Levels other than plain points, or with a tier, are gated: points alone never reach them, and they only raise a member's level.",
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) => run(sub_account_id, portal_id, (tx, s) => getLevels(tx, s.subAccountId, s.portalId)),
    { readOnly: true },
  );

  const unlockMode = z.enum(LEVEL_UNLOCK_MODES).optional().describe("points (default), steps or both; level 1 is always points");
  const requiredTier = z.uuid().nullable().optional().describe("A tier of the community's portal: only members holding it (or a higher one) reach the level; null: anyone");
  // How a level looks and what it gives; left out: kept, null: cleared.
  const levelLook = {
    badge: z.enum(LEVEL_BADGE_KEYS).nullable().optional().describe(`A ready-made badge, plainest to grandest: ${LEVEL_BADGES.map((b) => `${b.key} (${b.name})`).join(", ")}. null: picked by the level's place`),
    badge_image_url: z.string().max(1000).nullable().optional().describe("The team's own badge image (https://, e.g. from upload_media), shown instead of the ready-made one; null: none"),
    description: z.string().max(200).nullable().optional().describe("A line about the level on its card; null: none"),
    reward: z.string().max(120).nullable().optional().describe('What reaching it gives, shown on its card and in the level-up celebration ("A free 1:1 call"); null: none'),
  };
  const lookInput = (l: { badge?: string | null; badge_image_url?: string | null; description?: string | null; reward?: string | null }) => ({
    badge: l.badge as LevelInput["badge"],
    badgeImageUrl: l.badge_image_url,
    description: l.description,
    reward: l.reward,
  });
  const levelShape = { name: z.string().max(40), icon, min_points: z.number().int().min(0), unlock_mode: unlockMode, required_tier_id: requiredTier, ...levelLook };
  tool(
    "create_community_level",
    "Adds a level after the last one (a points level needs more points than the last points level). The first custom change copies the default nine first. To replace all levels at once, pass levels instead: level 1 at 0 points, more points for each next points level, at most 20; levels keep their steps by number, levels past the list are removed with their steps, and an empty list goes back to the default nine.",
    {
      ...subArg,
      ...portalArg,
      name: z.string().max(40).optional(),
      icon,
      min_points: z.number().int().min(0).optional(),
      unlock_mode: unlockMode,
      required_tier_id: requiredTier,
      ...levelLook,
      levels: z.array(z.object({ level: z.number().int().min(1).max(20), ...levelShape })).optional(),
    },
    async ({ sub_account_id, portal_id, name, icon: ic, min_points, unlock_mode, required_tier_id, levels, ...look }) =>
      run(sub_account_id, portal_id, async (tx, s) => {
        if (levels) {
          await setLevels(
            tx,
            s,
            levels.map((l) => ({ level: l.level, name: l.name, icon: l.icon, minPoints: l.min_points, unlockMode: l.unlock_mode, requiredTierId: l.required_tier_id, ...lookInput(l) })),
          );
        } else {
          if (!name || min_points === undefined) throw new UserFacingError("Give the new level a name and the points it starts at (or pass levels).");
          await saveLevel(tx, s, { name, icon: ic, minPoints: min_points, unlockMode: unlock_mode, requiredTierId: required_tier_id, ...lookInput(look) });
        }
        return getLevels(tx, s.subAccountId, s.portalId);
      }),
  );

  tool(
    "update_community_level",
    "Renames a level or changes its icon, badge, description, reward, starting points (a points level: still more than the points level before and less than the one after; level 1 stays at 0), how it unlocks (unlock_mode) or the tier it needs (required_tier_id).",
    {
      ...subArg,
      ...portalArg,
      level: z.number().int().min(1).max(20),
      name: z.string().max(40).optional(),
      icon,
      min_points: z.number().int().min(0).optional(),
      unlock_mode: unlockMode,
      required_tier_id: requiredTier,
      ...levelLook,
    },
    async ({ sub_account_id, portal_id, level, name, icon: ic, min_points, unlock_mode, required_tier_id, ...look }) =>
      run(sub_account_id, portal_id, async (tx, s) => {
        await saveLevel(tx, s, { level, name, icon: ic, minPoints: min_points, unlockMode: unlock_mode, requiredTierId: required_tier_id, ...lookInput(look) });
        return getLevels(tx, s.subAccountId, s.portalId);
      }),
  );

  tool(
    "delete_community_level",
    "Removes a level and its steps; the levels after it move down one, keeping their own steps. Level 1 can't be removed. Members' points don't change.",
    { ...subArg, ...portalArg, level: z.number().int().min(2).max(20) },
    async ({ sub_account_id, portal_id, level }) =>
      run(sub_account_id, portal_id, async (tx, s) => {
        await deleteLevel(tx, s, level);
        return getLevels(tx, s.subAccountId, s.portalId);
      }),
    { destructive: true },
  );

  // ── Badges ─────────────────────────────────────────────────────────────────────────────────────────────────────

  tool(
    "list_community_badges",
    `A community's badges, with what earns each (criteria: ${BADGE_CRITERIA.join(", ")}; threshold: how many) and how many members hold it. "manual" badges are only given by the team (award_community_badge).`,
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) => run(sub_account_id, portal_id, (tx, s) => listBadges(tx, s.subAccountId, s.portalId)),
    { readOnly: true },
  );

  const badgeShape = {
    name: z.string().max(60),
    description: z.string().max(300).nullable().optional(),
    icon,
    color,
    image_url: z.string().max(1000).nullable().optional().describe("https:// image (shown instead of the icon)"),
    criteria: z.enum(BADGE_CRITERIA),
    threshold: z.number().int().min(1).nullable().optional().describe("points, level number, streak days (7, 21, 45…), or a count; not for manual"),
    enabled: z.boolean().optional(),
  };
  const badgeIn = (b: { name: string; description?: string | null; icon?: string | null; color?: string | null; image_url?: string | null; criteria: (typeof BADGE_CRITERIA)[number]; threshold?: number | null; enabled?: boolean }) => ({
    name: b.name,
    description: b.description,
    icon: b.icon,
    color: b.color,
    imageUrl: b.image_url,
    criteria: b.criteria,
    threshold: b.threshold,
    enabled: b.enabled,
  });

  tool(
    "create_community_badge",
    "Adds a badge. Automatic badges are given when a member's next activity meets the criteria (members who already qualify get it on their next activity); manual ones only by award_community_badge.",
    { ...subArg, ...portalArg, ...badgeShape },
    async ({ sub_account_id, portal_id, ...b }) => run(sub_account_id, portal_id, (tx, s) => saveBadge(tx, s, badgeIn(b))),
  );

  tool(
    "update_community_badge",
    "Changes a badge. Members who hold it keep it. A description, icon, colour or picture you leave out stays as it is; null clears it.",
    { ...subArg, ...portalArg, badge_id: z.uuid(), ...badgeShape },
    async ({ sub_account_id, portal_id, badge_id, ...b }) => run(sub_account_id, portal_id, (tx, s) => saveBadge(tx, s, { ...badgeIn(b), id: badge_id })),
  );

  tool(
    "delete_community_badge",
    "Deletes a badge and takes it from everyone who holds it.",
    { ...subArg, ...portalArg, badge_id: z.uuid() },
    async ({ sub_account_id, portal_id, badge_id }) =>
      run(sub_account_id, portal_id, async (tx, s) => {
        await deleteBadge(tx, s.subAccountId, badge_id);
        return { deleted: true };
      }),
    { destructive: true },
  );

  tool(
    "award_community_badge",
    "Gives a member a badge (any badge, manual or automatic). The member sees it on their profile and a celebration the next time they open the community.",
    { ...subArg, ...portalArg, badge_id: z.uuid(), contact_id: z.uuid() },
    async ({ sub_account_id, portal_id, badge_id, contact_id }) => run(sub_account_id, portal_id, (tx, s) => awardBadge(tx, s, badge_id, contact_id)),
  );

  tool(
    "revoke_community_badge",
    "Takes a badge from a member. An automatic badge can come back on their next activity if they still qualify; turn the badge off to stop that.",
    { ...subArg, ...portalArg, badge_id: z.uuid(), contact_id: z.uuid() },
    async ({ sub_account_id, portal_id, badge_id, contact_id }) => run(sub_account_id, portal_id, (tx, s) => revokeBadge(tx, s, badge_id, contact_id)),
    { destructive: true },
  );

  tool(
    "list_member_badges",
    "The badges a member holds in a community, with when they got them and whether it was automatic.",
    { ...subArg, ...portalArg, contact_id: z.uuid() },
    async ({ sub_account_id, portal_id, contact_id }) => run(sub_account_id, portal_id, (tx, s) => memberBadges(tx, s.subAccountId, contact_id, s.portalId)),
    { readOnly: true },
  );

  // ── Teams ──────────────────────────────────────────────────────────────────────────────────────────────────────

  tool(
    "list_community_teams",
    "A community's teams (houses, cohorts) with member counts. Members are on at most one team; the leaderboard can rank within a team.",
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) => run(sub_account_id, portal_id, (tx, s) => listCommunityTeams(tx, s.subAccountId, s.portalId)),
    { readOnly: true },
  );

  const teamShape = { name: z.string().max(60), color, icon };
  tool(
    "create_community_team",
    "Adds a team to a community.",
    { ...subArg, ...portalArg, ...teamShape },
    async ({ sub_account_id, portal_id, ...t }) => run(sub_account_id, portal_id, (tx, s) => saveCommunityTeam(tx, s, t)),
  );

  tool(
    "update_community_team",
    "Renames a team or changes its colour or icon.",
    { ...subArg, ...portalArg, team_id: z.uuid(), ...teamShape },
    async ({ sub_account_id, portal_id, team_id, ...t }) => run(sub_account_id, portal_id, (tx, s) => saveCommunityTeam(tx, s, { ...t, id: team_id })),
  );

  tool(
    "delete_community_team",
    "Deletes a team. Its members are on no team afterwards; their points don't change.",
    { ...subArg, ...portalArg, team_id: z.uuid() },
    async ({ sub_account_id, portal_id, team_id }) =>
      run(sub_account_id, portal_id, async (tx, s) => {
        await deleteCommunityTeam(tx, s.subAccountId, team_id);
        return { deleted: true };
      }),
    { destructive: true },
  );

  tool(
    "set_team_members",
    "Sets who is on a team. mode set (default): exactly these members; add: also these; remove: take these off. Adding a member who is on another team moves them. Without contact_ids, lists the team's members.",
    { ...subArg, ...portalArg, team_id: z.uuid(), contact_ids: z.array(z.uuid()).max(5000).optional(), mode: z.enum(["set", "add", "remove"]).optional() },
    async ({ sub_account_id, portal_id, team_id, contact_ids, mode }) =>
      run(sub_account_id, portal_id, async (tx, s) => {
        if (contact_ids) await setCommunityTeamMembers(tx, s, team_id, contact_ids, mode ?? "set");
        return { members: await listCommunityTeamMembers(tx, s.subAccountId, team_id) };
      }),
  );

  // ── Leaderboard ────────────────────────────────────────────────────────────────────────────────────────────────

  tool(
    "get_community_leaderboard",
    `A community's leaderboard: ranked members with points and level (the same ranking members see). period: ${BOARD_PERIODS.join(", ")} (calendar week from Monday and month, on the account's clock; default month). filter: ${BOARD_FILTERS.join(", ")} with filter_id, to rank within a group, tier, badge or team. hidden: the member chose "Hide my name", so other members see them as Anonymous (the team sees the name). The team never ranks.`,
    { ...subArg, ...portalArg, period: z.enum(BOARD_PERIODS).optional(), filter: z.enum(BOARD_FILTERS).optional(), filter_id: z.uuid().optional(), limit: z.number().int().min(1).max(200).optional() },
    async ({ sub_account_id, portal_id, period, filter, filter_id, limit }) => {
      if (filter && !filter_id) throw new UserFacingError(`Pass filter_id: the ${filter}'s id.`);
      return run(sub_account_id, portal_id, (tx, s) => teamBoard(tx, s.subAccountId, s.portalId, { period: period ?? "month", filter, filterId: filter_id, limit }));
    },
    { readOnly: true },
  );

  // ── Events ─────────────────────────────────────────────────────────────────────────────────────────────────────

  tool(
    "update_community_event_live",
    `Changes a community event's extras: cover image, how members join (join_type: ${EVENT_JOIN_TYPES.join(", ")}; youtube_live shows the stream in the portal's event room with chat and Q&A), RSVPs (on: only members who RSVP get reminders; rsvp_limit 0 or null: no limit), the replay link and the channel it is posted to (posted once, when the replay link is first added), and a series name. Create the event with save_community_event first.`,
    {
      ...subArg,
      event_id: z.uuid(),
      cover_url: z.string().max(1000).nullable().optional(),
      join_type: z.enum(EVENT_JOIN_TYPES).optional(),
      youtube_url: z.string().max(500).nullable().optional(),
      rsvp_enabled: z.boolean().optional(),
      rsvp_limit: z.number().int().min(0).nullable().optional(),
      replay_url: z.string().max(500).nullable().optional(),
      replay_channel_id: z.uuid().nullable().optional().describe("A community (channel) of the same portal; null: the portal's replay channel"),
      series_label: z.string().max(60).nullable().optional(),
    },
    async ({ sub_account_id, event_id, ...v }) => {
      const a = await account(sub_account_id);
      return ctx.as(async (tx) => {
        const r = await updateEventLive(tx, a.scope, event_id, {
          coverUrl: v.cover_url,
          joinType: v.join_type,
          youtubeUrl: v.youtube_url,
          rsvpEnabled: v.rsvp_enabled,
          rsvpLimit: v.rsvp_limit,
          replayUrl: v.replay_url,
          replayChannelId: v.replay_channel_id,
          seriesLabel: v.series_label,
        });
        return r;
      });
    },
  );

  tool(
    "list_event_rsvps",
    "Who RSVP'd to a community event (each date of a repeating event separately; occurs_at narrows to one date).",
    { ...subArg, event_id: z.uuid(), occurs_at: z.iso.datetime({ offset: true }).optional() },
    async ({ sub_account_id, event_id, occurs_at }) => {
      const a = await account(sub_account_id);
      return ctx.as((tx) => listEventRsvps(tx, a.scope.subAccountId, event_id, occurs_at ? new Date(occurs_at) : null));
    },
    { readOnly: true },
  );

  tool(
    "list_event_attendance",
    "Who attended a community event, per date: source youtube_live (watched the live room; 2 minutes or more counts and earns the event_attended points), join_click (clicked Join on a Zoom or Meet link from 15 minutes before the start) or manual (marked by the team, with markedBy and note; mark_event_attendance).",
    { ...subArg, event_id: z.uuid(), occurs_at: z.iso.datetime({ offset: true }).optional() },
    async ({ sub_account_id, event_id, occurs_at }) => {
      const a = await account(sub_account_id);
      return ctx.as((tx) => listEventAttendance(tx, a.scope.subAccountId, event_id, occurs_at ? new Date(occurs_at) : null));
    },
    { readOnly: true },
  );

  // ── Challenges ─────────────────────────────────────────────────────────────────────────────────────────────────

  tool(
    "list_community_challenges",
    "A community's challenges (draft, published, archived) with their days, task count, participants and how many finished.",
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) => run(sub_account_id, portal_id, (tx, s) => listChallenges(tx, s.subAccountId, s.portalId)),
    { readOnly: true },
  );

  const challengeShape = {
    title: z.string().max(120),
    description: z.string().max(5000).nullable().optional(),
    cover_url: z.string().max(1000).nullable().optional(),
    starts_on: z.string().describe("First day, YYYY-MM-DD on the account's clock"),
    days: z.number().int().min(1).max(365),
    allow_notes: z.boolean().optional().describe("Let members add a short note when they tick a task (off: progress only)"),
  };
  const challengeIn = (c: { title: string; description?: string | null; cover_url?: string | null; starts_on: string; days: number; allow_notes?: boolean }) => ({
    title: c.title,
    description: c.description,
    coverUrl: c.cover_url,
    startsOn: c.starts_on,
    days: c.days,
    allowNotes: c.allow_notes,
  });

  tool(
    "create_community_challenge",
    "Adds a challenge as a draft. Add its tasks with set_challenge_tasks, then publish with update_community_challenge status published. Members earn challenge_task_done points per task and challenge_completed when all are done.",
    { ...subArg, ...portalArg, ...challengeShape },
    async ({ sub_account_id, portal_id, ...c }) =>
      run(sub_account_id, portal_id, async (tx, s) => {
        const id = await saveChallenge(tx, s, { ...challengeIn(c), status: "draft" });
        return { id, challenge: await getChallenge(tx, s.subAccountId, id), next: "Add its tasks with set_challenge_tasks, then publish it.", adminUrl: adminUrl(s.subAccountId, "challenges") };
      }),
  );

  tool(
    "update_community_challenge",
    `Changes a challenge, or only its status (${CHALLENGE_STATUSES.join(", ")}). Publishing needs at least one task, all within its days.`,
    {
      ...subArg,
      ...portalArg,
      challenge_id: z.uuid(),
      status: z.enum(CHALLENGE_STATUSES).optional(),
      title: z.string().max(120).optional(),
      description: z.string().max(5000).nullable().optional(),
      cover_url: z.string().max(1000).nullable().optional(),
      starts_on: z.string().optional(),
      days: z.number().int().min(1).max(365).optional(),
      allow_notes: z.boolean().optional(),
    },
    async ({ sub_account_id, portal_id, challenge_id, status, ...c }) =>
      run(sub_account_id, portal_id, async (tx, s) => {
        const now = await getChallenge(tx, s.subAccountId, challenge_id);
        if (!now) throw new UserFacingError("No challenge with that id in this client account.");
        const changed = Object.values(c).some((v) => v !== undefined);
        if (changed)
          await saveChallenge(tx, s, {
            id: challenge_id,
            title: c.title ?? now.title,
            description: c.description === undefined ? now.description : c.description,
            coverUrl: c.cover_url === undefined ? now.coverUrl : c.cover_url,
            startsOn: c.starts_on ?? now.startsOn,
            days: c.days ?? now.days,
            allowNotes: c.allow_notes ?? now.allowNotes,
            status: status ?? (now.status as (typeof CHALLENGE_STATUSES)[number]),
          });
        else if (status) await setChallengeStatus(tx, s, challenge_id, status);
        return getChallenge(tx, s.subAccountId, challenge_id);
      }),
  );

  tool(
    "delete_community_challenge",
    "Deletes a challenge with its tasks and members' progress. Points already earned stay.",
    { ...subArg, challenge_id: z.uuid() },
    async ({ sub_account_id, challenge_id }) => {
      const a = await account(sub_account_id);
      return ctx.as(async (tx) => {
        await deleteChallenge(tx, a.scope.subAccountId, challenge_id);
        return { deleted: true };
      });
    },
    { destructive: true },
  );

  tool(
    "set_challenge_tasks",
    "Replaces a challenge's tasks (day 1 to its last day; several tasks a day are fine). Pass a task's id to keep it (and members' ticks on it); tasks left out are removed.",
    {
      ...subArg,
      challenge_id: z.uuid(),
      tasks: z.array(z.object({ id: z.uuid().optional(), day: z.number().int().min(1).max(365), title: z.string().max(200), description: z.string().max(2000).nullable().optional() })).max(1000),
    },
    async ({ sub_account_id, challenge_id, tasks }) => {
      const a = await account(sub_account_id);
      return ctx.as(async (tx) => {
        await setChallengeTasks(tx, a.scope, challenge_id, tasks);
        return getChallenge(tx, a.scope.subAccountId, challenge_id);
      });
    },
  );

  tool(
    "list_challenge_progress",
    "Each member's progress in a challenge: tasks done, when they joined and finished. Notes only when the challenge allows them.",
    { ...subArg, challenge_id: z.uuid() },
    async ({ sub_account_id, challenge_id }) => {
      const a = await account(sub_account_id);
      return ctx.as((tx) => listChallengeProgress(tx, a.scope.subAccountId, challenge_id));
    },
    { readOnly: true },
  );

  // ── Feed widgets ───────────────────────────────────────────────────────────────────────────────────────────────

  const railBox = z.enum(RAIL_BOXES);
  const BOXES = RAIL_BOXES.map((k) => `${k} (${RAIL_BOX_LABELS[k]})`).join(", ");
  /** The settings, with the right-side boxes spelled out in the order members see them (also when none were ever saved). */
  const feedWidgets = async (tx: UserTx, subAccountId: string, portalId: string) => {
    const s = await getEngagementSettings(tx, subAccountId, portalId);
    const rail = railItems(s.widgets.rail);
    return { ...s, widgets: { ...s.widgets, rail }, right_rail: rail.map((x, i) => ({ position: i + 1, box: x.key, label: RAIL_BOX_LABELS[x.key], shown: x.show })) };
  };

  tool(
    "get_community_feed_widgets",
    `What shows around a community's feed. right_rail: the boxes on the right side of the feed (the right sidebar), top to bottom, each with its position, name and whether it's shown: ${BOXES}. Change them with set_community_feed_widgets (right_rail). Also widgets (hero banner, live countdown, events carousel), the replay channel, the Recordings page and daily check-ins.`,
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) => run(sub_account_id, portal_id, (tx, s) => feedWidgets(tx, s.subAccountId, s.portalId)),
    { readOnly: true },
  );

  tool(
    "set_community_feed_widgets",
    `Show, hide or reorder the boxes on the right side of a community's feed (the right sidebar), and change its other feed widgets. right_rail: {show: [boxes], hide: [boxes], order: [boxes, top first]}; boxes: ${BOXES}. Boxes you don't name stay as they are (after the ones in order). E.g. {"right_rail": {"hide": ["leaderboard"], "order": ["events", "about"]}}. widgets (merged with what's there): hero {enabled, title, body, imageUrl https://, ctaLabel, ctaUrl https:// or /calendar}, countdown {enabled}, events {enabled}. widgets.rail is the older way to set the boxes: the whole list [{key, show}], where boxes left out go to the end, shown. Also the channel replays are posted to; whether the Recordings page shows; and daily check-ins (once a day, by the button or a check-in channel: set_community_channel_points). Effort-only mode: set_community_effort_only. Returns everything as get_community_feed_widgets does.`,
    {
      ...subArg,
      ...portalArg,
      right_rail: z
        .object({
          show: z.array(railBox).max(RAIL_BOXES.length).optional().describe("Boxes to show"),
          hide: z.array(railBox).max(RAIL_BOXES.length).optional().describe("Boxes to hide"),
          order: z.array(railBox).max(RAIL_BOXES.length).optional().describe("Boxes to put at the top, first one highest; the rest follow in the order they had"),
        })
        .strict()
        .optional()
        .describe("The boxes on the right side of the feed: show, hide, reorder. Only what's named changes"),
      widgets: feedWidgetsInput.optional(),
      replay_channel_id: z.uuid().nullable().optional(),
      recordings_page: z.boolean().optional(),
      checkins_enabled: z.boolean().optional(),
    },
    async ({ sub_account_id, portal_id, right_rail, widgets, replay_channel_id, recordings_page, checkins_enabled }) => {
      if (right_rail && widgets?.rail) throw new UserFacingError("Pass right_rail or widgets.rail, not both.");
      const both = right_rail?.show?.filter((b) => right_rail.hide?.includes(b)) ?? [];
      if (both.length) throw new UserFacingError(`${both.join(", ")}: in both show and hide. Pick one.`);
      return run(sub_account_id, portal_id, async (tx, s) => {
        const rail = right_rail ? changeRail((await getEngagementSettings(tx, s.subAccountId, s.portalId)).widgets.rail, right_rail) : undefined;
        await setEngagementSettings(tx, s, { widgets: rail ? { ...widgets, rail } : widgets, replayChannelId: replay_channel_id, recordingsPage: recordings_page, checkinsEnabled: checkins_enabled });
        return feedWidgets(tx, s.subAccountId, s.portalId);
      });
    },
  );

  // ── Analytics and moderation ───────────────────────────────────────────────────────────────────────────────────

  tool(
    "get_community_engagement_analytics",
    "A community's engagement over the last days (or `range`, or `from` and `to`; default 30, on the account's clock): active members, points given, check-ins, badges, RSVPs, attendance, challenge joins and finishes, members on a streak, a daily series, points by rule and the top members.",
    { ...subArg, ...portalArg, days: z.number().int().min(1).max(365).optional(), ...rangeArgs },
    async ({ sub_account_id, portal_id, days, range, from, to }) =>
      run(sub_account_id, portal_id, async (tx, s) => engagementAnalytics(tx, s.subAccountId, { portalId: s.portalId, range: argDates({ subAccount: { timezone: await accountTimeZone(tx, s.subAccountId) } }, { range, from, to, days }) })),
    { readOnly: true },
  );

  tool(
    "get_upgrade_funnel_analytics",
    "A community's upgrade funnel over the last days (or `range`, or `from` and `to`; default 30): members who saw locked content, opened an Upgrade page, started checkout and bought, with the rate at each step and a split by tier.",
    { ...subArg, ...portalArg, days: z.number().int().min(1).max(365).optional(), ...rangeArgs },
    async ({ sub_account_id, portal_id, days, range, from, to }) => run(sub_account_id, portal_id, async (tx, s) => upgradeFunnelAnalytics(tx, s.subAccountId, { portalId: s.portalId, range: argDates({ subAccount: { timezone: await accountTimeZone(tx, s.subAccountId) } }, { range, from, to, days }) })),
    { readOnly: true },
  );

  tool(
    "list_community_moderation_queue",
    "What waits for the team in a community: members' posts waiting for approval (decide_community_post approves or declines them) and open reports, oldest first.",
    { ...subArg, ...portalArg, limit: z.number().int().min(1).max(200).optional() },
    async ({ sub_account_id, portal_id, limit }) =>
      run(sub_account_id, portal_id, async (tx, s) => ({ items: await moderationQueue(tx, s.subAccountId, { portalId: s.portalId, limit }), adminUrl: adminUrl(s.subAccountId, "moderation") })),
    { readOnly: true },
  );
}
