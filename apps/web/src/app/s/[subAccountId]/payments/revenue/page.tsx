import { parseRevenueRange, rangeQuery, SALES_ROLES, subAccountRevenue } from "@asr/core";
import Link from "next/link";
import { DailyBars, RankedBars, StatTile } from "@/components/charts";
import { RevenueRangePicker } from "@/components/revenue-range-picker";
import { Badge, ButtonLink, Card, CardBody, CardHeader, EmptyState, PageHeader, table } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";

export const metadata = { title: "Revenue" };
export const dynamic = "force-dynamic";

const MONTH = new Intl.DateTimeFormat("en-IN", { month: "short", year: "2-digit", timeZone: "UTC" });
const MONTH_LONG = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
const DAY = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
const num = (v: number) => v.toLocaleString("en-IN");
const monthName = (ym: string) => MONTH.format(new Date(`${ym}-01T00:00:00Z`));

export default async function RevenuePage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ range?: string; from?: string; to?: string }> }) {
  const { subAccountId } = await params;
  await requireModule(subAccountId, "payments");
  const range = parseRevenueRange(await searchParams);
  const r = await asUser((tx) => subAccountRevenue(tx, subAccountId, range));
  const fmt = new Intl.NumberFormat("en-IN", { style: "currency", currency: r.currency, maximumFractionDigits: 0 });
  const money = (paise: number) => fmt.format(paise / 100);
  const base = `/s/${subAccountId}/payments/revenue`;
  const t = r.totals;
  const p = r.plans;
  const prevLabel = `${DAY.format(range.previous.from)} – ${DAY.format(new Date(range.previous.to.getTime() - 1))}`;
  const empty = t.orders === 0 && t.refunds === 0 && p.activeSubscriptions === 0 && p.activeTrials === 0 && p.instalmentPlans === 0;

  return (
    <>
      <PageHeader
        eyebrow={<Link href={`/s/${subAccountId}/payments`} className="hover:underline">Payments</Link>}
        title="Revenue"
        description={`${r.range.label}. Compared with ${prevLabel}. Amounts include GST; days are India time.`}
        actions={<ButtonLink variant="secondary" href={`${base}/export?${rangeQuery(range)}`} prefetch={false}>Download orders (CSV)</ButtonLink>}
      />
      <div className="mb-6">
        <RevenueRangePicker base={base} range={range} />
      </div>
      {r.otherCurrencies.length ? (
        <p role="status" className="mb-4 rounded-lg border border-line bg-surface-muted px-3 py-2 text-xs text-muted">
          Showing {r.currency} sales. Sales in {r.otherCurrencies.join(", ")} aren&apos;t included in these totals (they are in the CSV).
        </p>
      ) : null}

      {empty ? (
        <EmptyState title="No sales in this period">Pick a longer range, or share a checkout link from Payments to start selling.</EmptyState>
      ) : null}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Net revenue" value={money(t.net)} current={t.net} previous={r.previous.net} hint="after refunds" />
        <StatTile label="Gross sales" value={money(t.gross)} current={t.gross} previous={r.previous.gross} hint={t.gst ? `incl. ${money(t.gst)} GST` : undefined} />
        <StatTile label="Refunds" value={money(t.refunds)} hint={`${num(t.refundCount)} ${t.refundCount === 1 ? "refund" : "refunds"}`} />
        <StatTile label="Orders" value={num(t.orders)} current={t.orders} previous={r.previous.orders} hint={t.orders ? `average ${money(t.averageOrder)}` : undefined} />
        <StatTile label="One-time sales" value={money(t.oneTime)} current={t.oneTime} previous={r.previous.oneTime} />
        <StatTile label="Recurring payments" value={money(t.recurring)} current={t.recurring} previous={r.previous.recurring} hint={`${num(t.renewals)} renewals`} />
        <StatTile label="Courses sold" value={num(t.coursesSold)} />
        <StatTile label="Subscriptions sold" value={num(t.subscriptionsSold)} current={t.subscriptionsSold} previous={r.previous.subscriptionsSold} hint={t.firstCharges ? `${money(t.firstCharges)} first payments` : undefined} />
      </div>
      {t.gst ? <p className="mt-2 text-xs text-muted">Net of GST and refunds: {money(t.netOfGst)}.</p> : null}

      <Card className="mt-6">
        <CardHeader title="Month on month" description="Net revenue (sales minus refunds) per month, India time." />
        <CardBody>
          <DailyBars points={r.monthly.map((m) => ({ day: m.month, value: Math.max(0, m.net) }))} format={money} label="Net revenue per month" xLabel={monthName} every={r.monthly.length > 18 ? 3 : r.monthly.length > 12 ? 2 : 1} />
          <div className={`${table.wrap} mt-4`}>
            <table className={table.table}>
              <thead className={table.head}>
                <tr>
                  <th className={table.th}>Month</th>
                  <th className={`${table.th} text-right`}>Orders</th>
                  <th className={`${table.th} text-right`}>One-time</th>
                  <th className={`${table.th} text-right`}>Recurring</th>
                  <th className={`${table.th} text-right`}>Refunds</th>
                  <th className={`${table.th} text-right`}>Net</th>
                </tr>
              </thead>
              <tbody>
                {[...r.monthly].reverse().map((m) => (
                  <tr key={m.month} className={table.row}>
                    <td className={table.td}>{MONTH_LONG.format(new Date(`${m.month}-01T00:00:00Z`))}</td>
                    <td className={`${table.td} text-right tabular-nums`}>{num(m.orders)}</td>
                    <td className={`${table.td} text-right tabular-nums`}>{money(m.oneTime)}</td>
                    <td className={`${table.td} text-right tabular-nums`}>{money(m.recurring)}</td>
                    <td className={`${table.td} text-right tabular-nums text-muted`}>{m.refunds ? `−${money(m.refunds)}` : "—"}</td>
                    <td className={`${table.td} text-right font-medium tabular-nums`}>{money(m.net)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardBody>
      </Card>

      <div className="mt-6 grid gap-6 lg:grid-cols-[2fr_3fr]">
        <Card>
          <CardHeader title="By sales role" description="L1 offers, courses, upsells and order bumps. Set a product's role on the Payments page." />
          <CardBody>
            <RankedBars rows={r.roles.map((x) => ({ label: x.label, value: x.revenue, note: `${num(x.units)} sold${x.refunds ? ` · ${money(x.refunds)} refunded` : ""}` }))} format={money} />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Products" description="Order bumps are their own line. Refunds count against the main product." />
          <div className="overflow-x-auto">
            <table className={table.table}>
              <thead className={table.head}>
                <tr>
                  <th className={table.th}>Product</th>
                  <th className={`${table.th} text-right`}>Sold</th>
                  <th className={`${table.th} text-right`}>Revenue</th>
                  <th className={`${table.th} text-right`}>Refunds</th>
                </tr>
              </thead>
              <tbody>
                {r.products.length === 0 ? (
                  <tr><td className={`${table.td} text-muted`} colSpan={4}>No sales in this period.</td></tr>
                ) : (
                  r.products.map((x, i) => (
                    <tr key={`${x.productId}-${x.role}-${i}`} className={table.row}>
                      <td className={table.td}>
                        <span className="text-ink">{x.name}</span> <Badge>{SALES_ROLES[x.role]}</Badge>
                      </td>
                      <td className={`${table.td} text-right tabular-nums`}>{num(x.units)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{money(x.revenue)}</td>
                      <td className={`${table.td} text-right tabular-nums text-muted`}>{x.refunds ? `−${money(x.refunds)}` : "—"}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      <h2 className="mt-8 mb-3 text-lg font-semibold text-ink">Subscriptions and instalments</h2>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="MRR now" value={money(p.mrr)} hint={`ARR ${money(p.arr)}`} />
        <StatTile label="Active subscriptions" value={num(p.activeSubscriptions)} hint="paying, renewing" />
        <StatTile label="Active trials" value={num(p.activeTrials)} hint={p.trialMrr ? `+${money(p.trialMrr)} MRR if they convert` : undefined} />
        <StatTile label="Instalments still due" value={money(p.pendingInstalments)} hint={`${num(p.instalmentPlans)} instalment ${p.instalmentPlans === 1 ? "plan" : "plans"}`} />
        <StatTile label="Expected, next 30 days" value={money(p.expected.d30)} hint="renewals, trials ending and instalments" />
        <StatTile label="Expected, next 60 days" value={money(p.expected.d60)} />
        <StatTile label="Expected, next 90 days" value={money(p.expected.d90)} />
        <StatTile label="Lost MRR (churn)" value={money(p.stopped.lostMrr)} hint={p.stopped.churnRate !== null ? `${p.stopped.churnRate}% of subscriptions cancelled in this period` : "cancelled in this period"} />
      </div>
      <p className="mt-2 text-xs text-muted">MRR counts subscriptions that will renew (not ones set to cancel at the period end). Expected revenue assumes every charge succeeds; it leaves out failing plans.</p>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Upcoming renewals" description="Charges due in the next 30 days." />
          <div className="overflow-x-auto">
            <table className={table.table}>
              <thead className={table.head}>
                <tr>
                  <th className={table.th}>Date</th>
                  <th className={table.th}>Buyer</th>
                  <th className={table.th}>Product</th>
                  <th className={`${table.th} text-right`}>Amount</th>
                </tr>
              </thead>
              <tbody>
                {p.renewals.length === 0 ? (
                  <tr><td className={`${table.td} text-muted`} colSpan={4}>Nothing due in the next 30 days.</td></tr>
                ) : (
                  p.renewals.slice(0, 200).map((x) => (
                    <tr key={x.subscriptionId} className={table.row}>
                      <td className={`${table.td} whitespace-nowrap`}>{DAY.format(x.at)}</td>
                      <td className={table.td}>
                        {x.contactId ? <Link href={`/s/${subAccountId}/contacts/${x.contactId}`} className="text-ink hover:underline">{x.buyer}</Link> : x.buyer}
                      </td>
                      <td className={table.td}>
                        {x.product} {x.kind !== "renewal" ? <Badge tone={x.kind === "trial ends" ? "brand" : "neutral"}>{x.kind === "trial ends" ? "Trial ends" : "Instalment"}</Badge> : null}
                      </td>
                      <td className={`${table.td} text-right tabular-nums`}>{money(x.amount)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Card>
        <Card>
          <CardHeader
            title="Stopped and failing"
            description={`${num(p.stopped.cancelled)} cancelled and ${num(p.stopped.completed)} finished instalment plans in this period. ${num(p.stopped.failing)} failing now${p.stopped.atRiskMrr ? ` (${money(p.stopped.atRiskMrr)} MRR at risk)` : ""}.`}
          />
          <div className="overflow-x-auto">
            <table className={table.table}>
              <thead className={table.head}>
                <tr>
                  <th className={table.th}>Buyer</th>
                  <th className={table.th}>Product</th>
                  <th className={table.th}>Status</th>
                  <th className={`${table.th} text-right`}>MRR</th>
                </tr>
              </thead>
              <tbody>
                {p.stopped.rows.length === 0 ? (
                  <tr><td className={`${table.td} text-muted`} colSpan={4}>None in this period.</td></tr>
                ) : (
                  p.stopped.rows.slice(0, 200).map((x) => (
                    <tr key={x.subscriptionId} className={table.row}>
                      <td className={table.td}>
                        {x.contactId ? <Link href={`/s/${subAccountId}/contacts/${x.contactId}`} className="text-ink hover:underline">{x.buyer}</Link> : x.buyer}
                      </td>
                      <td className={table.td}>{x.product}</td>
                      <td className={table.td}>
                        <Badge tone={x.why === "Cancelled" ? "neutral" : "danger"}>{x.why}</Badge>
                        {x.at ? <span className="ml-1 text-xs text-muted">{DAY.format(x.at)}</span> : null}
                      </td>
                      <td className={`${table.td} text-right tabular-nums`}>{x.monthly ? money(x.monthly) : "—"}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
    </>
  );
}
