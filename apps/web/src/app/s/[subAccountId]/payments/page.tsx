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
  PROVIDER_KEYS,
  priceLabel,
  type ProviderKey,
  SALES_ROLES,
  SUBSCRIPTION_STATUSES,
  subscriptionPlanOptions,
  type PlanOption,
  oneByOne,
} from "@asr/core";
import { BarChart3, CreditCard, FileText, TicketPercent } from "lucide-react";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CopyLink } from "@/components/copy-link";
import { FormDialog } from "@/components/form-dialog";
import { Badge, ButtonLink, Card, CardBody, CardHeader, Checkbox, EmptyState, Field, Label, PageHeader, SelectField, table } from "@/components/ui";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { zoneTime } from "@/lib/zone-time";
import {
  cancelSubscriptionAction,
  pauseSubscriptionAction,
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
  setPaymentOptionsAction,
  setProductStockAction,
  setProductStatusAction,
  duplicateProductAction,
  setPlanGroupAction,
  setProductAccessAction,
} from "./actions";
import { BillingFields } from "./billing-fields";
import { GstFields } from "./gst-fields";
import { CheckoutLinkCell } from "./checkout-link-cell";
import { ProductDialogs, RefundDialog, type ProductChoice } from "./row-dialogs";

export const metadata = { title: "Payments" };

/** What each gateway's card and Connect dialog say (docs/PAYMENTS.md has the full setup). */
const GATEWAY_SETUP: Record<ProviderKey, { blurb: string; help: string; events: string; keyLabel: string | null; keyPlaceholder?: string; secretLabel: string; secretPlaceholder?: string }> = {
  razorpay: {
    blurb: "UPI, cards and netbanking (India).",
    help: "Razorpay dashboard → Account & Settings → API keys. Test keys work for trying it out.",
    events:
      "Events to send: payment_link.paid, refund.processed, refund.failed, subscription.authenticated, subscription.activated, subscription.charged, subscription.pending, subscription.halted, subscription.cancelled, subscription.completed (refund events keep refunds made in your dashboard in step; subscription events record renewals).",
    keyLabel: "Key id",
    keyPlaceholder: "rzp_live_…",
    secretLabel: "Key secret",
  },
  stripe: {
    blurb: "Cards worldwide.",
    help: "Stripe dashboard → Developers → API keys. Use a restricted key with Checkout Sessions write access if you prefer.",
    events:
      "Events to send: checkout.session.completed, checkout.session.async_payment_succeeded, refund.updated, refund.failed, invoice.paid, invoice.payment_failed, customer.subscription.created, customer.subscription.updated, customer.subscription.deleted (refund events keep refunds made in your dashboard in step; subscription events record renewals).",
    keyLabel: null,
    secretLabel: "Secret key",
    secretPlaceholder: "sk_live_…",
  },
  payu: {
    blurb: "UPI, cards, netbanking and wallets (India). One-time payments.",
    help: "PayU dashboard → Developers (or Payment Gateway → Key & Salt): the merchant key and salt. Pick Test for keys from test.payu.in.",
    events: "In PayU's dashboard → Webhooks, add this URL for successful payments. Payments also confirm when the buyer comes back.",
    keyLabel: "Merchant key",
    secretLabel: "Salt",
  },
  cashfree: {
    blurb: "UPI, cards, netbanking and wallets (India). One-time payments.",
    help: "Cashfree dashboard → Developers → API keys (Payment Gateway): the App ID and secret key. Pick Test for sandbox keys.",
    events: "Sent with every payment link, so payments confirm on their own. For refunds made in Cashfree's dashboard, add this URL under Developers → Webhooks (refund events).",
    keyLabel: "App ID",
    keyPlaceholder: "TEST… or your live App ID",
    secretLabel: "Secret key",
    secretPlaceholder: "cfsk_ma_…",
  },
  instamojo: {
    blurb: "UPI, cards and netbanking (India). One-time payments in INR.",
    help: "Instamojo dashboard → API & Plugins: the client ID, client secret and private salt. Pick Test for keys from test.instamojo.com.",
    events: "Sent with every payment request, so payments confirm on their own. Refunds made in Instamojo's dashboard aren't seen here: refund from Recent orders instead.",
    keyLabel: "Client ID",
    secretLabel: "Client secret",
  },
};
const STATUS_TONE = { paid: "success", pending: "warning", failed: "danger", refunded: "neutral" } as const;
const DAY: Intl.DateTimeFormatOptions = { dateStyle: "medium" };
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
  // What the per-row dialogs (row-dialogs.tsx) need, made once: every row gets the same lists.
  const productChoices: ProductChoice[] = items.map((p) => ({ id: p.id, name: p.name, money: formatMoney(p.amount, p.currency), billing: p.billing, currency: p.currency, provider: p.provider, status: p.status }));
  const choiceOf = new Map(productChoices.map((c) => [c.id, c]));
  const courseChoices = courseList.map((c) => ({ id: c.id, title: c.title }));
  const communityChoices = communityList.map((c) => ({ id: c.id, label: communityLabel(c) }));
  const salesRoles = Object.entries(SALES_ROLES);
  const gstInfo = { profileHref, registered: tax.complete, rate: tax.gstRate };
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
          <Label hint="only these products are discounted; none ticked = the whole order">Works on</Label>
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
      <BillingFields
        webhookMissing={!accounts.some((a) => a.provider === "razorpay" || a.provider === "stripe") || accounts.some((a) => (a.provider === "razorpay" || a.provider === "stripe") && !a.hasWebhookSecret)}
        webhookUrls={{ razorpay: `${origin}/api/payments/webhook/razorpay/${subAccountId}`, stripe: `${origin}/api/payments/webhook/stripe/${subAccountId}` }}
        provider={accounts[0]?.provider ?? "razorpay"}
        // Razorpay and Stripe are always offered (connect later); the others once they're connected.
        gateways={PROVIDER_KEYS.filter((k) => k === "razorpay" || k === "stripe" || connected.has(k)).map((k) => ({ key: k, label: PAYMENT_PROVIDERS[k], connected: connected.has(k) }))}
      />
      <GstFields profileHref={profileHref} registered={tax.complete} rate={tax.gstRate} />
      <Field label="Limited stock" name="stockLimit" type="number" min={1} max={1000000} placeholder="Unlimited" hint="optional: how many can be sold, e.g. seats" />
      <Checkbox label={'Show "Only N left" on the checkout page'} name="showStockLeft" />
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
            <ButtonLink href={`/s/${subAccountId}/payments/revenue`} variant="ghost">
              <BarChart3 /> Revenue report
            </ButtonLink>
            <ButtonLink href={`/s/${subAccountId}/payments/documents`} variant="ghost">
              <FileText /> Proposals &amp; invoices
            </ButtonLink>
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
        <Card id="gateways" className="mb-6">
          <CardHeader
            title="Payment gateways"
            description={accounts.length ? `${accounts.length} connected. Money goes straight to your own account.` : "Connect one to start selling. Money goes straight to your own account."}
          />
          <ul className="divide-y divide-line" data-gateways>
            {PROVIDER_KEYS.map((p) => {
              const acc = accounts.find((a) => a.provider === p);
              const g = GATEWAY_SETUP[p];
              const hosted = p !== "razorpay" && p !== "stripe";
              return (
                <li key={p} className="px-5 py-4" data-gateway={p}>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                    <div className="min-w-0 flex-1 basis-60">
                      <p className="flex items-center gap-2 text-sm font-semibold text-ink">
                        {PAYMENT_PROVIDERS[p]}
                        {acc ? <Badge tone={acc.testMode ? "warning" : "success"}>{acc.testMode ? "Test mode" : "Live"}</Badge> : null}
                      </p>
                      <p className="mt-0.5 text-sm text-muted">{acc ? `Connected · key ending ${acc.keyHint}` : g.blurb}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      {acc ? (
                        <ActionForm action={disconnectAccountAction.bind(null, subAccountId, p)}>
                          <SubmitButton variant="ghost" size="sm" className="text-danger">Disconnect</SubmitButton>
                        </ActionForm>
                      ) : null}
                      <FormDialog
                        trigger={acc ? "Replace keys" : `Connect ${PAYMENT_PROVIDERS[p]}`}
                        triggerVariant="secondary"
                        title={`Connect ${PAYMENT_PROVIDERS[p]}`}
                        description={g.help}
                        action={connectAccountAction.bind(null, subAccountId, p)}
                        submitLabel="Check and save"
                      >
                        {hosted ? (
                          <SelectField label="Mode" name="mode" defaultValue={acc && !acc.testMode ? "live" : "test"}>
                            <option value="test">Test (sandbox: no real money)</option>
                            <option value="live">Live</option>
                          </SelectField>
                        ) : null}
                        {g.keyLabel ? <Field label={g.keyLabel} name="publicKey" required placeholder={g.keyPlaceholder} autoComplete="off" /> : null}
                        <Field label={g.secretLabel} name="secret" type="password" required autoComplete="off" placeholder={g.secretPlaceholder} />
                        {p === "instamojo" ? <Field label="Private salt" name="webhookSecret" type="password" required autoComplete="off" /> : null}
                        {hosted ? null : <Field label="Webhook secret" name="webhookSecret" type="password" hint="recommended" autoComplete="off" />}
                        <p className="text-xs text-muted">
                          Keys are encrypted and only used to create checkouts and confirm payments. Money goes straight to your account.
                          {hosted ? ` ${PAYMENT_PROVIDERS[p]} takes one-time payments here; use Razorpay or Stripe for subscriptions and instalments.` : null}
                        </p>
                      </FormDialog>
                    </div>
                  </div>
                  {acc ? (
                    <div className="mt-3 space-y-2 rounded-lg bg-surface-muted/60 p-3 text-sm">
                      <p className="text-muted">Webhook URL (add it in your {PAYMENT_PROVIDERS[p]} dashboard so payments confirm even if the buyer closes the tab):</p>
                      <CopyLink url={`${origin}/api/payments/webhook/${p}/${subAccountId}`} />
                      <p className="text-xs text-muted">
                        {g.events}
                        {acc.hasWebhookSecret || hosted ? null : <span className="mt-1 block text-warning">No webhook secret saved: subscriptions and instalments can&apos;t be sold until you add one (Replace keys).</span>}
                      </p>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </Card>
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
                    {p.paymentOptions?.options.length ? (
                      <span data-payment-options className="block text-xs text-muted">
                        Payment options: {p.paymentOptions.options.map((o) => o.label || choiceOf.get(o.productId)?.name || "removed product").join(", ")}
                      </span>
                    ) : null}
                    {p.stockLimit !== null ? (
                      <span data-product-stock className={`block text-xs ${(p.stockSold ?? 0) >= p.stockLimit ? "font-medium text-red-600" : "text-muted"}`}>
                        {(p.stockSold ?? 0) >= p.stockLimit ? `Sold out (${p.stockLimit})` : `${p.stockLimit - (p.stockSold ?? 0)} of ${p.stockLimit} left`}
                      </span>
                    ) : null}
                  </td>
                  <td className={`${table.td} whitespace-nowrap`}>{p.sales} · {formatMoney(p.revenue, p.currency)}</td>
                  <td className={table.td}><CheckoutLinkCell url={`${origin}/pay/${p.id}`} name={p.name} /></td>
                  <td className={`${table.td} text-right`}>
                    {manager ? (
                      <div className="flex items-center justify-end gap-1">
                        <ProductDialogs
                          p={{ ...choiceOf.get(p.id)!, bumpProductId: p.bumpProductId, bumpHeadline: p.bumpHeadline, bumpDescription: p.bumpDescription, upsellProductId: p.upsellProductId, upsellHeadline: p.upsellHeadline, upsellDescription: p.upsellDescription, downsellProductId: p.downsellProductId, downsellHeadline: p.downsellHeadline, downsellDescription: p.downsellDescription, courseId: p.courseId, communityId: p.communityId, gstApplicable: p.gstApplicable, gstInclusive: p.gstInclusive, hsnSac: p.hsnSac, salesRole: p.salesRole, planGroup: p.planGroup, stockLimit: p.stockLimit, showStockLeft: p.showStockLeft, stockSold: p.stockSold, quantityMax: p.quantityMax ?? null, paymentOptions: p.paymentOptions ?? null }}
                          products={productChoices}
                          courses={courseChoices}
                          communities={communityChoices}
                          salesRoles={salesRoles}
                          gst={gstInfo}
                          actions={{
                            bump: setOrderBumpAction.bind(null, subAccountId, p.id),
                            offers: setProductOffersAction.bind(null, subAccountId, p.id),
                            access: setProductAccessAction.bind(null, subAccountId, p.id),
                            gst: setProductGstAction.bind(null, subAccountId, p.id),
                            salesRole: setProductSalesRoleAction.bind(null, subAccountId, p.id),
                            stock: setProductStockAction.bind(null, subAccountId, p.id),
                            options: setPaymentOptionsAction.bind(null, subAccountId, p.id),
                            planGroup: setPlanGroupAction.bind(null, subAccountId, p.id),
                          }}
                        />
                        <ActionForm action={duplicateProductAction.bind(null, subAccountId, p.id)}>
                          <SubmitButton variant="ghost" size="sm" aria-label={`Duplicate ${p.name}`}>Duplicate</SubmitButton>
                        </ActionForm>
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
                    <td className={`${table.td} whitespace-nowrap`}>{c.expiresAt ? zoneTime(c.expiresAt, ctx.subAccount.timezone, DAY) : "No end date"}</td>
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
                      <span className="block text-xs text-muted">Since {zoneTime(x.startedAt ?? x.createdAt, ctx.subAccount.timezone, DAY)}</span>
                    </td>
                    <td className={table.td}>
                      {x.productName}
                      <span className="block text-xs text-muted">{label}</span>
                    </td>
                    <td className={table.td}>
                      {x.paidCount}{x.totalCount ? ` of ${x.totalCount}` : ""}
                      {x.currentPeriodEnd && live && !x.pausedAt ? (
                        <span className="block text-xs text-muted">{x.cancelAtPeriodEnd ? "Ends" : "Next"} {zoneTime(x.currentPeriodEnd, ctx.subAccount.timezone, DAY)}</span>
                      ) : null}
                    </td>
                    <td className={table.td}>
                      {x.status === "active" && x.pausedAt ? (
                        <span data-subscription-paused="">
                          <Badge tone="warning">Paused</Badge>
                          <span className="block text-xs text-muted">Since {zoneTime(x.pausedAt, ctx.subAccount.timezone, DAY)}</span>
                        </span>
                      ) : x.status === "active" && x.paidCount === 0 && x.trialEndsAt ? (
                        <Badge tone="neutral">Free trial</Badge>
                      ) : (
                        <Badge tone={SUB_TONE[x.status as "active"] ?? "neutral"}>{SUBSCRIPTION_STATUSES[x.status as "active"] ?? x.status}</Badge>
                      )}
                      {x.accessPausedAt ? (
                        <span className="mt-1 block" data-access-paused="">
                          <Badge tone="warning">Access paused</Badge>
                        </span>
                      ) : null}
                      {x.cancelAtPeriodEnd && live ? <span className="block text-xs text-muted">Cancels at period end</span> : null}
                      {x.changeProductId ? (
                        <span className="block text-xs text-muted">
                          {x.changeConfirmedAt ? "Switches to" : "Switching to"} {productName.get(x.changeProductId) ?? "another plan"}
                          {x.changeConfirmedAt && x.currentPeriodEnd ? ` on ${zoneTime(x.currentPeriodEnd, ctx.subAccount.timezone, DAY)}` : ""}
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
                      {canCancel && x.status === "active" && x.billing === "subscription" && x.pausedAt ? (
                        <FormDialog
                          trigger="Resume"
                          triggerVariant="ghost"
                          title={`Resume ${who}'s subscription`}
                          description={`${PAYMENT_PROVIDERS[x.provider as "razorpay"] ?? x.provider} starts charging again from the next billing date.`}
                          action={pauseSubscriptionAction.bind(null, subAccountId, x.id, false)}
                          submitLabel="Resume"
                        >
                          <p className="text-xs text-muted">Nothing is charged for the time it was paused.</p>
                        </FormDialog>
                      ) : canCancel && x.status === "active" && x.billing === "subscription" && !x.cancelAtPeriodEnd && !x.changeProductId && !(x.paidCount === 0 && x.trialEndsAt) ? (
                        <FormDialog
                          trigger="Pause"
                          triggerVariant="ghost"
                          title={`Pause ${who}'s subscription`}
                          description={`${PAYMENT_PROVIDERS[x.provider as "razorpay"] ?? x.provider} takes no payments until you resume it. ${x.provider === "stripe" ? "Invoices due while it's paused are voided." : "Razorpay can't pause subscriptions paid by UPI AutoPay; it says so if this is one."}`}
                          action={pauseSubscriptionAction.bind(null, subAccountId, x.id, true)}
                          submitLabel="Pause"
                        >
                          <p className="text-xs text-muted">Course and community access from this product stays while it&apos;s paused. The buyer sees &quot;Paused&quot; in My account.</p>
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
                    {o.quantity > 1 ? <span data-order-quantity className="text-muted"> × {o.quantity}</span> : null}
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
                      <RefundDialog
                        who={o.customer.name || o.customer.email || "this order"}
                        provider={PAYMENT_PROVIDERS[o.provider as "razorpay"] ?? o.provider}
                        left={o.amount - o.refundedAmount}
                        leftMoney={formatMoney(o.amount - o.refundedAmount, o.currency)}
                        action={refundOrderAction.bind(null, subAccountId, o.id)}
                      />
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
