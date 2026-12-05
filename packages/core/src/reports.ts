import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { z } from "zod";

/**
 * Read-only reports built from existing tables under the viewer's own permissions (RLS): a
 * module the viewer can't see simply counts as zero.
 */
export const REPORT_RANGES = { 7: "Last 7 days", 30: "Last 30 days", 90: "Last 90 days" } as const;
export type ReportDays = keyof typeof REPORT_RANGES;
export const reportDays = (v: unknown): ReportDays => (z.coerce.number().pipe(z.union([z.literal(7), z.literal(30), z.literal(90)])).catch(30).parse(v) as ReportDays);

export type DayPoint = { day: string; value: number };
export type ClientReport = {
  days: ReportDays;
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

export async function clientReport(tx: UserTx, subAccountId: string, days: ReportDays): Promise<ClientReport> {
  const since = sql`now() - make_interval(days => ${days})`;
  const prevSince = sql`now() - make_interval(days => ${days * 2})`;
  const [k] = await tx.execute<Record<string, unknown>>(sql`
    select
      (select count(*) from contacts where sub_account_id = ${subAccountId} and created_at >= ${since}) as new_contacts,
      (select count(*) from contacts where sub_account_id = ${subAccountId} and created_at >= ${prevSince} and created_at < ${since}) as prev_contacts,
      (select count(*) from form_submissions where sub_account_id = ${subAccountId} and created_at >= ${since}) as form_submissions,
      (select count(*) from appointments where sub_account_id = ${subAccountId} and created_at >= ${since} and status <> 'cancelled') as appts,
      (select count(*) from appointments where sub_account_id = ${subAccountId} and starts_at >= ${since} and starts_at < now() and status = 'completed') as appts_completed,
      (select count(*) from appointments where sub_account_id = ${subAccountId} and starts_at >= ${since} and starts_at < now() and status = 'no_show') as no_shows,
      (select count(*) from orders where sub_account_id = ${subAccountId} and status = 'paid' and paid_at >= ${since}) as orders_paid,
      (select count(*) from orders where sub_account_id = ${subAccountId} and status = 'paid' and paid_at >= ${prevSince} and paid_at < ${since}) as prev_orders,
      (select coalesce(sum(amount), 0) from orders where sub_account_id = ${subAccountId} and status = 'paid' and paid_at >= ${prevSince} and paid_at < ${since}) as prev_revenue,
      (select count(*) from webinar_registrations where sub_account_id = ${subAccountId} and registered_at >= ${since}) as web_regs,
      (select count(*) from webinar_registrations where sub_account_id = ${subAccountId} and attended_at >= ${since}) as web_attended,
      (select count(*) from webinar_registrations where sub_account_id = ${subAccountId} and offer_clicked_at >= ${since}) as web_clicks,
      (select count(*) from messages where sub_account_id = ${subAccountId} and direction = 'outbound' and status in ('sent', 'delivered', 'read') and created_at >= ${since}) as msgs_sent,
      (select count(*) from messages where sub_account_id = ${subAccountId} and direction = 'inbound' and created_at >= ${since}) as msgs_received,
      (select count(*) from workflow_events where sub_account_id = ${subAccountId} and kind in ('completed', 'goal') and created_at >= ${since}) as automations_completed`);
  const revenue = await tx.execute<{ currency: string; amount: unknown }>(sql`
    select currency, sum(amount) as amount from orders
    where sub_account_id = ${subAccountId} and status = 'paid' and paid_at >= ${since}
    group by currency order by sum(amount) desc limit 1`);
  const tz = "Asia/Kolkata";
  // One grouped pass over the window, then joined to the days (a subquery per day made RLS check every row 30-90 times).
  const series = (table: "contacts" | "orders") => {
    const at = table === "contacts" ? sql`o.created_at` : sql`o.paid_at`;
    return tx.execute<{ day: string; value: unknown }>(sql`
      with d as (select generate_series((now() at time zone ${tz})::date - (${days} - 1), (now() at time zone ${tz})::date, interval '1 day')::date as day),
      x as (
        select (${at} at time zone ${tz})::date as day, ${table === "contacts" ? sql`count(*)` : sql`sum(o.amount)`} as value
        from ${table === "contacts" ? sql`contacts o` : sql`orders o`}
        where o.sub_account_id = ${subAccountId}
          ${table === "orders" ? sql`and o.status = 'paid'` : sql``}
          and ${at} >= (((now() at time zone ${tz})::date - (${days} - 1))::timestamp at time zone ${tz})
        group by 1)
      select to_char(d.day, 'YYYY-MM-DD') as day, coalesce(x.value, 0) as value
      from d left join x on x.day = d.day order by d.day`);
  };
  const [leads, rev] = await Promise.all([series("contacts"), series("orders")]);
  const sources = await tx.execute<{ source: string; count: unknown }>(sql`
    select coalesce(nullif(trim(source), ''), 'Added by the team') as source, count(*) as count
    from contacts where sub_account_id = ${subAccountId} and created_at >= ${since}
    group by 1 order by 2 desc limit 8`);
  const stageRows = await tx.execute<{ pipeline: string; stage: string; deals: unknown; value: unknown }>(sql`
    with p as (select id, name from pipelines where sub_account_id = ${subAccountId} order by created_at limit 1)
    select p.name as pipeline, s.name as stage,
      (select count(*) from opportunities o where o.stage_id = s.id and o.status = 'open') as deals,
      (select coalesce(sum(o.value), 0) from opportunities o where o.stage_id = s.id and o.status = 'open') as value
    from p join pipeline_stages s on s.pipeline_id = p.id order by s.position`);
  return {
    days,
    kpis: {
      newContacts: n(k!.new_contacts),
      formSubmissions: n(k!.form_submissions),
      appointmentsBooked: n(k!.appts),
      appointmentsCompleted: n(k!.appts_completed),
      noShows: n(k!.no_shows),
      ordersPaid: n(k!.orders_paid),
      revenue: revenue[0] ? { amount: n(revenue[0].amount), currency: revenue[0].currency } : null,
      webinarRegistrations: n(k!.web_regs),
      webinarAttended: n(k!.web_attended),
      webinarOfferClicks: n(k!.web_clicks),
      messagesSent: n(k!.msgs_sent),
      messagesReceived: n(k!.msgs_received),
      automationsCompleted: n(k!.automations_completed),
    },
    previous: { newContacts: n(k!.prev_contacts), ordersPaid: n(k!.prev_orders), revenue: n(k!.prev_revenue) },
    leadsByDay: leads.map((r) => ({ day: r.day, value: n(r.value) })),
    revenueByDay: rev.map((r) => ({ day: r.day, value: n(r.value) })),
    sources: sources.map((r) => ({ source: r.source, count: n(r.count) })),
    pipeline: stageRows.length ? { pipeline: stageRows[0]!.pipeline, stages: stageRows.map((r) => ({ stage: r.stage, deals: n(r.deals), value: n(r.value) })) } : null,
  };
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
    from sub_accounts s where s.agency_id = ${agencyId} order by s.name`);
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
