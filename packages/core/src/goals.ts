import { goals, type GoalFilter, type UserTx } from "@asr/db";
import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";
import { GOAL_METRIC_KEYS, GOAL_PERIODS, goalMetric, type GoalFilterKey, type GoalMetric, type GoalPeriod } from "./goal-metrics";
import { CURRENCIES } from "./payments";

export * from "./goal-metrics";

/**
 * Goals (docs/GOALS.md): a target for a client account over a period. Only the target is stored; progress is
 * counted from the account's own data as the viewer (row-level security: a module they can't open counts as 0),
 * for the current week / month / quarter / year in the account's time zone, or the goal's own dates.
 */

const ADMIN_ONLY = "Only admins can change goals.";
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-31");
const id = z.preprocess((v) => (v === "" ? undefined : v), z.uuid("Pick one from the list").optional());

export const goalFilterSchema = z
  .object({ productId: id, calendarId: id, pipelineId: id, formId: id, webinarId: id })
  .strict()
  .default({})
  .transform((f) => Object.fromEntries(Object.entries(f).filter(([, v]) => v)) as GoalFilter);

export const goalInput = z
  .object({
    name: z.string().trim().min(1, "Name the goal").max(120, "Keep the name under 120 characters"),
    metric: z.enum(GOAL_METRIC_KEYS, "Choose what to measure"),
    /** A count, or for money metrics an amount in the currency's main unit (₹ 5,00,000 = 500000). */
    target: z.coerce.number("Give a target").positive("The target must be more than 0").max(1_000_000_000, "That target is too large"),
    currency: z.enum(CURRENCIES).default("INR"),
    period: z.enum(Object.keys(GOAL_PERIODS) as [GoalPeriod, ...GoalPeriod[]]).default("month"),
    startsOn: day.nullable().optional(),
    endsOn: day.nullable().optional(),
    filter: goalFilterSchema,
  })
  .superRefine((g, ctx) => {
    if (g.period === "custom") {
      if (!g.startsOn || !g.endsOn) ctx.addIssue({ code: "custom", message: "Give a start and an end date", path: ["startsOn"] });
      else if (g.endsOn < g.startsOn) ctx.addIssue({ code: "custom", message: "The end date is before the start date", path: ["endsOn"] });
      else if ((Date.parse(g.endsOn) - Date.parse(g.startsOn)) / 86_400_000 > 3660) ctx.addIssue({ code: "custom", message: "Up to 10 years", path: ["endsOn"] });
    }
    if (!goalMetric(g.metric)?.money && !Number.isInteger(g.target)) ctx.addIssue({ code: "custom", message: "Use a whole number", path: ["target"] });
    const allowed = goalMetric(g.metric)?.filter;
    for (const key of Object.keys(g.filter)) {
      if (key !== allowed) ctx.addIssue({ code: "custom", message: `${goalMetric(g.metric)?.label} can't be narrowed by that`, path: ["filter", key] });
    }
  });
export type GoalInput = z.input<typeof goalInput>;

function toRow(input: GoalInput) {
  const g = goalInput.parse(input);
  const money = goalMetric(g.metric)!.money;
  return {
    name: g.name,
    metric: g.metric,
    target: money ? Math.round(g.target * 100) : g.target,
    currency: g.currency,
    period: g.period,
    startsOn: g.period === "custom" ? g.startsOn! : null,
    endsOn: g.period === "custom" ? g.endsOn! : null,
    filter: g.filter,
  };
}

function friendly(error: unknown): never {
  if (isPermissionDenied(error)) throw new UserFacingError(ADMIN_ONLY);
  if (isUniqueViolation(error)) throw new UserFacingError("There's already a goal with that name.");
  throw error;
}

export type Goal = typeof goals.$inferSelect;

export async function listGoalRows(tx: UserTx, subAccountId: string, opts: { archived?: boolean } = {}) {
  return tx
    .select()
    .from(goals)
    .where(and(eq(goals.subAccountId, subAccountId), opts.archived ? undefined : eq(goals.status, "active")))
    .orderBy(asc(goals.status), asc(goals.name));
}

export async function getGoal(tx: UserTx, subAccountId: string, goalId: string) {
  if (!z.uuid().safeParse(goalId).success) return null;
  const [row] = await tx.select().from(goals).where(and(eq(goals.subAccountId, subAccountId), eq(goals.id, goalId)));
  return row ?? null;
}

export async function createGoal(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, input: GoalInput) {
  const row = toRow(input);
  try {
    const [g] = await tx
      .insert(goals)
      .values({ ...row, agencyId: scope.agencyId, subAccountId: scope.subAccountId, createdBy: scope.userId })
      .returning({ id: goals.id });
    return g!.id;
  } catch (error) {
    friendly(error);
  }
}

/** Only what's passed changes (the rest stays as stored). */
export async function updateGoal(tx: UserTx, subAccountId: string, goalId: string, changes: Partial<GoalInput>) {
  const g = await getGoal(tx, subAccountId, goalId);
  if (!g) throw new UserFacingError("No goal with that id in this client account.");
  const money = goalMetric(g.metric)?.money;
  const merged: GoalInput = {
    name: g.name,
    metric: g.metric as GoalMetric,
    target: money ? g.target / 100 : g.target,
    currency: g.currency as GoalInput["currency"],
    period: g.period as GoalPeriod,
    startsOn: g.startsOn,
    endsOn: g.endsOn,
    // A new metric starts without the old one's filter, unless one is given.
    filter: changes.metric && changes.metric !== g.metric && !changes.filter ? {} : g.filter,
    ...Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined)),
  };
  // Switching between a count and money: the target is given again, not converted.
  if (changes.metric && goalMetric(changes.metric)?.money !== money && changes.target === undefined) {
    throw new UserFacingError("Give the new target too when changing between a count and an amount.");
  }
  const row = toRow(merged);
  try {
    const rows = await tx.update(goals).set(row).where(and(eq(goals.subAccountId, subAccountId), eq(goals.id, goalId))).returning({ id: goals.id });
    if (!rows.length) throw new UserFacingError(ADMIN_ONLY);
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    friendly(error);
  }
}

export async function setGoalStatus(tx: UserTx, subAccountId: string, goalId: string, status: "active" | "archived") {
  const rows = await tx
    .update(goals)
    .set({ status })
    .where(and(eq(goals.subAccountId, subAccountId), eq(goals.id, goalId)))
    .returning({ id: goals.id })
    .catch(friendly);
  if (!rows.length) throw new UserFacingError("No goal with that id in this client account, or you can't change it.");
}

export async function deleteGoal(tx: UserTx, subAccountId: string, goalId: string) {
  const rows = await tx
    .delete(goals)
    .where(and(eq(goals.subAccountId, subAccountId), eq(goals.id, goalId)))
    .returning({ id: goals.id })
    .catch(friendly);
  if (!rows.length) throw new UserFacingError("No goal with that id in this client account, or you can't delete it.");
}

// ── Progress ────────────────────────────────────────────────────────────────────────────────────────────────────

export type GoalProgress = {
  /** Count, or for money metrics the amount in the smallest unit (like target). */
  value: number;
  /** 0 to 100+ (can pass 100). */
  percent: number;
  /** The period counted, as dates in the account's time zone (end included). */
  from: string;
  to: string;
  /** How far through the period today is (0 to 1); for "on track". */
  elapsed: number;
  state: "done" | "on_track" | "behind" | "not_started" | "ended";
};

const uuidSql = (v: string | undefined) => (v && z.uuid().safeParse(v).success ? v : null);

/** The metric's count or sum between `since` and `until` (timestamps), for one client account. */
function metricSql(g: Goal, sub: string, since: SQL, until: SQL): SQL {
  const f = g.filter ?? {};
  const only = (column: SQL, value: string | undefined) => (uuidSql(value) ? sql` and ${column} = ${uuidSql(value)}::uuid` : sql``);
  switch (g.metric as GoalMetric) {
    case "new_contacts":
      return sql`(select count(*) from contacts where sub_account_id = ${sub} and created_at >= ${since} and created_at < ${until})`;
    case "form_submissions":
      return sql`(select count(*) from form_submissions where sub_account_id = ${sub} and created_at >= ${since} and created_at < ${until}${only(sql`form_id`, f.formId)})`;
    case "appointments_booked":
      return sql`(select count(*) from appointments where sub_account_id = ${sub} and status in ('booked', 'completed', 'no_show')
        and created_at >= ${since} and created_at < ${until}${only(sql`calendar_id`, f.calendarId)})`;
    case "appointments_completed":
      return sql`(select count(*) from appointments where sub_account_id = ${sub} and status = 'completed'
        and starts_at >= ${since} and starts_at < ${until}${only(sql`calendar_id`, f.calendarId)})`;
    case "orders_paid":
      return sql`(select count(*) from orders where sub_account_id = ${sub} and status = 'paid'
        and paid_at >= ${since} and paid_at < ${until}${only(sql`product_id`, f.productId)})`;
    case "revenue":
      // Paid orders in the goal's currency, less anything refunded since.
      return sql`(select coalesce(sum(amount - refunded_amount), 0) from orders where sub_account_id = ${sub} and status in ('paid', 'refunded')
        and currency = ${g.currency} and paid_at >= ${since} and paid_at < ${until}${only(sql`product_id`, f.productId)})`;
    case "deals_won":
      return sql`(select count(*) from opportunities where sub_account_id = ${sub} and status = 'won'
        and won_at >= ${since} and won_at < ${until}${only(sql`pipeline_id`, f.pipelineId)})`;
    case "deal_value_won":
      return sql`(select coalesce(round(sum(value) * 100), 0) from opportunities where sub_account_id = ${sub} and status = 'won'
        and currency = ${g.currency} and won_at >= ${since} and won_at < ${until}${only(sql`pipeline_id`, f.pipelineId)})`;
    case "webinar_registrations":
      return sql`(select count(*) from webinar_registrations where sub_account_id = ${sub}
        and registered_at >= ${since} and registered_at < ${until}${only(sql`webinar_id`, f.webinarId)})`;
    default:
      return sql`0`;
  }
}

/** Progress of one goal (one query: the period in the account's time zone, then the metric). */
export async function goalProgress(tx: UserTx, g: Goal): Promise<GoalProgress> {
  const sub = g.subAccountId;
  const tz = sql`coalesce((select nullif(timezone, '') from sub_accounts where id = ${sub}), 'Asia/Kolkata')`;
  const today = sql`(now() at time zone ${tz})::date`;
  const unit = { week: "week", month: "month", quarter: "quarter", year: "year" }[g.period as Exclude<GoalPeriod, "custom">];
  const start = unit ? sql`date_trunc(${unit}, ${today})::date` : sql`${g.startsOn}::date`;
  const end = unit ? sql`(date_trunc(${unit}, ${today}) + ${unit === "quarter" ? "3 months" : `1 ${unit}`}::interval)::date - 1` : sql`${g.endsOn}::date`;
  const [r] = await tx.execute<{ value: string | number; from: string; to: string; elapsed: string | number; today: string }>(sql`
    with w as (select ${start} as d0, ${end} as d1, ${today} as today, ${tz} as tz),
    t as (select d0, d1, today, (d0::timestamp at time zone tz) as since, ((d1 + 1)::timestamp at time zone tz) as until from w)
    select
      ${metricSql(g, sub, sql`t.since`, sql`t.until`)} as value,
      to_char(t.d0, 'YYYY-MM-DD') as "from", to_char(t.d1, 'YYYY-MM-DD') as "to", to_char(t.today, 'YYYY-MM-DD') as today,
      greatest(0, least(1, extract(epoch from (now() - t.since)) / nullif(extract(epoch from (t.until - t.since)), 0))) as elapsed
    from t`);
  const value = Number(r?.value ?? 0);
  const elapsed = Number(r?.elapsed ?? 0);
  const percent = g.target > 0 ? Math.round((value / g.target) * 1000) / 10 : 0;
  const state: GoalProgress["state"] =
    value >= g.target ? "done" : elapsed <= 0 ? "not_started" : elapsed >= 1 ? "ended" : value / g.target >= elapsed * 0.95 ? "on_track" : "behind";
  return { value, percent, from: r!.from, to: r!.to, elapsed, state };
}

/** A goal as the app and the MCP connector show it: amounts in the main unit (₹), with its progress. */
export function goalView(g: Goal, p: GoalProgress) {
  const m = goalMetric(g.metric);
  const scale = m?.money ? 100 : 1;
  return {
    id: g.id,
    name: g.name,
    metric: g.metric as GoalMetric,
    metricLabel: m?.label ?? g.metric,
    money: !!m?.money,
    currency: g.currency,
    target: g.target / scale,
    period: g.period as GoalPeriod,
    startsOn: g.startsOn,
    endsOn: g.endsOn,
    filter: g.filter ?? {},
    status: g.status as "active" | "archived",
    progress: { ...p, value: p.value / scale },
  };
}
export type GoalView = ReturnType<typeof goalView>;

/** Goals with their progress (archived ones too when asked). */
export async function listGoals(tx: UserTx, subAccountId: string, opts: { archived?: boolean } = {}): Promise<GoalView[]> {
  const rows = await listGoalRows(tx, subAccountId, opts);
  const out: GoalView[] = [];
  for (const g of rows) out.push(goalView(g, await goalProgress(tx, g)));
  return out;
}

/** Names for the "only count…" choice when setting a goal (what the viewer can see). */
export async function goalFilterOptions(tx: UserTx, subAccountId: string) {
  const rows = await tx.execute<{ key: string; id: string; name: string }>(sql`
    select 'productId' as key, id, name from products where sub_account_id = ${subAccountId} and status = 'active'
    union all select 'calendarId', id, name from calendars where sub_account_id = ${subAccountId}
    union all select 'pipelineId', id, name from pipelines where sub_account_id = ${subAccountId}
    union all select 'formId', id, name from forms where sub_account_id = ${subAccountId}
    union all select 'webinarId', id, title from webinars where sub_account_id = ${subAccountId}
    order by 1, 3`);
  const out: Record<GoalFilterKey, { id: string; name: string }[]> = { productId: [], calendarId: [], pipelineId: [], formId: [], webinarId: [] };
  for (const r of rows) out[r.key as GoalFilterKey]?.push({ id: r.id, name: r.name });
  return out;
}
