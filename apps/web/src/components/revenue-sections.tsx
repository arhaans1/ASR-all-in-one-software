import { SALES_ROLES, type SubAccountRevenue } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { DailyBars, RankedBars, StatTile } from "./charts";
import { Badge, Card, CardBody, CardHeader, table } from "./ui";

/** Sections shared by the revenue reports (a client account's, and the agency's SaaS income). */

const MONTH = new Intl.DateTimeFormat("en-IN", { month: "short", year: "2-digit", timeZone: "UTC" });
const MONTH_LONG = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
const DAY = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
const num = (v: number) => v.toLocaleString("en-IN");
const monthName = (ym: string) => MONTH.format(new Date(`${ym}-01T00:00:00Z`));

type Money = (paise: number) => string;

export function RevenueMonthly({ r, money }: { r: Pick<SubAccountRevenue, "monthly">; money: Money }) {
  return (
  <Card className="mt-6">
    <CardHeader title="Month on month" description="Net revenue (sales minus refunds) per month, India time." />
    <CardBody>
      <DailyBars points={r.monthly.map((m) => ({ day: m.month, value: Math.max(0, m.net) }))} format={money} label="Net revenue per month" xLabel={monthName} every={r.monthly.length > 18 ? 3 : r.monthly.length > 12 ? 2 : 1} />
      <div className={`${table.wrap} mt-4`}>
        <table className={`${table.table} ${table.stack}`}>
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
                <td className={`${table.td} font-medium`} data-main="">{MONTH_LONG.format(new Date(`${m.month}-01T00:00:00Z`))}</td>
                <td className={`${table.td} text-right tabular-nums`} data-label="Orders">{num(m.orders)}</td>
                <td className={`${table.td} text-right tabular-nums`} data-label="One-time">{money(m.oneTime)}</td>
                <td className={`${table.td} text-right tabular-nums`} data-label="Recurring">{money(m.recurring)}</td>
                <td className={`${table.td} text-right tabular-nums text-muted`} data-label="Refunds">{m.refunds ? `−${money(m.refunds)}` : "—"}</td>
                <td className={`${table.td} text-right font-medium tabular-nums`} data-actions="">{money(m.net)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </CardBody>
  </Card>
  );
}

export function RevenueProducts({ r, money, roleHint }: { r: Pick<SubAccountRevenue, "roles" | "products">; money: Money; roleHint: string }) {
  return (
  <div className="mt-6 grid gap-6 lg:grid-cols-[2fr_3fr]">
    <Card>
      <CardHeader title="By sales role" description={roleHint} />
      <CardBody>
        <RankedBars rows={r.roles.map((x) => ({ label: x.label, value: x.revenue, note: `${num(x.units)} sold${x.refunds ? ` · ${money(x.refunds)} refunded` : ""}` }))} format={money} />
      </CardBody>
    </Card>
    <Card>
      <CardHeader title="Products" description="Order bumps are their own line. Refunds count against the main product." />
      <div className="overflow-x-auto">
        <table className={`${table.table} ${table.stack}`}>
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
                  <td className={table.td} data-main="">
                    <span className="text-ink">{x.name}</span> <Badge>{SALES_ROLES[x.role]}</Badge>
                  </td>
                  <td className={`${table.td} text-right tabular-nums`} data-label="Sold">{num(x.units)}</td>
                  <td className={`${table.td} text-right tabular-nums`} data-label="Revenue">{money(x.revenue)}</td>
                  <td className={`${table.td} text-right tabular-nums text-muted`} data-label="Refunds">{x.refunds ? `−${money(x.refunds)}` : "—"}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </Card>
  </div>
  );
}

/** `tiles={false}`: the page already shows MRR, expected revenue and lost MRR above (platform revenue), so only the lists. */
export function RevenuePlans({ r, money, contactHref, title = "Subscriptions and instalments", tiles = true }: { r: Pick<SubAccountRevenue, "plans">; money: Money; contactHref?: (contactId: string) => string; title?: string; tiles?: boolean }) {
  const p = r.plans;
  return (
    <>
  <h2 className="mt-8 mb-3 text-lg font-semibold text-ink">{title}</h2>
  {tiles ? (
  <>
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
  </>
  ) : null}

  <div className={tiles ? "mt-6 grid gap-6 lg:grid-cols-2" : "grid gap-6 lg:grid-cols-2"}>
    <Card>
      <CardHeader title="Upcoming renewals" description="Charges due in the next 30 days." />
      <div className="overflow-x-auto">
        <table className={`${table.table} ${table.stack}`}>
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
                  <td className={`${table.td} whitespace-nowrap`} data-label="Date">{DAY.format(x.at)}</td>
                  <td className={table.td} data-main="">
                    {x.contactId && contactHref ? <Link href={contactHref(x.contactId)} className="text-ink hover:underline">{x.buyer}</Link> : x.buyer}
                  </td>
                  <td className={table.td} data-label="Product">
                    {x.product} {x.kind !== "renewal" ? <Badge tone={x.kind === "trial ends" ? "brand" : "neutral"}>{x.kind === "trial ends" ? "Trial ends" : "Instalment"}</Badge> : null}
                  </td>
                  <td className={`${table.td} text-right tabular-nums`} data-actions="">{money(x.amount)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </Card>
    <Card>
      <CardHeader
        title="Stopped, paused and failing"
        description={`${num(p.stopped.cancelled)} cancelled and ${num(p.stopped.completed)} finished instalment plans in this period. ${num(p.stopped.failing)} failing now${p.stopped.atRiskMrr ? ` (${money(p.stopped.atRiskMrr)} MRR at risk)` : ""}.${p.stopped.paused ? ` ${num(p.stopped.paused)} paused (${money(p.stopped.pausedMrr)} MRR on hold).` : ""}`}
      />
      <div className="overflow-x-auto">
        <table className={`${table.table} ${table.stack}`}>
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
                  <td className={table.td} data-main="">
                    {x.contactId && contactHref ? <Link href={contactHref(x.contactId)} className="text-ink hover:underline">{x.buyer}</Link> : x.buyer}
                  </td>
                  <td className={table.td} data-label="Product">{x.product}</td>
                  <td className={table.td} data-label="Status">
                    <Badge tone={x.why === "Cancelled" ? "neutral" : x.why === "Paused" ? "warning" : "danger"}>{x.why}</Badge>
                    {x.at ? <span className="ml-1 text-xs text-muted">{DAY.format(x.at)}</span> : null}
                  </td>
                  <td className={`${table.td} text-right tabular-nums`} data-label="MRR">{x.monthly ? money(x.monthly) : "—"}</td>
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
