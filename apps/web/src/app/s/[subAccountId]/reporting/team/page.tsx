import { canManage, formatMoney, replyTime, dateRangeQuery, pickedDates, teamReport, teamShowRate, visibleModules } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { StatTile } from "@/components/charts";
import { PrintReportButton } from "@/components/print-report-button";
import { DateRangePicker } from "@/components/date-range-picker";
import { Card, CardBody, CardHeader, EmptyState, PageHeader, table } from "@/components/ui";
import { startReport, type DateSearch } from "@/lib/report-dates";
import { asUser, requireModule } from "@/lib/session";

export const metadata = { title: "Team report" };
const num = (v: number) => v.toLocaleString("en-IN");
const pct = (v: number | null) => (v == null ? "—" : `${(v * 100).toFixed(0)}%`);
const money = (rupees: number) => formatMoney(Math.round(rupees * 100), "INR");

/**
 * What each team member did (docs/REPORTING.md "Team"; GHL's agent reporting): messages and first replies, appointments,
 * deals won and lost, tasks done and overdue. Columns follow the modules the person can see.
 */
export default async function TeamReportPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<DateSearch> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "reporting");
  const load = startReport(subAccountId, await searchParams, (range) => asUser((tx) => teamReport(tx, { agencyId: ctx.agency.id, subAccountId }, range)));
  const sees = (key: string) => canManage(ctx.level) || visibleModules(ctx.level, ctx.modules).some((m) => m.key === key);
  const show = { inbox: sees("conversations"), appts: sees("calendars"), deals: sees("opportunities"), tasks: sees("contacts") };
  const { data: r, dates } = await load();
  const base = `/s/${subAccountId}/reporting/team`;
  const t = r.totals;
  const th = `${table.th} text-right`;
  const td = `${table.td} text-right tabular-nums`;
  return (
    <>
      <PageHeader
        title="Team"
        description="What each team member did: replies, appointments, deals and tasks."
        eyebrow={<Link href={`/s/${subAccountId}/reporting`} className="hover:text-ink">← Reporting</Link>}
        actions={<div className="flex flex-wrap items-center gap-2"><DateRangePicker value={pickedDates(dates)} /><PrintReportButton /></div>}
      />
      <div className="mb-4 flex">
        <a href={`${base}/export?${dateRangeQuery(dates)}`} className="ml-auto text-sm font-medium text-brand hover:underline">
          Download CSV
        </a>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-team-totals="">
        {show.inbox ? <StatTile label="First replies" value={num(t.firstReplies)} hint={`Median ${replyTime(t.medianReplySeconds)}`} /> : null}
        {show.appts ? <StatTile label="Show rate" value={pct(teamShowRate(t))} hint={`${num(t.showed)} showed · ${num(t.noShow)} no-show`} /> : null}
        {show.deals ? <StatTile label="Deals won" value={num(t.dealsWon)} hint={money(t.wonValue)} /> : null}
        {show.tasks ? <StatTile label="Tasks done" value={num(t.tasksDone)} hint={t.tasksOverdue ? `${num(t.tasksOverdue)} overdue now` : "None overdue"} /> : null}
      </div>

      <Card className="mt-6" data-team-report="">
        <CardHeader title="By team member" description="Messages, replies, appointments, deals and finished tasks in the range. Overdue tasks are as of now." />
        <CardBody className="p-0">
          {r.rows.length === 0 ? (
            <div className="p-6">
              <EmptyState title="No team members yet">Invite your team in Settings → Team.</EmptyState>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className={table.table}>
                <thead className={table.head}>
                  <tr>
                    <th className={table.th}>Team member</th>
                    {show.inbox ? (
                      <>
                        <th className={th}>Messages sent</th>
                        <th className={th}>First replies</th>
                        <th className={th}>Median first reply</th>
                      </>
                    ) : null}
                    {show.appts ? (
                      <>
                        <th className={th}>Appointments</th>
                        <th className={th}>Show rate</th>
                      </>
                    ) : null}
                    {show.deals ? (
                      <>
                        <th className={th}>Deals won</th>
                        <th className={th}>Won value</th>
                        <th className={th}>Deals lost</th>
                      </>
                    ) : null}
                    {show.tasks ? (
                      <>
                        <th className={th}>Tasks done</th>
                        <th className={th}>Overdue now</th>
                      </>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {r.rows.map((x) => (
                    <tr key={x.userId ?? "former"} className={table.row} data-team-row={x.label}>
                      <td className={`${table.td} max-w-xs truncate`} title={x.label}>{x.label}</td>
                      {show.inbox ? (
                        <>
                          <td className={td}>{num(x.sent)}</td>
                          <td className={td}>{num(x.firstReplies)}</td>
                          <td className={td}>{replyTime(x.medianReplySeconds)}</td>
                        </>
                      ) : null}
                      {show.appts ? (
                        <>
                          <td className={td}>{num(x.appointments)}</td>
                          <td className={td} title={`${x.showed} showed, ${x.noShow} no-show`}>{pct(teamShowRate(x))}</td>
                        </>
                      ) : null}
                      {show.deals ? (
                        <>
                          <td className={td}>{num(x.dealsWon)}</td>
                          <td className={td}>{money(x.wonValue)}</td>
                          <td className={td}>{num(x.dealsLost)}</td>
                        </>
                      ) : null}
                      {show.tasks ? (
                        <>
                          <td className={td}>{num(x.tasksDone)}</td>
                          <td className={td}>{x.tasksOverdue ? <span className="font-medium text-red-600 dark:text-red-400">{num(x.tasksOverdue)}</span> : "0"}</td>
                        </>
                      ) : null}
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
