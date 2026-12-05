import { AdsError, buildAdsReport, formatAdMoney, formatCount, formatRange, metaClientFor, metricDefs, type AdsConfig, type AdsReport, type DateSelection, type MetricKey } from "@asr/core";
import { ExternalLink } from "lucide-react";
import { DailyBars, StatTile } from "@/components/charts";
import { Card, CardBody, CardHeader, table } from "@/components/ui";
import { asUser } from "@/lib/session";
import { zoneTime } from "@/lib/zone-time";

/** The report, read from Meta. Streamed into the page (Suspense) so the header and range picker show at once. */
export async function AdsDashboard({ subAccountId, config, selection, audience, timeZone }: { subAccountId: string; config: AdsConfig; selection: DateSelection; audience: "team" | "client"; timeZone: string }) {
  // The token is read in a short transaction; Meta is called after it ends, not while it holds a connection.
  const client = await asUser((tx) => metaClientFor(tx, subAccountId));
  let report: AdsReport | null = null;
  let error: string | null = client ? null : "Meta isn't connected for this account yet.";
  if (client) {
    try {
      report = await buildAdsReport(client, config, selection, audience);
    } catch (e) {
      if (!(e instanceof AdsError)) throw e;
      error = e.message;
    }
  }
  const defs = report ? metricDefs(report.resultType) : null;
  const tiles: MetricKey[] = report ? ["spend", "results", "costPerResult", ...(report.showRoas ? (["roas"] as const) : []), "lpv", "costPerLpv", "uniqueOutboundCtr", "cpm"] : [];
  return (
    <>
      {report ? (
        <p className="-mt-2 mb-4 text-sm text-muted">
          {report.account.name} · {report.range.since ? formatRange(report.range.since, report.range.until) : "Lifetime"}
          {report.campaignFilter ? ` · campaigns containing “${report.campaignFilter}”` : ""}
        </p>
      ) : null}
      {error ? (
        <p className="rounded-lg bg-warning/10 p-4 text-sm text-warning">{error}</p>
      ) : report && defs ? (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {tiles.map((k) => {
              const d = defs[k];
              const cur = report.totals[k as keyof typeof report.totals] as number | null;
              const prev = report.previous ? (report.previous[k as keyof typeof report.previous] as number | null) : null;
              return (
                <StatTile
                  key={k}
                  label={d.label}
                  value={d.format(cur, report.account.currency)}
                  hint={d.hint}
                  {...(prev != null && cur != null && !d.lowerIsBetter ? { previous: prev, current: cur } : {})}
                />
              );
            })}
          </div>
          {report.breakdown.length > 1 ? (
            <p className="text-sm text-muted">
              {report.breakdown.map((b) => `${formatCount(b.count)} ${b.label.toLowerCase()}`).join(" · ")}
            </p>
          ) : null}
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader title="Amount spent" description={report.granularity === "week" ? "By week" : "By day"} />
              <CardBody>
                <DailyBars points={report.daily.map((p) => ({ day: p.date, value: p.spend }))} format={(v) => formatAdMoney(v, report.account.currency, { compact: true })} label="Amount spent" />
              </CardBody>
            </Card>
            <Card>
              <CardHeader title={defs.results.label} description={report.granularity === "week" ? "By week" : "By day"} />
              <CardBody>
                <DailyBars points={report.daily.map((p) => ({ day: p.date, value: p.results }))} format={(v) => formatCount(v)} label={defs.results.label} />
              </CardBody>
            </Card>
          </div>
          {report.campaigns?.length ? (
            <div className={table.wrap}>
              <table className={table.table}>
                <thead className={table.head}>
                  <tr>
                    <th className={table.th}>Campaign</th>
                    <th className={`${table.th} text-right`}>Spent</th>
                    <th className={`${table.th} text-right`}>{defs.results.label}</th>
                    <th className={`${table.th} text-right`}>{defs.costPerResult.label}</th>
                    {report.showRoas ? <th className={`${table.th} text-right`}>ROAS</th> : null}
                    <th className={`${table.th} text-right`}>Landing page views</th>
                  </tr>
                </thead>
                <tbody>
                  {report.campaigns.map((c) => (
                    <tr key={c.id} className={table.row}>
                      <td className={table.td}>
                        <span className="font-medium text-ink">{c.name}</span>
                        {c.resultLabel ? <span className="block text-xs text-muted">{c.resultLabel}</span> : null}
                      </td>
                      <td className={`${table.td} text-right tabular-nums`}>{defs.spend.format(c.spend, report.account.currency)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{defs.results.format(c.results, report.account.currency)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{defs.costPerResult.format(c.costPerResult, report.account.currency)}</td>
                      {report.showRoas ? <td className={`${table.td} text-right tabular-nums`}>{defs.roas.format(c.roas, report.account.currency)}</td> : null}
                      <td className={`${table.td} text-right tabular-nums`}>{defs.lpv.format(c.lpv, report.account.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {report.ads?.length ? (
            <div>
              <h2 className="mb-3 text-sm font-semibold text-ink">Ads</h2>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {report.ads.slice(0, 30).map((a) => (
                  <Card key={a.id}>
                    <div className="flex gap-3 p-3">
                      {a.thumbnail ? (
                        // eslint-disable-next-line @next/next/no-img-element -- Meta's CDN thumbnails
                        <img src={a.thumbnail} alt="" className="size-16 shrink-0 rounded-md object-cover" />
                      ) : (
                        <div className="size-16 shrink-0 rounded-md bg-surface-muted" />
                      )}
                      <div className="min-w-0 flex-1 text-xs">
                        <p className="truncate text-sm font-medium text-ink" title={a.name}>{a.name}</p>
                        <p className="truncate text-muted">{a.campaign} · {a.adset}</p>
                        <p className="mt-1 text-ink tabular-nums">
                          {defs.spend.format(a.spend, report.account.currency)} · {formatCount(a.results)} {defs.results.label.toLowerCase()} · {defs.costPerResult.format(a.costPerResult, report.account.currency)} each
                        </p>
                        <a href={a.managerUrl} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-brand hover:underline">
                          Ads Manager <ExternalLink className="size-3" />
                        </a>
                      </div>
                    </div>
                  </Card>
                ))}
              </div>
            </div>
          ) : null}
          <p className="text-xs text-subtle">From Meta, updated {zoneTime(report.updatedAt, timeZone)}. Results are what the Meta pixel reports.</p>
        </div>
      ) : null}
    </>
  );
}

export function DashboardSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading results from Meta">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="h-24 animate-pulse rounded-xl bg-surface-muted" />
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="h-56 animate-pulse rounded-xl bg-surface-muted" />
        <div className="h-56 animate-pulse rounded-xl bg-surface-muted" />
      </div>
      <p className="text-xs text-subtle">Loading results from Meta…</p>
    </div>
  );
}
