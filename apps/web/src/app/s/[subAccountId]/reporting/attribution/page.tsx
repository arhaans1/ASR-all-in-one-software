import { ATTRIBUTION_GROUPS, ATTRIBUTION_MODELS, attributionGroup, attributionModel, attributionReport, formatMoney, dateRangeQuery, pickedDates, type AttributionGroup, type AttributionModel } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { RankedBars, StatTile } from "@/components/charts";
import { PillTabs } from "@/components/pill-tabs";
import { PrintReportButton } from "@/components/print-report-button";
import { DateRangePicker } from "@/components/date-range-picker";
import { Card, CardBody, CardHeader, EmptyState, PageHeader, table } from "@/components/ui";
import { startReport, type DateSearch } from "@/lib/report-dates";
import { asUser, requireModule } from "@/lib/session";

export const metadata = { title: "Attribution" };
const num = (v: number) => v.toLocaleString("en-IN");

/**
 * Where leads, sales and won deals came from (docs/REPORTING.md "Attribution"), by their first or last tracked touch,
 * grouped by source, source / medium, campaign or ad.
 */
export default async function AttributionPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<DateSearch & { model?: string; by?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const model = attributionModel(sp.model);
  const group = attributionGroup(sp.by);
  const load = startReport(subAccountId, sp, (range) => asUser((tx) => attributionReport(tx, subAccountId, range, { model, group })));
  await requireModule(subAccountId, "reporting");
  const { data: r, dates } = await load();
  const base = `/s/${subAccountId}/reporting/attribution`;
  const href = (p: { model?: AttributionModel; by?: AttributionGroup }) =>
    `${base}?${dateRangeQuery(dates)}&model=${p.model ?? model}&by=${p.by ?? group}`;
  const money = (v: number) => formatMoney(v, r.currency);
  const t = r.totals;
  const o = r.outcomes;
  const closed = o.won + o.lost;
  return (
    <>
      <PageHeader
        title="Attribution"
        description="Where your leads, sales and won deals came from, by the ad click or campaign visit the tracker saw."
        eyebrow={<Link href={`/s/${subAccountId}/reporting`} className="hover:text-ink">← Reporting</Link>}
        actions={<div className="flex flex-wrap items-center gap-2"><DateRangePicker value={pickedDates(dates)} /><PrintReportButton /></div>}
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <PillTabs label="Attribution model" tabs={(Object.keys(ATTRIBUTION_MODELS) as AttributionModel[]).map((m) => ({ href: href({ model: m }), label: ATTRIBUTION_MODELS[m], on: m === model }))} />
        <PillTabs label="Group by" tabs={(Object.keys(ATTRIBUTION_GROUPS) as AttributionGroup[]).map((g) => ({ href: href({ by: g }), label: ATTRIBUTION_GROUPS[g], on: g === group }))} />
        <a href={`${base}/export?${dateRangeQuery(dates)}&model=${model}&by=${group}`} className="ml-auto text-sm font-medium text-brand hover:underline">
          Download CSV
        </a>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="New leads" value={num(t.leads)} />
        <StatTile label="Sales" value={num(t.sales)} hint={t.leads ? `${Math.round((t.sales / t.leads) * 100)}% of new leads` : undefined} />
        <StatTile label="Revenue" value={money(t.revenue)} />
        <StatTile label="Deals won" value={num(o.won)} hint={closed ? `${Math.round((o.won / closed) * 100)}% win rate · ${money(o.wonValue)}` : undefined} />
      </div>

      <Card className="mt-6" data-attribution="">
        <CardHeader
          title={`By ${ATTRIBUTION_GROUPS[group].toLowerCase()} · ${ATTRIBUTION_MODELS[model].toLowerCase()}`}
          description={
            model === "first"
              ? "Each lead, sale and won deal counts for the first ad click or campaign visit seen for the contact."
              : "Each lead and won deal counts for the contact's latest ad click or campaign visit; each sale for the visit that bought, when it was tracked."
          }
        />
        <CardBody className="p-0">
          {r.rows.length === 0 ? (
            <div className="p-6">
              <EmptyState title="Nothing in this range yet">New contacts, paid orders and won deals show here with where they came from.</EmptyState>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className={table.table}>
                <thead className={table.head}>
                  <tr>
                    <th className={table.th}>{ATTRIBUTION_GROUPS[group]}</th>
                    <th className={`${table.th} text-right`}>Leads</th>
                    <th className={`${table.th} text-right`}>Sales</th>
                    <th className={`${table.th} text-right`}>Revenue</th>
                    <th className={`${table.th} text-right`}>Won deals</th>
                    <th className={`${table.th} text-right`}>Won value</th>
                  </tr>
                </thead>
                <tbody>
                  {r.rows.map((x) => (
                    <tr key={x.label} className={table.row} data-attribution-row={x.label}>
                      <td className={`${table.td} max-w-xs truncate`} title={x.label}>{x.label}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{num(x.leads)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{num(x.sales)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{money(x.revenue)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{num(x.wonDeals)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{money(x.wonValue)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardBody>
      </Card>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card data-deal-outcomes="">
          <CardHeader title="Deals closed" description="Won by the day they were won; lost and abandoned by when they last changed." />
          <CardBody className="grid grid-cols-3 gap-3 text-center">
            <div><p className="text-2xl font-semibold tabular-nums">{num(o.won)}</p><p className="text-sm text-muted">Won</p></div>
            <div><p className="text-2xl font-semibold tabular-nums">{num(o.lost)}</p><p className="text-sm text-muted">Lost</p></div>
            <div><p className="text-2xl font-semibold tabular-nums">{num(o.abandoned)}</p><p className="text-sm text-muted">Abandoned</p></div>
          </CardBody>
        </Card>
        <Card data-lost-reasons="">
          <CardHeader title="Why deals were lost" description={<>The reason typed when a deal is marked lost. <Link href={`/s/${subAccountId}/opportunities`} className="text-brand hover:underline">Deals</Link></>} />
          <CardBody>
            {o.reasons.length ? <RankedBars rows={o.reasons.map((x) => ({ label: x.reason, value: x.count }))} format={num} /> : <p className="text-sm text-muted">No deals lost in this range.</p>}
          </CardBody>
        </Card>
      </div>
    </>
  );
}
