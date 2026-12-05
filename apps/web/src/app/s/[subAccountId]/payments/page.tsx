import {
  canManage,
  CURRENCIES,
  describeCoupon,
  formatMoney,
  getTaxProfile,
  listClientPlans,
  listCoupons,
  listCommunities,
  listCourses,
  listCreditNotes,
  listInvoices,
  listOrders,
  listPaymentAccounts,
  listProducts,
  listRefunds,
  listSubscriptions,
  myPermissions,
  PAYMENT_PROVIDERS,
  priceLabel,
  SALES_ROLES,
  SUBSCRIPTION_STATUSES,
  subscriptionPlanOptions,
  type PlanOption,
  oneByOne,
} from "@asr/core";
import { CreditCard, TicketPercent } from "lucide-react";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CopyLink } from "@/components/copy-link";
import { FormDialog } from "@/components/form-dialog";
import { Badge, Card, CardBody, CardHeader, Checkbox, EmptyState, Field, Label, PageHeader, SelectField, table, Textarea } from "@/components/ui";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { zoneTime, DEFAULT_TIME_ZONE } from "@/lib/zone-time";
import {
  cancelSubscriptionAction,
  changePlanAction,
  connectAccountAction,
  createCouponAction,
  createProductAction,
  disconnectAccountAction,
  issueCreditNoteAction,
  issueInvoiceAction,
  refundOrderAction,
  setCouponStatusAction,
  setOrderBumpAction,
  setProductOffersAction,
  setProductGstAction,
  setProductSalesRoleAction,
  setProductStatusAction,
  setPlanGroupAction,
  setProductAccessAction,
} from "./actions";
import { BillingFields } from "./billing-fields";
import { GstFields } from "./gst-fields";

export const metadata = { title: "Payments" };
const STATUS_TONE = { paid: "success", pending: "warning", failed: "danger", refunded: "neutral" } as const;
const DAY = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, dateStyle: "medium" });
const SUB_TONE = { pending: "neutral", active: "success", past_due: "danger", cancelled: "neutral", completed: "success" } as const;

export default async function PaymentsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  // Products, orders and the rest load while the access check runs (RLS applies), in two transactions
  // side by side.
  const catalog = startLoading(
    asUser((tx) => oneByOne(() => listProducts(tx, subAccountId), () => listCoupons(tx, subAccountId), () => myPermissions(tx, subAccountId), () => getTaxProfile(tx, subAccountId))),
  );
  const history = startLoading(
    asUser((tx) =>
      oneByOne(
        () => listOrders(tx, subAccountId, { limit: 50 }),
        () => listRefunds(tx, subAccountId, { limit: 200 }),
        () => listSubscriptions(tx, subAccountId, { limit: 100 }),
        () => listInvoices(tx, subAccountId, 500),
        () => listCreditNotes(tx, subAccountId, 500),
      ),
    ),
  );
  const ctx = await requireModule(subAccountId, "payments");
  const manager = canManage(ctx.level);
  const origin = await requestOrigin();
  const sellsPlans = manager && ctx.subAccount.kind === "internal";
  const [[items, couponList, perms, tax], [recent, refundList, subs, invoiceList, creditNoteList], [accounts, courseList, communityList, clientPlans]] = await Promise.all([
    catalog(),
    history(),
    manager
      ? asUser((tx) =>
          oneByOne(
            () => listPaymentAccounts(tx, subAccountId),
            () => listCourses(tx, subAccountId).catch(() => []),
            () => listCommunities(tx, subAccountId).catch(() => []),
            () => sellsPlans ? listClientPlans(tx, ctx.agency.id) : [],
          ),
        )
      : ([[], [], [], []] as const),
  ]);
  // Plans each live subscription can switch to (only those whose product is in a plan group).
  const grouped = new Set(items.filter((p) => p.planGroup).map((p) => p.id));
  const planOptions = new Map<string, PlanOption[]>(
    perms.includes("payments.manage")
      ? await asUser((tx) =>
          Promise.all(
            subs.filter((x) => x.status === "active" && x.productId && grouped.has(x.productId)).map(async (x) => [x.id, await subscriptionPlanOptions(tx, x.id)] as const),
          ),
        )
      : [],
  );
  const invoiceOf = new Map(invoiceList.map((i) => [i.orderId, i]));
  const creditNoteOf = new Map(creditNoteList.map((c) => [c.refundId, c]));
  // Each order's refunds that went through, oldest first (for its credit notes).
  const doneRefunds = new Map<string, (typeof refundList)[number][]>();
  for (const r of [...refundList].reverse()) if (r.status === "succeeded") doneRefunds.set(r.orderId, [...(doneRefunds.get(r.orderId) ?? []), r]);
  const profileHref = `/s/${subAccountId}/profile`;
  const gstNeedsProfile = items.some((p) => p.gstApplicable && p.status === "active") && !tax.complete;
  const canRefund = perms.includes("payments.refund");
  const canCancel = perms.includes("payments.manage");
  const connected = new Set(accounts.map((a) => a.provider));
  const withWebhook = new Set(accounts.filter((a) => a.hasWebhookSecret).map((a) => a.provider));
  const paid = recent.filter((o) => o.status === "paid");
  const productName = new Map(items.map((p) => [p.id, p.name]));
  const courseTitle = new Map(courseList.map((c) => [c.id, c.title]));
  const communityName = new Map(communityList.map((c) => [c.id, c.name]));
  const communityLabel = (c: (typeof communityList)[number]) => (c.kind === "general" ? `${c.name} (main community)` : c.courseTitle ? `${c.name} (comes with "${c.courseTitle}")` : c.name);
  // The latest refund of each order (refunds come newest first).
  const lastRefund = new Map<string, (typeof refundList)[number]>();
  for (const r of refundList) if (!lastRefund.has(r.orderId)) lastRefund.set(r.orderId, r);
  const now = Date.now();
  const subTotal = new Map(subs.map((x) => [x.id, x.totalCount]));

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
    <FormDialog trigger="New product" title="New product" description="A one-time payment, a subscription or instalments. Share its checkout link or use it as a button link on your pages." action={createProductAction.bind(null, subAccountId)} submitLabel="Create product">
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
      <BillingFields
        webhookMissing={accounts.length === 0 || accounts.some((a) => !a.hasWebhookSecret)}
        webhookUrls={{ razorpay: `${origin}/api/payments/webhook/razorpay/${subAccountId}`, stripe: `${origin}/api/payments/webhook/stripe/${subAccountId}` }}
        provider={accounts[0]?.provider ?? "razorpay"}
      />
      <GstFields profileHref={profileHref} registered={tax.complete} rate={tax.gstRate} />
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
          {communityList.map((c) => <option key={c.id} value={c.id}>{communityLabel(c)}</option>)}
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
      <PageHeader
        title="Payments"
        description="Take payments into your own Razorpay or Stripe account. Every sale creates or updates the contact."
        actions={
          <>
            <Link href={`/s/${subAccountId}/payments/revenue`} className="text-sm font-medium text-brand hover:underline">Revenue report</Link>
            <Link href={`/s/${subAccountId}/payments/documents`} className="text-sm font-medium text-brand hover:underline">Proposals &amp; invoices</Link>
            {newProduct}
          </>
        }
      />
      {gstNeedsProfile ? (
        <div role="status" className="mb-6 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-ink">
          Some products have GST turned on, but the business profile isn&apos;t complete, so no GST is added and no invoices are issued.{" "}
          <Link href={profileHref} className="font-medium underline">Add GSTIN, legal name and address</Link>
        </div>
      ) : null}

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
                        {p === "razorpay"
                          ? "payment_link.paid, refund.processed, refund.failed, subscription.authenticated, subscription.activated, subscription.charged, subscription.pending, subscription.halted, subscription.cancelled, subscription.completed"
                          : "checkout.session.completed, checkout.session.async_payment_succeeded, refund.updated, refund.failed, invoice.paid, invoice.payment_failed, customer.subscription.created, customer.subscription.updated, customer.subscription.deleted"}
                        {" "}(refund events keep refunds made in your dashboard in step; subscription events record renewals).
                        {acc.hasWebhookSecret ? null : <span className="mt-1 block text-warning">No webhook secret saved: subscriptions and instalments can't be sold until you add one (Replace keys).</span>}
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
                    {p.courseId || p.communityId ? (
                      <span className="block text-xs text-muted">
                        Gives: {[p.courseId ? (courseTitle.get(p.courseId) ?? "a course") : null, p.communityId ? (communityName.get(p.communityId) ?? "a community") : null].filter(Boolean).join(" + ")}
                      </span>
                    ) : null}
                    {p.bumpProductId ? <span className="block text-xs text-muted">Order bump: {productName.get(p.bumpProductId) ?? "another product"}</span> : null}
                    {p.upsellProductId ? <span className="block text-xs text-muted">Upsell: {productName.get(p.upsellProductId) ?? "another product"}{p.downsellProductId ? `, downsell: ${productName.get(p.downsellProductId) ?? "another product"}` : ""}</span> : null}
                    {p.status === "archived" ? <Badge className="ml-2">Archived</Badge> : null}
                    {!connected.has(p.provider as "razorpay") && manager ? <Badge tone="warning" className="ml-2">Connect {PAYMENT_PROVIDERS[p.provider as "razorpay"]}</Badge> : null}
                    {p.billing !== "one_time" && connected.has(p.provider as "razorpay") && !withWebhook.has(p.provider as "razorpay") && manager ? (
                      <Badge tone="warning" className="ml-2">Add the webhook secret</Badge>
                    ) : null}
                  </td>
                  <td className={table.td}>
                    {priceLabel(p.amount, p.currency, { billing: p.billing, interval: p.billingInterval, intervalCount: p.billingIntervalCount, instalmentCount: p.instalmentCount })}
                    {p.gstApplicable ? <span className="block text-xs text-muted">{p.gstInclusive ? "incl." : `+ ${tax.gstRate}%`} GST</span> : null}
                    {p.trialDays ? <span className="block text-xs text-muted">{p.trialDays}-day free trial</span> : null}
                    {p.planGroup ? <span className="block text-xs text-muted">Plan group: {p.planGroup}</span> : null}
                  </td>
                  <td className={table.td}>{p.sales} · {formatMoney(p.revenue, p.currency)}</td>
                  <td className={table.td}><CopyLink url={`${origin}/pay/${p.id}`} /></td>
                  <td className={`${table.td} text-right`}>
                    {manager ? (
                      <div className="flex items-center justify-end gap-1">
                        {p.billing === "one_time" ? (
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
                              .filter((b) => b.id !== p.id && b.billing === "one_time" && b.currency === p.currency && b.provider === p.provider && (b.status === "active" || b.id === p.bumpProductId))
                              .map((b) => <option key={b.id} value={b.id}>{b.name} (+{formatMoney(b.amount, b.currency)})</option>)}
                          </SelectField>
                          <Field label="Headline" name="headline" defaultValue={p.bumpHeadline ?? ""} maxLength={200} hint="optional" placeholder="Yes! Add the workbook for just ₹199" />
                          <div>
                            <Label htmlFor={`bd-${p.id}`} hint="optional">Why they want it</Label>
                            <Textarea id={`bd-${p.id}`} name="description" defaultValue={p.bumpDescription ?? ""} maxLength={1000} rows={3} placeholder="One or two lines on what it adds." />
                          </div>
                        </FormDialog>
                        ) : null}
                        {p.billing === "one_time" ? (
                        <FormDialog
                          trigger="Upsell"
                          triggerVariant="ghost"
                          title={`Upsell and downsell after ${p.name}`}
                          description="Shown after the payment, before the thank-you page. The upsell first; if they say no, the downsell. With Stripe, yes charges the card they just used (one click); with Razorpay, a checkout opens with their details filled in. Both must be one-time products with the same currency and payment provider."
                          action={setProductOffersAction.bind(null, subAccountId, p.id)}
                          submitLabel="Save"
                        >
                          {(["upsell", "downsell"] as const).map((step) => {
                            const current = step === "upsell" ? p.upsellProductId : p.downsellProductId;
                            return (
                              <div key={step} className="space-y-3 rounded-lg border border-line p-3">
                                <SelectField label={step === "upsell" ? "Upsell" : "Downsell (if they say no)"} name={`${step}ProductId`} defaultValue={current ?? ""}>
                                  <option value="">{step === "upsell" ? "No upsell" : "No downsell"}</option>
                                  {items
                                    .filter((b) => b.id !== p.id && b.billing === "one_time" && b.currency === p.currency && b.provider === p.provider && (b.status === "active" || b.id === current))
                                    .map((b) => <option key={b.id} value={b.id}>{b.name} ({formatMoney(b.amount, b.currency)})</option>)}
                                </SelectField>
                                <Field
                                  label="Headline"
                                  name={`${step}Headline`}
                                  defaultValue={(step === "upsell" ? p.upsellHeadline : p.downsellHeadline) ?? ""}
                                  maxLength={200}
                                  hint="optional"
                                  placeholder={step === "upsell" ? "Wait! Get the VIP recordings for just ₹999" : "Not ready for VIP? Get the replay for ₹299"}
                                />
                                <div>
                                  <Label htmlFor={`${step}-${p.id}`} hint="optional, else the product's description">Why they want it</Label>
                                  <Textarea id={`${step}-${p.id}`} name={`${step}Description`} defaultValue={(step === "upsell" ? p.upsellDescription : p.downsellDescription) ?? ""} maxLength={2000} rows={3} />
                                </div>
                              </div>
                            );
                          })}
                        </FormDialog>
                        ) : null}
                        {courseList.length || communityList.length ? (
                          <FormDialog
                            trigger="Access"
                            triggerVariant="ghost"
                            title={`What ${p.name} gives`}
                            description="Buying it gives the course (which brings its group) and/or a community or group. Cancelling, refunds with access removal and subscriptions ending take it away. Changes apply to new buyers; people who already bought keep what they have."
                            action={setProductAccessAction.bind(null, subAccountId, p.id)}
                            submitLabel="Save"
                          >
                            <SelectField label="Course" name="courseId" defaultValue={p.courseId ?? ""}>
                              <option value="">No course</option>
                              {courseList.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
                            </SelectField>
                            <SelectField label="Community or group" name="communityId" defaultValue={p.communityId ?? ""}>
                              <option value="">None (a course brings its own group)</option>
                              {communityList.map((c) => <option key={c.id} value={c.id}>{communityLabel(c)}</option>)}
                            </SelectField>
                          </FormDialog>
                        ) : null}
                        <FormDialog
                          trigger="GST"
                          triggerVariant="ghost"
                          title={`GST for ${p.name}`}
                          description="Invoices are issued automatically when a GST product is paid, using the details in Settings."
                          action={setProductGstAction.bind(null, subAccountId, p.id)}
                          submitLabel="Save"
                        >
                          <GstFields profileHref={profileHref} registered={tax.complete} rate={tax.gstRate} defaults={{ gstApplicable: p.gstApplicable, gstInclusive: p.gstInclusive, hsnSac: p.hsnSac }} />
                          {p.billing !== "one_time" ? <p className="text-xs text-muted">Changing GST on a subscription applies to new buyers. Existing subscriptions keep charging what they started with.</p> : null}
                        </FormDialog>
                        <FormDialog
                          trigger="Sales role"
                          triggerVariant="ghost"
                          title={`Sales role for ${p.name}`}
                          description="Used by the Revenue page to split sales into L1 offers, courses, upsells and order bumps. Leave it on automatic to work it out from your funnels and order bumps."
                          action={setProductSalesRoleAction.bind(null, subAccountId, p.id)}
                          submitLabel="Save"
                        >
                          <SelectField label="Role" name="salesRole" defaultValue={p.salesRole ?? ""}>
                            <option value="">Automatic</option>
                            {Object.entries(SALES_ROLES).map(([k, v]) => (
                              <option key={k} value={k}>
                                {v}
                              </option>
                            ))}
                          </SelectField>
                        </FormDialog>
                        {p.billing === "subscription" ? (
                          <FormDialog
                            trigger="Plan group"
                            triggerVariant="ghost"
                            title={`Plan group for ${p.name}`}
                            description="Subscriptions with the same plan group (same provider and currency) can be switched between: a pricier plan straight away, with the provider charging the difference; a cheaper one from the next renewal."
                            action={setPlanGroupAction.bind(null, subAccountId, p.id)}
                            submitLabel="Save"
                          >
                            <Field label="Plan group" name="planGroup" defaultValue={p.planGroup ?? ""} maxLength={60} placeholder="e.g. Membership" hint="empty: none" />
                          </FormDialog>
                        ) : null}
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

      {subs.length ? (
        <Card className="mb-6">
          <CardHeader title="Subscriptions and instalments" description="Each payment also appears under Recent orders." />
          <div className="overflow-x-auto"><table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Buyer</th>
                <th className={table.th}>Product</th>
                <th className={table.th}>Payments</th>
                <th className={table.th}>Status</th>
                <th className={table.th}><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {subs.map((x) => {
                const label = priceLabel(x.amount, x.currency, { billing: x.billing, interval: x.interval, intervalCount: x.intervalCount, instalmentCount: x.totalCount });
                const live = x.status === "active" || x.status === "past_due" || x.status === "pending";
                const who = x.customer.name || x.customer.email || "this buyer";
                return (
                  <tr key={x.id} className={table.row}>
                    <td className={table.td}>
                      {x.contactId ? (
                        <Link href={`/s/${subAccountId}/contacts/${x.contactId}`} className="font-medium text-ink hover:underline">{who}</Link>
                      ) : (
                        <span>{who}</span>
                      )}
                      <span className="block text-xs text-muted">Since {DAY.format(x.startedAt ?? x.createdAt)}</span>
                    </td>
                    <td className={table.td}>
                      {x.productName}
                      <span className="block text-xs text-muted">{label}</span>
                    </td>
                    <td className={table.td}>
                      {x.paidCount}{x.totalCount ? ` of ${x.totalCount}` : ""}
                      {x.currentPeriodEnd && live ? (
                        <span className="block text-xs text-muted">{x.cancelAtPeriodEnd ? "Ends" : "Next"} {DAY.format(x.currentPeriodEnd)}</span>
                      ) : null}
                    </td>
                    <td className={table.td}>
                      {x.status === "active" && x.paidCount === 0 && x.trialEndsAt ? (
                        <Badge tone="neutral">Free trial</Badge>
                      ) : (
                        <Badge tone={SUB_TONE[x.status as "active"] ?? "neutral"}>{SUBSCRIPTION_STATUSES[x.status as "active"] ?? x.status}</Badge>
                      )}
                      {x.cancelAtPeriodEnd && live ? <span className="block text-xs text-muted">Cancels at period end</span> : null}
                      {x.changeProductId ? (
                        <span className="block text-xs text-muted">
                          {x.changeConfirmedAt ? "Switches to" : "Switching to"} {productName.get(x.changeProductId) ?? "another plan"}
                          {x.changeConfirmedAt && x.currentPeriodEnd ? ` on ${DAY.format(x.currentPeriodEnd)}` : ""}
                        </span>
                      ) : null}
                      {x.lastError ? <span className="block max-w-56 text-xs text-danger">{x.lastError}</span> : null}
                    </td>
                    <td className={`${table.td} text-right`}>
                      {(planOptions.get(x.id) ?? []).length > 0 ? (
                        <FormDialog
                          trigger="Change plan"
                          triggerVariant="ghost"
                          title={`Change ${who}'s plan`}
                          description="A pricier plan starts now and the provider charges the difference for the rest of this period. A cheaper one starts at the next renewal."
                          action={changePlanAction.bind(null, subAccountId, x.id)}
                          submitLabel="Change plan"
                        >
                          <SelectField label="New plan" name="productId" required defaultValue="">
                            <option value="" disabled>Pick a plan</option>
                            {(planOptions.get(x.id) ?? []).map((o) => (
                              <option key={o.product_id} value={o.product_id}>
                                {o.name}: {priceLabel(o.amount, o.currency, { billing: "subscription", interval: o.interval, intervalCount: o.interval_count, instalmentCount: null })}
                                {o.mode === "now" ? " (upgrade, now)" : " (from the next renewal)"}
                              </option>
                            ))}
                          </SelectField>
                        </FormDialog>
                      ) : null}
                      {canCancel && live && !(x.cancelAtPeriodEnd && x.status !== "pending") ? (
                        <FormDialog
                          trigger="Cancel"
                          triggerVariant="ghost"
                          title={`Cancel ${who}'s ${x.billing === "instalments" ? "instalment plan" : "subscription"}`}
                          description={`No more payments will be taken through ${PAYMENT_PROVIDERS[x.provider as "razorpay"] ?? x.provider}. Payments already made aren't refunded (refund them under Recent orders).`}
                          action={cancelSubscriptionAction.bind(null, subAccountId, x.id)}
                          submitLabel="Cancel it"
                          submitVariant="danger"
                        >
                          <SelectField label="When" name="when" defaultValue="period_end">
                            <option value="period_end">At the end of the paid period</option>
                            <option value="now">Straight away</option>
                          </SelectField>
                          <p className="text-xs text-muted">
                            {x.endRevokesAccess && x.billing === "subscription"
                              ? "Course and community access from this product is removed when it ends."
                              : x.endRevokesAccess
                                ? "Course and community access is removed when it ends, unless every instalment was paid."
                                : "Access from this product stays."}
                          </p>
                        </FormDialog>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table></div>
        </Card>
      ) : null}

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
                  <td className={`${table.td} whitespace-nowrap text-muted`}>{zoneTime(o.createdAt, ctx.subAccount.timezone)}</td>
                  <td className={table.td}>
                    {o.contactId ? (
                      <Link href={`/s/${subAccountId}/contacts/${o.contactId}`} className="font-medium text-ink hover:underline">{o.customer.name || o.customer.email}</Link>
                    ) : (
                      <span>{o.customer.name || o.customer.email}</span>
                    )}
                  </td>
                  <td className={table.td}>
                    {o.productName}
                    {o.subscriptionSeq ? <span className="block text-xs text-muted">Payment {o.subscriptionSeq}{subTotal.get(o.subscriptionId!) ? ` of ${subTotal.get(o.subscriptionId!)}` : ""}</span> : null}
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
                  <td className={`${table.td} whitespace-nowrap text-right`}>
                    {invoiceOf.get(o.id) ? (
                      <Link href={`/s/${subAccountId}/payments/invoices/${invoiceOf.get(o.id)!.id}`} className="mr-2 text-sm text-brand hover:underline">
                        {invoiceOf.get(o.id)!.number}
                      </Link>
                    ) : canCancel && tax.complete && o.status === "paid" && o.currency === "INR" && items.some((p) => p.id === o.productId && p.gstApplicable) ? (
                      <ActionForm action={issueInvoiceAction.bind(null, subAccountId, o.id)} className="mr-1 inline-block">
                        <SubmitButton variant="ghost" size="sm">Issue invoice</SubmitButton>
                      </ActionForm>
                    ) : null}
                    {invoiceOf.get(o.id)
                      ? (doneRefunds.get(o.id) ?? []).map((r) => {
                          const cn = creditNoteOf.get(r.id);
                          if (cn) {
                            return (
                              <Link key={r.id} href={`/s/${subAccountId}/payments/credit-notes/${cn.id}`} className={`mr-2 text-sm hover:underline ${cn.cancelledAt ? "text-muted line-through" : "text-brand"}`} title={`Credit note for ${formatMoney(cn.total, cn.currency)}`}>
                                {cn.number}
                              </Link>
                            );
                          }
                          return canCancel ? (
                            <ActionForm key={r.id} action={issueCreditNoteAction.bind(null, subAccountId, r.id)} className="mr-1 inline-block">
                              <SubmitButton variant="ghost" size="sm">Issue credit note</SubmitButton>
                            </ActionForm>
                          ) : null;
                        })
                      : null}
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
