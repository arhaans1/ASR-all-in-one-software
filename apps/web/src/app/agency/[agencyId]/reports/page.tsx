import { agencyReport, formatMoney, reportDays } from "@asr/core";
import Link from "next/link";
import { RangeTabs } from "@/components/range-tabs";
import { StatTile } from "@/components/charts";
import { PageHeader, table } from "@/components/ui";
import { asUser, requireAgency } from "@/lib/session";

export const metadata = { title: "Reports" };
const num = (v: number) => v.toLocaleString("en-IN");

export default async function AgencyReports({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<{ days?: string; sort?: string }> }) {
  const { agencyId } = await params;
  const sp = await searchParams;
  const days = reportDays(sp.days);
  await requireAgency(agencyId);
  const rows = await asUser((tx) => agencyReport(tx, agencyId, days));
  const sortKey = (["newContacts", "appointments", "ordersPaid", "revenue", "webinarRegistrations"] as const).find((k) => k === sp.sort) ?? "revenue";
  const sorted = [...rows].sort((a, b) => b[sortKey] - a[sortKey]);
  const sum = (k: (typeof sortKey)) => rows.reduce((s, r) => s + r[k], 0);
  const th = (k: typeof sortKey, label: string) => (
    <th className={table.th}><Link href={`?days=${days}&sort=${k}`} className={sortKey === k ? "text-ink" : "hover:text-ink"}>{label}{sortKey === k ? " ↓" : ""}</Link></th>
  );
  return (
    <>
      <PageHeader title="Reports" description="All your client accounts side by side." actions={<RangeTabs base={`/agency/${agencyId}/reports`} days={days} />} />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="New leads" value={num(sum("newContacts"))} />
        <StatTile label="Appointments" value={num(sum("appointments"))} />
        <StatTile label="Sales" value={num(sum("ordersPaid"))} />
        <StatTile label="Revenue" value={formatMoney(sum("revenue"), "INR")} hint="Across clients' own payment accounts" />
      </div>
      <div className={table.wrap}>
        <table className={table.table}>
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
              <tr key={r.subAccountId} className={table.row}>
                <td className={table.td}><Link href={`/s/${r.subAccountId}/reporting?days=${days}`} className="font-medium text-ink hover:underline">{r.name}</Link></td>
                <td className={`${table.td} tabular-nums`}>{num(r.newContacts)}</td>
                <td className={`${table.td} tabular-nums`}>{num(r.appointments)}</td>
                <td className={`${table.td} tabular-nums`}>{num(r.ordersPaid)}</td>
                <td className={`${table.td} tabular-nums`}>{formatMoney(r.revenue, "INR")}</td>
                <td className={`${table.td} tabular-nums`}>{num(r.webinarRegistrations)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
