import { funnels, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { funnelListHealth } from "./funnels";
import { z } from "zod";
import { reportWindow } from "./report-window";
import { isFunnelKind, FUNNEL_KINDS } from "./funnel-settings";

/**
 * The Funnels list (docs/FUNNELS.md "Funnels list"; GHL's funnels list): every funnel with its folder, steps, first
 * page (thumbnail), domain and its numbers over a date range (the account's time zone): unique visitors across its
 * pages, opt-ins made on them (forms, webinar sign-ups and bookings; each visitor once) and sales by those visitors
 * afterwards (after refunds), all in one query. Read as the signed-in person (RLS).
 */

export const FUNNEL_LIST_SORTS = ["updated", "name", "visitors", "sales", "created"] as const;
export type FunnelListSort = (typeof FUNNEL_LIST_SORTS)[number];

export const funnelListQuery = z.object({
  search: z.string().trim().max(200).optional(),
  /** live = published, draft = not; omit for both. */
  status: z.enum(["live", "draft"]).optional(),
  type: z.string().optional(),
  /** A folder id, "none" for funnels in no folder; omit for all. */
  folderId: z.string().optional(),
  sort: z.enum(FUNNEL_LIST_SORTS).default("updated"),
  days: z.number().int().min(1).max(365).default(30),
  /** The first and last day instead of the last `days` days. */
  range: z.object({ fromDay: z.iso.date(), toDay: z.iso.date() }).optional(),
});
export type FunnelListQuery = z.input<typeof funnelListQuery>;

export type FunnelListItem = {
  id: string;
  name: string;
  type: string;
  typeLabel: string;
  status: "draft" | "published";
  folderId: string | null;
  createdAt: Date;
  updatedAt: Date;
  publishedAt: Date | null;
  steps: number;
  /** The first page step (thumbnail, link). */
  firstPageId: string | null;
  firstSlug: string | null;
  firstIsHtml: boolean;
  /** The live site domain picked for it, else a connected domain whose home page is one of the funnel's pages. */
  domain: string | null;
  /** The site domain picked for it; null = automatic. */
  domainId: string | null;
  visitors: number;
  optIns: number;
  sales: number;
  /** Paid amounts after refunds, per currency, in the smallest unit (paise). */
  revenue: Record<string, number>;
  /** Step page names and addresses (for search hits and tooltips). */
  pages: { title: string; slug: string }[];
};

/** Opt-ins over visitors, 0 to 1. */
export const funnelConversion = (f: Pick<FunnelListItem, "optIns" | "visitors">) => (f.visitors ? f.optIns / f.visitors : 0);

export async function listFunnelsOverview(tx: UserTx, subAccountId: string, query: FunnelListQuery = {}): Promise<FunnelListItem[]> {
  const q = funnelListQuery.parse(query);
  const { firstDay, lastDay, since, until } = reportWindow(subAccountId, q.range ?? q.days);
  const rows = await tx.execute<{
    id: string;
    name: string;
    type: string;
    status: string;
    folder_id: string | null;
    created_at: string;
    updated_at: string;
    published_at: string | null;
    steps: number;
    first_page_id: string | null;
    first_slug: string | null;
    first_html: boolean | null;
    domain: string | null;
    domain_id: string | null;
    pages: { title: string; slug: string }[] | null;
    visitors: number;
    opt_ins: number;
    sales: number;
    revenue: Record<string, number> | null;
  }>(sql`
    with w as materialized (
      select ${firstDay} as first_day, ${lastDay} as last_day, ${since} as since, ${until} as until),
    f as (select * from public.funnels where sub_account_id = ${subAccountId}),
    st as (select s.funnel_id, s.page_id, s.position from public.funnel_steps s where s.sub_account_id = ${subAccountId} and s.funnel_id in (select id from f)),
    pg as (select p.id, p.title, p.slug, lower(p.slug) as lslug, (p.content ->> 'html') is not null as is_html from public.pages p where p.sub_account_id = ${subAccountId} and p.id in (select page_id from st)),
    v as materialized (
      select x.page_id, x.visitor_id::text as vid, x.first_at from public.page_visits x
      where x.sub_account_id = ${subAccountId} and x.page_id in (select id from pg) and x.day >= (select first_day from w) and x.day <= (select last_day from w)),
    fv as (select st.funnel_id, v.vid, min(v.first_at) as first_at from v join st on st.page_id = v.page_id group by st.funnel_id, v.vid),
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
    opt as (select st.funnel_id, count(distinct coalesce(ev.vid, ev.id))::int as n from st join pg on pg.id = st.page_id join ev on ev.slug = pg.lslug group by st.funnel_id),
    paid as materialized (
      select o.id, o.currency, (o.amount - o.refunded_amount) as net, o.tracking ->> 'visitor_id' as vid, o.paid_at
      from public.orders o where o.sub_account_id = ${subAccountId} and o.status in ('paid', 'refunded') and o.paid_at >= (select since from w) and o.paid_at < (select until from w)),
    bf as (select distinct fv.funnel_id, paid.id, paid.currency, paid.net from fv join paid on paid.vid = fv.vid and paid.paid_at >= fv.first_at),
    sales as (
      select funnel_id, count(*)::int as n, jsonb_object_agg(currency, amount) filter (where currency is not null) as revenue
      from (select funnel_id, currency, count(*) as c, sum(net)::bigint as amount from bf group by funnel_id, currency) x
      group by funnel_id),
    sales_n as (select funnel_id, count(*)::int as n from bf group by funnel_id)
    select f.id, f.name, f.type, f.status, f.folder_id, f.created_at, f.updated_at, f.published_at,
      (select count(*)::int from st where st.funnel_id = f.id) as steps,
      first.page_id as first_page_id, first.slug as first_slug, first.is_html as first_html,
      coalesce((select d.hostname from public.domains d where d.id = f.domain_id and d.sub_account_id = ${subAccountId} and d.status = 'active' and d.purpose = 'site'), (select d.hostname from public.domains d join st on st.page_id = d.home_page_id where st.funnel_id = f.id and d.sub_account_id = ${subAccountId} order by d.status = 'active' desc limit 1)) as domain, f.domain_id,
      (select jsonb_agg(jsonb_build_object('title', pg.title, 'slug', pg.slug) order by st.position) from st join pg on pg.id = st.page_id where st.funnel_id = f.id) as pages,
      coalesce((select count(*)::int from fv where fv.funnel_id = f.id), 0) as visitors,
      coalesce(opt.n, 0) as opt_ins,
      coalesce(sales_n.n, 0) as sales,
      sales.revenue
    from f
    left join lateral (select st.page_id, pg.slug, pg.is_html from st join pg on pg.id = st.page_id where st.funnel_id = f.id order by st.position limit 1) first on true
    left join opt on opt.funnel_id = f.id
    left join sales on sales.funnel_id = f.id
    left join sales_n on sales_n.funnel_id = f.id`);

  let list: FunnelListItem[] = rows.map((r) => ({
    id: r.id,
    name: r.name,
    type: r.type,
    typeLabel: isFunnelKind(r.type) ? FUNNEL_KINDS[r.type].label : r.type,
    status: r.status === "published" ? "published" : "draft",
    folderId: r.folder_id,
    createdAt: new Date(r.created_at),
    updatedAt: new Date(r.updated_at),
    publishedAt: r.published_at ? new Date(r.published_at) : null,
    steps: Number(r.steps ?? 0),
    firstPageId: r.first_page_id,
    firstSlug: r.first_slug,
    firstIsHtml: !!r.first_html,
    domain: r.domain,
    domainId: r.domain_id,
    pages: r.pages ?? [],
    visitors: Number(r.visitors ?? 0),
    optIns: Number(r.opt_ins ?? 0),
    sales: Number(r.sales ?? 0),
    revenue: Object.fromEntries(Object.entries(r.revenue ?? {}).map(([k, v]) => [k, Number(v)])),
  }));
  list = filterFunnelList(list, q);
  return sortFunnelList(list, q.sort);
}

/** The list's filters, in memory (search: name, a step page's name or address, or the domain). */
export function filterFunnelList(list: FunnelListItem[], q: Pick<z.output<typeof funnelListQuery>, "search" | "status" | "type" | "folderId">): FunnelListItem[] {
  const needle = q.search?.toLowerCase().replace(/^\/+/, "");
  return list.filter(
    (f) =>
      (!q.status || (q.status === "live" ? f.status === "published" : f.status !== "published")) &&
      (!q.type || f.type === q.type) &&
      (q.folderId === undefined || (q.folderId === "none" ? f.folderId === null : f.folderId === q.folderId)) &&
      (!needle ||
        f.name.toLowerCase().includes(needle) ||
        f.typeLabel.toLowerCase().includes(needle) ||
        (f.domain ?? "").includes(needle) ||
        f.pages.some((p) => p.slug.includes(needle) || p.title.toLowerCase().includes(needle))),
  );
}

const total = (r: Record<string, number>) => Object.values(r).reduce((s, v) => s + v, 0);

export function sortFunnelList(list: FunnelListItem[], sort: FunnelListSort): FunnelListItem[] {
  const by: Record<FunnelListSort, (a: FunnelListItem, b: FunnelListItem) => number> = {
    updated: (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime(),
    created: (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
    name: (a, b) => a.name.localeCompare(b.name, "en", { numeric: true, sensitivity: "base" }),
    visitors: (a, b) => b.visitors - a.visitors,
    sales: (a, b) => b.sales - a.sales || total(b.revenue) - total(a.revenue),
  };
  return [...list].sort((a, b) => by[sort](a, b) || a.name.localeCompare(b.name));
}

/** Totals for the KPI strip over a set of funnels. */
export function funnelListTotals(list: FunnelListItem[]) {
  const revenue: Record<string, number> = {};
  for (const f of list) for (const [c, v] of Object.entries(f.revenue)) revenue[c] = (revenue[c] ?? 0) + v;
  const visitors = list.reduce((s, f) => s + f.visitors, 0);
  const optIns = list.reduce((s, f) => s + f.optIns, 0);
  return { funnels: list.length, live: list.filter((f) => f.status === "published").length, visitors, optIns, optInRate: visitors ? optIns / visitors : 0, sales: list.reduce((s, f) => s + f.sales, 0), revenue };
}

/** Problems of the account's live funnels (funnelListHealth), loading what it needs: funnel id → messages. */
export async function funnelListHealthAll(tx: UserTx, subAccountId: string, opts: { gateways?: boolean } = {}): Promise<Record<string, string[]>> {
  const rows = await tx.select({ id: funnels.id, status: funnels.status, settings: funnels.settings, assets: funnels.assets }).from(funnels).where(eq(funnels.subAccountId, subAccountId));
  return funnelListHealth(tx, subAccountId, rows, opts);
}
