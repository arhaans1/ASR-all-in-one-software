import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { reportWindow, type ReportRange } from "./report-window";

/**
 * Funnel stats (docs/FUNNELS.md "Stats"): for each step of a funnel over a date range (the account's time
 * zone), page views and unique visitors (from the pages' tracker, `page_visits`), opt-ins made on the page and sales
 * by its visitors. Read as the signed-in person (RLS): a module the viewer can't open counts as zero.
 */

export type FunnelStepStats = {
  stepId: string;
  name: string;
  kind: string;
  pageId: string | null;
  /** Page views; null for steps that aren't pages (no tracker there). */
  views: number | null;
  /** Visitors counted once over the whole range. */
  uniques: number | null;
  /** Form submissions, webinar registrations and bookings made on the page (each visitor once). */
  optIns: number | null;
  /** Visitors of the page who paid afterwards in the range; for a checkout step, paid orders of its product. */
  sales: number;
  /** Those orders' amounts after refunds, per currency, in the smallest unit (paise). */
  revenue: Record<string, number>;
};

export type FunnelStats = { days: number; steps: FunnelStepStats[] };

/** Opt-ins over unique visitors, 0 to 1 (0 with no visitors). */
export const optInRate = (s: Pick<FunnelStepStats, "optIns" | "uniques">) => (s.uniques ? (s.optIns ?? 0) / s.uniques : 0);

/** Each step of the funnel, in order, with its numbers for the range. */
export async function funnelStats(tx: UserTx, subAccountId: string, funnelId: string, range: ReportRange): Promise<FunnelStats> {
  const { days, firstDay, lastDay, since, until } = reportWindow(subAccountId, range);
  const rows = await tx.execute<{
    id: string;
    name: string;
    kind: string;
    page_id: string | null;
    views: number | null;
    uniques: number | null;
    opt_ins: number | null;
    sales: number;
    revenue: Record<string, number> | null;
  }>(sql`
    with w as materialized (
      select ${firstDay} as first_day, ${lastDay} as last_day, ${since} as since, ${until} as until),
    f as (select id, settings from public.funnels where id = ${funnelId} and sub_account_id = ${subAccountId}),
    st as (select s.id, s.name, s.kind, s.page_id, s.ref_id, s.position from public.funnel_steps s join f on f.id = s.funnel_id),
    pg as (select p.id, lower(p.slug) as slug from public.pages p where p.sub_account_id = ${subAccountId} and p.id in (select page_id from st)),
    v as materialized (
      select x.page_id, x.visitor_id::text as vid, x.views, x.first_at from public.page_visits x
      where x.sub_account_id = ${subAccountId} and x.page_id in (select id from pg) and x.day >= (select first_day from w) and x.day <= (select last_day from w)),
    vs as (select page_id, sum(views)::int as views, count(distinct vid)::int as uniques from v group by page_id),
    fv as (select page_id, vid, min(first_at) as first_at from v group by page_id, vid),
    -- Opt-ins: the page they were made on is the last part of the address they were sent from.
    ev as (
      select e.vid, e.id, lower(substring(split_part(split_part(e.url, '?', 1), '#', 1) from '([^/]+)/*$')) as slug
      from (
        select s.tracking ->> 'visitor_id' as vid, s.id::text as id, s.tracking ->> 'event_source_url' as url
          from public.form_submissions s where s.sub_account_id = ${subAccountId} and s.created_at >= (select since from w) and s.created_at < (select until from w)
        union all
        select r.tracking ->> 'visitor_id', r.id::text, r.tracking ->> 'event_source_url'
          from public.webinar_registrations r where r.sub_account_id = ${subAccountId} and r.registered_at >= (select since from w) and r.registered_at < (select until from w)
        union all
        select a.tracking ->> 'visitor_id', a.id::text, a.tracking ->> 'event_source_url'
          from public.appointments a where a.sub_account_id = ${subAccountId} and a.created_at >= (select since from w) and a.created_at < (select until from w)
      ) e where e.url is not null),
    opt as (select pg.id as page_id, count(distinct coalesce(ev.vid, ev.id))::int as opt_ins from pg join ev on ev.slug = pg.slug group by pg.id),
    paid as materialized (
      select o.id, o.product_id, o.currency, (o.amount - o.refunded_amount) as net, o.tracking ->> 'visitor_id' as vid, o.paid_at
      from public.orders o where o.sub_account_id = ${subAccountId} and o.status in ('paid', 'refunded') and o.paid_at >= (select since from w) and o.paid_at < (select until from w)),
    -- Sales on a page: its visitors who paid after their first view in the range.
    bp as (select fv.page_id, paid.vid, paid.currency, paid.net from fv join paid on paid.vid = fv.vid and paid.paid_at >= fv.first_at),
    -- Sales on a checkout step: paid orders of its product (else the funnel's product).
    ck as (
      select st.id as step_id, paid.vid, paid.id as order_id, paid.currency, paid.net from st join paid
        on paid.product_id::text = coalesce(st.ref_id::text, nullif((select settings ->> 'offerProductId' from f), ''))
      where st.kind = 'checkout')
    select st.id, st.name, st.kind, st.page_id,
      case when st.page_id is not null then coalesce(vs.views, 0) end as views,
      case when st.page_id is not null then coalesce(vs.uniques, 0) end as uniques,
      case when st.page_id is not null then coalesce(opt.opt_ins, 0) end as opt_ins,
      case when st.kind = 'checkout' then (select count(*)::int from ck where ck.step_id = st.id)
        else coalesce((select count(distinct bp.vid)::int from bp where bp.page_id = st.page_id), 0) end as sales,
      case when st.kind = 'checkout' then (select jsonb_object_agg(c.currency, c.amount) from (select currency, sum(net)::bigint as amount from ck where ck.step_id = st.id group by currency) c)
        else (select jsonb_object_agg(c.currency, c.amount) from (select currency, sum(net)::bigint as amount from bp where bp.page_id = st.page_id group by currency) c) end as revenue
    from st left join vs on vs.page_id = st.page_id left join opt on opt.page_id = st.page_id
    order by st.position`);
  return {
    days,
    steps: rows.map((r) => ({
      stepId: r.id,
      name: r.name,
      kind: r.kind,
      pageId: r.page_id,
      views: r.views,
      uniques: r.uniques,
      optIns: r.opt_ins,
      sales: Number(r.sales ?? 0),
      revenue: Object.fromEntries(Object.entries(r.revenue ?? {}).map(([k, v]) => [k, Number(v)])),
    })),
  };
}

type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Counts a view of a published page by a visitor (withService; the page comes from its signed token). On the visitor's
 * first view of the page that day, a contact with this visitor id starts the "Visited a page" automations.
 */
export async function recordPageView(run: Runner, pageId: string, visitorId: string): Promise<void> {
  if (!UUID.test(pageId) || !UUID.test(visitorId)) return;
  await run((tx) => tx.execute(sql`select app.page_visited(${pageId}::uuid, ${visitorId.toLowerCase()}::uuid)`));
}

/** Removes page views older than 100 days, a batch at a time (the jobs tick, withService). */
export async function prunePageVisits(run: Runner, limit = 5000): Promise<number> {
  const [r] = await run((tx) => tx.execute<{ n: number }>(sql`select app.page_visits_prune(${limit}::int) as n`));
  return Number(r?.n ?? 0);
}
