import { APPOINTMENT_DATES, APPOINTMENT_GROUPS, appointmentDate, appointmentGroup, appointmentReport, cancelRate, dateRangeQuery, pickedDates, showRate, type AppointmentDate, type AppointmentGroup } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { StatTile } from "@/components/charts";
import { PillTabs } from "@/components/pill-tabs";
import { PrintReportButton } from "@/components/print-report-button";
import { DateRangePicker } from "@/components/date-range-picker";
import { Card, CardBody, CardHeader, EmptyState, PageHeader, table } from "@/components/ui";
import { startReport, type DateSearch } from "@/lib/report-dates";
import { asUser, requireModule } from "@/lib/session";

export const metadata = { title: "Appointment report" };
const num = (v: number) => v.toLocaleString("en-IN");
const pct = (v: number | null) => (v == null ? "—" : `${(v * 100).toFixed(1)}%`);

/**
 * What happened to the account's appointments (docs/REPORTING.md "Appointments"): upcoming, not marked yet, showed,
 * no-show and cancelled, by calendar, team member or where they were booked from.
 */
export default async function AppointmentReportPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<DateSearch & { date?: string; by?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const date = appointmentDate(sp.date);
  const group = appointmentGroup(sp.by);
  const load = startReport(subAccountId, sp, (range) => asUser((tx) => appointmentReport(tx, subAccountId, range, { date, group })));
  await requireModule(subAccountId, "reporting");
  const { data: r, dates } = await load();
  const base = `/s/${subAccountId}/reporting/appointments`;
  const href = (p: { date?: AppointmentDate; by?: AppointmentGroup }) => `${base}?${dateRangeQuery(dates)}&date=${p.date ?? date}&by=${p.by ?? group}`;
  const t = r.totals;
  return (
    <>
      <PageHeader
        title="Appointments"
        description="What happened to your bookings: who came, who didn't, and what was cancelled."
        eyebrow={<Link href={`/s/${subAccountId}/reporting`} className="hover:text-ink">← Reporting</Link>}
        actions={<div className="flex flex-wrap items-center gap-2"><DateRangePicker value={pickedDates(dates)} /><PrintReportButton /></div>}
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <PillTabs label="Count by" tabs={(Object.keys(APPOINTMENT_DATES) as AppointmentDate[]).map((d) => ({ href: href({ date: d }), label: APPOINTMENT_DATES[d], on: d === date }))} />
        <PillTabs label="Group by" tabs={(Object.keys(APPOINTMENT_GROUPS) as AppointmentGroup[]).map((g) => ({ href: href({ by: g }), label: APPOINTMENT_GROUPS[g], on: g === group }))} />
        <a href={`${base}/export?${dateRangeQuery(dates)}&date=${date}&by=${group}`} className="ml-auto text-sm font-medium text-brand hover:underline">
          Download CSV
        </a>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-appointment-totals="">
        <StatTile label="Appointments" value={num(t.total)} hint={t.upcoming ? `${num(t.upcoming)} still to come` : undefined} />
        <StatTile label="Show rate" value={pct(showRate(t))} hint={`${num(t.showed)} showed · ${num(t.noShow)} no-show`} />
        <StatTile label="Cancelled" value={num(t.cancelled)} hint={t.total ? `${pct(cancelRate(t))} of bookings` : undefined} />
        <StatTile label="Not marked yet" value={num(t.unmarked)} hint={t.unmarked ? "Past bookings with no showed / no-show" : undefined} />
      </div>

      <Card className="mt-6" data-appointment-report="">
        <CardHeader
          title={`By ${APPOINTMENT_GROUPS[group].toLowerCase()}`}
          description={
            date === "scheduled"
              ? "Appointments whose time falls in the range, up to the end of today."
              : "Appointments booked in the range, whenever they take place."
          }
          actions={<Link href={`/s/${subAccountId}/calendars?tab=list`} className="text-sm font-medium text-brand hover:underline">Mark appointments</Link>}
        />
        <CardBody className="p-0">
          {r.rows.length === 0 ? (
            <div className="p-6">
              <EmptyState title="No appointments in this range">Bookings from your calendars show here once they're made.</EmptyState>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className={table.table}>
                <thead className={table.head}>
                  <tr>
                    <th className={table.th}>{APPOINTMENT_GROUPS[group]}</th>
                    <th className={`${table.th} text-right`}>Appointments</th>
                    <th className={`${table.th} text-right`}>Upcoming</th>
                    <th className={`${table.th} text-right`}>Not marked</th>
                    <th className={`${table.th} text-right`}>Showed</th>
                    <th className={`${table.th} text-right`}>No-show</th>
                    <th className={`${table.th} text-right`}>Cancelled</th>
                    <th className={`${table.th} text-right`}>Show rate</th>
                  </tr>
                </thead>
                <tbody>
                  {r.rows.map((x) => (
                    <tr key={x.label} className={table.row} data-appointment-row={x.label}>
                      <td className={`${table.td} max-w-xs truncate`} title={x.label}>{x.label}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{num(x.total)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{num(x.upcoming)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{num(x.unmarked)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{num(x.showed)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{num(x.noShow)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{num(x.cancelled)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{pct(showRate(x))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardBody>
      </Card>
    </>
  );
}
