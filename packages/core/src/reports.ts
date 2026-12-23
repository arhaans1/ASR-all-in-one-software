import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { rangeDays, reportWindow, type ReportRange } from "./report-window";

/**
 * Read-only reports built from existing tables under the viewer's own permissions (RLS): a
 * module the viewer can't see simply counts as zero.
 */
export const REPORT_RANGES = { 7: "Last 7 days", 30: "Last 30 days", 90: "Last 90 days" } as const;
export type ReportDays = keyof typeof REPORT_RANGES;
export const reportDays = (v: unknown): ReportDays => (z.coerce.number().pipe(z.union([z.literal(7), z.literal(30), z.literal(90)])).catch(30).parse(v) as ReportDays);

export type DayPoint = { day: string; value: number };
export type ClientReport = {
  /** How many days the report covers. */
  days: number;
  kpis: {
    newContacts: number;
    formSubmissions: number;
    appointmentsBooked: number;
    appointmentsCompleted: number;
    noShows: number;
    ordersPaid: number;
    revenue: { amount: number; currency: string } | null;
    webinarRegistrations: number;
    webinarAttended: number;
    webinarOfferClicks: number;
    messagesSent: number;
    messagesReceived: number;
    automationsCompleted: number;
  };
  previous: { newContacts: number; ordersPaid: number; revenue: number };
  leadsByDay: DayPoint[];
  revenueByDay: DayPoint[];
  sources: { source: string; count: number }[];
  pipeline: { pipeline: string; stages: { stage: string; deals: number; value: number }[] } | null;
};

const n = (v: unknown) => Number(v ?? 0);

/** Runs work in its own transaction as the signed-in person (row-level security applies), e.g. `asUser`. */
export type ReportRunner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

/**
 * "Last N days" are N calendar days in the account's own time zone, today included: the tiles count from the
 * start of the first day, like the daily charts (a rolling N × 24 hours left part of the first bar out of the
 * tiles). The previous period is the same number of days just before (report-window.ts).
 */
function reportSql(subAccountId: string, range: ReportRange) {
  const { tz, firstDay, lastDay, since, until, prevSince } = reportWindow(subAccountId, range);
  // Each table is read once: row-level security checks every row a query reads, so the old separate counts over
  // the same rows (four over contacts, three over orders, ...) paid for that check each time. The report is two
  // statements of about the same cost, so the page can run them side by side (clientReportParallel).
  const leadsAndSales = sql`
    with c as materialized (
      select created_at, source from contacts where sub_account_id = ${subAccountId} and created_at >= ${prevSince} and created_at < ${until}),
    o as materialized (
      select paid_at, amount, currency from orders where sub_account_id = ${subAccountId} and status = 'paid' and paid_at >= ${prevSince} and paid_at < ${until}),
    d as (select generate_series(${firstDay}, ${lastDay}, interval '1 day')::date as day)
    select
      (select count(*) from c where created_at >= ${since}) as new_contacts,
      (select count(*) from c where created_at < ${since}) as prev_contacts,
      (select count(*) from form_submissions where sub_account_id = ${subAccountId} and created_at >= ${since} and created_at < ${until}) as form_submissions,
      (select count(*) from o where paid_at >= ${since}) as orders_paid,
      (select count(*) from o where paid_at < ${since}) as prev_orders,
      (select coalesce(sum(amount), 0) from o where paid_at < ${since}) as prev_revenue,
      (select json_build_object('currency', currency, 'amount', sum(amount)) from o where paid_at >= ${since}
        group by currency order by sum(amount) desc limit 1) as revenue,
      (select count(*) from workflow_events where sub_account_id = ${subAccountId} and kind in ('completed', 'goal') and created_at >= ${since} and created_at < ${until}) as automations_completed,
      (select json_agg(json_build_object('day', to_char(d.day, 'YYYY-MM-DD'), 'value', coalesce(x.value, 0)) order by d.day)
        from d left join (select (created_at at time zone ${tz})::date as day, count(*) as value from c
          where created_at >= ${since} group by 1) x on x.day = d.day) as leads,
      (select json_agg(json_build_object('day', to_char(d.day, 'YYYY-MM-DD'), 'value', coalesce(x.value, 0)) order by d.day)
        from d left join (select (paid_at at time zone ${tz})::date as day, sum(amount) as value from o
          where paid_at >= ${since} group by 1) x on x.day = d.day) as rev,
      (select coalesce(json_agg(json_build_object('source', s.source, 'count', s.count) order by s.count desc, s.source), '[]')
        from (select coalesce(nullif(trim(source), ''), 'Added by the team') as source, count(*) as count from c
          where created_at >= ${since} group by 1 order by 2 desc, 1 limit 8) s) as sources,
      (select coalesce(json_agg(json_build_object('pipeline', p.name, 'stage', st.name, 'deals', v.deals, 'value', v.value) order by st.position), '[]')
        from (select pl.id, pl.name from pipelines pl where pl.sub_account_id = ${subAccountId}
          order by exists (select 1 from opportunities op where op.pipeline_id = pl.id and op.status = 'open') desc, pl.created_at limit 1) p
        join pipeline_stages st on st.pipeline_id = p.id
        cross join lateral (select count(*) as deals, coalesce(sum(op.value), 0) as value from opportunities op
          where op.stage_id = st.id and op.status = 'open') v) as stages`;
  const activity = sql`
    select ap.appts, ap.appts_completed, ap.no_shows, wr.web_regs, wr.web_attended, wr.web_clicks, ms.msgs_sent, ms.msgs_received
    from
      (select count(*) filter (where created_at >= ${since} and created_at < ${until} and status <> 'cancelled') as appts,
        count(*) filter (where starts_at >= ${since} and starts_at < least(now(), ${until}) and status = 'completed') as appts_completed,
        count(*) filter (where starts_at >= ${since} and starts_at < least(now(), ${until}) and status = 'no_show') as no_shows
        from appointments where sub_account_id = ${subAccountId} and ((created_at >= ${since} and created_at < ${until}) or (starts_at >= ${since} and starts_at < ${until}))) ap,
      (select count(*) filter (where registered_at >= ${since} and registered_at < ${until}) as web_regs,
        count(*) filter (where attended_at >= ${since} and attended_at < ${until}) as web_attended,
        count(*) filter (where offer_clicked_at >= ${since} and offer_clicked_at < ${until}) as web_clicks
        from webinar_registrations where sub_account_id = ${subAccountId}
          and (registered_at >= ${since} or attended_at >= ${since} or offer_clicked_at >= ${since})) wr,
      (select count(*) filter (where direction = 'outbound' and status in ('sent', 'delivered', 'read')) as msgs_sent,
        count(*) filter (where direction = 'inbound') as msgs_received
        from messages where sub_account_id = ${subAccountId} and created_at >= ${since} and created_at < ${until}) ms`;
  return { leadsAndSales, activity };
}

type Row = Record<string, unknown>;

function toClientReport(range: ReportRange, k: Row): ClientReport {
  const revenue = k.revenue as { currency: string; amount: unknown } | null;
  const stages = k.stages as { pipeline: string; stage: string; deals: unknown; value: unknown }[];
  return {
    days: rangeDays(range),
    kpis: {
      newContacts: n(k.new_contacts),
      formSubmissions: n(k.form_submissions),
      appointmentsBooked: n(k.appts),
      appointmentsCompleted: n(k.appts_completed),
      noShows: n(k.no_shows),
      ordersPaid: n(k.orders_paid),
      revenue: revenue ? { amount: n(revenue.amount), currency: revenue.currency } : null,
      webinarRegistrations: n(k.web_regs),
      webinarAttended: n(k.web_attended),
      webinarOfferClicks: n(k.web_clicks),
      messagesSent: n(k.msgs_sent),
      messagesReceived: n(k.msgs_received),
      automationsCompleted: n(k.automations_completed),
    },
    previous: { newContacts: n(k.prev_contacts), ordersPaid: n(k.prev_orders), revenue: n(k.prev_revenue) },
    leadsByDay: (k.leads as { day: string; value: unknown }[]).map((x) => ({ day: x.day, value: n(x.value) })),
    revenueByDay: (k.rev as { day: string; value: unknown }[]).map((x) => ({ day: x.day, value: n(x.value) })),
    sources: (k.sources as { source: string; count: unknown }[]).map((x) => ({ source: x.source, count: n(x.count) })),
    pipeline: stages.length ? { pipeline: stages[0]!.pipeline, stages: stages.map((x) => ({ stage: x.stage, deals: n(x.deals), value: n(x.value) })) } : null,
  };
}

export async function clientReport(tx: UserTx, subAccountId: string, range: ReportRange): Promise<ClientReport> {
  const q = reportSql(subAccountId, range);
  const [a] = await tx.execute<Row>(q.leadsAndSales);
  const [b] = await tx.execute<Row>(q.activity);
  return toClientReport(range, { ...a, ...b });
}

/** The same report, its two halves in two transactions at once (each as the signed-in person, with RLS). */
export async function clientReportParallel(run: ReportRunner, subAccountId: string, range: ReportRange): Promise<ClientReport> {
  const q = reportSql(subAccountId, range);
  const [[a], [b]] = await Promise.all([run((tx) => tx.execute<Row>(q.leadsAndSales)), run((tx) => tx.execute<Row>(q.activity))]);
  return toClientReport(range, { ...a, ...b });
}

export type AgencyReportRow = { subAccountId: string; name: string; newContacts: number; appointments: number; ordersPaid: number; revenue: number; webinarRegistrations: number };

/** One row per client account the viewer can see, for the last N days or a from/to range. */
export async function agencyReport(tx: UserTx, agencyId: string, days: ReportDays | { from: Date; to: Date }): Promise<AgencyReportRow[]> {
  const range = typeof days === "number" ? null : days;
  const lower = range ? sql`${range.from.toISOString()}::timestamptz` : sql`now() - make_interval(days => ${days})`;
  const upper = range ? sql`${range.to.toISOString()}::timestamptz` : sql`'infinity'::timestamptz`;
  const between = (col: string) => sql`${sql.raw(col)} >= ${lower} and ${sql.raw(col)} < ${upper}`;
  const rows = await tx.execute<Record<string, unknown>>(sql`
    select s.id, s.name,
      (select count(*) from contacts c where c.sub_account_id = s.id and ${between("c.created_at")}) as new_contacts,
      (select count(*) from appointments a where a.sub_account_id = s.id and ${between("a.created_at")} and a.status <> 'cancelled') as appointments,
      (select count(*) from orders o where o.sub_account_id = s.id and o.status = 'paid' and ${between("o.paid_at")}) as orders_paid,
      (select coalesce(sum(o.amount), 0) from orders o where o.sub_account_id = s.id and o.status = 'paid' and ${between("o.paid_at")}) as revenue,
      (select count(*) from webinar_registrations w where w.sub_account_id = s.id and ${between("w.registered_at")}) as webinar_regs
    from sub_accounts s where s.agency_id = ${agencyId} and s.deleted_at is null order by s.name`); // not archived ones (in the trash)
  return rows.map((r) => ({
    subAccountId: r.id as string,
    name: r.name as string,
    newContacts: n(r.new_contacts),
    appointments: n(r.appointments),
    ordersPaid: n(r.orders_paid),
    revenue: n(r.revenue),
    webinarRegistrations: n(r.webinar_regs),
  }));
}
