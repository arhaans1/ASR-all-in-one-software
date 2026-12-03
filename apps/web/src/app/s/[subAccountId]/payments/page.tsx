import { canManage, CURRENCIES, describeCoupon, formatMoney, listClientPlans, listCoupons, listCommunities, listCourses, listOrders, listPaymentAccounts, listProducts, listRefunds, myPermissions, PAYMENT_PROVIDERS } from "@asr/core";
import { CreditCard, TicketPercent } from "lucide-react";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CopyLink } from "@/components/copy-link";
import { FormDialog } from "@/components/form-dialog";
import { Badge, Card, CardBody, CardHeader, Checkbox, EmptyState, Field, Label, PageHeader, SelectField, table, Textarea } from "@/components/ui";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";
import { connectAccountAction, createCouponAction, createProductAction, disconnectAccountAction, refundOrderAction, setCouponStatusAction, setOrderBumpAction, setProductStatusAction } from "./actions";

export const metadata = { title: "Payments" };
const TIME = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" });
const STATUS_TONE = { paid: "success", pending: "warning", failed: "danger", refunded: "neutral" } as const;
const DAY = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium" });

export default async function PaymentsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "payments");
  const manager = canManage(ctx.level);
  const origin = await requestOrigin();
  const sellsPlans = manager && ctx.subAccount.kind === "internal";
  const { accounts, items, couponList, recent, refundList, canRefund, courseList, communityList, clientPlans } = await asUser(async (tx) => ({
    accounts: manager ? await listPaymentAccounts(tx, subAccountId) : [],
    items: await listProducts(tx, subAccountId),
    couponList: await listCoupons(tx, subAccountId),
    recent: await listOrders(tx, subAccountId, { limit: 50 }),
    refundList: await listRefunds(tx, subAccountId, { limit: 200 }),
    canRefund: (await myPermissions(tx, subAccountId)).includes("payments.refund"),
    courseList: manager ? await listCourses(tx, subAccountId).catch(() => []) : [],
    communityList: manager ? await listCommunities(tx, subAccountId).catch(() => []) : [],
    clientPlans: sellsPlans ? await listClientPlans(tx, ctx.agency.id) : [],
  }));
  const connected = new Set(accounts.map((a) => a.provider));
  const paid = recent.filter((o) => o.status === "paid");
  const productName = new Map(items.map((p) => [p.id, p.name]));
  // The latest refund of each order (refunds come newest first).
  const lastRefund = new Map<string, (typeof refundList)[number]>();
  for (const r of refundList) if (!lastRefund.has(r.orderId)) lastRefund.set(r.orderId, r);
  const now = Date.now();

  const newCoupon = manager ? (
    <FormDialog trigger="New coupon" triggerVariant="secondary" title="New coupon" description="Buyers type the code on the checkout page. You can also share a link that fills it in: add ?coupon=CODE to a checkout link." action={createCouponAction.bind(null, subAccountId)} submitLabel="Create coupon">
      <Field label="Code" name="code" required placeholder="DIWALI20" pattern="[A-Za-z0-9_\-]{3,30}" hint="letters, numbers, - or _" autoComplete="off" />
      <div className="grid grid-cols-3 gap-3">
        <SelectField label="Discount" name="kind" defaultValue="percent">
          <option value="percent">% off</option>
          <option value="fixed">Amount off</option>
        </SelectField>
        <Field label="Value" name="value" type="number" min={1} step="0.01" required placeholder="20" />
        <SelectField label="Currency" name="currency" defaultValue="INR">
          {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
        </SelectField>
      </div>
      <p className="-mt-2 text-xs text-muted">The currency is only used for an amount off, and the coupon then works only on products in that currency.</p>
      {items.length ? (
        <div>
          <Label hint="none ticked = every product">Works on</Label>
          <div className="grid max-h-40 gap-1.5 overflow-y-auto rounded-lg border border-line p-2.5">
            {items.filter((p) => p.status === "active").map((p) => <Checkbox key={p.id} name="productIds" value={p.id} label={`${p.name} (${formatMoney(p.amount, p.currency)})`} />)}
          </div>
        </div>
      ) : null}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Max uses" name="maxRedemptions" type="number" min={1} step={1} hint="optional" placeholder="Unlimited" />
        <Field label="Valid until" name="expiresOn" type="date" hint="optional" />
      </div>
      <p className="text-xs text-muted">A coupon can&apos;t bring a price below the provider&apos;s minimum (₹1 / $1), so 100%-off codes are refused at checkout.</p>
    </FormDialog>
  ) : null;

  const newProduct = manager ? (
    <FormDialog trigger="New product" title="New product" description="A one-time payment. Share its checkout link or use it as a button link on your pages." action={createProductAction.bind(null, subAccountId)} submitLabel="Create product">
      <Field label="Name" name="name" required placeholder="e.g. Teeth whitening session" />
      <Field label="Description" name="description" hint="optional" />
      <div className="grid grid-cols-2 gap-3">
        <Field label="Price" name="price" type="number" min={1} step="0.01" required placeholder="4999" />
        <SelectField label="Currency" name="currency" defaultValue="INR">
          {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
        </SelectField>
      </div>
      <SelectField label="Collect with" name="provider" defaultValue={accounts[0]?.provider ?? "razorpay"}>
        <option value="razorpay">Razorpay{connected.has("razorpay") ? "" : " (not connected yet)"}</option>
        <option value="stripe">Stripe{connected.has("stripe") ? "" : " (not connected yet)"}</option>
      </SelectField>
      <Field label="Tag buyers" name="tags" hint="comma-separated" placeholder="whitening-customer" />
      {courseList.length ? (
        <SelectField label="Gives access to course" name="courseId" defaultValue="">
          <option value="">No course</option>
          {courseList.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
        </SelectField>
      ) : null}
      {communityList.length ? (
        <SelectField label="Gives access to community" name="communityId" defaultValue="">
          <option value="">No community</option>
          {communityList.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </SelectField>
      ) : null}
      {clientPlans.length ? (
        <SelectField label="Sells a client plan" name="saasPlanId" defaultValue="">
          <option value="">No (a normal product)</option>
          {clientPlans.map((p) => <option key={p.id} value={p.id}>{p.name}: a paid checkout creates a client account on this plan</option>)}
        </SelectField>
      ) : null}
      <Field label="Thank-you message" name="successMessage" hint="optional" />
      <Field label="Or send buyers to" name="redirectUrl" hint="optional" placeholder="https://…" />
    </FormDialog>
  ) : null;

  return (
    <>
      <PageHeader title="Payments" description="Take payments into your own Razorpay or Stripe account. Every sale creates or updates the contact." actions={newProduct} />

      {manager ? (
        <div className="mb-6 grid gap-4 md:grid-cols-2">
          {(["razorpay", "stripe"] as const).map((p) => {
            const acc = accounts.find((a) => a.provider === p);
            return (
              <Card key={p}>
                <CardHeader
                  title={PAYMENT_PROVIDERS[p]}
                  description={acc ? `Connected · key ending ${acc.keyHint}` : p === "razorpay" ? "UPI, cards and netbanking (India)." : "Cards worldwide."}
                  actions={acc ? <Badge tone={acc.testMode ? "warning" : "success"}>{acc.testMode ? "Test mode" : "Live"}</Badge> : null}
                />
                <CardBody className="space-y-3 text-sm">
                  {acc ? (
                    <>
                      <p className="text-muted">Webhook URL (add it in your {PAYMENT_PROVIDERS[p]} dashboard so payments confirm even if the buyer closes the tab):</p>
                      <CopyLink url={`${origin}/api/payments/webhook/${p}/${subAccountId}`} />
                      <p className="text-xs text-muted">
                        Events to send:{" "}
                        {p === "razorpay" ? "payment_link.paid, refund.processed, refund.failed" : "checkout.session.completed, checkout.session.async_payment_succeeded, refund.updated, refund.failed"}
                        {" "}(the refund events keep refunds made in your dashboard in step).
                      </p>
                      <ActionForm action={disconnectAccountAction.bind(null, subAccountId, p)}>
                        <SubmitButton variant="ghost" size="sm" className="text-danger">Disconnect</SubmitButton>
                      </ActionForm>
                    </>
                  ) : null}
                  <FormDialog
                    trigger={acc ? "Replace keys" : `Connect ${PAYMENT_PROVIDERS[p]}`}
                    triggerVariant={acc ? "secondary" : "primary"}
                    title={`Connect ${PAYMENT_PROVIDERS[p]}`}
                    description={p === "razorpay" ? "Razorpay dashboard → Account & Settings → API keys. Test keys work for trying it out." : "Stripe dashboard → Developers → API keys. Use a restricted key with Checkout Sessions write access if you prefer."}
                    action={connectAccountAction.bind(null, subAccountId, p)}
                    submitLabel="Check and save"
                  >
                    {p === "razorpay" ? <Field label="Key id" name="publicKey" required placeholder="rzp_live_…" autoComplete="off" /> : null}
                    <Field label={p === "razorpay" ? "Key secret" : "Secret key"} name="secret" type="password" required autoComplete="off" placeholder={p === "stripe" ? "sk_live_…" : undefined} />
                    <Field label="Webhook secret" name="webhookSecret" type="password" hint="recommended" autoComplete="off" />
                    <p className="text-xs text-muted">Keys are encrypted and only used to create checkouts and confirm payments. Money goes straight to your account.</p>
                  </FormDialog>
                </CardBody>
              </Card>
            );
          })}
        </div>
      ) : null}

      <Card className="mb-6">
        <CardHeader title="Products" description={paid.length ? `${paid.length} recent ${paid.length === 1 ? "sale" : "sales"} · ${formatMoney(paid.reduce((s, o) => s + o.amount - o.refundedAmount, 0), paid[0]!.currency)}` : undefined} />
        {items.length === 0 ? (
          <CardBody>
            <EmptyState icon={CreditCard} title="No products yet" action={newProduct}>Add something to sell, then share its checkout link.</EmptyState>
          </CardBody>
        ) : (
          <div className="overflow-x-auto"><table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Product</th>
                <th className={table.th}>Price</th>
                <th className={table.th}>Sales</th>
                <th className={table.th}>Checkout link</th>
                <th className={table.th}><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {items.map((p) => (
                <tr key={p.id} className={table.row}>
                  <td className={table.td}>
                    <span className="font-medium text-ink">{p.name}</span>
                    {p.bumpProductId ? <span className="block text-xs text-muted">Order bump: {productName.get(p.bumpProductId) ?? "another product"}</span> : null}
                    {p.status === "archived" ? <Badge className="ml-2">Archived</Badge> : null}
                    {!connected.has(p.provider as "razorpay") && manager ? <Badge tone="warning" className="ml-2">Connect {PAYMENT_PROVIDERS[p.provider as "razorpay"]}</Badge> : null}
                  </td>
                  <td className={table.td}>{formatMoney(p.amount, p.currency)}</td>
                  <td className={table.td}>{p.sales} · {formatMoney(p.revenue, p.currency)}</td>
                  <td className={table.td}><CopyLink url={`${origin}/pay/${p.id}`} /></td>
                  <td className={`${table.td} text-right`}>
                    {manager ? (
                      <div className="flex items-center justify-end gap-1">
                        <FormDialog
                          trigger="Order bump"
                          triggerVariant="ghost"
                          title={`Order bump for ${p.name}`}
                          description="A tick-box on the checkout page that adds a second product to the same payment. It must use the same currency and payment provider."
                          action={setOrderBumpAction.bind(null, subAccountId, p.id)}
                          submitLabel="Save"
                        >
                          <SelectField label="Offer" name="bumpProductId" defaultValue={p.bumpProductId ?? ""}>
                            <option value="">No order bump</option>
                            {items
                              .filter((b) => b.id !== p.id && b.currency === p.currency && b.provider === p.provider && (b.status === "active" || b.id === p.bumpProductId))
                              .map((b) => <option key={b.id} value={b.id}>{b.name} (+{formatMoney(b.amount, b.currency)})</option>)}
                          </SelectField>
                          <Field label="Headline" name="headline" defaultValue={p.bumpHeadline ?? ""} maxLength={200} hint="optional" placeholder="Yes! Add the workbook for just ₹199" />
                          <div>
                            <Label htmlFor={`bd-${p.id}`} hint="optional">Why they want it</Label>
                            <Textarea id={`bd-${p.id}`} name="description" defaultValue={p.bumpDescription ?? ""} maxLength={1000} rows={3} placeholder="One or two lines on what it adds." />
                          </div>
                        </FormDialog>
                        <ActionForm action={setProductStatusAction.bind(null, subAccountId, p.id, p.status === "active" ? "archived" : "active")}>
                          <SubmitButton variant="ghost" size="sm">{p.status === "active" ? "Archive" : "Restore"}</SubmitButton>
                        </ActionForm>
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </Card>

      <Card className="mb-6">
        <CardHeader title="Coupons" description="Discount codes buyers enter at checkout." actions={newCoupon} />
        {couponList.length === 0 ? (
          <CardBody>
            <EmptyState icon={TicketPercent} title="No coupons yet">Make a code like LAUNCH20 for a launch, a webinar or your email list.</EmptyState>
          </CardBody>
        ) : (
          <div className="overflow-x-auto"><table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Code</th>
                <th className={table.th}>Discount</th>
                <th className={table.th}>Works on</th>
                <th className={table.th}>Used</th>
                <th className={table.th}>Valid until</th>
                <th className={table.th}><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {couponList.map((c) => {
                const expired = c.expiresAt ? c.expiresAt.getTime() < now : false;
                const usedUp = c.maxRedemptions !== null && c.redemptions >= c.maxRedemptions;
                return (
                  <tr key={c.id} className={table.row}>
                    <td className={table.td}>
                      <span className="font-mono font-medium text-ink">{c.code}</span>
                      {c.status === "archived" ? <Badge className="ml-2">Archived</Badge> : expired ? <Badge tone="warning" className="ml-2">Expired</Badge> : usedUp ? <Badge tone="warning" className="ml-2">Used up</Badge> : null}
                    </td>
                    <td className={table.td}>{describeCoupon(c)}</td>
                    <td className={`${table.td} max-w-64 truncate`}>{c.productIds.length ? c.productIds.map((id) => productName.get(id) ?? "a removed product").join(", ") : "Every product"}</td>
                    <td className={table.td}>
                      {c.redemptions}{c.maxRedemptions !== null ? ` / ${c.maxRedemptions}` : ""}
                      {c.discounted ? <span className="text-muted"> · {formatMoney(c.discounted, c.currency ?? paid[0]?.currency ?? "INR")} off</span> : null}
                    </td>
                    <td className={`${table.td} whitespace-nowrap`}>{c.expiresAt ? DAY.format(c.expiresAt) : "No end date"}</td>
                    <td className={`${table.td} text-right`}>
                      {manager ? (
                        <ActionForm action={setCouponStatusAction.bind(null, subAccountId, c.id, c.status === "active" ? "archived" : "active")}>
                          <SubmitButton variant="ghost" size="sm">{c.status === "active" ? "Archive" : "Restore"}</SubmitButton>
                        </ActionForm>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table></div>
        )}
      </Card>

      <Card>
        <CardHeader title="Recent orders" />
        {recent.length === 0 ? (
          <CardBody><p className="text-sm text-muted">No orders yet.</p></CardBody>
        ) : (
          <div className="overflow-x-auto"><table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>When</th>
                <th className={table.th}>Buyer</th>
                <th className={table.th}>Product</th>
                <th className={table.th}>Amount</th>
                <th className={table.th}>Status</th>
                <th className={table.th}><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {recent.map((o) => (
                <tr key={o.id} className={table.row}>
                  <td className={`${table.td} whitespace-nowrap text-muted`}>{TIME.format(o.createdAt)}</td>
                  <td className={table.td}>
                    {o.contactId ? (
                      <Link href={`/s/${subAccountId}/contacts/${o.contactId}`} className="font-medium text-ink hover:underline">{o.customer.name || o.customer.email}</Link>
                    ) : (
                      <span>{o.customer.name || o.customer.email}</span>
                    )}
                  </td>
                  <td className={table.td}>
                    {o.productName}
                    {o.bumpProductId ? <span className="block text-xs text-muted">+ {productName.get(o.bumpProductId) ?? "order bump"} ({formatMoney(o.bumpAmount, o.currency)})</span> : null}
                    {o.couponCode ? <span className="block text-xs text-muted">Coupon {o.couponCode}: −{formatMoney(o.discount, o.currency)}</span> : null}
                  </td>
                  <td className={table.td}>
                    {formatMoney(o.amount, o.currency)}
                    {o.refundedAmount > 0 && o.status !== "refunded" ? <span className="block text-xs text-muted">{formatMoney(o.refundedAmount, o.currency)} refunded</span> : null}
                  </td>
                  <td className={table.td}>
                    <Badge tone={STATUS_TONE[o.status as "paid"] ?? "neutral"}>{o.status[0]!.toUpperCase() + o.status.slice(1)}</Badge>
                    {(() => {
                      const r = lastRefund.get(o.id);
                      if (r?.status === "processing" || r?.status === "pending") return <span className="block text-xs text-muted">Refund on its way</span>;
                      if (r?.status === "failed") return <span className="block max-w-56 text-xs text-danger">Refund failed: {r.error}</span>;
                      return null;
                    })()}
                  </td>
                  <td className={`${table.td} text-right`}>
                    {canRefund && o.status === "paid" && o.refundedAmount < o.amount ? (
                      <FormDialog
                        trigger="Refund"
                        triggerVariant="ghost"
                        title={`Refund ${o.customer.name || o.customer.email || "this order"}`}
                        description={`Money goes back through ${PAYMENT_PROVIDERS[o.provider as "razorpay"] ?? o.provider} to how they paid, usually in 5–7 working days. This can't be undone.`}
                        action={refundOrderAction.bind(null, subAccountId, o.id)}
                        submitLabel="Refund"
                        submitVariant="danger"
                      >
                        <Field
                          label="Amount"
                          name="amount"
                          type="number"
                          min={0.01}
                          max={(o.amount - o.refundedAmount) / 100}
                          step="0.01"
                          placeholder={String((o.amount - o.refundedAmount) / 100)}
                          hint={`empty = all ${formatMoney(o.amount - o.refundedAmount, o.currency)}`}
                        />
                        <Field label="Reason" name="reason" maxLength={500} hint="optional, saved on the contact" />
                        <Checkbox name="revokeAccess" label="Also remove the course and community access this order gave (full refunds only)" />
                      </FormDialog>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </Card>
    </>
  );
}
