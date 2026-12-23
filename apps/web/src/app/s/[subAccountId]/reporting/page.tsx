import { attributionModel, canManage, clientReportParallel, formatMoney, goalFilterOptions, listGoals, listMetaAdAccounts, dateRangeQuery, pickedDates, selectionFrom } from "@asr/core";
import { AdsDatePicker } from "@/components/ads-funnel/controls";
import { AdsFunnelStrip } from "@/components/ads-funnel/strip";
import { GoogleAdsStrip } from "@/components/google-ads/strip";
import { loadGoogleAdsFunnel, refreshGoogleAdsInsights } from "@/lib/google-ads";
import { loadAdsFunnel, refreshMetaInsights } from "@/lib/ads-funnel";
import { IntentLink as Link } from "@/components/intent-link";
import { DailyBars, RankedBars, StatTile } from "@/components/charts";
import { PrintReportButton } from "@/components/print-report-button";
import { DateRangePicker } from "@/components/date-range-picker";
import { ReportingTabs } from "@/components/reporting-tabs";
import { Card, CardBody, CardHeader, PageHeader } from "@/components/ui";
import { startReport, type DateSearch } from "@/lib/report-dates";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { GoalsCard } from "./goals-card";

export const metadata = { title: "Reporting" };
const num = (v: number) => v.toLocaleString("en-IN");

export default async function ReportingPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<DateSearch & { ads?: string; since?: string; until?: string; touch?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  // Ads to revenue (docs/META_ADS.md): Meta's stored daily spend with the app's leads, appointments and sales, over the
  // report's dates, or its own (`ads`, `since`, `until`; "Last N days" ends yesterday, as in Ads Manager), and first or last touch.
  const adsRange = selectionFrom({ range: sp.ads ?? sp.range ?? sp.days, since: sp.since ?? sp.from, until: sp.until ?? sp.to });
  const touch = attributionModel(sp.touch);
  // Google Ads and YouTube (docs/GOOGLE_ADS.md "Ads to revenue") follow in the orders' currency Meta's strip found.
  const ads = startLoading(
    Promise.all([
      loadAdsFunnel(subAccountId, adsRange, touch).then(async (meta) => [meta, await loadGoogleAdsFunnel(subAccountId, adsRange, touch, meta.funnel.crm.currency).catch(() => null)] as const),
      asUser((tx) => listMetaAdAccounts(tx, subAccountId)).catch(() => []),
    ]),
  );
  // The report's two halves load side by side, and alongside the access check (which still decides first).
  const report = startReport(subAccountId, sp, (range) => clientReportParallel(asUser, subAccountId, range));
  const goalsList = startLoading(asUser((tx) => listGoals(tx, subAccountId, { archived: true })));
  const ctx = await requireModule(subAccountId, "reporting");
  const canEdit = canManage(ctx.level);
  const [{ data: r, dates }, goals, options, [[adsFunnel, googleFunnel], adAccounts]] = await Promise.all([report(), goalsList(), canEdit ? asUser((tx) => goalFilterOptions(tx, subAccountId)) : null, ads()]);
  // Stale-while-revalidate: the linked accounts the viewer can see (their own read) are refreshed after the page is sent.
  refreshMetaInsights(adAccounts.map((a) => a.id));
  refreshGoogleAdsInsights(googleFunnel?.accountIds ?? []);
  const currency = r.kpis.revenue?.currency ?? "INR";
  const money = (v: number) => formatMoney(v, currency);
  const k = r.kpis;
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "—");
  return (
    <>
      <PageHeader title="Reporting" description="How leads, bookings, sales and follow-up are doing." actions={<div className="flex flex-wrap items-center gap-2"><DateRangePicker value={pickedDates(dates)} /><PrintReportButton /></div>} />
      <ReportingTabs subAccountId={subAccountId} current="overview" />
      <GoalsCard subAccountId={subAccountId} goals={goals} canEdit={canEdit} options={options} />
      <section aria-label="Ads to revenue" className="mb-6" data-reporting-ads="">
        <div className="mb-3">
          <AdsDatePicker selection={adsRange} range="ads" label="Ads date range" prefix="Ads" />
        </div>
        <AdsFunnelStrip funnel={adsFunnel.funnel} touch={touch} range={adsRange} syncedAt={adsFunnel.syncedAt} syncErrors={adsFunnel.syncErrors} noAccounts={!adAccounts.length} />
        {googleFunnel && (googleFunnel.linked || googleFunnel.funnel.spend) ? (
          <div className="mt-4">
            <GoogleAdsStrip google={googleFunnel.funnel} meta={adsFunnel.funnel} syncedAt={googleFunnel.syncedAt} syncErrors={googleFunnel.syncErrors} />
          </div>
        ) : null}
      </section>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-reporting-kpis="">
        <StatTile label="New leads" value={num(k.newContacts)} current={k.newContacts} previous={r.previous.newContacts} />
        <Link href={`/s/${subAccountId}/reporting/appointments?${dateRangeQuery(dates)}`} className="block rounded-xl hover:ring-2 hover:ring-brand/30" data-appointment-report-link="">
          <StatTile label="Appointments booked" value={num(k.appointmentsBooked)} hint={k.appointmentsCompleted + k.noShows ? `${pct(k.noShows, k.appointmentsCompleted + k.noShows)} no-shows` : "Appointment report →"} />
        </Link>
        <StatTile label="Sales" value={num(k.ordersPaid)} current={k.ordersPaid} previous={r.previous.ordersPaid} />
        <StatTile label="Revenue" value={money(k.revenue?.amount ?? 0)} current={k.revenue?.amount ?? 0} previous={r.previous.revenue} />
        <StatTile label="Form submissions" value={num(k.formSubmissions)} />
        <StatTile label="Webinar sign-ups" value={num(k.webinarRegistrations)} hint={k.webinarRegistrations ? `${pct(k.webinarAttended, k.webinarRegistrations)} attended · ${num(k.webinarOfferClicks)} clicked the offer` : undefined} />
        <Link href={`/s/${subAccountId}/reporting/conversations?${dateRangeQuery(dates)}`} className="block rounded-xl hover:ring-2 hover:ring-brand/30" data-conversation-report-link="">
          <StatTile label="Messages sent" value={num(k.messagesSent)} hint={`${num(k.messagesReceived)} ${k.messagesReceived === 1 ? "reply" : "replies"} received · report →`} />
        </Link>
        <StatTile label="Automations completed" value={num(k.automationsCompleted)} />
      </div>
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card><CardHeader title="New leads per day" /><CardBody><DailyBars points={r.leadsByDay} format={num} label="New leads per day" /></CardBody></Card>
        <Card><CardHeader title="Revenue per day" /><CardBody><DailyBars points={r.revenueByDay} format={money} label="Revenue per day" /></CardBody></Card>
        <Card>
          <CardHeader title="Where leads came from" actions={<Link href={`/s/${subAccountId}/reporting/attribution?${dateRangeQuery(dates)}`} className="text-sm font-medium text-brand hover:underline">Attribution report</Link>} />
          <CardBody><RankedBars rows={r.sources.map((s) => ({ label: s.source, value: s.count }))} format={num} />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Open deals by stage" description={r.pipeline ? r.pipeline.pipeline : undefined} actions={<Link href={`/s/${subAccountId}/reporting/pipeline?${dateRangeQuery(dates)}`} className="text-sm font-medium text-brand hover:underline" data-pipeline-report-link="">Pipeline report</Link>} />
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
          <Link key={path} href={`/s/${subAccountId}/reporting/${path}?${dateRangeQuery(dates)}`} className="rounded-full border border-line px-3 py-1.5 font-medium text-ink hover:border-brand hover:text-brand">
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
