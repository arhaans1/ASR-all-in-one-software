import { AdsError, appRoas, buildAdsReport, combineAdsReports, formatAdMoney, formatCount, formatMoney, formatRange, formatRoas, metaAccountClient, metaAppResults, metricDefs, type AdsConfig, type AdsReport, type DateSelection, type MetaAppResults, type MetricKey } from "@asr/core";
import { ExternalLink } from "lucide-react";
import { DailyBars, StatTile } from "@/components/charts";
import { Card, CardBody, CardHeader, table } from "@/components/ui";
import { asUser } from "@/lib/session";
import { zoneTime } from "@/lib/zone-time";

export type DashboardAccount = { id: string; source: string; name: string; config: AdsConfig };

/**
 * The report, read from Meta. Streamed into the page (Suspense) so the header and range picker show at once. With
 * several ad accounts their numbers are added up, one section per currency (spend in different currencies can't
 * be summed), and an account Meta refuses is named above the rest.
 */
export async function AdsDashboard({ subAccountId, accounts, selection, audience, timeZone, appResults = false }: { subAccountId: string; accounts: DashboardAccount[]; selection: DateSelection; audience: "team" | "client"; timeZone: string; /** Also show the app's own leads, sales and revenue for the same dates (the agency view). */ appResults?: boolean }) {
  // Tokens are read in one short transaction; Meta is called after it ends, not while it holds a connection.
  // The app's own numbers are read side by side with Meta's reports.
  const sources = [...new Set(accounts.map((a) => a.source))];
  const [clients, app] = await Promise.all([
    asUser((tx) => Promise.all(sources.map((s) => metaAccountClient(tx, subAccountId, s)))),
    appResults ? asUser((tx) => metaAppResults(tx, subAccountId, selection)) : null,
  ]);
  const clientFor = (source: string) => clients[sources.indexOf(source)] ?? null;
  const results = await Promise.all(
    accounts.map(async (a): Promise<{ report: AdsReport } | { error: string; name: string }> => {
      const client = clientFor(a.source);
      if (!client) return { name: a.name, error: a.source === "client" ? "The client's own Meta connection is missing." : "Meta isn't connected for this account yet." };
      try {
        return { report: await buildAdsReport(client, a.config, selection, audience) };
      } catch (e) {
        if (!(e instanceof AdsError)) throw e;
        return { name: a.name, error: e.message };
      }
    }),
  );
  const reports = results.flatMap((r) => ("report" in r ? [r.report] : []));
  const errors = results.flatMap((r) => ("error" in r ? [r] : []));
  const groups = combineAdsReports(reports);
  // The app's orders are compared with the spend in the same currency (else the biggest spender's).
  const appGroup = app ? (groups.find((g) => g.currency === app.currency.toUpperCase()) ?? groups[0]) : undefined;
  return (
    <>
      {errors.length ? (
        <div className="mb-6 space-y-2">
          {errors.map((e) => (
            <p key={e.name} className="rounded-lg bg-warning/10 p-4 text-sm text-warning">
              {accounts.length > 1 ? <span className="font-medium">{e.name}: </span> : null}
              {e.error}
            </p>
          ))}
        </div>
      ) : null}
      {groups.length > 1 ? <p className="-mt-2 mb-4 text-sm text-muted">These ad accounts spend in {groups.length} currencies, so each currency is added up on its own.</p> : null}
      {!groups.length && app ? <AppResults app={app} spend={null} adCurrency={app.currency} /> : null}
      <div className="space-y-10">
        {groups.map((g) => (
          <section key={g.currency} aria-label={groups.length > 1 ? `Spend in ${g.currency}` : undefined}>
            {groups.length > 1 ? <h2 className="mb-2 text-base font-semibold text-ink">In {g.currency}</h2> : null}
            <ReportView report={g.report} names={g.accounts.length > 1 ? g.accounts.map((x) => x.name) : null} app={g === appGroup ? app : null} timeZone={timeZone} />
          </section>
        ))}
      </div>
    </>
  );
}

function ReportView({ report, names, app, timeZone }: { report: AdsReport; names: string[] | null; app: MetaAppResults | null; timeZone: string }) {
  const defs = metricDefs(report.resultType);
  const tiles: MetricKey[] = ["spend", "results", "costPerResult", ...(report.showRoas ? (["roas"] as const) : []), "lpv", "costPerLpv", "uniqueOutboundCtr", "cpm"];
  return (
    <>
      <p className="-mt-1 mb-4 text-sm text-muted">
        {names ? names.join(" + ") : report.account.name} · {report.range.since ? formatRange(report.range.since, report.range.until) : "Lifetime"}
        {report.campaignFilter ? ` · campaigns containing “${report.campaignFilter}”` : ""}
      </p>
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
        {app ? <AppResults app={app} spend={report.totals.spend} adCurrency={report.account.currency} /> : null}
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
            <table className={`${table.table} ${table.stack}`}>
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
                    <td className={table.td} data-main="">
                      <span className="font-medium text-ink">{c.name}</span>
                      {c.resultLabel || c.account ? <span className="block text-xs text-muted">{[c.account, c.resultLabel].filter(Boolean).join(" · ")}</span> : null}
                    </td>
                    <td className={`${table.td} text-right tabular-nums`} data-label="Spent">{defs.spend.format(c.spend, report.account.currency)}</td>
                    <td className={`${table.td} text-right tabular-nums`} data-label={defs.results.label}>{defs.results.format(c.results, report.account.currency)}</td>
                    <td className={`${table.td} text-right tabular-nums`} data-label={defs.costPerResult.label}>{defs.costPerResult.format(c.costPerResult, report.account.currency)}</td>
                    {report.showRoas ? <td className={`${table.td} text-right tabular-nums`} data-label="ROAS">{defs.roas.format(c.roas, report.account.currency)}</td> : null}
                    <td className={`${table.td} text-right tabular-nums`} data-label="Landing page views">{defs.lpv.format(c.lpv, report.account.currency)}</td>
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
                      <p className="truncate text-muted">{[a.account, a.campaign, a.adset].filter(Boolean).join(" · ")}</p>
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
    </>
  );
}

/** Leads, sales and revenue recorded in the app over the same dates, with ROAS from real orders. */
function AppResults({ app, spend, adCurrency }: { app: MetaAppResults; spend: number | null; adCurrency: string }) {
  const roasAds = appRoas(app.revenueFromAds, spend, app.currency, adCurrency);
  const roasAll = appRoas(app.revenue, spend, app.currency, adCurrency);
  const perLead = spend && app.leadsFromAds ? spend / app.leadsFromAds : null;
  return (
    <Card>
      <CardHeader
        title="From this app"
        description="New contacts and paid orders recorded here over the same dates. “From ads” means the visitor's tracking shows a Meta ad (fbclid or a Facebook / Instagram UTM source)."
      />
      <CardBody>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <StatTile label="Leads" value={formatCount(app.leads)} hint={`${formatCount(app.leadsFromAds)} from ads`} />
          <StatTile label="Cost per lead from ads" value={formatAdMoney(perLead, adCurrency)} hint="Meta spend ÷ leads from ads" />
          <StatTile label="Sales" value={formatCount(app.sales)} hint={`${formatCount(app.salesFromAds)} from ads`} />
          <StatTile label="Revenue" value={formatMoney(app.revenue, app.currency)} hint={`${formatMoney(app.revenueFromAds, app.currency)} from ads, before refunds`} />
          <StatTile label="ROAS from ads" value={formatRoas(roasAds)} hint={roasAll != null ? `${formatRoas(roasAll)} on all revenue` : app.currency !== adCurrency.toUpperCase() ? `Orders are in ${app.currency}, the ad account in ${adCurrency}` : "No Meta spend to compare"} />
        </div>
      </CardBody>
    </Card>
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
