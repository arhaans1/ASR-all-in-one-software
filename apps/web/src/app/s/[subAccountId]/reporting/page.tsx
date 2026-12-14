import { canManage, clientReportParallel, formatMoney, goalFilterOptions, listGoals, reportDays } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { DailyBars, RankedBars, StatTile } from "@/components/charts";
import { PrintReportButton } from "@/components/print-report-button";
import { RangeTabs } from "@/components/range-tabs";
import { Card, CardBody, CardHeader, PageHeader } from "@/components/ui";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { GoalsCard } from "./goals-card";

export const metadata = { title: "Reporting" };
const num = (v: number) => v.toLocaleString("en-IN");

export default async function ReportingPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ days?: string }> }) {
  const { subAccountId } = await params;
  const days = reportDays((await searchParams).days);
  // The report's two halves load side by side, and alongside the access check (which still decides first).
  const report = startLoading(clientReportParallel(asUser, subAccountId, days));
  const goalsList = startLoading(asUser((tx) => listGoals(tx, subAccountId, { archived: true })));
  const ctx = await requireModule(subAccountId, "reporting");
  const canEdit = canManage(ctx.level);
  const [r, goals, options] = await Promise.all([report(), goalsList(), canEdit ? asUser((tx) => goalFilterOptions(tx, subAccountId)) : null]);
  const currency = r.kpis.revenue?.currency ?? "INR";
  const money = (v: number) => formatMoney(v, currency);
  const k = r.kpis;
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "—");
  return (
    <>
      <PageHeader title="Reporting" description="How leads, bookings, sales and follow-up are doing." actions={<div className="flex flex-wrap items-center gap-2"><RangeTabs base={`/s/${subAccountId}/reporting`} days={days} /><PrintReportButton /></div>} />
      <GoalsCard subAccountId={subAccountId} goals={goals} canEdit={canEdit} options={options} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="New leads" value={num(k.newContacts)} current={k.newContacts} previous={r.previous.newContacts} />
        <Link href={`/s/${subAccountId}/reporting/appointments?days=${days}`} className="block rounded-xl hover:ring-2 hover:ring-brand/30" data-appointment-report-link="">
          <StatTile label="Appointments booked" value={num(k.appointmentsBooked)} hint={k.appointmentsCompleted + k.noShows ? `${pct(k.noShows, k.appointmentsCompleted + k.noShows)} no-shows` : "Appointment report →"} />
        </Link>
        <StatTile label="Sales" value={num(k.ordersPaid)} current={k.ordersPaid} previous={r.previous.ordersPaid} />
        <StatTile label="Revenue" value={money(k.revenue?.amount ?? 0)} current={k.revenue?.amount ?? 0} previous={r.previous.revenue} />
        <StatTile label="Form submissions" value={num(k.formSubmissions)} />
        <StatTile label="Webinar sign-ups" value={num(k.webinarRegistrations)} hint={k.webinarRegistrations ? `${pct(k.webinarAttended, k.webinarRegistrations)} attended · ${num(k.webinarOfferClicks)} clicked the offer` : undefined} />
        <Link href={`/s/${subAccountId}/reporting/conversations?days=${days}`} className="block rounded-xl hover:ring-2 hover:ring-brand/30" data-conversation-report-link="">
          <StatTile label="Messages sent" value={num(k.messagesSent)} hint={`${num(k.messagesReceived)} ${k.messagesReceived === 1 ? "reply" : "replies"} received · report →`} />
        </Link>
        <StatTile label="Automations completed" value={num(k.automationsCompleted)} />
      </div>
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card><CardHeader title="New leads per day" /><CardBody><DailyBars points={r.leadsByDay} format={num} label="New leads per day" /></CardBody></Card>
        <Card><CardHeader title="Revenue per day" /><CardBody><DailyBars points={r.revenueByDay} format={money} label="Revenue per day" /></CardBody></Card>
        <Card>
          <CardHeader title="Where leads came from" actions={<Link href={`/s/${subAccountId}/reporting/attribution?days=${days}`} className="text-sm font-medium text-brand hover:underline">Attribution report</Link>} />
          <CardBody><RankedBars rows={r.sources.map((s) => ({ label: s.source, value: s.count }))} format={num} />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Open deals by stage" description={r.pipeline ? r.pipeline.pipeline : undefined} actions={<Link href={`/s/${subAccountId}/reporting/pipeline?days=${days}`} className="text-sm font-medium text-brand hover:underline" data-pipeline-report-link="">Pipeline report</Link>} />
          <CardBody>
            <RankedBars rows={(r.pipeline?.stages ?? []).map((s) => ({ label: s.stage, value: s.value, note: `${s.deals} ${s.deals === 1 ? "deal" : "deals"}` }))} format={(v) => formatMoney(v * 100, "INR")} />
          </CardBody>
        </Card>
      </div>
      <nav aria-label="Reports" className="mt-6 flex flex-wrap gap-2 text-sm print:hidden" data-report-links="">
        {(
          [
            ["attribution", "Attribution"],
            ["appointments", "Appointments"],
            ["pipeline", "Pipeline"],
            ["conversations", "Conversations"],
            ["emails", "Emails"],
            ["team", "Team"],
          ] as const
        ).map(([path, label]) => (
          <Link key={path} href={`/s/${subAccountId}/reporting/${path}?days=${days}`} className="rounded-full border border-line px-3 py-1.5 font-medium text-ink hover:border-brand hover:text-brand">
            {label} report
          </Link>
        ))}
        <Link href={`/s/${subAccountId}/reporting/custom`} className="rounded-full border border-line px-3 py-1.5 font-medium text-ink hover:border-brand hover:text-brand">
          Custom reports
        </Link>
      </nav>
    </>
  );
}
