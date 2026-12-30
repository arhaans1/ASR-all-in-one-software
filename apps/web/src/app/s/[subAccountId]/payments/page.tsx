import {
  canManage,
  connectedGateways,
  CURRENCIES,
  describeCoupon,
  formatMoney,
  gatewayTakes,
  getTaxProfile,
  listClientPlans,
  listCoupons,
  listCommunities,
  listCourses,
  listProducts,
  listSubscriptions,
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
import { ArrowRight, CreditCard, FileText, TicketPercent } from "lucide-react";
import { redirect } from "next/navigation";
import { IntentLink as Link } from "@/components/intent-link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { FormDialog } from "@/components/form-dialog";
import { Badge, ButtonLink, Card, CardBody, CardHeader, Checkbox, EmptyState, Field, Label, PageHeader, SelectField, table } from "@/components/ui";
import { audienceOrigin } from "@/lib/audience-origin";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { zoneTime } from "@/lib/zone-time";
import {
  cancelSubscriptionAction,
  pauseSubscriptionAction,
  changePlanAction,
  createCouponAction,
  createProductAction,
  setCouponStatusAction,
  updateCouponAction,
  setOrderBumpAction,
  setProductOffersAction,
  setProductGstAction,
  setProductSalesRoleAction,
  setPaymentOptionsAction,
  setProductStockAction,
  setProductStatusAction,
  duplicateProductAction,
  updateProductDetailsAction,
  setPlanGroupAction,
  setProductAccessAction,
} from "./actions";
import { BillingFields } from "./billing-fields";
import { GstFields } from "./gst-fields";
import { CheckoutLinkCell } from "./checkout-link-cell";
import { CouponFields, dayIn } from "./coupon-fields";
import { GatewaysHashRedirect } from "./gateways-hash-redirect";
import { PaymentsTabs } from "./payments-tabs";
import { ProductDialogs, type ProductChoice } from "./row-dialogs";

export const metadata = { title: "Payments" };

const DAY: Intl.DateTimeFormatOptions = { dateStyle: "medium" };
const SUB_TONE = { pending: "neutral", active: "success", past_due: "danger", cancelled: "neutral", completed: "success" } as const;

/** `?tab=` deep links to the other tabs (e.g. `?tab=gateways`), which are their own addresses. */
const TAB_PATHS: Record<string, string> = {
  gateways: "/gateways",
  gateway: "/gateways",
  "connect-gateway": "/gateways",
  transactions: "/transactions",
  analytics: "/revenue",
  revenue: "/revenue",
};

export default async function PaymentsPage({
  params,
  searchParams,
}: {
  params: Promise<{ subAccountId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { subAccountId } = await params;
  const tab = (await searchParams).tab;
  const tabPath = typeof tab === "string" ? TAB_PATHS[tab.toLowerCase()] : undefined;
  if (tabPath) redirect(`/s/${subAccountId}/payments${tabPath}`);
  // Products, orders and the rest load while the access check runs (RLS applies), in two transactions
  // side by side.
  const catalog = startLoading(
    asUser((tx) => oneByOne(() => listProducts(tx, subAccountId), () => listCoupons(tx, subAccountId), () => getTaxProfile(tx, subAccountId))),
  );
  const history = startLoading(asUser((tx) => listSubscriptions(tx, subAccountId, { limit: 100 })));
  const ctx = await requireModule(subAccountId, "payments");
  // payments.manage (a sales closer too) adds products and coupons; gateways are the account's settings (settings.edit).
  const manager = ctx.level === "platform_admin" || ctx.permissions.includes("payments.manage");
  const canConnect = ctx.level === "platform_admin" || ctx.permissions.includes("settings.edit");
  const [origin, audience] = await Promise.all([requestOrigin(), audienceOrigin(subAccountId)]);
  const sellsPlans = manager && canManage(ctx.level) && ctx.subAccount.kind === "internal";
  const perms = ctx.permissions; // came with the account (requireSubAccount)
  const [[items, couponList, tax], subs, [accounts, courseList, communityList, clientPlans]] = await Promise.all([
    catalog(),
    history(),
    manager
      ? asUser((tx) =>
          oneByOne(
            () => connectedGateways(tx, subAccountId),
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
  const profileHref = `/s/${subAccountId}/profile`;
  const gatewaysHref = `/s/${subAccountId}/payments/gateways`;
  const gstNeedsProfile = items.some((p) => p.gstApplicable && p.status === "active") && !tax.complete;
  const canCancel = perms.includes("payments.manage");
  const connected = new Set(accounts.map((a) => a.provider));
  const withWebhook = new Set(accounts.filter((a) => a.hasWebhookSecret).map((a) => a.provider));
  // Gateway setup lives on Connect Gateway; Products shows at most one slim line pointing there (admins only).
  const live = items.filter((p) => p.status === "active");
  const unconnected = live.find((p) => !connected.has(p.provider as ProviderKey));
  const hookless = live.find((p) => p.billing !== "one_time" && connected.has(p.provider as ProviderKey) && !withWebhook.has(p.provider as ProviderKey));
  const gatewayNote = !canConnect
    ? null
    : accounts.length === 0
      ? { text: "No gateway connected yet.", href: gatewaysHref }
      : unconnected
        ? { text: `${PAYMENT_PROVIDERS[unconnected.provider as ProviderKey]} isn't connected, so its products can't be bought.`, href: `${gatewaysHref}#gateway-${unconnected.provider}` }
        : hookless
          ? { text: `Subscriptions and instalments need ${PAYMENT_PROVIDERS[hookless.provider as ProviderKey]}'s webhook${hookless.provider === "paypal" ? "" : " secret"}.`, href: `${gatewaysHref}#gateway-${hookless.provider}` }
          : null;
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
  const productDetails = { gateways: PROVIDER_KEYS.map((k) => ({ key: k, label: PAYMENT_PROVIDERS[k], connected: connected.has(k) })), currencies: CURRENCIES };
  const now = Date.now();

  // Products a coupon can name: active ones (an edited coupon also keeps any it already names).
  const couponProducts = items.filter((p) => p.status === "active").map((p) => ({ id: p.id, label: `${p.name} (${formatMoney(p.amount, p.currency)})` }));
  const couponProductsFor = (ids: string[]) => [
    ...couponProducts,
    ...items.filter((p) => p.status !== "active" && ids.includes(p.id)).map((p) => ({ id: p.id, label: `${p.name} (archived)` })),
  ];
  const newCoupon = manager ? (
    <FormDialog trigger="New coupon" triggerVariant="secondary" title="New coupon" description="Buyers type the code on the checkout page. You can also share a link that fills it in: add ?coupon=CODE to a checkout link." action={createCouponAction.bind(null, subAccountId)} submitLabel="Create coupon">
      <CouponFields products={couponProducts} currencies={CURRENCIES} />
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
        paypalWebhookMissing={connected.has("paypal") && !withWebhook.has("paypal")}
        // The form starts in INR, which PayPal can't take.
        provider={accounts.find((a) => gatewayTakes(a.provider, "INR"))?.provider ?? "razorpay"}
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
      <Field label="If the payment fails, send buyers to" name="failedUrl" hint="optional: otherwise a page with a Try again button" placeholder="https://…" />
    </FormDialog>
  ) : null;

  return (
    <>
      <PageHeader
        title="Payments"
        description="Take payments into your own payment gateway account. Every sale creates or updates the contact."
        actions={
          <>
            <ButtonLink href={`/s/${subAccountId}/payments/documents`} variant="ghost">
              <FileText /> Proposals &amp; invoices
            </ButtonLink>
            {newProduct}
          </>
        }
      />
      <PaymentsTabs subAccountId={subAccountId} current="" />
      <GatewaysHashRedirect href={gatewaysHref} />
      {gstNeedsProfile ? (
        <div role="status" className="mb-6 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-ink">
          Some products have GST turned on, but the business profile isn&apos;t complete, so no GST is added and no invoices are issued.{" "}
          <Link href={profileHref} className="font-medium underline">Add GSTIN, legal name and address</Link>
        </div>
      ) : null}

      {gatewayNote ? (
        <p role="status" data-no-gateway className="-mt-2 mb-4 flex min-w-0 items-center gap-2 text-sm text-muted">
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning" />
          <span className="min-w-0">{gatewayNote.text}</span>
          <Link href={gatewayNote.href} className="inline-flex shrink-0 items-center gap-1 font-medium text-brand hover:underline">
            Connect Gateway <ArrowRight className="size-3.5" />
          </Link>
        </p>
      ) : null}

      <Card className="mb-6">
        <CardHeader title="Products" actions={<Link href={`/s/${subAccountId}/payments/transactions`} className="text-sm font-medium text-brand underline decoration-brand/40 underline-offset-4 hover:decoration-brand">See every sale</Link>} />
        {items.length === 0 ? (
          <CardBody>
            <EmptyState icon={CreditCard} title="No products yet" action={newProduct}>Add something to sell, then share its checkout link.</EmptyState>
          </CardBody>
        ) : (
          <div className="overflow-x-auto"><table className={`${table.table} ${table.stack}`}>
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
                  <td className={table.td} data-main="">
                    <span className="font-medium text-ink">{p.name}</span>
                    {p.courseId || p.communityId ? (
                      <span className="block text-xs text-muted">
                        Gives: {[p.courseId ? (courseTitle.get(p.courseId) ?? "a course") : null, p.communityId ? (communityName.get(p.communityId) ?? "a community") : null].filter(Boolean).join(" + ")}
                      </span>
                    ) : null}
                    {p.bumpProductId ? <span className="block text-xs text-muted">Order bump: {productName.get(p.bumpProductId) ?? "another product"}</span> : null}
                    {p.upsellProductId ? <span className="block text-xs text-muted">Upsell: {productName.get(p.upsellProductId) ?? "another product"}{p.downsellProductId ? `, downsell: ${productName.get(p.downsellProductId) ?? "another product"}` : ""}</span> : null}
                    {p.status === "archived" ? <Badge className="ml-2">Archived</Badge> : null}
                  </td>
                  <td className={table.td} data-label="Price">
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
                  <td className={`${table.td} whitespace-nowrap`} data-label="Sales">{p.sales} · {formatMoney(p.revenue, p.currency)}</td>
                  <td className={table.td} data-label="Checkout link"><CheckoutLinkCell url={`${audience}/pay/${p.id}`} name={p.name} /></td>
                  <td className={`${table.td} text-right`}>
                    {manager ? (
                      <div className="flex flex-wrap items-center justify-end gap-1 max-sm:-ml-2 max-sm:justify-start">
                        <ProductDialogs
                          p={{ ...choiceOf.get(p.id)!, price: p.amount / 100, description: p.description, tags: p.tags ?? [], successMessage: p.successMessage, redirectUrl: p.redirectUrl, failedUrl: p.failedUrl ?? null, sales: p.sales ?? 0, bumpProductId: p.bumpProductId, bumpHeadline: p.bumpHeadline, bumpDescription: p.bumpDescription, upsellProductId: p.upsellProductId, upsellHeadline: p.upsellHeadline, upsellDescription: p.upsellDescription, downsellProductId: p.downsellProductId, downsellHeadline: p.downsellHeadline, downsellDescription: p.downsellDescription, courseId: p.courseId, communityId: p.communityId, gstApplicable: p.gstApplicable, gstInclusive: p.gstInclusive, hsnSac: p.hsnSac, salesRole: p.salesRole, planGroup: p.planGroup, stockLimit: p.stockLimit, showStockLeft: p.showStockLeft, stockSold: p.stockSold, quantityMax: p.quantityMax ?? null, paymentOptions: p.paymentOptions ?? null }}
                          products={productChoices}
                          courses={courseChoices}
                          communities={communityChoices}
                          salesRoles={salesRoles}
                          gst={gstInfo}
                          details={productDetails}
                          actions={{
                            details: updateProductDetailsAction.bind(null, subAccountId, p.id),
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
          <div className="overflow-x-auto"><table className={`${table.table} ${table.stack}`}>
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
                const notYet = c.startsAt ? c.startsAt.getTime() > now : false;
                const usedUp = c.maxRedemptions !== null && c.redemptions >= c.maxRedemptions;
                return (
                  <tr key={c.id} className={table.row}>
                    <td className={table.td} data-main="">
                      <span className="font-mono font-medium text-ink">{c.code}</span>
                      {c.status === "archived" ? <Badge className="ml-2">Archived</Badge> : expired ? <Badge tone="warning" className="ml-2">Expired</Badge> : usedUp ? <Badge tone="warning" className="ml-2">Used up</Badge> : notYet ? <Badge className="ml-2">Scheduled</Badge> : null}
                      {c.oncePerCustomer ? <span className="block text-xs text-muted">Once per customer</span> : null}
                    </td>
                    <td className={table.td} data-label="Discount">{describeCoupon(c)}</td>
                    <td className={`${table.td} max-w-64 truncate`} data-label="Works on">{c.productIds.length ? c.productIds.map((id) => productName.get(id) ?? "a removed product").join(", ") : "Every product"}</td>
                    <td className={table.td} data-label="Used">
                      {c.redemptions}{c.maxRedemptions !== null ? ` / ${c.maxRedemptions}` : ""}
                      {c.discounted ? <span className="text-muted"> · {formatMoney(c.discounted, c.currency ?? "INR")} off</span> : null}
                    </td>
                    <td className={`${table.td} whitespace-nowrap`} data-label="Valid until">
                      {c.expiresAt ? zoneTime(c.expiresAt, ctx.subAccount.timezone, DAY) : "No end date"}
                      {c.startsAt ? <span data-coupon-starts className="block text-xs text-muted">from {zoneTime(c.startsAt, ctx.subAccount.timezone, DAY)}</span> : null}
                    </td>
                    <td className={`${table.td} text-right`}>
                      {manager ? (
                        <div className="flex flex-wrap items-center justify-end gap-1 max-sm:-ml-2 max-sm:justify-start">
                          <FormDialog
                            trigger="Edit"
                            triggerVariant="ghost"
                            triggerSize="sm"
                            triggerLabel={`Edit ${c.code}`}
                            title={`Edit ${c.code}`}
                            description="Orders already paid keep the discount they got. Checkouts from now on use the new terms."
                            action={updateCouponAction.bind(null, subAccountId, c.id)}
                            submitLabel="Save"
                          >
                            <CouponFields
                              products={couponProductsFor(c.productIds)}
                              currencies={CURRENCIES}
                              defaults={{
                                code: c.code,
                                kind: c.kind,
                                value: c.kind === "fixed" ? c.value / 100 : c.value,
                                currency: c.currency,
                                productIds: c.productIds,
                                maxRedemptions: c.maxRedemptions,
                                startsOn: dayIn(c.startsAt, ctx.subAccount.timezone),
                                expiresOn: dayIn(c.expiresAt, ctx.subAccount.timezone),
                                oncePerCustomer: c.oncePerCustomer,
                              }}
                            />
                          </FormDialog>
                          <ActionForm action={setCouponStatusAction.bind(null, subAccountId, c.id, c.status === "active" ? "archived" : "active")}>
                            <SubmitButton variant="ghost" size="sm">{c.status === "active" ? "Archive" : "Restore"}</SubmitButton>
                          </ActionForm>
                        </div>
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
          <CardHeader title="Subscriptions and instalments" description="Each payment also appears under Transactions." />
          <div className="overflow-x-auto"><table className={`${table.table} ${table.stack}`}>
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
                    <td className={table.td} data-main="">
                      {x.contactId ? (
                        <Link href={`/s/${subAccountId}/contacts/${x.contactId}`} className="font-medium text-ink hover:underline">{who}</Link>
                      ) : (
                        <span>{who}</span>
                      )}
                      <span className="block text-xs text-muted">Since {zoneTime(x.startedAt ?? x.createdAt, ctx.subAccount.timezone, DAY)}</span>
                    </td>
                    <td className={table.td} data-label="Product">
                      {x.productName}
                      <span className="block text-xs text-muted">{label}</span>
                    </td>
                    <td className={table.td} data-label="Payments">
                      {x.paidCount}{x.totalCount ? ` of ${x.totalCount}` : ""}
                      {x.currentPeriodEnd && live && !x.pausedAt ? (
                        <span className="block text-xs text-muted">{x.cancelAtPeriodEnd ? "Ends" : "Next"} {zoneTime(x.currentPeriodEnd, ctx.subAccount.timezone, DAY)}</span>
                      ) : null}
                    </td>
                    <td className={table.td} data-label="Status">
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
                          description={`${PAYMENT_PROVIDERS[x.provider as "razorpay"] ?? x.provider} takes no payments until you resume it. ${x.provider === "paypal" ? "PayPal tells the buyer that it's paused." : x.provider === "stripe" ? "Invoices due while it's paused are voided." : "Razorpay can't pause subscriptions paid by UPI AutoPay; it says so if this is one."}`}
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
                          description={`No more payments will be taken through ${PAYMENT_PROVIDERS[x.provider as "razorpay"] ?? x.provider}. Payments already made aren't refunded (refund them under Transactions).`}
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

    </>
  );
}
