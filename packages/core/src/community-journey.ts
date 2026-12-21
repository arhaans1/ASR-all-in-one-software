import { COMMUNITY_STEP_KINDS, communityJourneySteps, communityMemberJourneyProgress, contacts, type UserTx } from "@asr/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { engagementDenied, portalIdOf, type EngagementScope } from "./community-points";
import { hasPgCode, isForeignKeyViolation, UserFacingError } from "./errors";

// The member journey (docs/COMMUNITY.md "Member journey"): a portal's steps in phases, each done automatically (a step
// rule, the same checks as level steps: app.level_requirement_met) or ticked by the member or the team. With the
// portal's effort-only mode on, steps can only track effort: never health numbers or money results.

export type JourneyRuleKind = (typeof COMMUNITY_STEP_KINDS)[number];
export const JOURNEY_RULE_KINDS = COMMUNITY_STEP_KINDS;
export const JOURNEY_RULE_LABELS: Record<JourneyRuleKind, string> = {
  module_completed: "Finishes a module",
  course_completed: "Finishes a course",
  lesson_completed: "Finishes a lesson",
  channel_post_count: "Posts in a channel",
  checkin_streak: "Check-in streak (days)",
  activity_streak: "Activity streak (days)",
  events_attended: "Attends live events",
  challenge_completed: "Completes challenges",
  custom_action: "Does a custom action",
  app_event: "Does something in a mini app",
};

/** Words that point at a health number or a money result, refused in effort-only mode. */
const RESULT_WORDS =
  /(₹|\$|£|€|\b(rs\.?|inr|usd|rupees?|dollars?|lakhs?|crores?|revenue|income|profits?|salary|turnover|kgs?|kilos?|kilograms?|lbs?|pounds?|weight|bmi|blood\s*(sugar|pressure)|hba1c|cholesterol|body\s*fat|waist|inches)\b)/i;

/** The result word in a step's text, if any (effort-only mode refuses it). */
export function journeyResultWord(text: string): string | null {
  const m = RESULT_WORDS.exec(text);
  return m ? m[0] : null;
}

const optionalUuid = z.union([z.uuid(), z.literal(""), z.null()]).optional();
const stepInput = z
  .object({
    id: z.uuid().optional(),
    phaseName: z.string().trim().min(1, "Name the phase").max(60, "Keep phase names under 60 characters"),
    title: z.string().trim().min(1, "Name the step").max(120, "Keep step titles under 120 characters"),
    description: z.string().trim().max(2000, "Keep the description under 2,000 characters").optional().nullable(),
    position: z.coerce.number().int().min(0).max(10000).optional(),
    completionType: z.enum(["auto", "manual"], { message: "Pick how the step is done" }).default("manual"),
    ruleKind: z.enum(COMMUNITY_STEP_KINDS, { message: "Pick what completes the step" }).optional().nullable(),
    ruleConfig: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
    requiredTierId: optionalUuid,
    /** False marks a step that tracks a result (a health number, money); refused in effort-only mode. */
    isEffortOnly: z.boolean().optional(),
    enabled: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.completionType === "auto" && !v.ruleKind) ctx.addIssue({ code: "custom", path: ["ruleKind"], message: "Pick what completes the step" });
  });
export type JourneyStepInput = z.input<typeof stepInput>;

export type JourneyStep = {
  id: string;
  phaseName: string;
  title: string;
  description: string | null;
  position: number;
  completionType: "auto" | "manual";
  ruleKind: JourneyRuleKind | null;
  ruleConfig: Record<string, unknown>;
  requiredTierId: string | null;
  isEffortOnly: boolean;
  enabled: boolean;
  /** Members who completed it. */
  completed: number;
};

/** Whether the portal's effort-only privacy mode is on. */
export async function effortOnlyMode(tx: UserTx, subAccountId: string, portalId: string = subAccountId): Promise<boolean> {
  const [row] = await tx.execute<{ on: boolean }>(sql`
    select effort_only_mode as on from public.community_engagement_settings where sub_account_id = ${subAccountId} and portal_id = ${portalId}`);
  return row?.on ?? false;
}

export async function listJourneySteps(tx: UserTx, subAccountId: string, portalId: string = subAccountId): Promise<JourneyStep[]> {
  const rows = await tx.execute<{
    id: string; phase_name: string; title: string; description: string | null; position: number; completion_type: "auto" | "manual";
    rule_kind: JourneyRuleKind | null; rule_config: Record<string, unknown>; required_tier_id: string | null; is_effort_only: boolean; enabled: boolean; completed: number;
  }>(sql`
    select s.id, s.phase_name, s.title, s.description, s.position, s.completion_type, s.rule_kind, s.rule_config, s.required_tier_id, s.is_effort_only, s.enabled,
      (select count(*)::int from public.community_member_journey_progress p where p.step_id = s.id) as completed
    from public.community_journey_steps s
    where s.sub_account_id = ${subAccountId} and s.portal_id = ${portalId}
    order by s.position, s.created_at`);
  return [...rows].map((r) => ({
    id: r.id,
    phaseName: r.phase_name,
    title: r.title,
    description: r.description,
    position: r.position,
    completionType: r.completion_type,
    ruleKind: r.rule_kind,
    ruleConfig: r.rule_config ?? {},
    requiredTierId: r.required_tier_id,
    isEffortOnly: r.is_effort_only,
    enabled: r.enabled,
    completed: Number(r.completed),
  }));
}

/** Turns a step-config field into the JSON the database checks (counts and days as numbers, ids as text). */
function cleanConfig(kind: JourneyRuleKind | null | undefined, config: Record<string, string | number> | undefined): Record<string, unknown> {
  if (!kind || !config) return {};
  const out: Record<string, unknown> = {};
  for (const [k, raw] of Object.entries(config)) {
    const v = typeof raw === "string" ? raw.trim() : raw;
    if (v === "" || v === null || v === undefined) continue;
    out[k] = k === "count" || k === "days" ? Number(v) : String(v);
  }
  return out;
}

function stepRefused(error: unknown): never {
  if (hasPgCode(error, "22023")) {
    const msg = String((error as { cause?: Error }).cause?.message ?? (error as Error).message);
    if (/effort-only/.test(msg)) throw new UserFacingError("Effort-only mode is on: journey steps can only track effort, not health numbers or money results.");
    throw new UserFacingError(`Check what completes the step: ${msg.replace(/^.*?:\s*/, "")}.`);
  }
  if (isForeignKeyViolation(error)) throw new UserFacingError("Pick a tier, course, channel or challenge of this community.");
  engagementDenied(error);
}

/**
 * Adds or changes a journey step. In effort-only mode a step can't track a result: `isEffortOnly: false`, or a title or
 * description about weight, health numbers or money, is refused.
 */
export async function saveJourneyStep(tx: UserTx, scope: EngagementScope, input: JourneyStepInput): Promise<{ id: string }> {
  const v = stepInput.parse(input);
  const portalId = portalIdOf(scope);
  if (await effortOnlyMode(tx, scope.subAccountId, portalId)) {
    if (v.isEffortOnly === false) throw new UserFacingError("Effort-only mode is on: journey steps can only track effort, not health numbers or money results.");
    const word = journeyResultWord(`${v.title} ${v.description ?? ""} ${v.phaseName}`);
    if (word) throw new UserFacingError(`Effort-only mode is on: steps can track effort (showing up, posting, finishing lessons), not results like "${word}".`);
  }
  const ruleKind = v.completionType === "auto" ? (v.ruleKind ?? null) : null;
  const values = {
    phaseName: v.phaseName,
    title: v.title,
    description: v.description || null,
    completionType: v.completionType,
    ruleKind,
    ruleConfig: cleanConfig(ruleKind, v.ruleConfig),
    requiredTierId: v.requiredTierId || null,
    ...(v.isEffortOnly === undefined ? {} : { isEffortOnly: v.isEffortOnly }),
    ...(v.enabled === undefined ? {} : { enabled: v.enabled }),
    ...(v.position === undefined ? {} : { position: v.position }),
  };
  try {
    if (v.id) {
      const [row] = await tx
        .update(communityJourneySteps)
        .set(values)
        .where(and(eq(communityJourneySteps.id, v.id), eq(communityJourneySteps.subAccountId, scope.subAccountId)))
        .returning({ id: communityJourneySteps.id });
      if (!row) throw new UserFacingError("That step is gone.");
      return row;
    }
    const position =
      v.position ??
      Number(
        (
          await tx.execute<{ n: number }>(sql`
            select coalesce(max(position) + 1, 0)::int as n from public.community_journey_steps where sub_account_id = ${scope.subAccountId} and portal_id = ${portalId}`)
        )[0]?.n ?? 0,
      );
    const [row] = await tx
      .insert(communityJourneySteps)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, portalId, ...values, position: Math.min(position, 10000) })
      .returning({ id: communityJourneySteps.id });
    return row!;
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    stepRefused(error);
  }
}

export async function deleteJourneyStep(tx: UserTx, subAccountId: string, stepId: string) {
  try {
    const rows = await tx
      .delete(communityJourneySteps)
      .where(and(eq(communityJourneySteps.id, stepId), eq(communityJourneySteps.subAccountId, subAccountId)))
      .returning({ id: communityJourneySteps.id });
    if (!rows.length) throw new UserFacingError("That step is gone, or you need \"Moderate the community\".");
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    engagementDenied(error);
  }
}

/** Puts the steps in this order (ids of the portal's steps; others keep their place after them). */
export async function reorderJourneySteps(tx: UserTx, subAccountId: string, stepIds: string[]) {
  const ids = [...new Set(z.array(z.uuid()).max(500).parse(stepIds))];
  try {
    for (const [i, id] of ids.entries()) {
      await tx
        .update(communityJourneySteps)
        .set({ position: i })
        .where(and(eq(communityJourneySteps.id, id), eq(communityJourneySteps.subAccountId, subAccountId)));
    }
  } catch (error) {
    engagementDenied(error);
  }
}

/** Records the automatic steps members now meet (one member, or the whole portal). Returns how many were recorded. */
export async function syncJourney(tx: UserTx, portalId: string, contactId?: string): Promise<number> {
  try {
    const [row] = await tx.execute<{ n: number }>(sql`select app.journey_sync(${portalId}, ${contactId ?? null}::uuid) as n`);
    return Number(row?.n ?? 0);
  } catch (error) {
    engagementDenied(error);
  }
}

export type MemberJourneyRow = { stepId: string; completedAt: Date; source: "auto" | "manual"; by: string | null; note: string | null };

/** One member's completed steps in the portal (their automatic steps checked first). */
export async function memberJourneyProgress(tx: UserTx, subAccountId: string, contactId: string, portalId: string = subAccountId): Promise<MemberJourneyRow[]> {
  await syncJourney(tx, portalId, contactId);
  const rows = await tx.execute<{ step_id: string; completed_at: string; completed_source: "auto" | "manual"; by: string | null; note: string | null }>(sql`
    select p.step_id, p.completed_at, p.completed_source, pr.full_name as by, p.note
    from public.community_member_journey_progress p
    join public.community_journey_steps s on s.id = p.step_id
    left join public.profiles pr on pr.id = p.completed_by
    where p.sub_account_id = ${subAccountId} and p.contact_id = ${contactId} and s.portal_id = ${portalId}`);
  return [...rows].map((r) => ({ stepId: r.step_id, completedAt: new Date(r.completed_at), source: r.completed_source, by: r.by, note: r.note }));
}

export type JourneyOverviewRow = { contactId: string; name: string; completed: number; lastAt: Date | null };

/** Portal members by how far along the journey they are (recorded steps; "Check automatic steps" records new ones). */
export async function journeyOverview(tx: UserTx, subAccountId: string, portalId: string = subAccountId, limit = 200): Promise<JourneyOverviewRow[]> {
  const rows = await tx.execute<{ contact_id: string; name: string; completed: number; last_at: string | null }>(sql`
    select c.id as contact_id, coalesce(nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email, 'Member') as name,
      count(p.step_id)::int as completed, max(p.completed_at) as last_at
    from public.contacts c
    left join public.community_member_journey_progress p on p.contact_id = c.id
      and p.step_id in (select s.id from public.community_journey_steps s where s.portal_id = ${portalId} and s.enabled)
    where c.sub_account_id = ${subAccountId} and c.team_user_id is null
      and exists (select 1 from public.community_members m join public.communities x on x.id = m.community_id
                  where m.contact_id = c.id and m.status = 'active' and x.portal_id = ${portalId})
    group by c.id order by 3 desc, 2 limit ${Math.min(Math.max(limit, 1), 1000)}`);
  return [...rows].map((r) => ({ contactId: r.contact_id, name: r.name, completed: Number(r.completed), lastAt: r.last_at ? new Date(r.last_at) : null }));
}

/** The team ticks a step for a member (as themselves), with an optional note the member sees. */
export async function markJourneyStep(tx: UserTx, scope: EngagementScope, stepId: string, contactId: string, note?: string | null) {
  const n = z.string().trim().max(500, "Keep the note under 500 characters").optional().nullable().parse(note);
  const [c] = await tx.select({ team: contacts.teamUserId }).from(contacts).where(and(eq(contacts.id, contactId), eq(contacts.subAccountId, scope.subAccountId)));
  if (!c) throw new UserFacingError("That member isn't in this account.");
  if (c.team) throw new UserFacingError("The team's own profiles don't have a journey.");
  try {
    const rows = await tx
      .insert(communityMemberJourneyProgress)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, stepId, contactId, completedSource: "manual", completedBy: scope.userId, note: n || null })
      .onConflictDoNothing()
      .returning({ id: communityMemberJourneyProgress.stepId });
    return { marked: rows.length > 0 };
  } catch (error) {
    if (isForeignKeyViolation(error)) throw new UserFacingError("That step is gone.");
    engagementDenied(error);
  }
}

/** Unticks a step for a member (an automatic step is recorded again if they still meet it). */
export async function unmarkJourneyStep(tx: UserTx, subAccountId: string, stepIds: string | string[], contactId: string) {
  const ids = Array.isArray(stepIds) ? stepIds : [stepIds];
  try {
    const rows = await tx
      .delete(communityMemberJourneyProgress)
      .where(and(inArray(communityMemberJourneyProgress.stepId, ids), eq(communityMemberJourneyProgress.contactId, contactId), eq(communityMemberJourneyProgress.subAccountId, subAccountId)))
      .returning({ id: communityMemberJourneyProgress.stepId });
    return { unmarked: rows.length };
  } catch (error) {
    engagementDenied(error);
  }
}

// ── The member's side (the portal; app_service after the signed student session) ────────────────────────────────

export type StudentJourney = {
  effort_only: boolean;
  steps: {
    id: string;
    phase: string;
    title: string;
    description: string | null;
    completion: "auto" | "manual";
    rule_kind: JourneyRuleKind | null;
    tier: { id: string; name: string } | null;
    completed_at: string | null;
    note: string | null;
    ticked_by: "self" | "team" | null;
  }[];
};

/** The member's journey in the portal in view (their newly met automatic steps recorded first). */
export async function studentJourney(tx: UserTx, subAccountId: string, contactId: string): Promise<StudentJourney | null> {
  const [row] = await tx.execute<{ r: StudentJourney | null }>(sql`select app.student_journey(${subAccountId}, ${contactId}) as r`);
  return row?.r ?? null;
}

/** The member ticks (or unticks) one of their own manual steps. False when the step can't be changed by them. */
export async function studentTickJourneyStep(tx: UserTx, subAccountId: string, contactId: string, stepId: string, done: boolean): Promise<boolean> {
  const [row] = await tx.execute<{ ok: boolean }>(sql`select app.student_journey_tick(${subAccountId}, ${contactId}, ${stepId}, ${done}) as ok`);
  return row?.ok ?? false;
}

/** Groups steps by phase, in order of each phase's first step. */
export function journeyPhases<T extends { phaseName?: string; phase?: string }>(steps: T[]): { phase: string; steps: T[] }[] {
  const out: { phase: string; steps: T[] }[] = [];
  for (const s of steps) {
    const name = s.phaseName ?? s.phase ?? "";
    let g = out.find((p) => p.phase === name);
    if (!g) out.push((g = { phase: name, steps: [] }));
    g.steps.push(s);
  }
  return out;
}

export type JourneyPickers = {
  courses: { id: string; name: string }[];
  modules: { id: string; name: string }[];
  lessons: { id: string; name: string }[];
  channels: { id: string; name: string }[];
  challenges: { id: string; name: string }[];
  tiers: { id: string; name: string }[];
};

/** What a step rule can point at in the portal: its courses, modules, lessons, channels, challenges and tiers. */
export async function journeyPickers(tx: UserTx, subAccountId: string, portalId: string = subAccountId): Promise<JourneyPickers> {
  const list = async (query: ReturnType<typeof sql>) => [...(await tx.execute<{ id: string; name: string }>(query))];
  const [courses, modules, lessons, channels, challenges, tiers] = await Promise.all([
    list(sql`select id, title as name from public.courses where sub_account_id = ${subAccountId} and portal_id = ${portalId} order by title limit 200`),
    list(sql`select m.id, m.title || ' · ' || co.title as name from public.course_modules m join public.courses co on co.id = m.course_id
      where co.sub_account_id = ${subAccountId} and co.portal_id = ${portalId} order by co.title, m.position limit 500`),
    list(sql`select l.id, l.title || ' · ' || co.title as name from public.course_lessons l join public.courses co on co.id = l.course_id
      join public.course_modules m on m.id = l.module_id
      where co.sub_account_id = ${subAccountId} and co.portal_id = ${portalId} order by co.title, m.position, l.position limit 1000`),
    list(sql`select ch.id, '#' || ch.name || ' · ' || x.name as name from public.community_channels ch join public.communities x on x.id = ch.community_id
      where ch.sub_account_id = ${subAccountId} and x.portal_id = ${portalId} order by x.kind = 'general' desc, x.name, ch.position limit 300`),
    list(sql`select id, title as name from public.community_challenges where sub_account_id = ${subAccountId} and portal_id = ${portalId} order by created_at desc limit 200`),
    list(sql`select id, name from public.community_tiers where sub_account_id = ${subAccountId} and portal_id = ${portalId} order by rank`),
  ]);
  return { courses, modules, lessons, channels, challenges, tiers };
}

/** Whether the portal in view has a journey or points rewards for the member (the portal's navigation links). */
export async function studentGrowthNav(tx: UserTx, subAccountId: string, contactId: string): Promise<{ journey: boolean; rewards: boolean }> {
  const [row] = await tx.execute<{ r: { journey: boolean; rewards: boolean } | null }>(sql`select app.student_growth_nav(${subAccountId}, ${contactId}) as r`);
  return row?.r ?? { journey: false, rewards: false };
}
