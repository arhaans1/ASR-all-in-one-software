import {
  breakdownRowInput,
  formatAdMoney,
  formatCount,
  formatPercent,
  formatRoas,
  isCustomMetricKey,
  META_LEVELS,
  metaBreakdown,
  metaBreakdownSort,
  metricCatalog,
  needsStageCounts,
  STANDARD_VIEW,
  type AttributionModel,
  type MetaBreakdownRow,
  type MetaBreakdownSort,
  type MetaCustomMetric,
  type MetaLevel,
  type MetricCatalog,
} from "@asr/core";
import { ChevronRight, ExternalLink, Image as ImageIcon, PlayCircle } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { AdsTouchToggle } from "@/components/ads-funnel/controls";
import { PillTabs } from "@/components/pill-tabs";
import { Badge, Card, cn, EmptyState, table } from "@/components/ui";
import { asUser } from "@/lib/session";
import { BreakdownFilters } from "./filters";

/**
 * The drill-down's own query values (`?level=&campaign=&adset=&q=&status=&sort=`, and the funnel's `?level=funnel&ad=&pipeline=`)
 * and the view's (`?view=&cards=&cols=`: a preset or saved view, and the customise panel's unsaved cards and columns).
 */
export type BreakdownParams = {
  level: MetaLevel | "funnel" | null;
  campaign: string | null;
  adset: string | null;
  /** The funnel's ad and pipeline (a pipeline's id or "all"). */
  ad: string | null;
  pipeline: string | null;
  q: string;
  status: "active" | "all";
  sort: MetaBreakdownSort;
  view: string | null;
  cards: string | null;
  cols: string | null;
};

const META_ID = /^[0-9]{1,40}$/;
const VIEW_KEY = /^[a-z0-9_-]{1,40}$/i;
const METRIC_LIST = /^[a-z0-9_,]{1,1200}$/;
const PIPELINE = /^(all|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
export function breakdownParams(sp: { level?: string; campaign?: string; adset?: string; ad?: string; pipeline?: string; q?: string; status?: string; sort?: string; view?: string; cards?: string; cols?: string }): BreakdownParams {
  const level = sp.level === "funnel" ? "funnel" : sp.level && sp.level in META_LEVELS ? (sp.level as MetaLevel) : null;
  return {
    level,
    campaign: sp.campaign && META_ID.test(sp.campaign) ? sp.campaign : null,
    adset: sp.adset && META_ID.test(sp.adset) ? sp.adset : null,
    ad: sp.ad && META_ID.test(sp.ad) ? sp.ad : null,
    pipeline: sp.pipeline && PIPELINE.test(sp.pipeline) ? sp.pipeline.toLowerCase() : null,
    q: (sp.q ?? "").trim().slice(0, 100),
    status: sp.status === "active" ? "active" : "all",
    // A custom metric's key is kept as it is (the table checks the person can see it).
    sort: isCustomMetricKey(sp.sort) ? sp.sort : metaBreakdownSort(sp.sort),
    view: sp.view && VIEW_KEY.test(sp.view) ? sp.view : null,
    cards: sp.cards && METRIC_LIST.test(sp.cards) ? sp.cards : null,
    cols: sp.cols && METRIC_LIST.test(sp.cols) ? sp.cols : null,
  };
}

/** Builds the page's address: `keep` (range, account, touch, …) plus the drill-down's values, with `set` applied. */
export function breakdownHref(base: string, keep: Record<string, string | null | undefined>, current: BreakdownParams) {
  return (set: Partial<Record<"level" | "campaign" | "adset" | "ad" | "pipeline" | "q" | "status" | "sort" | "view" | "cards" | "cols", string | null>>) => {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries(keep)) if (v) u.set(k, v);
    const now: Record<string, string | null> = {
      level: current.level,
      campaign: current.campaign,
      adset: current.adset,
      ad: current.ad,
      pipeline: current.pipeline,
      q: current.q || null,
      status: current.status === "active" ? "active" : null,
      sort: current.sort === "spend" ? null : current.sort,
      view: current.view,
      cards: current.cards,
      cols: current.cols,
    };
    for (const [k, v] of Object.entries({ ...now, ...set })) if (v) u.set(k, v);
    const s = u.toString();
    return s ? `${base}?${s}` : base;
  };
}

type Href = ReturnType<typeof breakdownHref>;

/** Overview (the Meta report), the four drill-down levels and the funnel. */
export function BreakdownTabs({ level, href }: { level: MetaLevel | "funnel" | null; href: Href }) {
  const clear = { campaign: null, adset: null, ad: null, pipeline: null, q: null, status: null, sort: null };
  const drill = { ad: null, pipeline: null };
  return (
    <PillTabs
      label="Meta Ads views"
      tabs={[
        { href: href({ ...clear, level: null }), label: "Overview", on: !level },
        { href: href({ ...drill, level: "campaign", campaign: null, adset: null }), label: META_LEVELS.campaign, on: level === "campaign" },
        { href: href({ ...drill, level: "adset", adset: null }), label: META_LEVELS.adset, on: level === "adset" },
        { href: href({ ...drill, level: "ad" }), label: META_LEVELS.ad, on: level === "ad" },
        { href: href({ ...drill, level: "creative" }), label: META_LEVELS.creative, on: level === "creative" },
        { href: href({ level: "funnel", q: null, status: null, sort: null }), label: "Funnel", on: level === "funnel" },
      ]}
    />
  );
}

const STATUS_LABEL: Record<string, string> = {
  ACTIVE: "Active",
  PAUSED: "Paused",
  CAMPAIGN_PAUSED: "Campaign paused",
  ADSET_PAUSED: "Ad set paused",
  DELETED: "Deleted",
  ARCHIVED: "Archived",
  PENDING_REVIEW: "In review",
  IN_PROCESS: "In process",
  DISAPPROVED: "Rejected",
  WITH_ISSUES: "With issues",
  PREAPPROVED: "Pre-approved",
  PENDING_BILLING_INFO: "Billing needed",
};

export function StatusBadge({ status }: { status: string | null }) {
  if (!status) return null;
  const tone = status === "ACTIVE" ? "success" : status === "DISAPPROVED" || status === "WITH_ISSUES" ? "danger" : status.includes("PAUSED") || status.startsWith("PENDING") ? "warning" : "neutral";
  return (
    <Badge tone={tone} className="shrink-0">
      {STATUS_LABEL[status] ?? status.toLowerCase().replace(/_/g, " ")}
    </Badge>
  );
}

const CREATIVE_SORTS: MetaBreakdownSort[] = ["spend", "true_roas", "revenue", "crm_leads", "cpl", "unique_outbound_ctr", "hook_rate", "p25_rate", "p50_rate", "p75_rate", "p100_rate", "thruplay_rate"];

/** The drill-down: campaigns, ad sets, ads or creatives with Meta's numbers and the CRM's results (RLS applies). */
export async function MetaBreakdownView({
  subAccountId,
  adAccountIds,
  range,
  touch,
  params,
  href,
  columns = STANDARD_VIEW.columns,
  custom = [],
}: {
  subAccountId: string;
  /** The ad accounts shown (act_…); empty shows nothing. */
  adAccountIds: string[];
  range: { since: string; until: string };
  touch: AttributionModel;
  params: BreakdownParams & { level: MetaLevel };
  href: Href;
  /** The table's columns (metric ids from the catalog, or custom metrics' keys), from the view. */
  columns?: string[];
  /** The person's custom metrics on this account (RLS: the team's and their own). */
  custom?: readonly MetaCustomMetric[];
}) {
  const level = params.level;
  const catalog = metricCatalog(custom);
  const shownColumns = catalog.shown(columns.length ? columns : STANDARD_VIEW.columns, 24);
  const b = await asUser((tx) =>
    metaBreakdown(tx, subAccountId, {
      since: range.since,
      until: range.until,
      level,
      model: touch,
      campaignId: params.campaign,
      adsetId: params.adset,
      status: params.status,
      q: params.q,
      sort: params.sort,
      adAccountIds,
      limit: level === "creative" ? 60 : 200,
      custom,
      stages: needsStageCounts([...shownColumns, params.sort], custom),
    }),
  );
  // The table sorts by any of its columns (and keeps a sort from the address that isn't one of them).
  const tableSorts = [...new Set(["spend", ...shownColumns, params.sort])].filter((k) => catalog.get(k));
  const sorts = (level === "creative" ? CREATIVE_SORTS : tableSorts).map((key) => ({ key, label: catalog.get(key)?.label ?? key }));
  const filtered = !!(b.campaign || b.adset);
  const crmCur = b.crmCurrency;

  return (
    <div className="space-y-4" data-meta-breakdown={level}>
      <div className="flex flex-wrap items-center justify-between gap-2">
      <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1 text-sm">
        <Link href={href({ level: "campaign", campaign: null, adset: null })} className={cn("font-medium", filtered ? "text-brand hover:underline" : "text-ink")}>
          All campaigns
        </Link>
        {b.campaign ? (
          <>
            <ChevronRight className="size-4 text-muted" aria-hidden />
            <Link href={href({ level: "adset", campaign: b.campaign.id, adset: null })} className={cn("max-w-[16rem] truncate font-medium", b.adset ? "text-brand hover:underline" : "text-ink")} title={b.campaign.name}>
              {b.campaign.name}
            </Link>
          </>
        ) : null}
        {b.adset ? (
          <>
            <ChevronRight className="size-4 text-muted" aria-hidden />
            <span className="max-w-[16rem] truncate font-medium text-ink" title={b.adset.name}>
              {b.adset.name}
            </span>
          </>
        ) : null}
        {filtered ? (
          <Link href={href({ campaign: null, adset: null })} className="ml-2 rounded-full border border-line px-2 py-0.5 text-xs text-muted hover:text-ink" data-clear-filter="">
            Clear filter
          </Link>
        ) : null}
      </nav>
      <AdsTouchToggle touch={touch} />
      </div>

      <BreakdownFilters q={params.q} status={params.status} sort={params.sort} sorts={sorts} />

      <Summary b={b} />

      {b.rows.length === 0 ? (
        <EmptyState icon={level === "creative" ? ImageIcon : ChevronRight} title={params.status === "active" || params.q ? "Nothing matches" : "No ads in these dates"}>
          {params.status === "active" || params.q ? "Try All, or another search." : "Meta's numbers are saved every hour; ads that spent in these dates show here."}
        </EmptyState>
      ) : level === "creative" ? (
        <CreativeGrid rows={b.rows} crmCurrency={crmCur} />
      ) : (
        <BreakdownTable rows={b.rows} level={level} href={href} sort={params.sort} crmCurrency={crmCur} columns={shownColumns} catalog={catalog} />
      )}
      {b.count > b.rows.length ? <p className="text-xs text-muted">Showing the first {b.rows.length} of {b.count}. Search or filter to narrow it down.</p> : null}
    </div>
  );
}

function Summary({ b }: { b: Awaited<ReturnType<typeof metaBreakdown>> }) {
  const crm = b.crm;
  return (
    <div className="space-y-1 text-sm text-muted" data-breakdown-summary="">
      {b.totals.map((t) => (
        <p key={t.currency}>
          <span className="font-medium text-ink tabular-nums">{formatAdMoney(t.spend, t.currency)}</span> spent{b.totals.length > 1 ? ` in ${t.currency}` : ""} · {formatCount(t.impressions)} impressions · CTR {formatPercent(t.ctr)} · {formatCount(t.metaLeads)} Meta leads
        </p>
      ))}
      <p>
        From Meta ads ({b.model === "first" ? "first touch" : "last touch"}): <span className="text-ink tabular-nums">{formatCount(crm.leads)}</span> CRM leads · <span className="text-ink tabular-nums">{formatCount(crm.booked)}</span> booked · <span className="text-ink tabular-nums">{formatCount(crm.sales)}</span> sales ·{" "}
        <span className="text-ink tabular-nums">{formatAdMoney(crm.revenue / 100, b.crmCurrency)}</span> revenue
      </p>
      {b.unmatched && b.unmatched.leads + b.unmatched.sales + b.unmatched.booked > 0 ? (
        <p className="text-xs">
          Not matched to {b.level === "campaign" ? "a campaign" : b.level === "adset" ? "an ad set" : "an ad"} here: {formatCount(b.unmatched.leads)} leads, {formatCount(b.unmatched.booked)} bookings, {formatCount(b.unmatched.sales)} sales. Their tracking has no matching id, or a name more than one has.
        </p>
      ) : null}
    </div>
  );
}

type Col = { key: string; label: string; sort: MetaBreakdownSort; ascending: boolean; custom: boolean; value: (r: MetaBreakdownRow) => string };

/** The table's columns from the metric catalog: each one's value for a row, in the row's (or the CRM's) currency. */
function tableColumns(ids: string[], crmCurrency: string, catalog: MetricCatalog): Col[] {
  return ids.flatMap((id) => {
    const m = catalog.get(id);
    if (!m) return [];
    return [
      {
        key: id,
        label: m.label,
        sort: id,
        ascending: !!m.lowerIsBetter,
        custom: m.category === "custom",
        value: (r: MetaBreakdownRow) => {
          const input = breakdownRowInput(r, crmCurrency);
          return catalog.format(id, catalog.value(id, input), input);
        },
      },
    ];
  });
}

function BreakdownTable({ rows, level, href, sort, crmCurrency, columns, catalog }: { rows: MetaBreakdownRow[]; level: Exclude<MetaLevel, "creative">; href: Href; sort: MetaBreakdownSort; crmCurrency: string; columns: string[]; catalog: MetricCatalog }) {
  const cols = tableColumns(columns.length ? columns : STANDARD_VIEW.columns, crmCurrency, catalog);
  const drill = (r: MetaBreakdownRow) =>
    level === "campaign" ? href({ level: "adset", campaign: r.id, adset: null, q: null }) : level === "adset" ? href({ level: "ad", campaign: r.campaignId, adset: r.id, q: null }) : null;
  const nameLabel = level === "campaign" ? "Campaign" : level === "adset" ? "Ad set" : "Ad";
  return (
    <div className={table.wrap}>
      <table className={cn(table.table, table.stack)} data-breakdown-table={level}>
        <thead className={table.head}>
          <tr>
            <th className={cn(table.th, "min-w-56")}>{nameLabel}</th>
            {cols.map((c) => (
              <th key={c.key} className={cn(table.th, "whitespace-nowrap text-right")} aria-sort={c.sort === sort ? (c.ascending ? "ascending" : "descending") : undefined} data-column={c.key} title={c.custom ? "Custom metric" : undefined}>
                <Link href={href({ sort: c.sort === "spend" ? null : c.sort })} className={cn("hover:text-ink", c.sort === sort && "text-ink")}>
                  {c.label}
                </Link>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const to = drill(r);
            return (
              <tr key={`${r.adAccountId}:${r.id}`} className={table.row} data-breakdown-row={r.id}>
                <td className={table.td} data-main="">
                  <div className="flex min-w-0 items-center gap-2">
                    {level === "ad" ? <Thumb row={r} className="size-9" /> : null}
                    <div className="min-w-0">
                      <div className="flex min-w-0 items-center gap-2">
                        {to ? (
                          <Link href={to} className="truncate font-medium text-brand hover:underline" title={r.name}>
                            {r.name}
                          </Link>
                        ) : (
                          <span className="truncate font-medium text-ink" title={r.name}>
                            {r.name}
                          </span>
                        )}
                        <StatusBadge status={r.status} />
                      </div>
                      <p className="truncate text-xs text-muted">
                        {level === "campaign" ? `${r.ads} ad${r.ads === 1 ? "" : "s"} · ${r.adAccountId}` : level === "adset" ? `${r.campaignName ?? r.campaignId ?? ""} · ${r.ads} ad${r.ads === 1 ? "" : "s"}` : [r.campaignName, r.adsetName].filter(Boolean).join(" › ")}
                      </p>
                    </div>
                  </div>
                </td>
                {cols.map((c) => (
                  <td key={c.key} className={cn(table.td, "whitespace-nowrap text-right tabular-nums")} data-label={c.label}>
                    {c.value(r)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Thumb({ row, className }: { row: MetaBreakdownRow; className?: string }) {
  const src = row.creative?.thumbnailUrl;
  return src ? (
    // eslint-disable-next-line @next/next/no-img-element -- Meta's CDN thumbnails
    <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" className={cn("shrink-0 rounded-md bg-surface-muted object-cover", className)} />
  ) : (
    <div className={cn("flex shrink-0 items-center justify-center rounded-md bg-surface-muted text-muted", className)}>
      <ImageIcon className="size-4" aria-hidden />
    </div>
  );
}

function CreativeGrid({ rows, crmCurrency }: { rows: MetaBreakdownRow[]; crmCurrency: string }) {
  return (
    <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" data-creatives="">
      {rows.map((r, i) => {
        const v = r.video;
        const video = !!r.creative?.isVideo || v.plays3s > 0;
        const stat = (label: string, value: string) => (
          <div className="min-w-0">
            <dt className="truncate text-xs text-muted">{label}</dt>
            <dd className="font-medium text-ink tabular-nums">{value}</dd>
          </div>
        );
        return (
          <li key={`${r.adAccountId}:${r.id}`} data-creative={r.id}>
            <Card className="flex h-full flex-col overflow-hidden">
              <div className="relative aspect-[4/3] bg-surface-muted">
                <Thumb row={r} className="size-full rounded-none" />
                <span className="absolute left-2 top-2 rounded-md bg-black/60 px-1.5 py-0.5 text-xs font-semibold text-white tabular-nums">#{i + 1}</span>
                {video ? <PlayCircle className="absolute right-2 top-2 size-6 text-white drop-shadow" aria-label="Video" /> : null}
              </div>
              <div className="flex flex-1 flex-col gap-3 p-4">
                <div className="min-w-0">
                  <div className="flex min-w-0 items-center gap-2">
                    <p className="truncate font-medium text-ink" title={r.name}>
                      {r.name}
                    </p>
                    <StatusBadge status={r.status} />
                  </div>
                  <p className="truncate text-xs text-muted">{[r.campaignName, r.adsetName].filter(Boolean).join(" › ")}</p>
                  {r.creative?.title || r.creative?.body ? <p className="mt-1 line-clamp-2 text-xs text-muted">{r.creative.title ? <span className="font-medium text-ink">{r.creative.title} </span> : null}{r.creative.body}</p> : null}
                </div>
                <dl className="grid grid-cols-3 gap-x-3 gap-y-2 text-sm">
                  {stat("Spend", formatAdMoney(r.spend, r.currency))}
                  {stat("True ROAS", formatRoas(r.trueRoas))}
                  {stat("Revenue", formatAdMoney(r.crm.revenue / 100, crmCurrency))}
                  {stat("CRM leads", formatCount(r.crm.leads))}
                  {stat("CPL", formatAdMoney(r.cpl, r.currency))}
                  {stat("Unique outbound CTR", formatPercent(r.uniqueOutboundCtr))}
                </dl>
                {video ? (
                  <dl className="grid grid-cols-3 gap-x-3 gap-y-2 border-t border-line pt-3 text-xs" aria-label="Video watch rates">
                    {stat("3-second views", formatPercent(v.hookRate, 1))}
                    {stat("25%", formatPercent(v.p25Rate, 1))}
                    {stat("50%", formatPercent(v.p50Rate, 1))}
                    {stat("75%", formatPercent(v.p75Rate, 1))}
                    {stat("100%", formatPercent(v.p100Rate, 1))}
                    {stat("ThruPlay", formatPercent(v.thruplayRate, 1))}
                  </dl>
                ) : null}
                {r.creative?.previewUrl ? (
                  <a href={r.creative.previewUrl} target="_blank" rel="noopener noreferrer" className="mt-auto inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline">
                    Preview the ad <ExternalLink className="size-3" aria-hidden />
                  </a>
                ) : null}
              </div>
            </Card>
          </li>
        );
      })}
    </ul>
  );
}

export function BreakdownSkeleton() {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading">
      <div className="h-9 w-72 animate-pulse rounded-lg bg-surface-muted" />
      <div className="h-64 animate-pulse rounded-xl bg-surface-muted" />
    </div>
  );
}
