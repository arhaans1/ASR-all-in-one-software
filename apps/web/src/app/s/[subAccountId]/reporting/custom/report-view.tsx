import { customReportTable, formatMoney, type CustomReportResult } from "@asr/core";
import { DailyBars, RankedBars, StatTile } from "@/components/charts";
import { EmptyState, table } from "@/components/ui";

const TIME = ["day", "week", "month"];

/** A custom report's numbers as its chart: bars, a table or a single number (docs/REPORTING.md "Custom reports"). */
export function ReportView({ result, title }: { result: CustomReportResult; title: string }) {
  const fmt = (v: number) => (result.money ? formatMoney(v, "INR") : v.toLocaleString("en-IN"));
  const d = result.definition;
  if (d.chart === "number" || d.groupBy === "none") {
    return (
      <div className="max-w-xs" data-report-number="">
        <StatTile label={title} value={fmt(result.total)} />
      </div>
    );
  }
  if (!result.rows.length || result.rows.every((r) => r.value === 0)) {
    return <EmptyState title="Nothing in this range">Try a longer range or different filters.</EmptyState>;
  }
  if (d.chart === "table") {
    const [head, ...body] = customReportTable(result);
    return (
      <div className="overflow-x-auto" data-report-table="">
        <table className={table.table}>
          <thead className={table.head}>
            <tr>
              <th className={table.th}>{head![0]}</th>
              <th className={`${table.th} text-right`}>{result.money ? "Value" : "Count"}</th>
            </tr>
          </thead>
          <tbody>
            {result.rows.map((r) => (
              <tr key={r.key} className={table.row}>
                <td className={table.td}>{r.label}</td>
                <td className={`${table.td} text-right tabular-nums`}>{fmt(r.value)}</td>
              </tr>
            ))}
            {body.length > result.rows.length ? (
              <tr className={`${table.row} font-semibold`}>
                <td className={table.td}>Total</td>
                <td className={`${table.td} text-right tabular-nums`}>{fmt(result.total)}</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    );
  }
  if (TIME.includes(d.groupBy)) {
    const labels = new Map(result.rows.map((r) => [r.key, r.label]));
    return (
      <div data-report-bars="">
        <DailyBars points={result.rows.map((r) => ({ day: r.key, value: r.value }))} format={fmt} label={title} xLabel={(k) => labels.get(k) ?? k} />
      </div>
    );
  }
  return (
    <div data-report-bars="">
      <RankedBars rows={result.rows.map((r) => ({ label: r.label, value: r.value }))} format={fmt} />
      {result.truncated ? <p className="mt-2 text-xs text-muted">Showing the top 25.</p> : null}
    </div>
  );
}
