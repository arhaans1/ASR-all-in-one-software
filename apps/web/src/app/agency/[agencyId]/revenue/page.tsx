import { agencySaasRevenueParallel, PAUSE_REASONS, parseRevenueRange, rangeQuery, REVENUE_DATE_OPTIONS } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { RankedBars, StatTile } from "@/components/charts";
import { RevenueMonthly, RevenuePlans, RevenueProducts } from "@/components/revenue-sections";
import { DateRangePicker } from "@/components/date-range-picker";
import { Badge, ButtonLink, Card, CardBody, CardHeader, PageHeader, table } from "@/components/ui";
import { asUser, startLoading, requireAgencySection } from "@/lib/session";
import { accountHome } from "@/lib/account-home";

export const metadata = { title: "SaaS income" };
export const dynamic = "force-dynamic";

const DAY = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
const num = (v: number) => v.toLocaleString("en-IN");

/** What the agency earns selling client accounts (products in its own workspace that sell a client plan). */
export default async function AgencyRevenuePage({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<{ range?: string; from?: string; to?: string }> }) {
  const { agencyId } = await params;
  const range = parseRevenueRange(await searchParams);
  // Read-only, under row-level security: starts while the access check runs, its parts side by side.
  const report = startLoading(agencySaasRevenueParallel(asUser, agencyId, range));
  await requireAgencySection(agencyId, "revenue");
  const r = await report();
  const fmt = new Intl.NumberFormat("en-IN", { style: "currency", currency: r.currency, maximumFractionDigits: 0 });
  const money = (paise: number) => fmt.format(paise / 100);
  const base = `/agency/${agencyId}/revenue`;
  const t = r.totals;
  const c = r.clients;
  const p = r.plans;
  const prevLabel = `${DAY.format(range.previous.from)} – ${DAY.format(new Date(range.previous.to.getTime() - 1))}`;

  return (
    <>
      <PageHeader
        eyebrow={<Link href={`/agency/${agencyId}/reports`} className="hover:underline">Reports</Link>}
        title="Your SaaS income"
        description={`What you earn selling client accounts from your own workspace. ${r.range.label}, compared with ${prevLabel}. Amounts include GST; days are India time.`}
        actions={<ButtonLink variant="secondary" href={`${base}/export?${rangeQuery(range)}`} prefetch={false}>Download orders (CSV)</ButtonLink>}
      />
      <div className="mb-6">
        <DateRangePicker options={REVENUE_DATE_OPTIONS} value={{ range: range.preset, from: range.fromDay, to: range.toDay }} align="start" />
      </div>
      {r.otherCurrencies.length ? (
        <p role="status" className="mb-4 rounded-lg border border-line bg-surface-muted px-3 py-2 text-xs text-muted">
          Showing {r.currency} sales. Sales in {r.otherCurrencies.join(", ")} aren&apos;t included in these totals (they are in the CSV).
        </p>
      ) : null}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Client accounts sold" value={num(c.sold)} current={c.sold} previous={c.previousSold} hint="created after a checkout" />
        <StatTile label="Net income" value={money(t.net)} current={t.net} previous={r.previous.net} hint="after refunds" />
        <StatTile label="MRR now" value={money(p.mrr)} hint={`ARR ${money(p.arr)}`} />
        <StatTile label="Expected, next 30 days" value={money(p.expected.d30)} hint={`60 days ${money(p.expected.d60)} · 90 days ${money(p.expected.d90)}`} />
        <StatTile label="Gross sales" value={money(t.gross)} current={t.gross} previous={r.previous.gross} hint={t.gst ? `incl. ${money(t.gst)} GST` : undefined} />
        <StatTile label="One-time sales" value={money(t.oneTime)} current={t.oneTime} previous={r.previous.oneTime} />
        <StatTile label="Recurring payments" value={money(t.recurring)} current={t.recurring} previous={r.previous.recurring} hint={`${num(t.renewals)} renewals`} />
        <StatTile label="Refunds" value={money(t.refunds)} hint={`${num(t.refundCount)} ${t.refundCount === 1 ? "refund" : "refunds"}`} />
      </div>
      {t.gst ? <p className="mt-2 text-xs text-muted">Net of GST and refunds: {money(t.netOfGst)}.</p> : null}

      <h2 className="mt-8 mb-3 text-lg font-semibold text-ink">Client accounts</h2>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Client accounts" value={num(c.total)} hint={`${num(c.new)} new in this period`} />
        <StatTile label="Paying subscriptions" value={num(p.activeSubscriptions)} hint={`${num(c.onSubscription)} accounts linked to a subscription`} />
        <StatTile label="In a free trial" value={num(p.activeTrials)} hint={p.trialMrr ? `+${money(p.trialMrr)} MRR if they convert` : undefined} />
        <StatTile label="Paused" value={num(c.paused)} hint={c.inGrace ? `${num(c.inGrace)} more after their grace period` : undefined} />
        <StatTile label="Cancelled in this period" value={num(p.stopped.cancelled)} hint={p.stopped.churnRate !== null ? `${p.stopped.churnRate}% churn` : undefined} />
        <StatTile label="Lost MRR (churn)" value={money(p.stopped.lostMrr)} />
        <StatTile label="Payment failing" value={num(p.stopped.failing)} hint={p.stopped.atRiskMrr ? `${money(p.stopped.atRiskMrr)} MRR at risk` : undefined} />
        <StatTile label="Instalments still due" value={money(p.pendingInstalments)} hint={`${num(p.instalmentPlans)} instalment ${p.instalmentPlans === 1 ? "plan" : "plans"}`} />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Client accounts by plan" />
          <CardBody>
            <RankedBars rows={r.byPlan.map((x) => ({ label: x.name, value: x.accounts, note: x.paused ? `${num(x.paused)} paused` : undefined }))} format={num} />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Paused accounts" description="Paused accounts are closed to the client's people; your team keeps access." />
          <div className="overflow-x-auto">
            <table className={table.table}>
              <thead className={table.head}>
                <tr>
                  <th className={table.th}>Account</th>
                  <th className={table.th}>Why</th>
                  <th className={table.th}>Since</th>
                </tr>
              </thead>
              <tbody>
                {r.paused.length === 0 ? (
                  <tr><td className={`${table.td} text-muted`} colSpan={3}>No paused accounts.</td></tr>
                ) : (
                  r.paused.map((x) => (
                    <tr key={x.subAccountId} className={table.row}>
                      <td className={table.td}>
                        <Link href={accountHome(x.subAccountId)} className="text-ink hover:underline">{x.name}</Link>
                        {x.plan ? <span className="ml-1 text-xs text-muted">{x.plan}</span> : null}
                      </td>
                      <td className={table.td}>
                        <Badge tone={x.reason === "payment_failed" ? "danger" : "neutral"}>{x.reason ? PAUSE_REASONS[x.reason] : "Paused"}</Badge>
                      </td>
                      <td className={`${table.td} whitespace-nowrap`}>{x.upcoming ? `From ${DAY.format(x.at)}` : DAY.format(x.at)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      <RevenueMonthly r={r} money={money} />
      <RevenueProducts r={r} money={money} roleHint="Each product that sells a client plan." />
      <RevenuePlans r={r} money={money} title="Client plan subscriptions" />
    </>
  );
}
