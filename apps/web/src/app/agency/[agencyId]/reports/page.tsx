import { agencyReport, formatMoney, parseRevenueRange, rangeQuery, REVENUE_DATE_OPTIONS } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { DateRangePicker } from "@/components/date-range-picker";
import { StatTile } from "@/components/charts";
import { PageHeader, table } from "@/components/ui";
import { asUser, startLoading, requireAgencySection } from "@/lib/session";
import { PrintReportButton } from "@/components/print-report-button";

export const metadata = { title: "Reports" };
const num = (v: number) => v.toLocaleString("en-IN");

export default async function AgencyReports({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<{ range?: string; from?: string; to?: string; days?: string; sort?: string }> }) {
  const { agencyId } = await params;
  const sp = await searchParams;
  // Old links used ?days=7|30|90.
  const range = parseRevenueRange(sp);
  // Read-only, under row-level security: both periods start while the access check runs, side by side.
  const current = startLoading(asUser((tx) => agencyReport(tx, agencyId, range)));
  const previous = startLoading(asUser((tx) => agencyReport(tx, agencyId, range.previous)));
  await requireAgencySection(agencyId, "reports");
  const [rows, before] = await Promise.all([current(), previous()]);
  const q = rangeQuery(range);
  const sortKey = (["newContacts", "appointments", "ordersPaid", "revenue", "webinarRegistrations"] as const).find((k) => k === sp.sort) ?? "revenue";
  const sorted = [...rows].sort((a, b) => b[sortKey] - a[sortKey]);
  const sum = (k: (typeof sortKey), list = rows) => list.reduce((s, r) => s + r[k], 0);
  const sortLabels = [["newContacts", "New leads"], ["appointments", "Appointments"], ["ordersPaid", "Sales"], ["revenue", "Revenue"], ["webinarRegistrations", "Webinar sign-ups"]] as const;
  const th = (k: typeof sortKey, label: string) => (
    <th className={table.th}><Link href={`?${q}&sort=${k}`} className={sortKey === k ? "text-ink" : "hover:text-ink"}>{label}{sortKey === k ? " ↓" : ""}</Link></th>
  );
  return (
    <>
      <PageHeader
        title="Reports"
        description={`All your client accounts side by side. ${range.label}, India time; compared with the same length of time before.`}
        actions={<div className="flex flex-wrap items-center gap-3"><Link href={`/agency/${agencyId}/revenue?${q}`} className="text-sm font-medium text-brand hover:underline print:hidden">Your SaaS income</Link><PrintReportButton /></div>}
      />
      <div className="mb-6">
        <DateRangePicker options={REVENUE_DATE_OPTIONS} value={{ range: range.preset, from: range.fromDay, to: range.toDay }} align="start" />
      </div>
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="New leads" value={num(sum("newContacts"))} current={sum("newContacts")} previous={sum("newContacts", before)} />
        <StatTile label="Appointments" value={num(sum("appointments"))} current={sum("appointments")} previous={sum("appointments", before)} />
        <StatTile label="Sales" value={num(sum("ordersPaid"))} current={sum("ordersPaid")} previous={sum("ordersPaid", before)} />
        <StatTile label="Revenue" value={formatMoney(sum("revenue"), "INR")} current={sum("revenue")} previous={sum("revenue", before)} hint="Across clients' own payment accounts" />
      </div>
      {/* On a phone the table is cards with no header to sort by, so the sort links sit above them. */}
      <nav aria-label="Sort clients by" className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted sm:hidden">
        Sort by
        {sortLabels.map(([k, label]) => (
          <Link key={k} href={`?${q}&sort=${k}`} aria-current={sortKey === k ? "true" : undefined} className={sortKey === k ? "font-medium text-ink" : "hover:text-ink"}>{label}{sortKey === k ? " ↓" : ""}</Link>
        ))}
      </nav>
      <div className={table.wrap}>
        <table className={`${table.table} ${table.stack}`}>
          <thead className={table.head}>
            <tr>
              <th className={table.th}>Client account</th>
              {th("newContacts", "New leads")}
              {th("appointments", "Appointments")}
              {th("ordersPaid", "Sales")}
              {th("revenue", "Revenue")}
              {th("webinarRegistrations", "Webinar sign-ups")}
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => (
              <tr data-click-row="" key={r.subAccountId} className={table.row}>
                <td className={table.td} data-main=""><RowLink href={`/s/${r.subAccountId}/reporting`} className="font-medium text-ink hover:underline">{r.name}</RowLink></td>
                <td className={`${table.td} tabular-nums`} data-label="New leads">{num(r.newContacts)}</td>
                <td className={`${table.td} tabular-nums`} data-label="Appointments">{num(r.appointments)}</td>
                <td className={`${table.td} tabular-nums`} data-label="Sales">{num(r.ordersPaid)}</td>
                <td className={`${table.td} tabular-nums`} data-label="Revenue"><Link href={`/s/${r.subAccountId}/payments/revenue?${q}`} className="hover:underline">{formatMoney(r.revenue, "INR")}</Link></td>
                <td className={`${table.td} tabular-nums`} data-label="Webinar sign-ups">{num(r.webinarRegistrations)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
