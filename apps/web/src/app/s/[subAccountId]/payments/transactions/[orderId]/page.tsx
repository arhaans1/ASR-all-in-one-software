import { formatMoney, getOrderDetail, getTaxProfile, listProducts, oneByOne, PAYMENT_PROVIDERS } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { Fragment, type ReactNode } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, ButtonLink, Card, CardBody, CardHeader, PageHeader, table } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { zoneTime } from "@/lib/zone-time";
import { issueCreditNoteAction, issueInvoiceAction, refundOrderAction } from "../../actions";
import { RefundDialog } from "../../row-dialogs";

export const metadata = { title: "Transaction" };
export const dynamic = "force-dynamic";

const ORDER_TONE = { paid: "success", pending: "warning", failed: "danger", refunded: "neutral" } as const;
const REFUND_TONE = { succeeded: "success", pending: "warning", processing: "warning", failed: "danger" } as const;
const REFUND_STATUS = { succeeded: "Refunded", pending: "Pending", processing: "On its way", failed: "Failed" } as const;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * One order from Payments → Transactions (docs/PAYMENTS.md "Transactions"): what was paid and how, the buyer, its
 * refunds with their credit notes, its GST invoice, and the Refund button. Read as the signed-in person (RLS).
 */
export default async function TransactionPage({ params }: { params: Promise<{ subAccountId: string; orderId: string }> }) {
  const { subAccountId, orderId } = await params;
  const ctx = await requireModule(subAccountId, "payments");
  const tz = ctx.subAccount.timezone || "Asia/Kolkata";
  const perms = ctx.permissions; // came with the account (requireSubAccount)
  const [detail, tax, products] = await asUser((tx) =>
    oneByOne(
      () => getOrderDetail(tx, subAccountId, orderId),
      () => getTaxProfile(tx, subAccountId),
      () => listProducts(tx, subAccountId),
    ),
  );
  if (!detail) notFound();
  const { order: o, refunds, invoice, subscription, parent, offers } = detail;
  const base = `/s/${subAccountId}/payments`;
  const who = o.customer.name || o.customer.email || "Unknown buyer";
  const provider = PAYMENT_PROVIDERS[o.provider as "razorpay"] ?? o.provider;
  const left = o.amount - o.refundedAmount;
  const canRefund = perms.includes("payments.refund") && o.status === "paid" && left > 0;
  const canManage = perms.includes("payments.manage");
  const gstProduct = products.some((p) => p.id === o.productId && p.gstApplicable);
  const canIssueInvoice = !invoice && canManage && tax.complete && o.status === "paid" && o.currency === "INR" && gstProduct;
  const bump = o.bumpProductId ? (products.find((p) => p.id === o.bumpProductId)?.name ?? "Order bump") : null;
  const status = o.status === "paid" && o.refundedAmount > 0 ? "Partly refunded" : cap(o.status);
  const row = (term: string, value: ReactNode) =>
    value === null || value === undefined || value === "" ? null : (
      <div className="flex flex-wrap justify-between gap-x-6 gap-y-1 py-2.5 text-sm">
        <dt className="text-muted">{term}</dt>
        <dd className="text-right font-medium break-all text-ink">{value}</dd>
      </div>
    );

  return (
    <>
      <PageHeader
        eyebrow={<Link href={`${base}/transactions`} className="hover:underline">Transactions</Link>}
        title={`${formatMoney(o.amount, o.currency)} · ${o.productName}`}
        description={`${who} · ${zoneTime(o.paidAt ?? o.createdAt, tz)}`}
        actions={
          <>
            {canIssueInvoice ? (
              <ActionForm action={issueInvoiceAction.bind(null, subAccountId, o.id)}>
                <SubmitButton variant="secondary">Issue invoice</SubmitButton>
              </ActionForm>
            ) : null}
            {canRefund ? (
              <RefundDialog who={who} provider={provider} left={left} leftMoney={formatMoney(left, o.currency)} action={refundOrderAction.bind(null, subAccountId, o.id)} />
            ) : null}
          </>
        }
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,340px)]">
        <div className="space-y-6">
          <Card data-order-detail>
            <CardHeader title="Payment" />
            <CardBody className="py-2">
              <dl className="divide-y divide-line">
                {row("Status", <Badge tone={o.status === "paid" && o.refundedAmount > 0 ? "warning" : (ORDER_TONE[o.status as "paid"] ?? "neutral")}>{status}</Badge>)}
                {row("Amount", formatMoney(o.amount, o.currency))}
                {o.refundedAmount > 0 ? row("Refunded so far", formatMoney(o.refundedAmount, o.currency)) : null}
                {row("Product", o.quantity > 1 ? `${o.productName} × ${o.quantity}` : o.productName)}
                {bump ? row("Order bump", `${bump} (${formatMoney(o.bumpAmount, o.currency)})`) : null}
                {o.couponCode ? row("Coupon", `${o.couponCode}: −${formatMoney(o.discount, o.currency)}`) : null}
                {o.taxAmount > 0 ? row("GST added", formatMoney(o.taxAmount, o.currency)) : null}
                {subscription
                  ? row(
                      subscription.billing === "instalments" ? "Instalment" : "Subscription payment",
                      `${o.subscriptionSeq ?? "?"}${subscription.totalCount ? ` of ${subscription.totalCount}` : ""}`,
                    )
                  : null}
                {row("Paid", o.paidAt ? zoneTime(o.paidAt, tz) : null)}
                {row("Started", zoneTime(o.createdAt, tz))}
                {row("Gateway", provider)}
                {row("Payment ID", o.providerPaymentId ? <span className="font-mono text-xs">{o.providerPaymentId}</span> : null)}
                {row("Reference", <span className="font-mono text-xs">{o.providerRef}</span>)}
                {row("Order ID", <span className="font-mono text-xs">{o.id}</span>)}
                {row(
                  "GST invoice",
                  invoice ? (
                    <Link href={`${base}/invoices/${invoice.id}`} className="text-brand hover:underline">{invoice.number}</Link>
                  ) : null,
                )}
                {o.documentId ? row("Paid from", <Link href={`${base}/documents/${o.documentId}`} className="text-brand hover:underline">The document</Link>) : null}
                {parent ? row(`${cap(o.offerStep ?? "offer")} after`, <Link href={`${base}/transactions/${parent.id}`} className="text-brand hover:underline">{parent.productName}</Link>) : null}
                {offers.map((x) => (
                  <Fragment key={x.id}>
                    {row(cap(x.offerStep ?? "offer"), <Link href={`${base}/transactions/${x.id}`} className="text-brand hover:underline">{`${x.productName} (${formatMoney(x.amount, x.currency)}, ${x.status})`}</Link>)}
                  </Fragment>
                ))}
              </dl>
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Refunds" description={refunds.length ? undefined : canRefund ? `Nothing refunded yet. Refund sends money back through ${provider}.` : "Nothing refunded."} />
            {refunds.length ? (
              <div className="overflow-x-auto">
                <table className={table.table}>
                  <thead className={table.head}>
                    <tr>
                      <th className={table.th}>When</th>
                      <th className={`${table.th} text-right`}>Amount</th>
                      <th className={table.th}>Status</th>
                      <th className={table.th}>Reason</th>
                      <th className={table.th}>Credit note</th>
                    </tr>
                  </thead>
                  <tbody>
                    {refunds.map((r) => (
                      <tr key={r.id} className={table.row} data-refund>
                        <td className={`${table.td} whitespace-nowrap text-muted`}>
                          {zoneTime(r.createdAt, tz)}
                          <span className="block text-xs">{r.source === "provider" ? `In ${provider}'s dashboard` : "From the app"}</span>
                        </td>
                        <td className={`${table.td} text-right tabular-nums`}>−{formatMoney(r.amount, r.currency)}</td>
                        <td className={table.td}>
                          <Badge tone={REFUND_TONE[r.status as "succeeded"] ?? "neutral"}>{REFUND_STATUS[r.status as "succeeded"] ?? r.status}</Badge>
                          {r.revokeAccess ? <span className="block text-xs text-muted">Access removed</span> : null}
                        </td>
                        <td className={`${table.td} max-w-64`}>
                          {r.error ? <span className="text-danger">{r.error}</span> : (r.reason ?? <span className="text-muted">—</span>)}
                        </td>
                        <td className={table.td}>
                          {r.creditNote ? (
                            <Link href={`${base}/credit-notes/${r.creditNote.id}`} className={`text-sm hover:underline ${r.creditNote.cancelledAt ? "text-muted line-through" : "text-brand"}`}>
                              {r.creditNote.number}
                            </Link>
                          ) : invoice && r.status === "succeeded" && canManage ? (
                            <ActionForm action={issueCreditNoteAction.bind(null, subAccountId, r.id)}>
                              <SubmitButton variant="ghost" size="sm">Issue credit note</SubmitButton>
                            </ActionForm>
                          ) : (
                            <span className="text-muted">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </Card>
        </div>

        <Card className="h-fit">
          <CardHeader title="Buyer" />
          <CardBody className="space-y-1 text-sm">
            <p className="font-medium text-ink">{who}</p>
            {o.customer.email ? <p className="break-all text-muted">{o.customer.email}</p> : null}
            {o.customer.phone ? <p className="text-muted">{o.customer.phone}</p> : null}
            {o.contactId ? (
              <ButtonLink href={`/s/${subAccountId}/contacts/${o.contactId}`} variant="secondary" size="sm" className="mt-3">
                Open contact
              </ButtonLink>
            ) : null}
          </CardBody>
        </Card>
      </div>
    </>
  );
}
