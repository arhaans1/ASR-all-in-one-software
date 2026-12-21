import {
  channelLabel,
  formatAdMoney,
  formatCount,
  formatCustomerId,
  formatPercent,
  formatRoas,
  googleAdLabel,
  googleAdsBreakdown,
  googleAdsDaily,
  googleAdsTotals,
  type GoogleAdsBreakdownRow,
  type GoogleAdsChannel,
  type GoogleAdsLevel,
  type GoogleAdsSpendGroup,
} from "@asr/core";
import { MousePointerClick } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { Badge, cn, EmptyState, table } from "@/components/ui";
import { asUser } from "@/lib/session";
import { zoneTime } from "@/lib/zone-time";

export type GoogleDrill = { level: GoogleAdsLevel; campaignId: string | null; adGroupId: string | null };

type Props = {
  subAccountId: string;
  customerIds: string[];
  range: { since: string; until: string };
  channel: GoogleAdsChannel;
  drill: GoogleDrill;
  /** The page's address with the drill-down (and only it) changed. */
  href: (drill: GoogleDrill) => string;
  timeZone: string;
};

const STATUS_TONE: Record<string, "success" | "neutral" | "danger"> = { ENABLED: "success", PAUSED: "neutral", REMOVED: "danger" };

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4 shadow-xs" title={hint}>
      <p className="text-xs font-medium text-muted">{label}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums text-ink">{value}</p>
    </div>
  );
}

/** One currency's totals: the search / display numbers, then YouTube's (views, view rate, CPV, quartiles) when any. */
function CurrencyTotals({ g, showVideo, multi }: { g: GoogleAdsSpendGroup; showVideo: boolean; multi: boolean }) {
  const money = (v: number | null) => formatAdMoney(v, g.currency);
  return (
    <section className="grid gap-3" aria-label={`Totals in ${g.currency}`}>
      {multi ? <h2 className="text-sm font-semibold text-ink">In {g.currency}</h2> : null}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-8">
        <Stat label="Spend" value={money(g.cost)} />
        <Stat label="Impressions" value={formatCount(g.impressions, { compact: true })} />
        <Stat label="Clicks" value={formatCount(g.clicks, { compact: true })} />
        <Stat label="CTR" value={formatPercent(g.ctr)} />
        <Stat label="Avg. CPC" value={money(g.cpc)} />
        <Stat label="Conversions" value={formatCount(g.conversions)} hint="Google's conversions (its own tracking)." />
        <Stat label="Cost / conv." value={money(g.costPerConversion)} />
        <Stat label="Conv. value / cost" value={formatRoas(g.roas)} />
      </div>
      {showVideo ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-8" aria-label="YouTube">
          <Stat label="YouTube spend" value={money(g.videoCost)} />
          <Stat label="TrueView views" value={formatCount(g.views, { compact: true })} />
          <Stat label="View rate" value={formatPercent(g.viewRate)} hint="Views ÷ impressions of the video ads." />
          <Stat label="Avg. CPV" value={money(g.cpv)} hint="Spend on video ads with views ÷ views." />
          <Stat label="Watched 25%" value={formatPercent(g.p25, 1)} />
          <Stat label="Watched 50%" value={formatPercent(g.p50, 1)} />
          <Stat label="Watched 75%" value={formatPercent(g.p75, 1)} />
          <Stat label="Watched 100%" value={formatPercent(g.p100, 1)} />
        </div>
      ) : null}
    </section>
  );
}

/** Daily spend as small bars (one currency: the biggest spender's). */
function DailyBars({ days, currency }: { days: { date: string; cost: number; views: number; conversions: number }[]; currency: string }) {
  if (days.length < 2) return null;
  const max = Math.max(...days.map((d) => d.cost), 0);
  if (max <= 0) return null;
  return (
    <figure className="rounded-xl border border-line bg-surface p-4 shadow-xs">
      <figcaption className="mb-3 text-xs font-medium text-muted">Daily spend ({currency})</figcaption>
      <div className="flex h-28 items-end gap-px" role="img" aria-label={`Daily spend from ${days[0]!.date} to ${days.at(-1)!.date}`}>
        {days.map((d) => (
          <div
            key={d.date}
            className="min-w-0.5 flex-1 rounded-t-sm bg-brand/70 hover:bg-brand"
            style={{ height: `${Math.max((d.cost / max) * 100, d.cost > 0 ? 2 : 0)}%` }}
            title={`${d.date}: ${formatAdMoney(d.cost, currency)} · ${formatCount(d.conversions)} conv.${d.views ? ` · ${formatCount(d.views)} views` : ""}`}
          />
        ))}
      </div>
    </figure>
  );
}

function nameOf(r: GoogleAdsBreakdownRow, level: GoogleAdsLevel) {
  if (level === "campaign") return r.campaignName ?? `Campaign ${r.campaignId}`;
  if (level === "ad_group") return r.adGroupName ?? (r.adGroupId ? `Ad group ${r.adGroupId}` : "Whole campaign (no ad groups reported)");
  return googleAdLabel(r);
}

/** Campaigns → ad groups → ads, with YouTube's columns on the YouTube / Video view (or when any row has views). */
function Breakdown({ rows, drill, href, video, multiAccount }: { rows: GoogleAdsBreakdownRow[]; drill: GoogleDrill; href: Props["href"]; video: boolean; multiAccount: boolean }) {
  const next = (r: GoogleAdsBreakdownRow): GoogleDrill | null =>
    drill.level === "campaign" ? { level: "ad_group", campaignId: r.campaignId, adGroupId: null } : drill.level === "ad_group" && r.adGroupId ? { level: "ad", campaignId: r.campaignId, adGroupId: r.adGroupId } : null;
  const showVideo = video || rows.some((r) => r.metrics.views > 0);
  const money = (v: number | null, r: GoogleAdsBreakdownRow) => formatAdMoney(v, r.currency);
  const num = "text-right tabular-nums";
  return (
    <div className={table.wrap}>
      <table className={table.table}>
        <thead className={table.head}>
          <tr>
            <th className={table.th}>{drill.level === "campaign" ? "Campaign" : drill.level === "ad_group" ? "Ad group" : "Ad"}</th>
            {drill.level === "campaign" ? <th className={table.th}>Type</th> : null}
            <th className={table.th}>Status</th>
            <th className={cn(table.th, num)}>Spend</th>
            <th className={cn(table.th, num)}>Impr.</th>
            <th className={cn(table.th, num)}>Clicks</th>
            <th className={cn(table.th, num)}>CTR</th>
            <th className={cn(table.th, num)}>Avg. CPC</th>
            <th className={cn(table.th, num)}>Conv.</th>
            <th className={cn(table.th, num)}>Cost / conv.</th>
            {showVideo ? (
              <>
                <th className={cn(table.th, num)}>Views</th>
                <th className={cn(table.th, num)}>View rate</th>
                <th className={cn(table.th, num)}>Avg. CPV</th>
                <th className={cn(table.th, num)} title="Watched to 25% / 50% / 75% / 100%">
                  Quartiles
                </th>
              </>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const to = next(r);
            const m = r.metrics;
            return (
              <tr key={r.key} className={table.row}>
                <td className={table.td}>
                  {to ? (
                    <Link href={href(to)} className="font-medium text-ink hover:text-brand">
                      {nameOf(r, drill.level)}
                    </Link>
                  ) : (
                    <span className="font-medium text-ink">{nameOf(r, drill.level)}</span>
                  )}
                  {multiAccount && drill.level === "campaign" ? <span className="block text-xs text-muted">{formatCustomerId(r.customerId)}</span> : null}
                </td>
                {drill.level === "campaign" ? <td className={`${table.td} text-muted`}>{channelLabel(r.channelType)}</td> : null}
                <td className={table.td}>{r.status ? <Badge tone={STATUS_TONE[r.status] ?? "neutral"}>{r.status.charAt(0) + r.status.slice(1).toLowerCase()}</Badge> : "—"}</td>
                <td className={cn(table.td, num)}>{money(m.cost, r)}</td>
                <td className={cn(table.td, num)}>{formatCount(m.impressions)}</td>
                <td className={cn(table.td, num)}>{formatCount(m.clicks)}</td>
                <td className={cn(table.td, num)}>{formatPercent(m.ctr)}</td>
                <td className={cn(table.td, num)}>{money(m.cpc, r)}</td>
                <td className={cn(table.td, num)}>{formatCount(m.conversions)}</td>
                <td className={cn(table.td, num)}>{money(m.costPerConversion, r)}</td>
                {showVideo ? (
                  <>
                    <td className={cn(table.td, num)}>{m.views ? formatCount(m.views) : "—"}</td>
                    <td className={cn(table.td, num)}>{formatPercent(m.viewRate)}</td>
                    <td className={cn(table.td, num)}>{money(m.cpv, r)}</td>
                    <td className={cn(table.td, num, "whitespace-nowrap text-xs")}>{m.p25 == null ? "—" : [m.p25, m.p50, m.p75, m.p100].map((p) => (p == null ? "—" : `${Math.round(p)}%`)).join(" / ")}</td>
                  </>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * The Google Ads dashboard: per-currency totals (never added together), daily spend and the drill-down, read from the
 * stored daily numbers as the person (RLS). Streamed in a Suspense boundary.
 */
export async function GoogleAdsDashboard({ subAccountId, customerIds, range, channel, drill, href, timeZone }: Props) {
  const opts = { customerIds, channel };
  const [totals, daily, rows] = await asUser((tx) =>
    Promise.all([googleAdsTotals(tx, subAccountId, range, opts), googleAdsDaily(tx, subAccountId, range, opts), googleAdsBreakdown(tx, subAccountId, range, { ...opts, level: drill.level, campaignId: drill.campaignId, adGroupId: drill.adGroupId })]),
  );
  const video = channel === "video";
  const main = totals.groups[0];
  const status = totals.syncedAt ? `Google's numbers as of ${zoneTime(totals.syncedAt, timeZone)}.` : totals.synced ? "Some accounts are still loading their numbers." : "Loading Google's numbers. This takes a minute or two after linking.";
  const crumbs: { label: string; to: GoogleDrill | null }[] = [{ label: "Campaigns", to: drill.level === "campaign" ? null : { level: "campaign", campaignId: null, adGroupId: null } }];
  if (drill.level !== "campaign" && drill.campaignId) crumbs.push({ label: "Ad groups", to: drill.level === "ad" ? { level: "ad_group", campaignId: drill.campaignId, adGroupId: null } : null });
  if (drill.level === "ad") crumbs.push({ label: "Ads", to: null });
  return (
    <div className="grid gap-5">
      <p className="text-xs text-muted" data-google-ads-sync="">
        {status}
        {totals.errors.length ? <span className="ml-1 text-warning">{totals.errors.map((e) => `${formatCustomerId(e.customerId)}: ${e.error}`).join(" · ")}</span> : null}
      </p>
      {totals.groups.length ? (
        totals.groups.map((g) => <CurrencyTotals key={g.currency} g={g} multi={totals.groups.length > 1} showVideo={video || g.videoViews > 0 || g.videoCost > 0} />)
      ) : (
        <EmptyState icon={MousePointerClick} title={video ? "No YouTube spend in these dates" : "No spend in these dates"}>
          {video ? "YouTube / Video campaigns and campaigns with TrueView views show here." : "Pick other dates, or wait for the first sync after linking an account."}
        </EmptyState>
      )}
      {main ? <DailyBars days={daily.filter((d) => d.currency === main.currency)} currency={main.currency} /> : null}
      <nav aria-label="Drill-down" className="flex flex-wrap items-center gap-1 text-sm">
        {crumbs.map((c, i) => (
          <span key={c.label} className="inline-flex items-center gap-1">
            {i ? <span className="text-muted">/</span> : null}
            {c.to ? (
              <Link href={href(c.to)} className="font-medium text-brand hover:underline">
                {c.label}
              </Link>
            ) : (
              <span className="font-semibold text-ink" aria-current="page">
                {c.label}
              </span>
            )}
          </span>
        ))}
      </nav>
      {rows.length ? <Breakdown rows={rows} drill={drill} href={href} video={video} multiAccount={customerIds.length > 1} /> : <p className="text-sm text-muted">Nothing to show at this level for these dates.</p>}
    </div>
  );
}

export function GoogleAdsSkeleton() {
  return (
    <div className="grid gap-5" aria-busy="true" aria-label="Loading Google Ads">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-8">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="h-[74px] animate-pulse rounded-xl border border-line bg-surface-muted" />
        ))}
      </div>
      <div className="h-40 animate-pulse rounded-xl border border-line bg-surface-muted" />
    </div>
  );
}
