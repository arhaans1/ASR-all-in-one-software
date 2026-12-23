import { formatMoney, pipelineReport, dateRangeQuery, pickedDates, stageConversion } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { StatTile } from "@/components/charts";
import { PillTabs } from "@/components/pill-tabs";
import { PrintReportButton } from "@/components/print-report-button";
import { DateRangePicker } from "@/components/date-range-picker";
import { Card, CardBody, CardHeader, EmptyState, PageHeader, table } from "@/components/ui";
import { startReport, type DateSearch } from "@/lib/report-dates";
import { asUser, requireModule } from "@/lib/session";

export const metadata = { title: "Pipeline report" };
const num = (v: number) => v.toLocaleString("en-IN");
const pct = (v: number | null) => (v == null ? "—" : `${(v * 100).toFixed(1)}%`);
// Deal values are kept in rupees; formatMoney takes paise.
const money = (v: number) => formatMoney(Math.round(v * 100), "INR");
const daysText = (v: number | null) => (v == null ? "—" : `${v.toLocaleString("en-IN")} ${v === 1 ? "day" : "days"}`);

/**
 * How deals move through a pipeline (docs/REPORTING.md "Pipeline"): for each stage, the deals that reached it in the
 * range, how many went further, and how long they stayed, next to the open deals there now.
 */
export default async function PipelineReportPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<DateSearch & { pipeline?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const load = startReport(subAccountId, sp, (range) => asUser((tx) => pipelineReport(tx, subAccountId, range, sp.pipeline)));
  await requireModule(subAccountId, "reporting");
  const { data: r, dates } = await load();
  const base = `/s/${subAccountId}/reporting/pipeline`;
  const first = r.stages[0];
  const open = r.stages.reduce((a, s) => ({ deals: a.deals + s.openDeals, value: a.value + s.openValue }), { deals: 0, value: 0 });
  const winRate = first?.reached ? r.won.deals / first.reached : null;
  return (
    <>
      <PageHeader
        title="Pipeline"
        description="How many deals reach each stage, how many move on, and how long they stay."
        eyebrow={<Link href={`/s/${subAccountId}/reporting`} className="hover:text-ink">← Reporting</Link>}
        actions={<div className="flex flex-wrap items-center gap-2"><DateRangePicker value={pickedDates(dates)} /><PrintReportButton /></div>}
      />
      {r.pipelines.length > 1 && (
        <div className="mb-4">
          <PillTabs label="Pipeline" tabs={r.pipelines.map((p) => ({ href: `${base}?${dateRangeQuery(dates)}&pipeline=${p.id}`, label: p.name, on: p.id === r.pipelineId }))} />
        </div>
      )}
      {!r.pipelineId ? (
        <EmptyState title="No pipelines to report on">
          Deals show here once you have a pipeline (and the Opportunities module). <Link href={`/s/${subAccountId}/opportunities`} className="font-medium text-brand hover:underline">Go to Opportunities</Link>
        </EmptyState>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-pipeline-totals="">
            <StatTile label="New deals" value={num(first?.reached ?? 0)} hint={first ? `Reached ${first.name} in the range` : undefined} />
            <StatTile label="Won" value={num(r.won.deals)} hint={r.won.deals ? money(r.won.value) : undefined} />
            <StatTile label="Win rate" value={pct(winRate)} hint="Won ÷ new deals" />
            <StatTile label="Open deals now" value={num(open.deals)} hint={open.deals ? money(open.value) : undefined} />
          </div>
          <Card className="mt-6" data-pipeline-report="">
            <CardHeader
              title="By stage"
              description="Reached: deals that entered the stage in the range. Moved on: those that went to a later stage or were won."
              actions={<Link href={`/s/${subAccountId}/opportunities?pipeline=${r.pipelineId}`} className="text-sm font-medium text-brand hover:underline">Open the board</Link>}
            />
            <CardBody className="p-0">
              <div className="overflow-x-auto">
                <table className={table.table}>
                  <thead className={table.head}>
                    <tr>
                      <th className={table.th}>Stage</th>
                      <th className={`${table.th} text-right`}>Reached</th>
                      <th className={`${table.th} text-right`}>Value</th>
                      <th className={`${table.th} text-right`}>Moved on</th>
                      <th className={`${table.th} text-right`}>Conversion</th>
                      <th className={`${table.th} text-right`}>Avg. time in stage</th>
                      <th className={`${table.th} text-right`}>Open now</th>
                      <th className={`${table.th} text-right`}>Open value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.stages.map((s) => (
                      <tr key={s.stageId} className={table.row} data-pipeline-stage={s.name}>
                        <td className={`${table.td} max-w-xs truncate`} title={s.name}>{s.name}</td>
                        <td className={`${table.td} text-right tabular-nums`}>{num(s.reached)}</td>
                        <td className={`${table.td} text-right tabular-nums`}>{money(s.reachedValue)}</td>
                        <td className={`${table.td} text-right tabular-nums`}>{num(s.movedOn)}</td>
                        <td className={`${table.td} text-right tabular-nums`}>{pct(stageConversion(s))}</td>
                        <td className={`${table.td} text-right tabular-nums`}>{daysText(s.avgDays)}</td>
                        <td className={`${table.td} text-right tabular-nums`}>{num(s.openDeals)}</td>
                        <td className={`${table.td} text-right tabular-nums`}>{money(s.openValue)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardBody>
          </Card>
        </>
      )}
    </>
  );
}
