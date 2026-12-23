import { parseRevenueRange, rangeQuery, REVENUE_DATE_OPTIONS, subAccountRevenueParallel } from "@asr/core";
import { StatTile } from "@/components/charts";
import { RevenueMonthly, RevenuePlans, RevenueProducts } from "@/components/revenue-sections";
import { DateRangePicker } from "@/components/date-range-picker";
import { ButtonLink, EmptyState, PageHeader } from "@/components/ui";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { PaymentsTabs } from "../payments-tabs";

export const metadata = { title: "Payments analytics" };
export const dynamic = "force-dynamic";

const DAY = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
const num = (v: number) => v.toLocaleString("en-IN");

export default async function RevenuePage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ range?: string; from?: string; to?: string }> }) {
  const { subAccountId } = await params;
  const range = parseRevenueRange(await searchParams);
  // Read-only, under row-level security: starts while the access check runs, its parts side by side.
  const report = startLoading(subAccountRevenueParallel(asUser, subAccountId, range));
  await requireModule(subAccountId, "payments");
  const r = await report();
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
        title="Payments"
        description={`Analytics: ${r.range.label}. Compared with ${prevLabel}. Amounts include GST; days are India time.`}
        actions={<ButtonLink variant="secondary" href={`${base}/export?${rangeQuery(range)}`} prefetch={false}>Download orders (CSV)</ButtonLink>}
      />
      <PaymentsTabs subAccountId={subAccountId} current="/revenue" />
      <div className="mb-6">
        <DateRangePicker options={REVENUE_DATE_OPTIONS} value={{ range: range.preset, from: range.fromDay, to: range.toDay }} align="start" />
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

      <RevenueMonthly r={r} money={money} />

      <RevenueProducts r={r} money={money} roleHint="L1 offers, courses, upsells and order bumps. Set a product's role on the Payments page." />

      <RevenuePlans r={r} money={money} contactHref={(id) => `/s/${subAccountId}/contacts/${id}`} />
    </>
  );
}
