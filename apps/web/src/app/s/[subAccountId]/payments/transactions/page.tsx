import {
  FILTER_DATE_OPTIONS,
  formatMoney,
  listProducts,
  listTransactions,
  oneByOne,
  parseTransactionFilter,
  pickedDates,
  PAYMENT_PROVIDERS,
  PROVIDER_KEYS,
  resolveDateFilter,
  TRANSACTION_STATUSES,
  TRANSACTION_TYPES,
  transactionMoney,
  transactionQuery,
  type Transaction,
} from "@asr/core";
import { ChevronLeft, ChevronRight, Download, FileText, ReceiptText } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { DateRangeInput } from "@/components/date-range-picker";
import { Badge, Button, ButtonLink, Card, EmptyState, Input, PageHeader, Select, table } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { zoneTime } from "@/lib/zone-time";
import { PaymentsTabs } from "../payments-tabs";

export const metadata = { title: "Transactions" };
export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;
const STATUS_TONE: Record<Transaction["status"], "success" | "warning" | "danger" | "neutral"> = {
  paid: "success",
  partly_refunded: "warning",
  refunded: "neutral",
  pending: "warning",
  failed: "danger",
  resolved: "success",
};
const label = "mb-1 block text-xs font-medium text-muted";

/**
 * Payments → Transactions (docs/PAYMENTS.md "Transactions"): every sale, subscription or instalment charge, refund
 * and failed payment, newest first, the whole history in pages; search, filters and a CSV of what's filtered. Each
 * row opens its order (refunds, invoice, credit notes, the Refund button).
 */
export default async function TransactionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ subAccountId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const filter = parseTransactionFilter(sp);
  const pageNum = Math.max(1, Number.parseInt(String(sp.page ?? "1"), 10) || 1);
  const ctx = await requireModule(subAccountId, "payments");
  const tz = ctx.subAccount.timezone || "Asia/Kolkata";
  const [{ rows, total, totals }, products] = await asUser((tx) =>
    oneByOne(
      () => listTransactions(tx, subAccountId, filter, { limit: PAGE_SIZE, offset: (pageNum - 1) * PAGE_SIZE, timeZone: tz }),
      () => listProducts(tx, subAccountId),
    ),
  );
  const base = `/s/${subAccountId}/payments/transactions`;
  const filtered = Object.keys(filter).length > 0;
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pageHref = (p: number) => `${base}?${transactionQuery(filter, { page: p > 1 ? p : undefined })}`;
  const rowHref = (t: Transaction) => (t.orderId ? `${base}/${t.orderId}` : t.contactId ? `/s/${subAccountId}/contacts/${t.contactId}` : null);
  const from = total ? (pageNum - 1) * PAGE_SIZE + 1 : 0;
  const to = Math.min(pageNum * PAGE_SIZE, total);

  return (
    <>
      <PageHeader
        title="Payments"
        description="Every sale, subscription or instalment payment, refund and failed payment, newest first."
        actions={
          <>
            <ButtonLink href={`/s/${subAccountId}/payments/documents`} variant="ghost">
              <FileText /> Proposals &amp; invoices
            </ButtonLink>
            <ButtonLink href={`${base}/export?${transactionQuery(filter)}`} variant="secondary" prefetch={false}>
              <Download /> Download CSV
            </ButtonLink>
          </>
        }
      />
      <PaymentsTabs subAccountId={subAccountId} current="/transactions" />

      <form method="get" action={base} className="mb-4 grid gap-3 rounded-xl border border-line bg-surface p-4 sm:grid-cols-2 lg:grid-cols-4" aria-label="Filter transactions" data-transaction-filters>
        <div className="sm:col-span-2">
          <label htmlFor="tx-q" className={label}>Search</label>
          <Input id="tx-q" name="q" type="search" defaultValue={filter.q ?? ""} placeholder="Name, email, product or payment ID" />
        </div>
        <div>
          <span className={label}>Dates</span>
          <DateRangeInput options={FILTER_DATE_OPTIONS} value={pickedDates(resolveDateFilter(filter, { tz }))} label="Transaction dates" align="start" className="w-full justify-between" />
        </div>
        <div>
          <label htmlFor="tx-type" className={label}>Type</label>
          <Select id="tx-type" name="type" defaultValue={filter.type ?? ""} className="w-full">
            <option value="">All types</option>
            {Object.entries(TRANSACTION_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </div>
        <div>
          <label htmlFor="tx-status" className={label}>Status</label>
          <Select id="tx-status" name="status" defaultValue={filter.status ?? ""} className="w-full">
            <option value="">All but unpaid checkouts</option>
            {Object.entries(TRANSACTION_STATUSES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </div>
        <div>
          <label htmlFor="tx-product" className={label}>Product</label>
          <Select id="tx-product" name="product" defaultValue={filter.productId ?? ""} className="w-full">
            <option value="">All products</option>
            {products.map((p) => <option key={p.id} value={p.id}>{p.name}{p.status === "archived" ? " (archived)" : ""}</option>)}
          </Select>
        </div>
        <div>
          <label htmlFor="tx-gateway" className={label}>Gateway</label>
          <Select id="tx-gateway" name="gateway" defaultValue={filter.provider ?? ""} className="w-full">
            <option value="">All gateways</option>
            {PROVIDER_KEYS.map((k) => <option key={k} value={k}>{PAYMENT_PROVIDERS[k]}</option>)}
          </Select>
        </div>
        <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-4">
          <Button type="submit" size="sm">Apply</Button>
          {filtered ? <ButtonLink href={base} variant="ghost" size="sm">Clear filters</ButtonLink> : null}
        </div>
      </form>

      <p className="mb-3 text-sm text-muted" data-transaction-summary>
        {total.toLocaleString("en-IN")} {total === 1 ? "transaction" : "transactions"}
        {totals.map((x) => (
          <span key={x.currency}>
            {" · "}
            {formatMoney(x.collected, x.currency)} collected{x.refunded ? `, ${formatMoney(x.refunded, x.currency)} refunded` : ""}
          </span>
        ))}
      </p>

      <Card>
        {rows.length === 0 ? (
          <EmptyState icon={ReceiptText} title={filtered ? "Nothing matches these filters" : "No transactions yet"}>
            {filtered ? "Try a wider date range or clear the filters." : "Sales, refunds and failed payments show here once buyers start paying."}
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className={table.table}>
              <thead className={table.head}>
                <tr>
                  <th className={table.th}>When</th>
                  <th className={table.th}>Buyer</th>
                  <th className={table.th}>What</th>
                  <th className={`${table.th} text-right`}>Amount</th>
                  <th className={table.th}>Status</th>
                  <th className={table.th}><span className="sr-only">Details</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((t) => {
                  const href = rowHref(t);
                  const who = t.customer.name || t.customer.email || "Unknown buyer";
                  return (
                    <tr key={`${t.kind}-${t.id}`} className={table.row} data-transaction={t.kind} data-transaction-type={t.type}>
                      <td className={`${table.td} whitespace-nowrap text-muted`}>{zoneTime(t.at, tz)}</td>
                      <td className={table.td}>
                        <span className="font-medium text-ink">{who}</span>
                        {t.customer.email && t.customer.name ? <span className="block text-xs text-muted">{t.customer.email}</span> : null}
                      </td>
                      <td className={table.td}>
                        {t.productName}
                        {t.quantity > 1 ? <span data-order-quantity className="text-muted"> × {t.quantity}</span> : null}
                        <span className="block text-xs text-muted">
                          {TRANSACTION_TYPES[t.type]}
                          {t.subscriptionSeq ? ` ${t.subscriptionSeq}${t.subscriptionTotal ? ` of ${t.subscriptionTotal}` : ""}` : ""}
                          {" · "}
                          {PAYMENT_PROVIDERS[t.provider as "razorpay"] ?? t.provider}
                        </span>
                        {t.note ? <span className={`block max-w-64 truncate text-xs ${t.status === "failed" ? "text-danger" : "text-muted"}`} title={t.note}>{t.note}</span> : null}
                      </td>
                      <td className={`${table.td} text-right whitespace-nowrap tabular-nums ${t.type === "refund" ? "text-muted" : "text-ink"}`}>
                        {transactionMoney(t)}
                        {t.kind === "order" && t.refundedAmount > 0 && t.status !== "refunded" ? (
                          <span className="block text-xs text-muted">{formatMoney(t.refundedAmount, t.currency)} refunded</span>
                        ) : null}
                      </td>
                      <td className={table.td}>
                        <Badge tone={STATUS_TONE[t.status]}>{TRANSACTION_STATUSES[t.status]}</Badge>
                        {t.document ? (
                          <Link
                            href={`/s/${subAccountId}/payments/${t.document.kind === "invoice" ? "invoices" : "credit-notes"}/${t.document.id}`}
                            className={`mt-1 block text-xs hover:underline ${t.document.cancelled ? "text-muted line-through" : "text-brand"}`}
                          >
                            {t.document.number}
                          </Link>
                        ) : null}
                      </td>
                      <td className={`${table.td} text-right whitespace-nowrap`}>
                        {href ? (
                          <Link href={href} className="text-sm font-medium text-brand underline decoration-brand/40 underline-offset-4 hover:decoration-brand" aria-label={`${t.orderId ? "Open" : "Open the contact for"} ${TRANSACTION_TYPES[t.type].toLowerCase()} from ${who}`}>
                            {t.orderId ? "Details" : "Contact"}
                          </Link>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {total > 0 ? (
        <div className="mt-4 flex items-center justify-between text-sm text-muted">
          <span>
            {from.toLocaleString("en-IN")}–{to.toLocaleString("en-IN")} of {total.toLocaleString("en-IN")}
          </span>
          {lastPage > 1 ? (
            <div className="flex gap-2">
              <ButtonLink href={pageHref(pageNum - 1)} variant="secondary" size="sm" aria-disabled={pageNum <= 1} className={pageNum <= 1 ? "pointer-events-none opacity-50" : ""}>
                <ChevronLeft /> Previous
              </ButtonLink>
              <ButtonLink href={pageHref(pageNum + 1)} variant="secondary" size="sm" aria-disabled={pageNum >= lastPage} className={pageNum >= lastPage ? "pointer-events-none opacity-50" : ""}>
                Next <ChevronRight />
              </ButtonLink>
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
