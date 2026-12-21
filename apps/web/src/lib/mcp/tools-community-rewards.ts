import "server-only";
import {
  CHANNEL_LOCK_MODES,
  deleteJourneyStep,
  deletePointReward,
  effortOnlyMode,
  grantRewardManually,
  grantRewardRetroactively,
  journeyOverview,
  JOURNEY_RULE_KINDS,
  listChannelLocks,
  listJourneySteps,
  listLessonLocks,
  listPointRewards,
  listRewardGrants,
  markJourneyStep,
  memberJourneyProgress,
  reorderJourneySteps,
  revokeMemberReward,
  REWARD_TYPES,
  saveJourneyStep,
  savePointReward,
  setChannelReadLock,
  setLessonRewardLock,
  syncJourney,
  unmarkJourneyStep,
} from "@asr/core";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";
import { portalArg, usePortal } from "./tools-portals";

/**
 * Community Track B (docs/COMMUNITY.md "Points rewards", "Channel read locks", "Lesson reward locks", "Member journey"):
 * what members get at a points mark (given automatically from now on, optionally to members already past it, or by
 * hand), channels and lessons that stay closed until earned, and the member journey. As the person (RLS): reads need
 * the Community module, changes "Moderate the community" or an account admin (lesson locks: Courses edit).
 */
export function communityRewardsTools(tool: ToolFn, ctx: McpCtx) {
  const account = async (sub: string | undefined) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "community");
    return a;
  };
  type Acc = Awaited<ReturnType<typeof account>>;
  const run = async <T>(sub: string | undefined, portalId: string | undefined, fn: (tx: UserTx, scope: Acc["scope"] & { portalId: string }) => Promise<T>) => {
    const a = await account(sub);
    return ctx.as(async (tx) => fn(tx, { ...a.scope, portalId: await usePortal(tx, a.scope.subAccountId, portalId) }));
  };
  const rewardsUrl = (sub: string, tab: string) => `${ctx.origin}/s/${sub}/learning/rewards?tab=${tab}`;

  // ── Points rewards ─────────────────────────────────────────────────────────────────────────────────────────────

  tool(
    "list_point_rewards",
    `A portal's points rewards: what a member gets on reaching min_points (type: ${REWARD_TYPES.join(", ")}), how many earned each, how many members are already past the mark, and whether the one-time grant to earlier members was used.`,
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) =>
      run(sub_account_id, portal_id, async (tx, s) => ({ rewards: await listPointRewards(tx, s.subAccountId, s.portalId), url: rewardsUrl(s.subAccountId, "rewards") })),
    { readOnly: true },
  );

  const rewardShape = {
    name: z.string().max(80),
    description: z.string().max(500).nullable().optional().describe("What the member gets, shown to them"),
    min_points: z.number().int().min(1).max(100_000_000).describe("The points mark"),
    reward_type: z.enum(REWARD_TYPES).describe("badge: gives a badge; unlock_channel: opens a channel; unlock_lesson: opens a lesson; notify_team: tells the moderators (a reward the team hands out)"),
    badge_id: z.uuid().nullable().optional().describe("For badge (list_community_badges)"),
    channel_id: z.uuid().nullable().optional().describe("For unlock_channel (list_community_channels)"),
    lesson_id: z.uuid().nullable().optional().describe("For unlock_lesson (get_course)"),
    team_message: z.string().max(500).nullable().optional().describe("For notify_team: the text of the moderators' alert when a member reaches it"),
    enabled: z.boolean().optional(),
  };
  type RewardArgs = {
    name: string;
    description?: string | null;
    min_points: number;
    reward_type: (typeof REWARD_TYPES)[number];
    badge_id?: string | null;
    channel_id?: string | null;
    lesson_id?: string | null;
    team_message?: string | null;
    enabled?: boolean;
  };
  const rewardIn = (r: RewardArgs) => ({
    name: r.name,
    description: r.description,
    minPoints: r.min_points,
    rewardType: r.reward_type,
    badgeId: r.badge_id,
    channelId: r.channel_id,
    lessonId: r.lesson_id,
    teamMessage: r.team_message,
    enabled: r.enabled,
  });

  tool(
    "create_point_reward",
    "Adds a points reward. From now on, members who reach min_points get it automatically. Set give_to_earlier_members to also give it, once, to members already past the mark (otherwise use grant_point_reward_retroactively later, once). An unlock_channel reward locks its channel to the reward if the channel is open; an unlock_lesson reward locks its lesson.",
    { ...subArg, ...portalArg, ...rewardShape, give_to_earlier_members: z.boolean().optional().describe("Default false: only members who reach the mark from now on") },
    async ({ sub_account_id, portal_id, give_to_earlier_members, ...r }) =>
      run(sub_account_id, portal_id, (tx, s) => savePointReward(tx, s, rewardIn(r), { retroactive: !!give_to_earlier_members, lockTarget: true })),
  );

  tool(
    "update_point_reward",
    "Changes a points reward. Members who earned it keep it; a higher mark doesn't take it back.",
    { ...subArg, ...portalArg, reward_id: z.uuid(), ...rewardShape },
    async ({ sub_account_id, portal_id, reward_id, ...r }) => run(sub_account_id, portal_id, (tx, s) => savePointReward(tx, s, { ...rewardIn(r), id: reward_id })),
  );

  tool(
    "delete_point_reward",
    "Deletes a points reward and takes it from everyone who earned it (a channel or lesson it opened closes again for them while it stays locked).",
    { ...subArg, ...portalArg, reward_id: z.uuid() },
    async ({ sub_account_id, portal_id, reward_id }) =>
      run(sub_account_id, portal_id, async (tx, s) => {
        await deletePointReward(tx, s.subAccountId, reward_id);
        return { deleted: true };
      }),
    { destructive: true },
  );

  tool(
    "grant_point_reward_retroactively",
    "The one-time choice to give a reward to every member already past its points mark. Can be used once per reward, while it's on. Returns how many members got it.",
    { ...subArg, ...portalArg, reward_id: z.uuid() },
    async ({ sub_account_id, portal_id, reward_id }) => run(sub_account_id, portal_id, async (tx, s) => ({ granted: await grantRewardRetroactively(tx, s.subAccountId, reward_id) })),
  );

  tool(
    "grant_point_reward",
    "Gives a reward to one member by hand, whatever their points.",
    { ...subArg, ...portalArg, reward_id: z.uuid(), contact_id: z.uuid() },
    async ({ sub_account_id, portal_id, reward_id, contact_id }) => run(sub_account_id, portal_id, (tx, s) => grantRewardManually(tx, s, reward_id, contact_id)),
  );

  tool(
    "revoke_point_reward",
    "Takes a reward back from a member (a badge it gave stays unless revoked with revoke_community_badge).",
    { ...subArg, ...portalArg, reward_id: z.uuid(), contact_id: z.uuid() },
    async ({ sub_account_id, portal_id, reward_id, contact_id }) => run(sub_account_id, portal_id, (tx, s) => revokeMemberReward(tx, s.subAccountId, reward_id, contact_id)),
    { destructive: true },
  );

  tool(
    "list_point_reward_grants",
    "Who earned which reward, newest first, and how (auto: reached the points; retroactive: already past the mark; manual: given by the team).",
    { ...subArg, ...portalArg, reward_id: z.uuid().optional(), contact_id: z.uuid().optional(), limit: z.number().int().min(1).max(1000).optional() },
    async ({ sub_account_id, portal_id, reward_id, contact_id, limit }) =>
      run(sub_account_id, portal_id, (tx, s) => listRewardGrants(tx, s.subAccountId, { portalId: s.portalId, rewardId: reward_id, contactId: contact_id, limit })),
    { readOnly: true },
  );

  // ── Locks ──────────────────────────────────────────────────────────────────────────────────────────────────────

  tool(
    "list_content_locks",
    "A portal's channel read locks (mode none, tier or points_reward, with the tiers or rewards that open each) and its lessons with reward locks (all lessons with all: true).",
    { ...subArg, ...portalArg, all_lessons: z.boolean().optional() },
    async ({ sub_account_id, portal_id, all_lessons }) =>
      run(sub_account_id, portal_id, async (tx, s) => ({
        channels: await listChannelLocks(tx, s.subAccountId, s.portalId),
        lessons: await listLessonLocks(tx, s.subAccountId, s.portalId, { all: !!all_lessons }),
      })),
    { readOnly: true },
  );

  tool(
    "set_channel_read_lock",
    `Who may read a channel: ${CHANNEL_LOCK_MODES.join(", ")}. tier: members of tier_ids (or a higher tier); points_reward: members who earned an unlock_channel reward for it. The team and moderators always read it. Locked members don't see its posts and can't post, comment or react there.`,
    { ...subArg, channel_id: z.uuid(), mode: z.enum(CHANNEL_LOCK_MODES), tier_ids: z.array(z.uuid()).max(50).optional().describe("For tier (list_community_tiers)") },
    async ({ sub_account_id, channel_id, mode, tier_ids }) => run(sub_account_id, undefined, (tx, s) => setChannelReadLock(tx, s.subAccountId, channel_id, { mode, tierIds: tier_ids })),
  );

  tool(
    "set_lesson_reward_lock",
    "Locks a lesson until the member earns an unlock_lesson points reward for it (or unlocks it). Needs Courses edit.",
    { ...subArg, lesson_id: z.uuid(), locked: z.boolean() },
    async ({ sub_account_id, lesson_id, locked }) => run(sub_account_id, undefined, (tx, s) => setLessonRewardLock(tx, s.subAccountId, lesson_id, locked)),
  );

  // ── Member journey ─────────────────────────────────────────────────────────────────────────────────────────────

  tool(
    "list_journey_steps",
    "A portal's member journey: its steps in order (phase, title, auto or manual, the rule, a tier it's only for, whether it tracks effort or a result, how many completed it) and whether effort-only mode is on (then steps can only track effort).",
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) =>
      run(sub_account_id, portal_id, async (tx, s) => ({
        effort_only_mode: await effortOnlyMode(tx, s.subAccountId, s.portalId),
        steps: await listJourneySteps(tx, s.subAccountId, s.portalId),
        url: `${ctx.origin}/s/${s.subAccountId}/learning/journey`,
      })),
    { readOnly: true },
  );

  const stepShape = {
    phase_name: z.string().max(60).describe("The phase it's in, e.g. \"Week 1: Get started\""),
    title: z.string().max(120),
    description: z.string().max(2000).nullable().optional(),
    completion_type: z.enum(["auto", "manual"]).describe("auto: done when the rule is met; manual: the member or the team ticks it"),
    rule_kind: z.enum(JOURNEY_RULE_KINDS).nullable().optional().describe("For auto"),
    rule_config: z
      .record(z.string(), z.union([z.string(), z.number()]))
      .optional()
      .describe("For auto: lesson_id / module_id / course_id; channel_id + count; days; count; challenge_id + count; action_key + count; event_key + count"),
    required_tier_id: z.uuid().nullable().optional().describe("Only members of this tier (or higher) see it"),
    tracks_result: z.boolean().optional().describe("True for a step about a health number or money result; refused while effort-only mode is on"),
    enabled: z.boolean().optional(),
    position: z.number().int().min(0).max(10000).optional(),
  };
  type StepArgs = {
    phase_name: string;
    title: string;
    description?: string | null;
    completion_type: "auto" | "manual";
    rule_kind?: (typeof JOURNEY_RULE_KINDS)[number] | null;
    rule_config?: Record<string, string | number>;
    required_tier_id?: string | null;
    tracks_result?: boolean;
    enabled?: boolean;
    position?: number;
  };
  const stepIn = (v: StepArgs) => ({
    phaseName: v.phase_name,
    title: v.title,
    description: v.description,
    completionType: v.completion_type,
    ruleKind: v.rule_kind,
    ruleConfig: v.rule_config,
    requiredTierId: v.required_tier_id,
    isEffortOnly: v.tracks_result === undefined ? undefined : !v.tracks_result,
    enabled: v.enabled,
    position: v.position,
  });

  tool(
    "create_journey_step",
    "Adds a journey step (at the end unless position is given). With effort-only mode on, steps can only track effort: a result step, or one about weight, health numbers or money, is refused.",
    { ...subArg, ...portalArg, ...stepShape },
    async ({ sub_account_id, portal_id, ...v }) => run(sub_account_id, portal_id, (tx, s) => saveJourneyStep(tx, s, stepIn(v))),
  );

  tool(
    "update_journey_step",
    "Changes a journey step. Members' ticks on it stay.",
    { ...subArg, ...portalArg, step_id: z.uuid(), ...stepShape },
    async ({ sub_account_id, portal_id, step_id, ...v }) => run(sub_account_id, portal_id, (tx, s) => saveJourneyStep(tx, s, { ...stepIn(v), id: step_id })),
  );

  tool(
    "delete_journey_step",
    "Deletes a journey step and members' ticks on it.",
    { ...subArg, step_id: z.uuid() },
    async ({ sub_account_id, step_id }) =>
      run(sub_account_id, undefined, async (tx, s) => {
        await deleteJourneyStep(tx, s.subAccountId, step_id);
        return { deleted: true };
      }),
    { destructive: true },
  );

  tool(
    "reorder_journey_steps",
    "Puts the journey's steps in this order (step ids; steps left out keep their place after them).",
    { ...subArg, step_ids: z.array(z.uuid()).min(1).max(500) },
    async ({ sub_account_id, step_ids }) =>
      run(sub_account_id, undefined, async (tx, s) => {
        await reorderJourneySteps(tx, s.subAccountId, step_ids);
        return { ok: true };
      }),
  );

  tool(
    "sync_journey_progress",
    "Records the automatic journey steps members now meet (one member with contact_id, or every member of the portal). Returns how many were recorded.",
    { ...subArg, ...portalArg, contact_id: z.uuid().optional() },
    async ({ sub_account_id, portal_id, contact_id }) => run(sub_account_id, portal_id, async (tx, s) => ({ recorded: await syncJourney(tx, s.portalId, contact_id) })),
  );

  tool(
    "get_journey_progress",
    "Journey progress: with contact_id, that member's completed steps (automatic ones checked first; who ticked each and the note); without, every member with how many steps they completed.",
    { ...subArg, ...portalArg, contact_id: z.uuid().optional() },
    async ({ sub_account_id, portal_id, contact_id }) =>
      run(sub_account_id, portal_id, async (tx, s) =>
        contact_id ? { completed: await memberJourneyProgress(tx, s.subAccountId, contact_id, s.portalId) } : { members: await journeyOverview(tx, s.subAccountId, s.portalId) },
      ),
    { readOnly: true },
  );

  tool(
    "mark_journey_step",
    "Ticks a journey step for a member (as you), with an optional note they see.",
    { ...subArg, ...portalArg, step_id: z.uuid(), contact_id: z.uuid(), note: z.string().max(500).optional() },
    async ({ sub_account_id, portal_id, step_id, contact_id, note }) => run(sub_account_id, portal_id, (tx, s) => markJourneyStep(tx, s, step_id, contact_id, note)),
  );

  tool(
    "unmark_journey_step",
    "Unticks journey steps for a member (an automatic step is recorded again if they still meet it).",
    { ...subArg, step_ids: z.array(z.uuid()).min(1).max(500), contact_id: z.uuid() },
    async ({ sub_account_id, step_ids, contact_id }) => run(sub_account_id, undefined, (tx, s) => unmarkJourneyStep(tx, s.subAccountId, step_ids, contact_id)),
  );
}
