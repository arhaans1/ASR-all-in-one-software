import { isPlatformOwner, parseRevenueRange, platformRevenueParallel, rangeQuery, REVENUE_DATE_OPTIONS } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { DailyBars, RankedBars, StatTile } from "@/components/charts";
import { DateRangePicker } from "@/components/date-range-picker";
import { RevenuePlans } from "@/components/revenue-sections";
import { AppShell } from "@/components/shell/app-shell";
import { ButtonLink, Card, CardBody, CardHeader, PageHeader, table } from "@/components/ui";
import { asSuperAdmin, asUser } from "@/lib/session";

export const metadata = { title: "Platform revenue" };
export const dynamic = "force-dynamic";

const fmt = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const money = (paise: number) => fmt.format(paise / 100);
const num = (v: number) => v.toLocaleString("en-IN");
const MONTH = new Intl.DateTimeFormat("en-IN", { month: "short", year: "2-digit", timeZone: "UTC" });
const MONTH_LONG = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
const DAY = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
const PLAN_NAMES: Record<string, string> = { free: "Free", starter: "Starter", pro: "Pro", unlimited: "Unlimited" };

/** The platform owner's view of ASR's income from agencies. */
export default async function PlatformRevenuePage({ searchParams }: { searchParams: Promise<{ range?: string; from?: string; to?: string }> }) {
  const range = parseRevenueRange(await searchParams);
  // Only the platform owner gets a page, and for anyone else the report's queries don't run. Then its parts run side by side.
  if (!(await asSuperAdmin((tx) => isPlatformOwner(tx)))) notFound();
  const r = await platformRevenueParallel(asUser, range);
  const t = r.totals;
  const s = r.subscriptions;
  const p = r.plans;
  const prevLabel = `${DAY.format(range.previous.from)} – ${DAY.format(new Date(range.previous.to.getTime() - 1))}`;

  return (
    <AppShell sections="home" current={{ name: "ASR All-in-One", subtitle: "Super admin" }} currentHref="/admin">
      <Link href="/admin" className="mb-4 inline-block text-sm text-muted hover:underline">← All agencies</Link>
      <PageHeader
        title="Platform revenue"
        description={`What agencies pay ASR. ${r.range.label}, compared with ${prevLabel}. Billing amounts come from ASR's invoices and include GST; days are India time.`}
        actions={<ButtonLink variant="secondary" href={`/admin/revenue/export?${rangeQuery(range)}`} prefetch={false}>Download invoices (CSV)</ButtonLink>}
      />
      <div className="mb-6">
        <DateRangePicker options={REVENUE_DATE_OPTIONS} value={{ range: range.preset, from: range.fromDay, to: range.toDay }} align="start" />
      </div>
      {r.unpriced.length ? (
        <p role="status" className="mb-4 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-ink">
          No price yet for {r.unpriced.map((x) => PLAN_NAMES[x] ?? x).join(" and ")}: MRR counts those plans as ₹0 until their first invoice, or until PLATFORM_PLAN_PRICES is set.
        </p>
      ) : null}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="New agencies" value={num(r.agencies.new)} current={r.agencies.new} previous={r.agencies.previousNew} hint={`signed up in this period · ${num(t.firstPayments)} paid · ${num(r.agencies.total)} in all`} />
        <StatTile label="Billing revenue" value={money(t.gross)} current={t.gross} previous={r.previous.gross} hint={`${num(t.invoices)} ${t.invoices === 1 ? "invoice" : "invoices"}`} />
        <StatTile label="MRR now" value={money(p.mrr)} hint={`ARR ${money(p.arr)}`} />
        <StatTile label="GST collected" value={money(t.gst)} current={t.gst} previous={r.previous.gst} hint={`on ${money(t.taxable)} taxable value`} />
        <StatTile label="First payments" value={money(t.firstAmount)} hint={`${num(t.firstPayments)} new paying ${t.firstPayments === 1 ? "agency" : "agencies"}`} />
        <StatTile label="Renewals" value={money(t.renewalAmount)} hint="agency plans are all recurring" />
        <StatTile label="Expected, next 30 days" value={money(p.expected.d30)} hint={`60 days ${money(p.expected.d60)} · 90 days ${money(p.expected.d90)}`} />
        <StatTile label="Lost MRR (churn)" value={money(p.stopped.lostMrr)} hint={p.stopped.churnRate !== null ? `${p.stopped.churnRate}% of paid plans cancelled in this period` : "cancelled in this period"} />
      </div>

      <h2 className="mt-8 mb-3 text-lg font-semibold text-ink">Agency plans</h2>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Active, paying" value={num(s.active)} hint={s.pendingDowngrades ? `${num(s.pendingDowngrades)} downgrading at renewal` : undefined} />
        <StatTile label="In a free trial" value={num(s.trial)} hint={p.trialMrr ? `+${money(p.trialMrr)} MRR if they convert` : undefined} />
        <StatTile label="Payment failing" value={num(s.failing)} hint={p.stopped.atRiskMrr ? `${money(p.stopped.atRiskMrr)} MRR at risk` : undefined} />
        <StatTile label="Cancelled" value={num(s.cancelled)} hint={`${num(p.stopped.cancelled)} in this period`} />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Agencies by plan" description="Every agency's current plan, paid or not." />
          <CardBody>
            <RankedBars rows={r.agencies.byPlan.map((x) => ({ label: PLAN_NAMES[x.plan] ?? x.plan, value: x.agencies }))} format={num} />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="GST collected" description={`${r.range.label}. Invoices to agencies in your state charge CGST + SGST; other states IGST.`} actions={<Link href="/admin/gst" className="text-sm text-brand hover:underline">All invoices</Link>} />
          <div className="overflow-x-auto">
            <table className={table.table}>
              <tbody>
                {[
                  ["Taxable value", t.taxable],
                  ["CGST", t.cgst],
                  ["SGST", t.sgst],
                  ["IGST", t.igst],
                  ["Total GST", t.gst],
                  ["Invoice total", t.gross],
                ].map(([label, v]) => (
                  <tr key={label as string} className={table.row}>
                    <td className={table.td}>{label}</td>
                    <td className={`${table.td} text-right tabular-nums ${label === "Total GST" || label === "Invoice total" ? "font-medium" : ""}`}>{money(v as number)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      <Card className="mt-6">
        <CardHeader title="Month on month" description="Billing revenue per month (invoice totals, GST included), India time." />
        <CardBody>
          <DailyBars points={r.monthly.map((m) => ({ day: m.month, value: m.gross }))} format={money} label="Billing revenue per month" xLabel={(ym) => MONTH.format(new Date(`${ym}-01T00:00:00Z`))} every={r.monthly.length > 18 ? 3 : r.monthly.length > 12 ? 2 : 1} />
          <div className={`${table.wrap} mt-4`}>
            <table className={table.table}>
              <thead className={table.head}>
                <tr>
                  <th className={table.th}>Month</th>
                  <th className={`${table.th} text-right`}>Invoices</th>
                  <th className={`${table.th} text-right`}>Taxable</th>
                  <th className={`${table.th} text-right`}>GST</th>
                  <th className={`${table.th} text-right`}>Total</th>
                </tr>
              </thead>
              <tbody>
                {[...r.monthly].reverse().map((m) => (
                  <tr key={m.month} className={table.row}>
                    <td className={table.td}>{MONTH_LONG.format(new Date(`${m.month}-01T00:00:00Z`))}</td>
                    <td className={`${table.td} text-right tabular-nums`}>{num(m.invoices)}</td>
                    <td className={`${table.td} text-right tabular-nums`}>{money(m.taxable)}</td>
                    <td className={`${table.td} text-right tabular-nums`}>{money(m.gst)}</td>
                    <td className={`${table.td} text-right font-medium tabular-nums`}>{money(m.gross)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardBody>
      </Card>

      <RevenuePlans r={r} money={money} title="Renewals and stopped plans" tiles={false} />
    </AppShell>
  );
}
