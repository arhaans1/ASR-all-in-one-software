import {
  CUSTOM_REPORT_MEASURES,
  CUSTOM_REPORT_SOURCES,
  customReportGroupLabel,
  customReportOptions,
  customReportQuery,
  customReportShare,
  customReportSourcesFor,
  formatMoney,
  parseCustomReport,
  REPORT_RANGES,
  runCustomReport,
  type CustomReportInput,
  type ReportDays,
} from "@asr/core";
import Link from "next/link";
import type { ReactNode } from "react";
import { DailyBars, RankedBars, StatTile } from "@/components/charts";
import { Card, CardBody, CardHeader, EmptyState, PageHeader, buttonClass, table } from "@/components/ui";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { CopyReportLink, ReportControls } from "./controls";

export const metadata = { title: "Custom report" };
const num = (v: number) => v.toLocaleString("en-IN");
const SHORT_DAY = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const SHORT_MONTH = new Intl.DateTimeFormat("en-IN", { month: "short", timeZone: "UTC" });

/**
 * Custom reports (docs/REPORTING.md "Custom reports"): a data source, a measure and a grouping, all in the URL, so a
 * report is saved by bookmarking or sharing its link. Only sources whose module the person can open are offered, and
 * the numbers are read as them (RLS).
 */
export default async function CustomReportPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { subAccountId } = await params;
  const requested = parseCustomReport(await searchParams);
  // Start the report while the access check runs (RLS applies); it's only used if the source turns out to be allowed.
  const early = startLoading(asUser((tx) => runCustomReport(tx, subAccountId, requested)));
  const ctx = await requireModule(subAccountId, "reporting");
  const sources = customReportSourcesFor(ctx);
  const base = `/s/${subAccountId}/reporting/custom`;
  const header = (actions?: ReactNode) => (
    <PageHeader
      title="Custom report"
      description="Pick the data, what to measure and how to group it. The link keeps your choices, so bookmark it or share it with your team."
      eyebrow={<Link href={`/s/${subAccountId}/reporting`} className="hover:text-ink">← Reporting</Link>}
      actions={actions}
    />
  );
  if (!sources.length) {
    return (
      <>
        {header()}
        <EmptyState title="Nothing to report on yet">Custom reports use Contacts, Opportunities, Payments, Calendars or Pages &amp; websites. Ask an admin to give you one of them.</EmptyState>
      </>
    );
  }
  const input: CustomReportInput = sources.includes(requested.source) ? requested : parseCustomReport({ ...requested, source: sources[0] });
  const r = input === requested ? await early() : await asUser((tx) => runCustomReport(tx, subAccountId, input));
  const query = customReportQuery(r.input);
  const options = customReportOptions(r.input.source);
  const money = r.currency;
  const fmt = (v: number) => (money ? formatMoney(v, money) : num(v));
  const groupLabel = customReportGroupLabel(r.input.source, r.input.by);
  const sourceLabel = CUSTOM_REPORT_SOURCES[r.input.source].label;
  const range = REPORT_RANGES[r.input.days as ReportDays];
  const pct = (v: number) => {
    const s = customReportShare(r, v);
    return s == null ? "—" : `${(s * 100).toFixed(1)}%`;
  };
  const xLabel = (key: string) => {
    const d = new Date(`${key}T00:00:00Z`);
    return r.input.by === "month" ? SHORT_MONTH.format(d) : SHORT_DAY.format(d);
  };
  return (
    <>
      {header(
        <>
          <CopyReportLink path={`${base}?${query}`} />
          <a href={`${base}/export?${query}`} className={buttonClass("secondary", "sm")} data-custom-report-csv="">
            Download CSV
          </a>
        </>,
      )}
      <ReportControls
        key={query}
        sources={sources.map((s) => ({ key: s, label: CUSTOM_REPORT_SOURCES[s].label }))}
        measures={options.measures}
        groups={options.groups}
        ranges={(Object.keys(REPORT_RANGES) as unknown as ReportDays[]).map((d) => ({ key: String(d), label: REPORT_RANGES[d] }))}
        value={{ source: r.input.source, measure: r.measure, by: r.input.by, days: String(r.input.days), tag: r.input.tag ?? "" }}
      />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-custom-report-total="">
        <StatTile label={r.measure === "count" ? sourceLabel : CUSTOM_REPORT_MEASURES[r.measure]} value={fmt(r.total)} hint={`${range}${r.input.tag ? ` · tagged “${r.input.tag}”` : ""}`} />
        {money ? <StatTile label="Records" value={num(r.count)} hint={sourceLabel} /> : null}
      </div>

      {r.count === 0 ? (
        <EmptyState className="mt-6" title="No data in this range">
          Nothing matches these choices yet. Try a longer range{r.input.tag ? " or clear the tag" : ""}.
        </EmptyState>
      ) : (
        <div className={r.kind === "date" ? "mt-6 grid gap-6" : "mt-6 grid gap-6 lg:grid-cols-2 lg:items-start"}>
          <Card>
            <CardHeader title={`${CUSTOM_REPORT_MEASURES[r.measure]} by ${groupLabel.toLowerCase()}`} description={sourceLabel} />
            <CardBody>
              {r.kind === "date" ? (
                <DailyBars points={r.rows.map((x) => ({ day: x.key, value: x.value }))} format={fmt} label={`${CUSTOM_REPORT_MEASURES[r.measure]} by ${groupLabel.toLowerCase()}`} xLabel={r.input.by === "day" ? undefined : xLabel} every={r.input.by === "day" ? undefined : r.rows.length > 8 ? 4 : 1} />
              ) : (
                <RankedBars rows={r.rows.map((x) => ({ label: x.label, value: x.value, note: money ? `${num(x.count)}` : undefined }))} format={fmt} />
              )}
              {r.input.by === "tag" ? <p className="mt-3 text-xs text-muted">A contact with several tags counts once under each tag, so shares can add up to more than 100%.</p> : null}
            </CardBody>
          </Card>
          <Card data-custom-report="">
            <CardHeader title="Table" description={r.kind === "category" && r.rows.some((x) => x.key === "__other__") ? "The 49 biggest, the rest as Other." : undefined} />
            <CardBody className="p-0">
              <div className="overflow-x-auto">
                <table className={table.table}>
                  <thead className={table.head}>
                    <tr>
                      <th className={table.th}>{groupLabel}</th>
                      <th className={`${table.th} text-right`}>{CUSTOM_REPORT_MEASURES[r.measure]}</th>
                      <th className={`${table.th} text-right`}>Share</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.rows.map((x) => (
                      <tr key={x.key} className={table.row} data-custom-report-row={x.label}>
                        <td className={`${table.td} max-w-[12rem] truncate sm:max-w-xs`} title={x.label}>{x.label}</td>
                        <td className={`${table.td} text-right tabular-nums`}>{fmt(x.value)}</td>
                        <td className={`${table.td} text-right tabular-nums text-muted`}>{pct(x.value)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-line font-medium">
                      <td className={table.td}>Total</td>
                      <td className={`${table.td} text-right tabular-nums`}>{fmt(r.total)}</td>
                      <td className={table.td} />
                    </tr>
                  </tfoot>
                </table>
              </div>
            </CardBody>
          </Card>
        </div>
      )}
    </>
  );
}
