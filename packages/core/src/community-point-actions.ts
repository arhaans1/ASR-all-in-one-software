import {
  communityChannelPointsRules,
  communityChannels,
  communities,
  communityCustomPointActions,
  communityEventAttendance,
  communityLevelRequirements,
  communityLevels,
  contacts,
  COMMUNITY_STEP_KINDS,
  profiles,
  type UserTx,
} from "@asr/db";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { engagementDenied, getEngagementSettings, portalIdOf, type EngagementScope } from "./community-points";
import { hasPgCode, isUniqueViolation, UserFacingError } from "./errors";

// Track A of the community growth work (docs/COMMUNITY.md "Channel points", "Custom point actions", "Level steps",
// "Attendance"): the team's settings for them, all as the person (RLS: Community and "Moderate the community" or
// managing the account). The database pays the points (migration 1493's triggers and app.award_custom_action).

const pgText = (error: unknown) =>
  error instanceof Error ? `${error.message} ${(error as { cause?: Error }).cause?.message ?? ""}` : String(error ?? "");

// ── Channel points ──────────────────────────────────────────────────────────────────────────────────────────────

export type ChannelPointsRule = {
  id: string;
  channelId: string;
  channelName: string;
  communityName: string;
  points: number;
  dailyCap: number | null;
  enabled: boolean;
  countsAsCheckin: boolean;
};

/** A portal's channel rules: posting in the channel earns its points instead of the "Write a post" rule. */
export async function listChannelPointsRules(tx: UserTx, subAccountId: string, portalId: string = subAccountId): Promise<ChannelPointsRule[]> {
  return tx
    .select({
      id: communityChannelPointsRules.id,
      channelId: communityChannelPointsRules.channelId,
      channelName: communityChannels.name,
      communityName: communities.name,
      points: communityChannelPointsRules.points,
      dailyCap: communityChannelPointsRules.dailyCap,
      enabled: communityChannelPointsRules.enabled,
      countsAsCheckin: communityChannelPointsRules.countsAsCheckin,
    })
    .from(communityChannelPointsRules)
    .innerJoin(communityChannels, eq(communityChannels.id, communityChannelPointsRules.channelId))
    .innerJoin(communities, eq(communities.id, communityChannels.communityId))
    .where(and(eq(communityChannelPointsRules.subAccountId, subAccountId), eq(communityChannelPointsRules.portalId, portalId)))
    .orderBy(asc(communities.name), asc(communityChannels.position), asc(communityChannels.name));
}

const channelRuleInput = z.object({
  channelId: z.uuid("Pick a channel"),
  points: z.coerce.number().int("Points are whole numbers").min(0, "Points can't be negative").max(1000, "At most 1,000 points").optional(),
  /** null or 0: no daily cap. */
  dailyCap: z.union([z.coerce.number().int().min(0).max(100000), z.null()]).optional(),
  enabled: z.boolean().optional(),
  /** A member's first post here each day checks them in (once a day, with the button; never double points). */
  countsAsCheckin: z.boolean().optional(),
});
export type ChannelPointsRuleInput = z.input<typeof channelRuleInput>;

/** Adds or changes a channel's rule (fields left out keep their values; a new rule starts at 2 points). */
export async function saveChannelPointsRule(tx: UserTx, scope: EngagementScope, input: ChannelPointsRuleInput) {
  const v = channelRuleInput.parse(input);
  const portalId = portalIdOf(scope);
  const [was] = await tx
    .select()
    .from(communityChannelPointsRules)
    .where(and(eq(communityChannelPointsRules.subAccountId, scope.subAccountId), eq(communityChannelPointsRules.channelId, v.channelId)));
  if (was && was.portalId !== portalId) throw new UserFacingError("That channel belongs to another portal.");
  const next = {
    points: v.points ?? was?.points ?? 2,
    dailyCap: v.dailyCap === undefined ? (was?.dailyCap ?? null) : v.dailyCap || null,
    enabled: v.enabled ?? was?.enabled ?? true,
    countsAsCheckin: v.countsAsCheckin ?? was?.countsAsCheckin ?? false,
  };
  try {
    await tx
      .insert(communityChannelPointsRules)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, portalId, channelId: v.channelId, ...next })
      .onConflictDoUpdate({ target: communityChannelPointsRules.channelId, set: next });
  } catch (error) {
    if (/channel not in this portal/.test(pgText(error))) throw new UserFacingError("Pick a channel of this portal.");
    engagementDenied(error);
  }
  return listChannelPointsRules(tx, scope.subAccountId, portalId);
}

/** Removes a channel's rule: posts there earn the "Write a post" points again. */
export async function deleteChannelPointsRule(tx: UserTx, scope: EngagementScope, channelId: string) {
  const portalId = portalIdOf(scope);
  try {
    const gone = await tx
      .delete(communityChannelPointsRules)
      .where(
        and(
          eq(communityChannelPointsRules.subAccountId, scope.subAccountId),
          eq(communityChannelPointsRules.portalId, portalId),
          eq(communityChannelPointsRules.channelId, channelId),
        ),
      )
      .returning({ id: communityChannelPointsRules.id });
    if (!gone.length) throw new UserFacingError("That channel has no points rule.");
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    engagementDenied(error);
  }
  return listChannelPointsRules(tx, scope.subAccountId, portalId);
}

// ── Custom point actions ────────────────────────────────────────────────────────────────────────────────────────

export type CustomPointAction = typeof communityCustomPointActions.$inferSelect;

export async function listCustomPointActions(tx: UserTx, subAccountId: string, portalId: string = subAccountId): Promise<CustomPointAction[]> {
  return tx
    .select()
    .from(communityCustomPointActions)
    .where(and(eq(communityCustomPointActions.subAccountId, subAccountId), eq(communityCustomPointActions.portalId, portalId)))
    .orderBy(asc(communityCustomPointActions.label));
}

/** "Shared a win" → "shared_a_win" (the key members never see; rule 'custom:<key>' in the points log). */
export function actionKeyFor(label: string) {
  const k = label
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40)
    .replace(/_+$/, "");
  return /^[a-z0-9][a-z0-9_]{1,39}$/.test(k) ? k : `action_${Math.random().toString(36).slice(2, 8)}`;
}

const actionInput = z.object({
  id: z.uuid().optional(),
  /** Left out for a new action: made from the label. Can't change later (steps and the log refer to it). */
  actionKey: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9_]{1,39}$/, "Use 2 to 40 lowercase letters, digits or _ for the key")
    .optional(),
  label: z.string().trim().min(1, "Name the action").max(60, "Keep names under 60 characters").optional(),
  description: z.union([z.string().trim().max(300, "Keep the description under 300 characters"), z.null()]).optional(),
  points: z.coerce.number().int("Points are whole numbers").min(1, "At least 1 point").max(1000, "At most 1,000 points").optional(),
  dailyCap: z.union([z.coerce.number().int().min(0).max(100000), z.null()]).optional(),
  enabled: z.boolean().optional(),
  /** Counts effort (showing up, doing the work), not a personal result such as weight lost or money made. */
  isEffortOnly: z.boolean().optional(),
});
export type CustomPointActionInput = z.input<typeof actionInput>;

/** Adds or changes a custom action. In effort-only mode, actions that count results can't be level steps. */
export async function saveCustomPointAction(tx: UserTx, scope: EngagementScope, input: CustomPointActionInput) {
  const v = actionInput.parse(input);
  const portalId = portalIdOf(scope);
  let saved: CustomPointAction | undefined;
  try {
    if (v.id) {
      const [was] = await tx.select().from(communityCustomPointActions).where(and(eq(communityCustomPointActions.id, v.id), eq(communityCustomPointActions.portalId, portalId)));
      if (!was) throw new UserFacingError("There's no such action.");
      if (v.actionKey && v.actionKey !== was.actionKey) throw new UserFacingError("An action's key can't change.");
      if (v.isEffortOnly === false && was.isEffortOnly) await refuseResultStepInEffortMode(tx, scope.subAccountId, portalId, was.actionKey);
      [saved] = await tx
        .update(communityCustomPointActions)
        .set({
          label: v.label ?? was.label,
          description: v.description === undefined ? was.description : v.description || null,
          points: v.points ?? was.points,
          dailyCap: v.dailyCap === undefined ? was.dailyCap : v.dailyCap || null,
          enabled: v.enabled ?? was.enabled,
          isEffortOnly: v.isEffortOnly ?? was.isEffortOnly,
        })
        .where(eq(communityCustomPointActions.id, was.id))
        .returning();
    } else {
      if (!v.label) throw new UserFacingError("Name the action");
      [saved] = await tx
        .insert(communityCustomPointActions)
        .values({
          agencyId: scope.agencyId,
          subAccountId: scope.subAccountId,
          portalId,
          actionKey: v.actionKey ?? actionKeyFor(v.label),
          label: v.label,
          description: v.description || null,
          points: v.points ?? 5,
          dailyCap: v.dailyCap || null,
          enabled: v.enabled ?? true,
          isEffortOnly: v.isEffortOnly ?? true,
        })
        .returning();
    }
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    if (isUniqueViolation(error)) throw new UserFacingError("There's already an action with that key in this portal.");
    engagementDenied(error);
  }
  return saved!;
}

/** Removes a custom action: points already given stay; level steps that counted it can no longer be met. */
export async function deleteCustomPointAction(tx: UserTx, scope: EngagementScope, id: string) {
  try {
    const gone = await tx
      .delete(communityCustomPointActions)
      .where(and(eq(communityCustomPointActions.id, id), eq(communityCustomPointActions.subAccountId, scope.subAccountId), eq(communityCustomPointActions.portalId, portalIdOf(scope))))
      .returning({ id: communityCustomPointActions.id });
    if (!gone.length) throw new UserFacingError("There's no such action.");
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    engagementDenied(error);
  }
}

/** Gives a member a custom action (its points and daily cap, logged as from you). Returns the points given (0: capped). */
export async function awardCustomPointAction(
  tx: UserTx,
  scope: EngagementScope,
  input: { contactId: string; actionKey: string; note?: string | null },
): Promise<number> {
  const v = z
    .object({ contactId: z.uuid("Pick a member"), actionKey: z.string().trim().min(1, "Pick an action"), note: z.string().trim().max(200, "Keep the note under 200 characters").nullish() })
    .parse(input);
  try {
    const [r] = await tx.execute<{ n: number }>(
      sql`select app.award_custom_action(${scope.subAccountId}, ${portalIdOf(scope)}, ${v.contactId}, ${v.actionKey}, ${v.note || null}) as n`,
    );
    return Number(r?.n ?? 0);
  } catch (error) {
    if (hasPgCode(error, "P0002")) throw new UserFacingError("There's no such action in this portal.");
    if (/custom action is off/.test(pgText(error))) throw new UserFacingError("That action is switched off.");
    if (/member not in this account/.test(pgText(error))) throw new UserFacingError("That member isn't in this account (the team's own profiles don't earn points).");
    engagementDenied(error);
  }
}

// ── Level steps ─────────────────────────────────────────────────────────────────────────────────────────────────

export type LevelStepKind = (typeof COMMUNITY_STEP_KINDS)[number];
export const LEVEL_STEP_KINDS = COMMUNITY_STEP_KINDS;
export const LEVEL_STEP_LABELS: Record<LevelStepKind, string> = {
  module_completed: "Finish a module",
  course_completed: "Finish a course",
  lesson_completed: "Finish a lesson",
  channel_post_count: "Post in a channel",
  checkin_streak: "Check in days in a row",
  activity_streak: "Be active days in a row",
  events_attended: "Attend live events",
  challenge_completed: "Complete challenges",
  custom_action: "Get a custom action",
  app_event: "Do something in a mini app",
};
/** What each kind's config holds (the database checks it: app.step_config_problem). */
export const LEVEL_STEP_TARGET: Record<LevelStepKind, "module_id" | "course_id" | "lesson_id" | "channel_id" | "challenge_id" | "action_key" | "event_key" | null> = {
  module_completed: "module_id",
  course_completed: "course_id",
  lesson_completed: "lesson_id",
  channel_post_count: "channel_id",
  checkin_streak: null,
  activity_streak: null,
  events_attended: null,
  challenge_completed: "challenge_id",
  custom_action: "action_key",
  app_event: "event_key",
};
const usesCount = (k: LevelStepKind) => ["channel_post_count", "events_attended", "challenge_completed", "custom_action", "app_event"].includes(k);
const usesDays = (k: LevelStepKind) => k === "checkin_streak" || k === "activity_streak";

export type LevelStep = typeof communityLevelRequirements.$inferSelect & { level: number };

export async function listLevelSteps(tx: UserTx, subAccountId: string, portalId: string = subAccountId): Promise<LevelStep[]> {
  const rows = await tx
    .select({ step: communityLevelRequirements, level: communityLevels.level })
    .from(communityLevelRequirements)
    .innerJoin(communityLevels, eq(communityLevels.id, communityLevelRequirements.levelId))
    .where(and(eq(communityLevelRequirements.subAccountId, subAccountId), eq(communityLevelRequirements.portalId, portalId)))
    .orderBy(asc(communityLevels.level), asc(communityLevelRequirements.position), asc(communityLevelRequirements.createdAt));
  return rows.map((r) => ({ ...r.step, level: r.level }));
}

const stepInput = z
  .object({
    id: z.uuid().optional(),
    /** The level's number (2 to 20); the level must exist and unlock by 'steps' or 'both'. */
    level: z.coerce.number().int().min(2, "Level 1 has no steps").max(20, "At most 20 levels"),
    kind: z.enum(COMMUNITY_STEP_KINDS),
    /** The module, course, lesson, channel or challenge id, the custom action's key or the mini app event's key. */
    target: z.string().trim().max(80).optional().nullable(),
    /** For a mini app event: only this app's (optional). */
    appId: z.union([z.uuid(), z.literal(""), z.null()]).optional(),
    count: z.coerce.number().int().min(1, "At least 1").max(100000).optional().nullable(),
    days: z.coerce.number().int().min(1, "At least 1 day").max(3650).optional().nullable(),
    label: z.union([z.string().trim().max(120, "Keep the label under 120 characters"), z.null()]).optional(),
    position: z.coerce.number().int().min(0).max(1000).optional(),
    /** Counts effort, not a personal result (a mini app event that records weight or income isn't). Default true. */
    effortOnlySafe: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    const key = LEVEL_STEP_TARGET[v.kind];
    if (key && key !== "challenge_id" && !v.target) ctx.addIssue({ code: "custom", message: "Pick what this step counts", path: ["target"] });
    if (usesDays(v.kind) && !v.days) ctx.addIssue({ code: "custom", message: "Say how many days in a row", path: ["days"] });
  });
export type LevelStepInput = z.input<typeof stepInput>;

function stepConfig(v: z.output<typeof stepInput>): Record<string, unknown> {
  const config: Record<string, unknown> = {};
  const key = LEVEL_STEP_TARGET[v.kind];
  if (key && v.target) config[key] = v.target;
  if (v.kind === "app_event" && v.appId) config.app_id = v.appId;
  if (usesCount(v.kind) && v.count) config.count = v.count;
  if (usesDays(v.kind)) config.days = v.days;
  return config;
}

async function refuseResultStepInEffortMode(tx: UserTx, subAccountId: string, portalId: string, actionKey: string) {
  const settings = await getEngagementSettings(tx, subAccountId, portalId);
  if (!settings.effortOnlyMode) return;
  const [used] = await tx
    .select({ id: communityLevelRequirements.id })
    .from(communityLevelRequirements)
    .where(
      and(
        eq(communityLevelRequirements.portalId, portalId),
        eq(communityLevelRequirements.kind, "custom_action"),
        sql`${communityLevelRequirements.config} ->> 'action_key' = ${actionKey}`,
      ),
    )
    .limit(1);
  if (used) throw new UserFacingError("Effort-only mode is on and a level step counts this action, so it has to stay an effort action.");
}

/**
 * Adds or changes a step of a level that unlocks by steps (or points and steps). In effort-only mode, steps must count
 * effort: a custom action marked as a result, or a step marked as not effort-safe, is refused.
 */
export async function saveLevelStep(tx: UserTx, scope: EngagementScope, input: LevelStepInput): Promise<LevelStep> {
  const v = stepInput.parse(input);
  const portalId = portalIdOf(scope);
  const [lvl] = await tx
    .select()
    .from(communityLevels)
    .where(and(eq(communityLevels.subAccountId, scope.subAccountId), eq(communityLevels.portalId, portalId), eq(communityLevels.level, v.level)));
  if (!lvl) throw new UserFacingError(`There's no level ${v.level} yet: add it under Levels first.`);
  if (lvl.unlockMode === "points") throw new UserFacingError(`Level ${v.level} unlocks by points: set it to "Steps" or "Points and steps" first.`);
  const config = stepConfig(v);
  const effortOnlySafe = v.effortOnlySafe ?? true;
  const settings = await getEngagementSettings(tx, scope.subAccountId, portalId);
  if (v.kind === "custom_action") {
    const [action] = await tx
      .select()
      .from(communityCustomPointActions)
      .where(and(eq(communityCustomPointActions.portalId, portalId), eq(communityCustomPointActions.actionKey, String(config.action_key))));
    if (!action) throw new UserFacingError("There's no custom action with that key in this portal.");
    if (settings.effortOnlyMode && !action.isEffortOnly) {
      throw new UserFacingError(`Effort-only mode is on: "${action.label}" counts a result, not effort, so it can't be a level step.`);
    }
  }
  if (settings.effortOnlyMode && !effortOnlySafe) {
    throw new UserFacingError("Effort-only mode is on: level steps can only count effort (showing up and doing the work), not health numbers or money results.");
  }
  const values = {
    levelId: lvl.id,
    kind: v.kind,
    config,
    label: v.label || null,
    effortOnlySafe,
    ...(v.position === undefined ? {} : { position: v.position }),
  };
  let saved: typeof communityLevelRequirements.$inferSelect | undefined;
  try {
    if (v.id) {
      [saved] = await tx
        .update(communityLevelRequirements)
        .set(values)
        .where(and(eq(communityLevelRequirements.id, v.id), eq(communityLevelRequirements.portalId, portalId)))
        .returning();
      if (!saved) throw new UserFacingError("There's no such step.");
    } else {
      [saved] = await tx
        .insert(communityLevelRequirements)
        .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, portalId, ...values })
        .returning();
    }
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    if (hasPgCode(error, "22023")) throw new UserFacingError(stepProblem(pgText(error)));
    engagementDenied(error);
  }
  return { ...saved!, level: lvl.level };
}

function stepProblem(text: string) {
  if (/module not in this portal/.test(text)) return "Pick a module of this portal's courses.";
  if (/course not in this portal/.test(text)) return "Pick a course of this portal.";
  if (/lesson not in this portal/.test(text)) return "Pick a lesson of this portal's courses.";
  if (/channel not in this portal/.test(text)) return "Pick a channel of this portal.";
  if (/challenge not in this portal/.test(text)) return "Pick a challenge of this portal.";
  if (/app not in this portal/.test(text)) return "Pick a mini app of this portal.";
  if (/days must be/.test(text)) return "Days in a row: 1 to 3,650.";
  if (/count must be/.test(text)) return "How many: 1 to 100,000.";
  if (/action_key/.test(text)) return "Pick a custom action.";
  if (/event_key/.test(text)) return "Give the mini app event's key (letters, digits, _ . : -).";
  return "That step isn't valid.";
}

export async function deleteLevelStep(tx: UserTx, scope: EngagementScope, id: string) {
  try {
    const gone = await tx
      .delete(communityLevelRequirements)
      .where(and(eq(communityLevelRequirements.id, id), eq(communityLevelRequirements.subAccountId, scope.subAccountId), eq(communityLevelRequirements.portalId, portalIdOf(scope))))
      .returning({ id: communityLevelRequirements.id });
    if (!gone.length) throw new UserFacingError("There's no such step.");
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    engagementDenied(error);
  }
}

/** A plain sentence for a step ("Finish the module "Basics"", "Check in 7 days in a row"), given names for its ids. */
export function describeLevelStep(step: Pick<LevelStep, "kind" | "config" | "label">, names: Record<string, string> = {}) {
  if (step.label) return step.label;
  const c = step.config as Record<string, string | number | undefined>;
  const n = Number(c.count ?? 1);
  const name = (id: unknown) => (typeof id === "string" ? (names[id] ?? "") : "");
  const quoted = (id: unknown) => (name(id) ? ` "${name(id)}"` : "");
  switch (step.kind as LevelStepKind) {
    case "module_completed":
      return `Finish the module${quoted(c.module_id)}`;
    case "course_completed":
      return `Finish the course${quoted(c.course_id)}`;
    case "lesson_completed":
      return `Finish the lesson${quoted(c.lesson_id)}`;
    case "channel_post_count":
      return `Post ${n === 1 ? "once" : `${n} times`} in ${name(c.channel_id) ? `#${name(c.channel_id)}` : "a channel"}`;
    case "checkin_streak":
      return `Check in ${c.days} days in a row`;
    case "activity_streak":
      return `Be active ${c.days} days in a row`;
    case "events_attended":
      return `Attend ${n === 1 ? "a live event" : `${n} live events`}`;
    case "challenge_completed":
      return c.challenge_id ? `Complete the challenge${quoted(c.challenge_id)}` : `Complete ${n === 1 ? "a challenge" : `${n} challenges`}`;
    case "custom_action":
      return `${name(c.action_key) || String(c.action_key)}${n > 1 ? ` ×${n}` : ""}`;
    case "app_event":
      return `Mini app: ${c.event_key}${n > 1 ? ` ×${n}` : ""}`;
    default:
      return step.kind;
  }
}

// ── Attendance by hand ──────────────────────────────────────────────────────────────────────────────────────────

const attendanceInput = z.object({
  eventId: z.uuid(),
  /** The date's start (one of the event's dates that has started). */
  occursAt: z.coerce.date(),
  contactIds: z.array(z.uuid()).min(1, "Pick who was there").max(500, "At most 500 at a time"),
  note: z.string().trim().max(200, "Keep the note under 200 characters").optional().nullable(),
});
export type MarkAttendanceInput = z.input<typeof attendanceInput>;

/**
 * The team marks members as attending one date of an event (after a call, say): each pays "Join a live event" once,
 * like the live room or a Join click. Members already recorded for that date are left as they are.
 */
export async function markEventAttendance(tx: UserTx, scope: EngagementScope, input: MarkAttendanceInput) {
  const v = attendanceInput.parse(input);
  const ids = [...new Set(v.contactIds)];
  let added = 0;
  try {
    for (const contactId of ids) {
      const r = await tx
        .insert(communityEventAttendance)
        .values({
          agencyId: scope.agencyId,
          subAccountId: scope.subAccountId,
          eventId: v.eventId,
          contactId,
          occursAt: v.occursAt,
          source: "manual",
          markedBy: scope.userId,
          note: v.note || null,
        })
        .onConflictDoNothing()
        .returning({ contactId: communityEventAttendance.contactId });
      added += r.length;
    }
  } catch (error) {
    const text = pgText(error);
    if (/not a date of this event/.test(text)) throw new UserFacingError("Pick one of this event's dates.");
    if (/has not started yet/.test(text)) throw new UserFacingError("That date hasn't started yet.");
    if (/not a member of this event/.test(text)) throw new UserFacingError("Some of them aren't members of this event's group (or are the team's own profiles).");
    if (/event not in this account/.test(text)) throw new UserFacingError("There's no such event.");
    engagementDenied(error);
  }
  return { added, already: ids.length - added };
}

/** Takes back hand-marked attendance for one date (their points with it). Recorded attendance (live room, Join) stays. */
export async function unmarkEventAttendance(tx: UserTx, scope: EngagementScope, input: { eventId: string; occursAt: Date | string; contactIds: string[] }) {
  const v = attendanceInput.omit({ note: true }).parse(input);
  try {
    const gone = await tx
      .delete(communityEventAttendance)
      .where(
        and(
          eq(communityEventAttendance.subAccountId, scope.subAccountId),
          eq(communityEventAttendance.eventId, v.eventId),
          eq(communityEventAttendance.occursAt, v.occursAt),
          eq(communityEventAttendance.source, "manual"),
          inArray(communityEventAttendance.contactId, v.contactIds),
        ),
      )
      .returning({ contactId: communityEventAttendance.contactId });
    return { removed: gone.length };
  } catch (error) {
    engagementDenied(error);
  }
}

/** Who was at one date of an event, how they were counted (live room, Join click, by hand) and by whom. */
export async function eventAttendanceFor(tx: UserTx, subAccountId: string, eventId: string, occursAt: Date) {
  return tx
    .select({
      contactId: communityEventAttendance.contactId,
      source: communityEventAttendance.source,
      seconds: communityEventAttendance.seconds,
      note: communityEventAttendance.note,
      markedBy: profiles.fullName,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      email: contacts.email,
    })
    .from(communityEventAttendance)
    .innerJoin(contacts, eq(contacts.id, communityEventAttendance.contactId))
    .leftJoin(profiles, eq(profiles.id, communityEventAttendance.markedBy))
    .where(
      and(
        eq(communityEventAttendance.subAccountId, subAccountId),
        eq(communityEventAttendance.eventId, eventId),
        eq(communityEventAttendance.occursAt, occursAt),
      ),
    )
    .orderBy(desc(communityEventAttendance.firstSeen))
    .limit(2000);
}

/** An event's dates that have started (newest first), for marking attendance. */
export async function pastEventDates(tx: UserTx, eventId: string, count = 12): Promise<Date[]> {
  const rows = await tx.execute<{ at: string }>(sql`
    select o.at from public.community_events ev
    join public.sub_accounts s on s.id = ev.sub_account_id
    cross join lateral app.event_occurrences(ev.starts_at, ev.duration_minutes, ev.repeat, ev.repeat_until, ev.skipped_dates, s.timezone,
      now() - interval '400 days', now()) as o(at)
    where ev.id = ${eventId} and o.at <= now()
    order by o.at desc limit ${Math.min(Math.max(count, 1), 60)}`);
  return rows.map((r) => new Date(r.at));
}

export type LevelStepPickers = {
  tiers: { id: string; name: string }[];
  courses: { id: string; name: string }[];
  modules: { id: string; name: string }[];
  lessons: { id: string; name: string }[];
  channels: { id: string; name: string }[];
  challenges: { id: string; name: string }[];
  actions: { id: string; name: string; effort: boolean }[];
  apps: { id: string; name: string }[];
};

/** What a portal's level steps and paid-programme levels can point at (names for the team's pickers). */
export async function levelStepPickers(tx: UserTx, subAccountId: string, portalId: string = subAccountId): Promise<LevelStepPickers> {
  const [r] = await tx.execute<LevelStepPickers>(sql`
    select
      coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name) order by t.rank) from public.community_tiers t
        where t.sub_account_id = ${subAccountId} and t.portal_id = ${portalId}), '[]') as tiers,
      coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.title) order by c.title) from public.courses c
        where c.sub_account_id = ${subAccountId} and c.portal_id = ${portalId}), '[]') as courses,
      coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) order by x.name) from (
        select m.id, c.title || ' · ' || m.title as name from public.course_modules m join public.courses c on c.id = m.course_id
        where c.sub_account_id = ${subAccountId} and c.portal_id = ${portalId} limit 500) x), '[]') as modules,
      coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) order by x.name) from (
        select l.id, c.title || ' · ' || l.title as name from public.course_lessons l join public.courses c on c.id = l.course_id
        where c.sub_account_id = ${subAccountId} and c.portal_id = ${portalId} limit 1000) x), '[]') as lessons,
      coalesce((select jsonb_agg(jsonb_build_object('id', ch.id, 'name', cm.name || ' · #' || ch.name) order by cm.name, ch.name)
        from public.community_channels ch join public.communities cm on cm.id = ch.community_id
        where cm.sub_account_id = ${subAccountId} and cm.portal_id = ${portalId}), '[]') as channels,
      coalesce((select jsonb_agg(jsonb_build_object('id', ch.id, 'name', ch.title) order by ch.starts_on desc) from public.community_challenges ch
        where ch.sub_account_id = ${subAccountId} and ch.portal_id = ${portalId}), '[]') as challenges,
      coalesce((select jsonb_agg(jsonb_build_object('id', a.action_key, 'name', a.label, 'effort', a.is_effort_only) order by a.label)
        from public.community_custom_point_actions a where a.sub_account_id = ${subAccountId} and a.portal_id = ${portalId}), '[]') as actions,
      coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name) order by a.name) from public.community_apps a
        where a.sub_account_id = ${subAccountId} and a.portal_id = ${portalId}), '[]') as apps`);
  return r!;
}
