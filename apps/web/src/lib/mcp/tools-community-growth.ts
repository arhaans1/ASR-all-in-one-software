import "server-only";
import {
  awardCustomPointAction,
  deleteChannelPointsRule,
  deleteCustomPointAction,
  deleteLevelStep,
  describeLevelStep,
  effortOnlyConflicts,
  getEngagementSettings,
  LEVEL_STEP_KINDS,
  levelStepPickers,
  listChannelPointsRules,
  listCustomPointActions,
  listLevelSteps,
  markEventAttendance,
  pastEventDates,
  saveChannelPointsRule,
  saveCustomPointAction,
  saveLevelStep,
  setEngagementSettings,
  unmarkEventAttendance,
} from "@asr/core";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";
import { portalArg, usePortal } from "./tools-portals";

/**
 * Community growth, Track A (docs/COMMUNITY.md "Effort-only mode", "Channel points", "Custom point actions", "Level
 * steps", "Attendance"): the same as the Engagement tab, as the person (RLS): reads need the Community module, changes
 * community.moderate or an account admin.
 */
export function communityGrowthTools(tool: ToolFn, ctx: McpCtx) {
  const account = async (sub: string | undefined) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "community");
    return a;
  };
  type Acc = Awaited<ReturnType<typeof account>>;
  const run = async <T>(sub: string | undefined, portalId: string | undefined, fn: (tx: UserTx, scope: Acc["scope"] & { portalId: string }) => Promise<T>) => {
    const a = await account(sub);
    return ctx.as(async (tx) => {
      const p = await usePortal(tx, a.scope.subAccountId, portalId);
      return fn(tx, { ...a.scope, portalId: p });
    });
  };
  const adminUrl = (sub: string, tab: string) => `${ctx.origin}/s/${sub}/learning/engagement?tab=${tab}`;

  // ── Effort-only mode ───────────────────────────────────────────────────────────────────────────────────────────

  tool(
    "get_community_effort_only",
    "A community's effort-only mode: whether points, levels and badges reward effort only (never health numbers or money results), the channel where members share wins, the note members see on their points panel, and any level steps that would stop the mode from going on.",
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) =>
      run(sub_account_id, portal_id, async (tx, s) => {
        const st = await getEngagementSettings(tx, s.subAccountId, s.portalId);
        return {
          portalId: s.portalId,
          effortOnlyMode: st.effortOnlyMode,
          winsChannelId: st.winsChannelId,
          effortOnlyNotice: st.effortOnlyNotice,
          blockingSteps: await effortOnlyConflicts(tx, s.subAccountId, s.portalId),
          adminUrl: adminUrl(s.subAccountId, "points"),
        };
      }),
    { readOnly: true },
  );

  tool(
    "set_community_effort_only",
    "Turns a community's effort-only mode on or off and sets the wins channel (a channel of this community's portal; null: none) and the note members see (up to 2,000 characters; null clears it). While it's on, level steps can only count effort: steps that count a custom action marked as a result, or steps marked as not effort-safe, are refused, and the mode can't go on while such steps exist (get_community_effort_only lists them).",
    {
      ...subArg,
      ...portalArg,
      effort_only_mode: z.boolean().optional(),
      wins_channel_id: z.uuid().nullable().optional(),
      effort_only_notice: z.string().max(2000).nullable().optional(),
    },
    async ({ sub_account_id, portal_id, effort_only_mode, wins_channel_id, effort_only_notice }) =>
      run(sub_account_id, portal_id, async (tx, s) => {
        const st = await setEngagementSettings(tx, s, { effortOnlyMode: effort_only_mode, winsChannelId: wins_channel_id, effortOnlyNotice: effort_only_notice });
        return { effortOnlyMode: st.effortOnlyMode, winsChannelId: st.winsChannelId, effortOnlyNotice: st.effortOnlyNotice };
      }),
  );

  // ── Channel points ─────────────────────────────────────────────────────────────────────────────────────────────

  tool(
    "list_community_channel_points",
    "A community's channel points rules: posting in each channel earns its own points (with an optional daily cap) instead of the 'post' rule; counts_as_checkin: a member's post there is their daily check-in (once a day together with the check-in button, never double points).",
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) => run(sub_account_id, portal_id, (tx, s) => listChannelPointsRules(tx, s.subAccountId, s.portalId)),
    { readOnly: true },
  );

  tool(
    "set_community_channel_points",
    "Adds or changes a channel's points rule (a channel of the community's portal). Fields left out keep their values; a new rule starts at 2 points. points 0 is fine for a channel only meant for check-ins. daily_cap null or 0: no cap. Applies from now on.",
    {
      ...subArg,
      ...portalArg,
      channel_id: z.uuid(),
      points: z.number().int().min(0).max(1000).optional(),
      daily_cap: z.number().int().min(0).max(100000).nullable().optional(),
      enabled: z.boolean().optional(),
      counts_as_checkin: z.boolean().optional(),
    },
    async ({ sub_account_id, portal_id, channel_id, points, daily_cap, enabled, counts_as_checkin }) =>
      run(sub_account_id, portal_id, (tx, s) => saveChannelPointsRule(tx, s, { channelId: channel_id, points, dailyCap: daily_cap, enabled, countsAsCheckin: counts_as_checkin })),
  );

  tool(
    "delete_community_channel_points",
    "Removes a channel's points rule: posts there earn the usual 'post' points again (and no longer check members in). Points already earned stay.",
    { ...subArg, ...portalArg, channel_id: z.uuid() },
    async ({ sub_account_id, portal_id, channel_id }) => run(sub_account_id, portal_id, (tx, s) => deleteChannelPointsRule(tx, s, channel_id)),
    { destructive: true },
  );

  // ── Custom point actions ───────────────────────────────────────────────────────────────────────────────────────

  tool(
    "list_community_point_actions",
    "A community's custom point actions (the team's own reasons to give points, like “Shared a win”): key, label, points, daily cap, on/off, and is_effort_only (false: it counts a result such as weight lost or money made).",
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) => run(sub_account_id, portal_id, (tx, s) => listCustomPointActions(tx, s.subAccountId, s.portalId)),
    { readOnly: true },
  );

  const actionShape = {
    label: z.string().max(60),
    description: z.string().max(300).nullable().optional(),
    points: z.number().int().min(1).max(1000).optional(),
    daily_cap: z.number().int().min(0).max(100000).nullable().optional(),
    enabled: z.boolean().optional(),
    is_effort_only: z.boolean().optional().describe("Default true. false: the action counts a result (weight lost, money made), so it can't be a level step in effort-only mode"),
  };
  tool(
    "create_community_point_action",
    "Adds a custom point action (default 5 points). action_key (2-40 lowercase letters, digits or _) is made from the label when left out and can't change later; level steps and the points log refer to it.",
    { ...subArg, ...portalArg, action_key: z.string().max(40).optional(), ...actionShape },
    async ({ sub_account_id, portal_id, action_key, label, description, points, daily_cap, enabled, is_effort_only }) =>
      run(sub_account_id, portal_id, (tx, s) =>
        saveCustomPointAction(tx, s, { actionKey: action_key, label, description, points, dailyCap: daily_cap, enabled, isEffortOnly: is_effort_only }),
      ),
  );

  tool(
    "update_community_point_action",
    "Changes a custom point action (fields left out keep their values). New points apply from now on.",
    { ...subArg, ...portalArg, id: z.uuid(), ...actionShape, label: actionShape.label.optional() },
    async ({ sub_account_id, portal_id, id, label, description, points, daily_cap, enabled, is_effort_only }) =>
      run(sub_account_id, portal_id, (tx, s) => saveCustomPointAction(tx, s, { id, label, description, points, dailyCap: daily_cap, enabled, isEffortOnly: is_effort_only })),
  );

  tool(
    "delete_community_point_action",
    "Deletes a custom point action. Points already given stay; level steps that counted it can no longer be met.",
    { ...subArg, ...portalArg, id: z.uuid() },
    async ({ sub_account_id, portal_id, id }) =>
      run(sub_account_id, portal_id, async (tx, s) => {
        await deleteCustomPointAction(tx, s, id);
        return { deleted: true };
      }),
    { destructive: true },
  );

  tool(
    "award_community_point_action",
    "Gives a member a custom point action: its points (within its daily cap; 0 when capped), logged as from you with an optional note the member sees. Counts for level steps on that action. Recorded in the activity log.",
    { ...subArg, ...portalArg, contact_id: z.uuid(), action_key: z.string().max(40), note: z.string().max(200).optional() },
    async ({ sub_account_id, portal_id, contact_id, action_key, note }) =>
      run(sub_account_id, portal_id, async (tx, s) => ({ points: await awardCustomPointAction(tx, s, { contactId: contact_id, actionKey: action_key, note }) })),
  );

  // ── Level steps ────────────────────────────────────────────────────────────────────────────────────────────────

  tool(
    "list_community_level_steps",
    "A community's level steps (for levels whose unlock_mode is steps or both): each with its level, kind, config and a plain description, plus what steps can point at (courses, modules, lessons, channels, challenges, custom actions, mini apps, tiers).",
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) =>
      run(sub_account_id, portal_id, async (tx, s) => {
        const [steps, pickers] = await Promise.all([listLevelSteps(tx, s.subAccountId, s.portalId), levelStepPickers(tx, s.subAccountId, s.portalId)]);
        const names = Object.fromEntries([...pickers.modules, ...pickers.courses, ...pickers.lessons, ...pickers.channels, ...pickers.challenges, ...pickers.actions].map((o) => [o.id, o.name]));
        return { steps: steps.map((st) => ({ ...st, description: describeLevelStep(st, names) })), targets: pickers, adminUrl: adminUrl(s.subAccountId, "levels") };
      }),
    { readOnly: true },
  );

  const stepShape = {
    level: z.number().int().min(2).max(20).describe("The level's number; it must exist with unlock_mode steps or both"),
    kind: z.enum(LEVEL_STEP_KINDS),
    target: z
      .string()
      .max(80)
      .nullable()
      .optional()
      .describe(
        "module_completed: module id; course_completed: course id; lesson_completed: lesson id; channel_post_count: channel id; challenge_completed: challenge id (optional: any); custom_action: the action's key; app_event: the event key. Not used for checkin_streak, activity_streak, events_attended",
      ),
    app_id: z.uuid().nullable().optional().describe("app_event only: just this mini app's events"),
    count: z.number().int().min(1).max(100000).nullable().optional().describe("How many times (channel posts, events, challenges, custom actions, app events); default 1"),
    days: z.number().int().min(1).max(3650).nullable().optional().describe("checkin_streak / activity_streak: days in a row"),
    label: z.string().max(120).nullable().optional().describe("What members see instead of the generated description"),
    position: z.number().int().min(0).max(1000).optional(),
    effort_only_safe: z.boolean().optional().describe("Default true. false: the step counts a result (an app event recording weight or income); refused in effort-only mode"),
  };
  const stepInput = (v: { level: number; kind: (typeof LEVEL_STEP_KINDS)[number]; target?: string | null; app_id?: string | null; count?: number | null; days?: number | null; label?: string | null; position?: number; effort_only_safe?: boolean }) => ({
    level: v.level,
    kind: v.kind,
    target: v.target,
    appId: v.app_id,
    count: v.count,
    days: v.days,
    label: v.label,
    position: v.position,
    effortOnlySafe: v.effort_only_safe,
  });

  tool(
    "create_community_level_step",
    "Adds a step to a level that unlocks by steps (or points and steps): the member reaches the level once every step is done (and, for a tier level, while holding that tier or a higher one). Gated levels only ever raise a member's level. In effort-only mode, steps must count effort.",
    { ...subArg, ...portalArg, ...stepShape },
    async ({ sub_account_id, portal_id, ...v }) => run(sub_account_id, portal_id, (tx, s) => saveLevelStep(tx, s, stepInput(v))),
  );

  tool(
    "update_community_level_step",
    "Replaces a level step (give its level, kind and target again, as for create_community_level_step).",
    { ...subArg, ...portalArg, id: z.uuid(), ...stepShape },
    async ({ sub_account_id, portal_id, id, ...v }) => run(sub_account_id, portal_id, (tx, s) => saveLevelStep(tx, s, { id, ...stepInput(v) })),
  );

  tool(
    "delete_community_level_step",
    "Removes a level step. Members who already reached the level by it may drop back if the level's other steps aren't met.",
    { ...subArg, ...portalArg, id: z.uuid() },
    async ({ sub_account_id, portal_id, id }) =>
      run(sub_account_id, portal_id, async (tx, s) => {
        await deleteLevelStep(tx, s, id);
        return { deleted: true };
      }),
    { destructive: true },
  );

  // ── Attendance ─────────────────────────────────────────────────────────────────────────────────────────────────

  tool(
    "list_event_dates",
    "A community event's dates that have started, newest first (for mark_event_attendance's occurs_at).",
    { ...subArg, event_id: z.uuid(), count: z.number().int().min(1).max(60).optional() },
    async ({ sub_account_id, event_id, count }) => {
      await account(sub_account_id);
      return ctx.as(async (tx) => ({ dates: (await pastEventDates(tx, event_id, count)).map((d) => d.toISOString()) }));
    },
    { readOnly: true },
  );

  const attendanceShape = {
    event_id: z.uuid(),
    occurs_at: z.iso.datetime({ offset: true }).describe("The date's start, one of list_event_dates"),
    contact_ids: z.array(z.uuid()).min(1).max(500),
  };
  tool(
    "mark_event_attendance",
    "Marks members as attending one date of a community event (after a Zoom or Meet call, say): each counts once per date and earns the event_attended points, as the live room or a Join click would. Only members of the event's group, for a date that has started. Members already counted are left as they are.",
    { ...subArg, ...portalArg, ...attendanceShape, note: z.string().max(200).optional() },
    async ({ sub_account_id, portal_id, event_id, occurs_at, contact_ids, note }) =>
      run(sub_account_id, portal_id, (tx, s) => markEventAttendance(tx, s, { eventId: event_id, occursAt: occurs_at, contactIds: contact_ids, note })),
  );

  tool(
    "unmark_event_attendance",
    "Takes hand-marked attendance off one date of a community event, with its points. Attendance the live room or a Join click recorded stays.",
    { ...subArg, ...portalArg, ...attendanceShape },
    async ({ sub_account_id, portal_id, event_id, occurs_at, contact_ids }) =>
      run(sub_account_id, portal_id, (tx, s) => unmarkEventAttendance(tx, s, { eventId: event_id, occursAt: occurs_at, contactIds: contact_ids })),
    { destructive: true },
  );
}
