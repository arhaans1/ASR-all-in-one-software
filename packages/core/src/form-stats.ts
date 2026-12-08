import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { ReportDays } from "./reports";

/**
 * Form analytics (docs/FORMS.md "Analytics"; GHL's form analytics): for one form over the last 7, 30 or 90 days (the
 * account's time zone), how many people saw it, started filling it in and sent it, and for forms with steps how many
 * reached each step. Views, starts and steps come from the forms' beacon (`form_visits`); submissions are the real
 * ones (`form_submissions`), so they also count forms sent without the beacon (an old embed, the API). Read as the
 * signed-in person (RLS on both tables: without the Funnels module everything is zero).
 */

export type FormStats = {
  days: ReportDays;
  /** Times the form was shown. */
  views: number;
  /** People who saw it, each once over the range. */
  visitors: number;
  /** People who began filling it in. */
  starts: number;
  /** Submissions received. */
  submissions: number;
  /** People the beacon saw send it (for the step funnel). */
  submittedVisitors: number;
  /** Visitors and submissions per day, every day in the range. */
  byDay: { day: string; visitors: number; submissions: number }[];
  /** Step n (1-based): people who reached it. Only for forms with more than one step. */
  steps: { step: number; reached: number }[];
};

const n = (v: unknown) => Number(v ?? 0);

/** Submissions over visitors, 0 to 1 (null with no visitors). Can pass 1 when forms are sent without the beacon. */
export const formConversion = (s: Pick<FormStats, "submissions" | "visitors">) => (s.visitors ? s.submissions / s.visitors : null);

export async function formStats(tx: UserTx, subAccountId: string, formId: string, days: ReportDays, stepCount = 1): Promise<FormStats> {
  const tz = sql`coalesce((select nullif(timezone, '') from public.sub_accounts where id = ${subAccountId}), 'Asia/Kolkata')`;
  const w = sql`
    w as materialized (
      select ((now() at time zone ${tz})::date - (${days}::int - 1)) as first_day, (now() at time zone ${tz})::date as last_day,
        (((now() at time zone ${tz})::date - (${days}::int - 1))::timestamp at time zone ${tz}) as since)`;
  const v = sql`
    v as materialized (
      select x.visitor_id, x.day, x.views, x.started, x.max_step, x.submitted from public.form_visits x
      where x.sub_account_id = ${subAccountId} and x.form_id = ${formId} and x.day >= (select first_day from w))`;
  const s = sql`
    s as materialized (
      select ((x.created_at at time zone ${tz})::date) as day from public.form_submissions x
      where x.sub_account_id = ${subAccountId} and x.form_id = ${formId} and x.created_at >= (select since from w))`;
  const [t] = await tx.execute<Record<string, unknown>>(sql`
    with ${w}, ${v}, ${s},
    p as (select visitor_id, bool_or(started) as started, max(max_step) as max_step, bool_or(submitted) as submitted from v group by visitor_id)
    select (select coalesce(sum(views), 0) from v) as views, (select count(*) from p) as visitors,
      (select count(*) filter (where started) from p) as starts, (select count(*) from s) as submissions,
      (select count(*) filter (where submitted) from p) as submitted_visitors,
      (select coalesce(jsonb_agg(c order by i), '[]'::jsonb) from generate_series(1, greatest(least(${stepCount}::int, 50), 1)) i
        cross join lateral (select count(*) filter (where p.max_step >= i) as c from p) q) as steps`);
  const daily = await tx.execute<{ day: string; visitors: unknown; submissions: unknown }>(sql`
    with ${w}, ${v}, ${s}
    select (d::date)::text as day,
      (select count(distinct visitor_id) from v where v.day = d::date) as visitors,
      (select count(*) from s where s.day = d::date) as submissions
    from generate_series((select first_day from w), (select last_day from w), interval '1 day') d order by 1`);
  const steps = z.array(z.coerce.number()).catch([]).parse(t?.steps);
  return {
    days,
    views: n(t?.views),
    visitors: n(t?.visitors),
    starts: n(t?.starts),
    submissions: n(t?.submissions),
    submittedVisitors: n(t?.submitted_visitors),
    byDay: daily.map((d) => ({ day: d.day, visitors: n(d.visitors), submissions: n(d.submissions) })),
    steps: stepCount > 1 ? steps.map((reached, i) => ({ step: i + 1, reached })) : [],
  };
}

type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const FORM_EVENTS = ["view", "start", "step", "submit"] as const;
export type FormBeaconEvent = (typeof FORM_EVENTS)[number];

/** One event from a form's beacon (withService): counted for active forms only. */
export async function recordFormEvent(run: Runner, formId: string, visitorId: string, event: FormBeaconEvent, step = 1): Promise<void> {
  if (!UUID.test(formId) || !UUID.test(visitorId) || !FORM_EVENTS.includes(event)) return;
  const s = Number.isInteger(step) ? Math.min(Math.max(step, 1), 50) : 1;
  await run((tx) => tx.execute(sql`select app.record_form_event(${formId}::uuid, ${visitorId.toLowerCase()}::uuid, ${event}, ${s}::int)`));
}

/** Removes form visits older than 100 days, a batch at a time (the jobs tick, withService). */
export async function pruneFormVisits(run: Runner, limit = 5000): Promise<number> {
  const [r] = await run((tx) => tx.execute<{ n: number }>(sql`select app.form_visits_prune(${limit}::int) as n`));
  return Number(r?.n ?? 0);
}
