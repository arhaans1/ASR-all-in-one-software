import {
  formatAdMoney,
  formatCount,
  formatPercent,
  formatRoas,
  META_BREAKDOWN_SORTS,
  META_LEVELS,
  metaBreakdown,
  type AttributionModel,
  type MetaBreakdownRow,
  type MetaBreakdownSort,
  type MetaLevel,
} from "@asr/core";
import { ChevronRight, ExternalLink, Image as ImageIcon, PlayCircle } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { AdsTouchToggle } from "@/components/ads-funnel/controls";
import { PillTabs } from "@/components/pill-tabs";
import { Badge, Card, cn, EmptyState, table } from "@/components/ui";
import { asUser } from "@/lib/session";
import { BreakdownFilters } from "./filters";

/** The drill-down's own query values (`?level=&campaign=&adset=&q=&status=&sort=`). */
export type BreakdownParams = { level: MetaLevel | null; campaign: string | null; adset: string | null; q: string; status: "active" | "all"; sort: MetaBreakdownSort };

const META_ID = /^[0-9]{1,40}$/;
export function breakdownParams(sp: { level?: string; campaign?: string; adset?: string; q?: string; status?: string; sort?: string }): BreakdownParams {
  const level = sp.level && sp.level in META_LEVELS ? (sp.level as MetaLevel) : null;
  return {
    level,
    campaign: sp.campaign && META_ID.test(sp.campaign) ? sp.campaign : null,
    adset: sp.adset && META_ID.test(sp.adset) ? sp.adset : null,
    q: (sp.q ?? "").trim().slice(0, 100),
    status: sp.status === "active" ? "active" : "all",
    sort: sp.sort && sp.sort in META_BREAKDOWN_SORTS ? (sp.sort as MetaBreakdownSort) : "spend",
  };
}

/** Builds the page's address: `keep` (range, account, touch, …) plus the drill-down's values, with `set` applied. */
export function breakdownHref(base: string, keep: Record<string, string | null | undefined>, current: BreakdownParams) {
  return (set: Partial<Record<"level" | "campaign" | "adset" | "q" | "status" | "sort", string | null>>) => {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries(keep)) if (v) u.set(k, v);
    const now: Record<string, string | null> = {
      level: current.level,
      campaign: current.campaign,
      adset: current.adset,
      q: current.q || null,
      status: current.status === "active" ? "active" : null,
      sort: current.sort === "spend" ? null : current.sort,
    };
    for (const [k, v] of Object.entries({ ...now, ...set })) if (v) u.set(k, v);
    const s = u.toString();
    return s ? `${base}?${s}` : base;
  };
}

type Href = ReturnType<typeof breakdownHref>;

/** Overview (the Meta report) and the four drill-down levels. */
export function BreakdownTabs({ level, href }: { level: MetaLevel | null; href: Href }) {
  const clear = { campaign: null, adset: null, q: null, status: null, sort: null };
  return (
    <PillTabs
      label="Meta Ads views"
      tabs={[
        { href: href({ ...clear, level: null }), label: "Overview", on: !level },
        { href: href({ level: "campaign", campaign: null, adset: null }), label: META_LEVELS.campaign, on: level === "campaign" },
        { href: href({ level: "adset", adset: null }), label: META_LEVELS.adset, on: level === "adset" },
        { href: href({ level: "ad" }), label: META_LEVELS.ad, on: level === "ad" },
        { href: href({ level: "creative" }), label: META_LEVELS.creative, on: level === "creative" },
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

const TABLE_SORTS: MetaBreakdownSort[] = ["spend", "true_roas", "revenue", "crm_leads", "cpl", "cost_per_booking", "cac", "sales", "booked", "meta_leads", "impressions", "clicks", "ctr", "unique_outbound_ctr", "cpm"];
const CREATIVE_SORTS: MetaBreakdownSort[] = ["spend", "true_roas", "revenue", "crm_leads", "cpl", "unique_outbound_ctr", "hook_rate", "p25_rate", "p50_rate", "p75_rate", "p100_rate", "thruplay_rate"];

/** The drill-down: campaigns, ad sets, ads or creatives with Meta's numbers and the CRM's results (RLS applies). */
export async function MetaBreakdownView({
  subAccountId,
  adAccountIds,
  range,
  touch,
  params,
  href,
}: {
  subAccountId: string;
  /** The ad accounts shown (act_…); empty shows nothing. */
  adAccountIds: string[];
  range: { since: string; until: string };
  touch: AttributionModel;
  params: BreakdownParams & { level: MetaLevel };
  href: Href;
}) {
  const level = params.level;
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
    }),
  );
  const sorts = (level === "creative" ? CREATIVE_SORTS : TABLE_SORTS).map((key) => ({ key, label: META_BREAKDOWN_SORTS[key] }));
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
        <BreakdownTable rows={b.rows} level={level} href={href} sort={params.sort} crmCurrency={crmCur} />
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
          Not matched to a {b.level === "campaign" ? "campaign" : b.level === "adset" ? "ad set" : "ad"} here: {formatCount(b.unmatched.leads)} leads, {formatCount(b.unmatched.booked)} bookings, {formatCount(b.unmatched.sales)} sales. Their tracking has no matching id, or a name more than one has.
        </p>
      ) : null}
    </div>
  );
}

type Col = { key: string; label: string; sort?: MetaBreakdownSort; value: (r: MetaBreakdownRow) => string };

function columns(crmCurrency: string): Col[] {
  return [
    { key: "spend", label: "Spend", sort: "spend", value: (r) => formatAdMoney(r.spend, r.currency) },
    { key: "impressions", label: "Impressions", sort: "impressions", value: (r) => formatCount(r.impressions) },
    { key: "reach", label: "Reach", value: (r) => formatCount(r.reach) },
    { key: "clicks", label: "Clicks", sort: "clicks", value: (r) => formatCount(r.clicks) },
    { key: "ctr", label: "CTR", sort: "ctr", value: (r) => formatPercent(r.ctr) },
    { key: "uctr", label: "Unique outbound CTR", sort: "unique_outbound_ctr", value: (r) => formatPercent(r.uniqueOutboundCtr) },
    { key: "cpm", label: "CPM", sort: "cpm", value: (r) => formatAdMoney(r.cpm, r.currency) },
    { key: "metaLeads", label: "Meta leads", sort: "meta_leads", value: (r) => formatCount(r.metaLeads) },
    { key: "crmLeads", label: "CRM leads", sort: "crm_leads", value: (r) => formatCount(r.crm.leads) },
    { key: "appts", label: "Booked / showed", sort: "booked", value: (r) => `${formatCount(r.crm.booked)} / ${formatCount(r.crm.showed)}` },
    { key: "sales", label: "Sales", sort: "sales", value: (r) => formatCount(r.crm.sales) },
    { key: "revenue", label: "Revenue", sort: "revenue", value: (r) => formatAdMoney(r.crm.revenue / 100, crmCurrency) },
    { key: "cpl", label: "CPL", sort: "cpl", value: (r) => formatAdMoney(r.cpl, r.currency) },
    { key: "cpb", label: "Cost per booking", sort: "cost_per_booking", value: (r) => formatAdMoney(r.costPerBooking, r.currency) },
    { key: "cac", label: "CAC", sort: "cac", value: (r) => formatAdMoney(r.cac, r.currency) },
    { key: "roas", label: "True ROAS", sort: "true_roas", value: (r) => formatRoas(r.trueRoas) },
  ];
}

function BreakdownTable({ rows, level, href, sort, crmCurrency }: { rows: MetaBreakdownRow[]; level: Exclude<MetaLevel, "creative">; href: Href; sort: MetaBreakdownSort; crmCurrency: string }) {
  const cols = columns(crmCurrency);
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
              <th key={c.key} className={cn(table.th, "whitespace-nowrap text-right")} aria-sort={c.sort && c.sort === sort ? (c.sort === "cpl" || c.sort === "cac" || c.sort === "cpm" || c.sort === "cost_per_booking" ? "ascending" : "descending") : undefined}>
                {c.sort ? (
                  <Link href={href({ sort: c.sort === "spend" ? null : c.sort })} className={cn("hover:text-ink", c.sort === sort && "text-ink")}>
                    {c.label}
                  </Link>
                ) : (
                  c.label
                )}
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
