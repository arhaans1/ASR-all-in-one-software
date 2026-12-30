import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { agencies, profiles, subAccounts } from "./tenancy";

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};

/** One product in a payment: what was charged for it (GST included) and its GST rate (0: no GST). */
export type TaxLine = { productId: string | null; name: string; hsnSac: string | null; rate: number; gross: number };

/** Who an invoice is billed to: a client's buyer (name, email, phone) or an agency (B2B: legal name, GSTIN, state, address). */
export type InvoiceBuyer = { name?: string; email?: string; phone?: string; gstin?: string | null; stateCode?: string | null; address?: string | null };

type InvoiceSeller = { legalName: string; gstin: string; address: string; stateCode: string; businessName: string };
type InvoiceLineRow = { name: string; hsnSac: string | null; rate: number; taxable: number; cgst: number; sgst: number; igst: number; total: number };

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

/**
 * A client's own Razorpay, Stripe, PayU, Cashfree, Instamojo or PayPal account (money goes straight to them). Secrets are
 * encrypted by the app (APP_ENCRYPTION_KEY) and aren't readable through the API roles. `test_mode` picks the sandbox
 * hosts of PayU, Cashfree, Instamojo and PayPal (Razorpay / Stripe test keys say so themselves).
 */
export const paymentAccounts = pgTable(
  "payment_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    provider: text("provider").notNull(),
    /** Razorpay key id, PayU merchant key, Cashfree App ID, Instamojo or PayPal client id; Stripe's publishable key or null. */
    publicKey: text("public_key"),
    encryptedSecret: text("encrypted_secret").notNull(),
    /** What checks the gateway's webhooks. PayPal: the webhook's id, which PayPal's own signature check asks for. */
    encryptedWebhookSecret: text("encrypted_webhook_secret"),
    /** Readable by admins (the secret itself isn't): recurring products need webhooks. */
    hasWebhookSecret: boolean("has_webhook_secret").generatedAlwaysAs(sql`encrypted_webhook_secret is not null`),
    keyHint: text("key_hint").notNull(),
    testMode: integer("test_mode").notNull().default(1),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "payment_accounts_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("payment_accounts_provider_key").on(t.subAccountId, t.provider),
    check("payment_accounts_provider_check", sql`${t.provider} in ('razorpay', 'stripe', 'payu', 'cashfree', 'instamojo', 'paypal')`),
  ],
);

/**
 * Something a client sells: a one-time price, a subscription (charged every interval until
 * cancelled) or instalments (charged every interval, a set number of times). `amount` is per charge.
 */
export const products = pgTable(
  "products",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    name: text("name").notNull(),
    description: text("description"),
    /** In the smallest unit (paise, cents). */
    amount: integer("amount").notNull(),
    currency: text("currency").notNull().default("INR"),
    provider: text("provider").notNull().default("razorpay"),
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    successMessage: text("success_message"),
    redirectUrl: text("redirect_url"),
    /**
     * Where buyers go when the payment fails or is cancelled (docs/PAYMENTS.md "When a payment fails"): an https page,
     * e.g. a funnel's "payment failed" step. Null: the built-in page with a "Try again" button.
     */
    failedUrl: text("failed_url"),
    /** Buying this product gives access to this course. */
    courseId: uuid("course_id"),
    /** Buying this product gives access to this community. */
    communityId: uuid("community_id"),
    /** Agency only (internal accounts): buying this creates a client account on this client plan. */
    saasPlanId: uuid("saas_plan_id"),
    /** Order bump: another product of this account offered as a tick-box at checkout. */
    bumpProductId: uuid("bump_product_id"),
    bumpHeadline: text("bump_headline"),
    bumpDescription: text("bump_description"),
    /**
     * After-payment offers (docs/PAYMENTS.md "Upsells and downsells"): once this product is paid, the buyer
     * sees the upsell; if they say no, the downsell. Each is another one-time product of this account.
     */
    upsellProductId: uuid("upsell_product_id"),
    upsellHeadline: text("upsell_headline"),
    upsellDescription: text("upsell_description"),
    downsellProductId: uuid("downsell_product_id"),
    downsellHeadline: text("downsell_headline"),
    downsellDescription: text("downsell_description"),
    /** one_time | subscription | instalments (docs/PAYMENTS.md "Subscriptions and instalments"). */
    billing: text("billing").notNull().default("one_time"),
    billingInterval: text("billing_interval"),
    billingIntervalCount: integer("billing_interval_count"),
    /** Instalments only: how many charges in all. */
    instalmentCount: integer("instalment_count"),
    /** A subscription that's cancelled (or instalments that stop early) takes away the course and community. */
    endRevokesAccess: boolean("end_revokes_access").notNull().default(true),
    /** Subscriptions only: days free before the first charge (one trial per buyer per product). */
    trialDays: integer("trial_days"),
    /** Subscriptions with the same plan group: buyers can switch between them (upgrade / downgrade). */
    planGroup: text("plan_group"),
    /** Razorpay needs a plan per price; made on the first checkout and remade when the price changes. */
    razorpayPlanId: text("razorpay_plan_id"),
    razorpayPlanKey: text("razorpay_plan_key"),
    /** GST (INR only, needs the account's GSTIN in Business profile): whether it applies and whether `amount` includes it. */
    gstApplicable: boolean("gst_applicable").notNull().default(false),
    gstInclusive: boolean("gst_inclusive").notNull().default(true),
    /** Overrides the account's HSN/SAC code on invoices. */
    hsnSac: text("hsn_sac"),
    /** Revenue reports: l1 | course | upsell | bump | subscription | other (null: worked out from how it's used). */
    salesRole: text("sales_role"),
    /** Limited stock / seats (docs/PAYMENTS.md "Limited stock"): how many can be sold in all; null is unlimited. */
    stockLimit: integer("stock_limit"),
    /** Show "Only N left" on the checkout page. */
    showStockLeft: boolean("show_stock_left").notNull().default(false),
    /** Buyers choose how many, from 1 up to this (one-time products; docs/PAYMENTS.md "Quantity"). null: always 1. */
    quantityMax: integer("quantity_max"),
    /**
     * Payment options (docs/PAYMENTS.md "Payment options"): the checkout also offers other products of the account as
     * choices, e.g. "Pay in full" (this product) or "3 monthly payments" (an instalment plan). `label` names this
     * product's choice; each option is another product with its own label. null: no choices.
     */
    paymentOptions: jsonb("payment_options").$type<{ label: string; options: { productId: string; label: string }[] }>(),
    status: text("status").notNull().default("active"),
    ...timestamps,
  },
  (t) => [
    check("products_payment_options_check", sql`${t.paymentOptions} is null or (jsonb_typeof(${t.paymentOptions}) = 'object' and pg_column_size(${t.paymentOptions}) <= 4000)`),
    check("products_quantity_max_check", sql`${t.quantityMax} is null or (${t.quantityMax} between 2 and 100 and ${t.billing} = 'one_time')`),
    check("products_stock_limit_check", sql`${t.stockLimit} is null or ${t.stockLimit} between 1 and 1000000`),
    foreignKey({ name: "products_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("products_id_sub_account_key").on(t.id, t.subAccountId),
    // The bump is always a product of the same client account.
    foreignKey({ name: "products_bump_fk", columns: [t.bumpProductId, t.subAccountId], foreignColumns: [(t.id as AnyPgColumn), (t.subAccountId as AnyPgColumn)] }),
    check("products_bump_not_self", sql`${t.bumpProductId} is null or ${t.bumpProductId} <> ${t.id}`),
    // After-payment offers are products of the same client account too.
    foreignKey({ name: "products_upsell_fk", columns: [t.upsellProductId, t.subAccountId], foreignColumns: [(t.id as AnyPgColumn), (t.subAccountId as AnyPgColumn)] }),
    foreignKey({ name: "products_downsell_fk", columns: [t.downsellProductId, t.subAccountId], foreignColumns: [(t.id as AnyPgColumn), (t.subAccountId as AnyPgColumn)] }),
    check("products_offers_not_self", sql`(${t.upsellProductId} is null or ${t.upsellProductId} <> ${t.id}) and (${t.downsellProductId} is null or ${t.downsellProductId} <> ${t.id})`),
    check("products_amount_check", sql`${t.amount} between 100 and 100000000`),
    check("products_currency_check", sql`${t.currency} in ('INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'AUD')`),
    check("products_provider_check", sql`${t.provider} in ('razorpay', 'stripe', 'payu', 'cashfree', 'instamojo', 'paypal')`),
    // Subscriptions and instalments are Razorpay, Stripe and PayPal only (docs/PAYMENTS.md "PayU, Cashfree and Instamojo").
    check("products_recurring_provider_check", sql`${t.billing} = 'one_time' or ${t.provider} in ('razorpay', 'stripe', 'paypal')`),
    // PayPal takes neither rupees nor dirhams (docs/PAYMENTS.md "PayPal"); the same list as PAYPAL_CURRENCIES and app.gateway_takes().
    check("products_paypal_currency_check", sql`${t.provider} <> 'paypal' or ${t.currency} in ('USD', 'EUR', 'GBP', 'SGD', 'AUD')`),
    check("products_status_check", sql`${t.status} in ('active', 'archived')`),
    check("products_sales_role_check", sql`${t.salesRole} is null or ${t.salesRole} in ('l1', 'course', 'upsell', 'bump', 'subscription', 'other')`),
    check("products_gst_check", sql`(not ${t.gstApplicable} or ${t.currency} = 'INR') and (${t.hsnSac} is null or ${t.hsnSac} ~ '^[0-9]{4,8}$')`),
    check(
      "products_billing_check",
      sql`(${t.billing} = 'one_time' and ${t.billingInterval} is null and ${t.billingIntervalCount} is null and ${t.instalmentCount} is null)
        or (${t.billing} = 'subscription' and ${t.billingInterval} is not null and ${t.billingIntervalCount} is not null and ${t.billingInterval} in ('week', 'month', 'year') and ${t.billingIntervalCount} between 1 and 12 and ${t.instalmentCount} is null)
        or (${t.billing} = 'instalments' and ${t.billingInterval} is not null and ${t.billingIntervalCount} is not null and ${t.instalmentCount} is not null and ${t.billingInterval} in ('week', 'month', 'year') and ${t.billingIntervalCount} between 1 and 12 and ${t.instalmentCount} between 2 and 60)`,
    ),
    check("products_trial_check", sql`${t.trialDays} is null or (${t.billing} = 'subscription' and ${t.trialDays} between 1 and 365)`),
    index("products_sub_account_idx").on(t.subAccountId),
  ],
);

/**
 * A buyer's subscription or instalment plan with the client's own Razorpay, Stripe or PayPal. Each charge
 * becomes a paid order (orders.subscription_id). Status: pending (checkout started) → active ⇄
 * past_due → cancelled or completed (all instalments paid). Only the server's app_service
 * functions write it; docs/PAYMENTS.md.
 */
export const subscriptions = pgTable(
  "subscriptions",
  {
    id: uuid("id").primaryKey(),
    ...tenantColumns,
    productId: uuid("product_id"),
    productName: text("product_name").notNull(),
    contactId: uuid("contact_id"),
    provider: text("provider").notNull(),
    /** Razorpay subscription id or Stripe checkout session id. */
    providerRef: text("provider_ref").notNull(),
    /** Razorpay, Stripe or PayPal subscription id (Stripe: known once the checkout is completed). */
    providerSubscriptionId: text("provider_subscription_id"),
    billing: text("billing").notNull(),
    status: text("status").notNull().default("pending"),
    /** Per charge, in the smallest unit. */
    amount: integer("amount").notNull(),
    currency: text("currency").notNull(),
    interval: text("interval").notNull(),
    intervalCount: integer("interval_count").notNull(),
    /** Instalments: the number of charges. Null: until cancelled. */
    totalCount: integer("total_count"),
    paidCount: integer("paid_count").notNull().default(0),
    endRevokesAccess: boolean("end_revokes_access").notNull().default(true),
    /** The free trial this checkout was given (days), and when it ends (the first charge). */
    trialDays: integer("trial_days"),
    trialEndsAt: timestamp("trial_ends_at", { withTimezone: true }),
    customer: jsonb("customer").$type<{ name?: string; email?: string; phone?: string }>().notNull().default({}),
    /** The visitor's tracking when this was made (native tracker, T5): the same keys as the contact's Tracking details. */
    tracking: jsonb("tracking").$type<Record<string, string>>().notNull().default({}),
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    /** A cancellation asked for in the app (mode now | period_end), sent by the server. */
    cancelRequestedAt: timestamp("cancel_requested_at", { withTimezone: true }),
    cancelRequestedBy: uuid("cancel_requested_by").references(() => profiles.id, { onDelete: "set null" }),
    cancelMode: text("cancel_mode"),
    /** Started from a recurring estimate or contract (docs/DOCUMENTS.md "Recurring estimates"): each charge makes a paid invoice. */
    documentId: uuid("document_id"),
    /** The provider's page for paying the first charge, reused while it's pending (documents). */
    checkoutUrl: text("checkout_url"),
    cancelSentAt: timestamp("cancel_sent_at", { withTimezone: true }),
    /**
     * A plan change asked for (to another product in the plan group): mode now (upgrade, charged the
     * difference) or cycle_end (downgrade, from the next renewal). Sent by the server; a confirmed
     * cycle_end change is applied just before the next charge is recorded.
     */
    changeProductId: uuid("change_product_id").references(() => products.id, { onDelete: "set null" }),
    changeMode: text("change_mode"),
    changeRequestedAt: timestamp("change_requested_at", { withTimezone: true }),
    changeSentAt: timestamp("change_sent_at", { withTimezone: true }),
    changeConfirmedAt: timestamp("change_confirmed_at", { withTimezone: true }),
    /**
     * Paused (docs/PAYMENTS.md "Pausing"): the provider makes no charges until it's resumed; status stays active.
     * A pause or resume asked for in the app (action pause | resume) is sent by the server like a cancellation.
     */
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    pauseAction: text("pause_action"),
    pauseRequestedAt: timestamp("pause_requested_at", { withTimezone: true }),
    pauseRequestedBy: uuid("pause_requested_by").references(() => profiles.id, { onDelete: "set null" }),
    pauseSentAt: timestamp("pause_sent_at", { withTimezone: true }),
    lastError: text("last_error"),
    /** A payment failed: the course and community access it gave is paused until it's paid (docs/PAYMENTS.md "When a recurring payment fails"). */
    accessPausedAt: timestamp("access_paused_at", { withTimezone: true }),
    /** The provider's page for paying the failed charge (Stripe hosted invoice, Razorpay subscription link). */
    payUrl: text("pay_url"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    /**
     * A client plan paid for an existing client account (docs/HIERARCHY.md "Paying for an existing account"): the
     * account the plan goes to, from the signed `?for=` link, instead of creating a new one. Same agency, kind client.
     */
    targetSubAccountId: uuid("target_sub_account_id").references(() => subAccounts.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    index("subscriptions_target_sub_account_idx").on(t.targetSubAccountId).where(sql`${t.targetSubAccountId} is not null`),
    foreignKey({ name: "subscriptions_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("subscriptions_id_sub_account_key").on(t.id, t.subAccountId),
    unique("subscriptions_provider_ref_key").on(t.provider, t.providerRef),
    uniqueIndex("subscriptions_provider_sub_key").on(t.subAccountId, t.provider, t.providerSubscriptionId).where(sql`${t.providerSubscriptionId} is not null`),
    index("subscriptions_sub_account_idx").on(t.subAccountId, t.createdAt.desc()),
    index("subscriptions_contact_idx").on(t.contactId),
    // PayPal subscriptions cancelled at the end of the paid period, which the jobs tick ends (app.end_paypal_cancelled).
    index("subscriptions_paypal_ending_idx").on(t.currentPeriodEnd).where(sql`${t.provider} = 'paypal' and ${t.cancelAtPeriodEnd}`),
    check("subscriptions_provider_check", sql`${t.provider} in ('razorpay', 'stripe', 'paypal')`),
    check("subscriptions_billing_check", sql`${t.billing} in ('subscription', 'instalments')`),
    check("subscriptions_status_check", sql`${t.status} in ('pending', 'active', 'past_due', 'cancelled', 'completed')`),
    check("subscriptions_interval_check", sql`${t.interval} in ('week', 'month', 'year') and ${t.intervalCount} between 1 and 12`),
    check("subscriptions_counts_check", sql`${t.paidCount} >= 0 and (${t.totalCount} is null or ${t.totalCount} between 2 and 60)`),
    check("subscriptions_cancel_mode_check", sql`${t.cancelMode} is null or ${t.cancelMode} in ('now', 'period_end')`),
    check("subscriptions_trial_check", sql`${t.trialDays} is null or ${t.trialDays} between 1 and 365`),
    check("subscriptions_change_mode_check", sql`${t.changeMode} is null or ${t.changeMode} in ('now', 'cycle_end')`),
    check("subscriptions_pay_url_check", sql`${t.payUrl} is null or (${t.payUrl} like 'https://%' and length(${t.payUrl}) <= 2000)`),
  ],
);

/**
 * A recurring charge (instalment or renewal) that failed at the provider (docs/PAYMENTS.md "When a recurring payment
 * fails"). Written only by the server after a signed webhook; resolved when the subscription is paid again.
 */
export const subscriptionPaymentFailures = pgTable(
  "subscription_payment_failures",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    subscriptionId: uuid("subscription_id").notNull(),
    contactId: uuid("contact_id"),
    provider: text("provider").notNull(),
    /** Stripe invoice id, or "pending:<Razorpay subscription id>:<payments made>". */
    providerRef: text("provider_ref").notNull(),
    amount: integer("amount").notNull(),
    currency: text("currency").notNull().default("INR"),
    reason: text("reason"),
    failedAt: timestamp("failed_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    /** The buyer was emailed the "Pay now" link. */
    emailedAt: timestamp("emailed_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "subscription_payment_failures_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "subscription_payment_failures_subscription_fk", columns: [t.subscriptionId, t.subAccountId], foreignColumns: [subscriptions.id, subscriptions.subAccountId] }).onDelete("cascade"),
    unique("subscription_payment_failures_ref_key").on(t.subscriptionId, t.providerRef),
    index("subscription_payment_failures_sub_account_idx").on(t.subAccountId, t.failedAt.desc()),
    index("subscription_payment_failures_contact_idx").on(t.contactId),
    check("subscription_payment_failures_amount_check", sql`${t.amount} >= 0`),
    check("subscription_payment_failures_reason_check", sql`${t.reason} is null or length(${t.reason}) <= 500`),
    check("subscription_payment_failures_ref_check", sql`length(${t.providerRef}) between 1 and 200`),
  ],
);

/** One checkout. Becomes "paid" only after the provider confirms it (webhook or status check). */
export const orders = pgTable(
  "orders",
  {
    id: uuid("id").primaryKey(),
    ...tenantColumns,
    productId: uuid("product_id"),
    productName: text("product_name").notNull(),
    contactId: uuid("contact_id"),
    amount: integer("amount").notNull(),
    currency: text("currency").notNull(),
    provider: text("provider").notNull(),
    /**
     * Razorpay order id (pop-up) or payment link id, Stripe checkout session id, PayU transaction id (txnid), Cashfree
     * order id (pop-up, "asr_…") or link id, or Instamojo payment request id.
     */
    providerRef: text("provider_ref").notNull(),
    providerPaymentId: text("provider_payment_id"),
    status: text("status").notNull().default("pending"),
    customer: jsonb("customer").$type<{ name?: string; email?: string; phone?: string }>().notNull().default({}),
    /** How many of the main product were bought (docs/PAYMENTS.md "Quantity"); `amount` and `subtotal` include it. */
    quantity: integer("quantity").notNull().default(1),
    /** Before the coupon: the product plus the order bump (null on orders from before bumps and coupons). */
    subtotal: integer("subtotal"),
    discount: integer("discount").notNull().default(0),
    couponId: uuid("coupon_id"),
    couponCode: text("coupon_code"),
    /** The order bump the buyer ticked, and its price. */
    bumpProductId: uuid("bump_product_id"),
    bumpAmount: integer("bump_amount").notNull().default(0),
    /** Refunded so far (from the app or the provider's dashboard). Equal to `amount`: status "refunded". */
    refundedAmount: integer("refunded_amount").notNull().default(0),
    /** A charge of a subscription or instalment plan: which one, and its number (1 = the first payment). */
    subscriptionId: uuid("subscription_id"),
    subscriptionSeq: integer("subscription_seq"),
    /** GST added on top of GST-exclusive prices (already inside `amount`). */
    taxAmount: integer("tax_amount").notNull().default(0),
    /** What the payment covers, per product, for the GST invoice (checkout orders; null on subscription charges). */
    taxLines: jsonb("tax_lines").$type<TaxLine[]>(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    /** The visitor's tracking when this was made (native tracker, T5): the same keys as the contact's Tracking details. */
    tracking: jsonb("tracking").$type<Record<string, string>>().notNull().default({}),
    /** An upsell / downsell accepted after `parentOrderId` was paid (one per step), and its checkout page while it's pending. */
    parentOrderId: uuid("parent_order_id"),
    offerStep: text("offer_step"),
    checkoutUrl: text("checkout_url"),
    /**
     * The gateway's own payment page made as the fallback of an on-page pop-up (docs/PAYMENTS.md "Checkout pop-ups"):
     * its reference, so a payment made on either is this order's. Whichever was paid ends up as `providerRef`.
     */
    fallbackRef: text("fallback_ref"),
    /** When the jobs tick last asked the gateway whether this pending order was paid. */
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    /** Paid online from a proposal, estimate, contract or invoice's page (docs/DOCUMENTS.md); key in the custom migration. */
    documentId: uuid("document_id"),
    /** A client plan paid for an existing client account (see subscriptions.targetSubAccountId). */
    targetSubAccountId: uuid("target_sub_account_id").references(() => subAccounts.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    index("orders_target_sub_account_idx").on(t.targetSubAccountId).where(sql`${t.targetSubAccountId} is not null`),
    foreignKey({ name: "orders_parent_fk", columns: [t.parentOrderId, t.subAccountId], foreignColumns: [(t.id as AnyPgColumn), (t.subAccountId as AnyPgColumn)] }),
    unique("orders_offer_key").on(t.parentOrderId, t.offerStep),
    check("orders_offer_check", sql`(${t.parentOrderId} is null) = (${t.offerStep} is null) and (${t.offerStep} is null or ${t.offerStep} in ('upsell', 'downsell'))`),
    foreignKey({ name: "orders_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("orders_provider_ref_key").on(t.provider, t.providerRef),
    uniqueIndex("orders_fallback_ref_key").on(t.provider, t.fallbackRef).where(sql`${t.fallbackRef} is not null`),
    // The jobs tick's payment checks look at recent pending orders only.
    index("orders_pending_idx").on(t.createdAt).where(sql`${t.status} = 'pending'`),
    unique("orders_id_sub_account_key").on(t.id, t.subAccountId),
    foreignKey({ name: "orders_subscription_fk", columns: [t.subscriptionId, t.subAccountId], foreignColumns: [subscriptions.id, subscriptions.subAccountId] }),
    index("orders_subscription_idx").on(t.subscriptionId),
    check("orders_quantity_check", sql`${t.quantity} between 1 and 100`),
    check("orders_refunded_check", sql`${t.refundedAmount} between 0 and ${t.amount}`),
    check("orders_status_check", sql`${t.status} in ('pending', 'paid', 'failed', 'refunded')`),
    index("orders_sub_account_idx").on(t.subAccountId, t.createdAt.desc()),
    index("orders_contact_idx").on(t.contactId),
    // Per-product and per-coupon sales totals on the Payments page.
    index("orders_product_idx").on(t.productId),
    index("orders_coupon_idx").on(t.couponId),
  ],
);

/**
 * A discount code for a client's checkouts: a percentage or a fixed amount off the order (product
 * plus order bump). Optionally limited to some products, an expiry date and a number of uses.
 */
export const coupons = pgTable(
  "coupons",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    code: text("code").notNull(),
    kind: text("kind").notNull(),
    /** Percent: 1–100. Fixed: in the smallest unit of `currency`. */
    value: integer("value").notNull(),
    currency: text("currency"),
    /** Empty: every product of the account. */
    productIds: uuid("product_ids").array().notNull().default(sql`'{}'::uuid[]`),
    maxRedemptions: integer("max_redemptions"),
    /** Works from this moment (the start of a day in the account's time zone); null: straight away. */
    startsAt: timestamp("starts_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /** One paid order per buyer (by email) with this code. */
    oncePerCustomer: boolean("once_per_customer").notNull().default(false),
    status: text("status").notNull().default("active"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "coupons_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    uniqueIndex("coupons_code_key").on(t.subAccountId, sql`lower(${t.code})`),
    check("coupons_code_check", sql`${t.code} ~ '^[A-Za-z0-9_-]{3,30}$'`),
    check("coupons_kind_check", sql`${t.kind} in ('percent', 'fixed')`),
    check("coupons_value_check", sql`(${t.kind} = 'percent' and ${t.value} between 1 and 100 and ${t.currency} is null) or (${t.kind} = 'fixed' and ${t.value} between 100 and 100000000 and ${t.currency} is not null)`),
    check("coupons_max_check", sql`${t.maxRedemptions} is null or ${t.maxRedemptions} > 0`),
    check("coupons_status_check", sql`${t.status} in ('active', 'archived')`),
  ],
);

/**
 * A refund of a paid order, in full or in part. Started in the app by someone with
 * payments.refund (status pending → processing → succeeded/failed, sent with the client's own
 * keys by the server), or seen in a webhook when the refund was made in the provider's dashboard
 * (source "provider"). docs/PAYMENTS.md.
 */
export const refunds = pgTable(
  "refunds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    orderId: uuid("order_id").notNull(),
    amount: integer("amount").notNull(),
    currency: text("currency").notNull(),
    reason: text("reason"),
    /** Full refund only: also take away the course and community the order gave. */
    revokeAccess: boolean("revoke_access").notNull().default(false),
    source: text("source").notNull().default("app"),
    status: text("status").notNull().default("pending"),
    providerRefundId: text("provider_refund_id"),
    error: text("error"),
    requestedBy: uuid("requested_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "refunds_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "refunds_order_fk", columns: [t.orderId, t.subAccountId], foreignColumns: [orders.id, orders.subAccountId] }).onDelete("cascade"),
    uniqueIndex("refunds_provider_refund_key").on(t.subAccountId, t.providerRefundId).where(sql`${t.providerRefundId} is not null`),
    index("refunds_order_idx").on(t.orderId),
    unique("refunds_id_sub_account_key").on(t.id, t.subAccountId),
    check("refunds_amount_check", sql`${t.amount} > 0`),
    check("refunds_source_check", sql`${t.source} in ('app', 'provider')`),
    check("refunds_status_check", sql`${t.status} in ('pending', 'processing', 'succeeded', 'failed')`),
  ],
);

/**
 * A client account's GST details (Business profile). Invoices are issued only when GSTIN, legal name
 * and address are filled in. One row per account, created on first save.
 */
export const taxProfiles = pgTable(
  "tax_profiles",
  {
    subAccountId: uuid("sub_account_id").primaryKey(),
    agencyId: uuid("agency_id").notNull(),
    gstin: text("gstin"),
    legalName: text("legal_name"),
    address: text("address"),
    /** Default HSN/SAC on invoices (products can override it). */
    hsnSac: text("hsn_sac"),
    /** Percent, for every GST product of the account. */
    gstRate: integer("gst_rate").notNull().default(18),
    /** Invoice numbers: PREFIX/2026-27/0001. Up to 3 characters so numbers stay within GST's 16. */
    invoicePrefix: text("invoice_prefix").notNull(),
    /** Email buyers their invoice when it's issued and their credit note when a refund is (from the account's email). */
    emailBuyers: boolean("email_buyers").notNull().default(true),
    /** Company logo on this account's emails. https only. Never the agency's logo. */
    logoUrl: text("logo_url"),
    /** Optional version for dark backgrounds (light text), shown by mail apps in dark mode. https only. */
    logoUrlDark: text("logo_url_dark"),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "tax_profiles_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("tax_profiles_gstin_check", sql`${t.gstin} is null or ${t.gstin} ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'`),
    check("tax_profiles_hsn_check", sql`${t.hsnSac} is null or ${t.hsnSac} ~ '^[0-9]{4,8}$'`),
    check("tax_profiles_rate_check", sql`${t.gstRate} between 1 and 40`),
    check("tax_profiles_prefix_check", sql`${t.invoicePrefix} ~ '^[A-Z0-9]{1,3}$'`),
    check("tax_profiles_lengths_check", sql`length(${t.legalName}) <= 200 and length(${t.address}) <= 500`),
    check("tax_profiles_logo_url_check", sql`${t.logoUrl} is null or ${t.logoUrl} ~* '^https://'`),
    check("tax_profiles_logo_url_dark_check", sql`${t.logoUrlDark} is null or ${t.logoUrlDark} ~* '^https://'`),
  ],
);

/**
 * A GST tax invoice for a paid order, issued by the database when the order turns paid (numbers
 * are per account and financial year, never reused). Seller details are copied at issue time.
 */
export const invoices = pgTable(
  "invoices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    orderId: uuid("order_id").notNull(),
    number: text("number").notNull(),
    /** Financial year, e.g. "2026-27". */
    fy: text("fy").notNull(),
    seq: integer("seq").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
    seller: jsonb("seller").$type<InvoiceSeller>().notNull(),
    buyer: jsonb("buyer").$type<InvoiceBuyer>().notNull(),
    /** Two-digit state code: the seller's own state for these B2C sales (no buyer address is asked). */
    placeOfSupply: text("place_of_supply").notNull(),
    lines: jsonb("lines").$type<InvoiceLineRow[]>().notNull(),
    currency: text("currency").notNull(),
    taxable: integer("taxable").notNull(),
    cgst: integer("cgst").notNull(),
    sgst: integer("sgst").notNull(),
    igst: integer("igst").notNull(),
    total: integer("total").notNull(),
    /** When the buyer was emailed their copy (or it was skipped: no email, emails off). */
    emailedAt: timestamp("emailed_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "invoices_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "invoices_order_fk", columns: [t.orderId, t.subAccountId], foreignColumns: [orders.id, orders.subAccountId] }).onDelete("cascade"),
    unique("invoices_order_key").on(t.orderId),
    unique("invoices_id_sub_account_key").on(t.id, t.subAccountId),
    unique("invoices_number_key").on(t.subAccountId, t.fy, t.seq),
    index("invoices_sub_account_idx").on(t.subAccountId, t.issuedAt.desc()),
  ],
);

/**
 * A GST credit note for a refund of an invoiced order (docs/PAYMENTS.md "Credit notes"), issued by
 * the database when the refund succeeds. Its own number series per account and financial year
 * (PREFIX/CN2627/0001), the refund split across the invoice's lines with GST worked back out.
 * Never deleted: a refund the provider later reverses marks it cancelled.
 */
export const creditNotes = pgTable(
  "credit_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    invoiceId: uuid("invoice_id").notNull(),
    refundId: uuid("refund_id").notNull(),
    number: text("number").notNull(),
    fy: text("fy").notNull(),
    seq: integer("seq").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
    /** The invoice it adjusts, copied for the printed note. */
    invoiceNumber: text("invoice_number").notNull(),
    invoiceDate: timestamp("invoice_date", { withTimezone: true }).notNull(),
    reason: text("reason"),
    seller: jsonb("seller").$type<InvoiceSeller>().notNull(),
    buyer: jsonb("buyer").$type<InvoiceBuyer>().notNull(),
    placeOfSupply: text("place_of_supply").notNull(),
    lines: jsonb("lines").$type<InvoiceLineRow[]>().notNull(),
    currency: text("currency").notNull(),
    taxable: integer("taxable").notNull(),
    cgst: integer("cgst").notNull(),
    sgst: integer("sgst").notNull(),
    igst: integer("igst").notNull(),
    total: integer("total").notNull(),
    /** Set when the provider reversed the refund after the note was issued. */
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    /** When the buyer was emailed their copy (or it was skipped: no email, emails off). */
    emailedAt: timestamp("emailed_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "credit_notes_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "credit_notes_invoice_fk", columns: [t.invoiceId, t.subAccountId], foreignColumns: [invoices.id, invoices.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "credit_notes_refund_fk", columns: [t.refundId, t.subAccountId], foreignColumns: [refunds.id, refunds.subAccountId] }).onDelete("cascade"),
    unique("credit_notes_refund_key").on(t.refundId),
    unique("credit_notes_number_key").on(t.subAccountId, t.fy, t.seq),
    index("credit_notes_invoice_idx").on(t.invoiceId),
    index("credit_notes_sub_account_idx").on(t.subAccountId, t.issuedAt.desc()),
    check("credit_notes_total_check", sql`${t.total} > 0`),
  ],
);

/**
 * ASR's own GST details, for the invoices it issues to agencies for their plan (one row, set by
 * the platform owner in Super admin). Not tenant data.
 */
export const platformTaxProfile = pgTable(
  "platform_tax_profile",
  {
    id: integer("id").primaryKey().default(1),
    gstin: text("gstin"),
    legalName: text("legal_name"),
    address: text("address"),
    hsnSac: text("hsn_sac"),
    gstRate: integer("gst_rate").notNull().default(18),
    invoicePrefix: text("invoice_prefix").notNull().default("ASR"),
    ...timestamps,
  },
  (t) => [
    check("platform_tax_profile_singleton", sql`${t.id} = 1`),
    check("platform_tax_profile_gstin_check", sql`${t.gstin} is null or ${t.gstin} ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'`),
    check("platform_tax_profile_hsn_check", sql`${t.hsnSac} is null or ${t.hsnSac} ~ '^[0-9]{4,8}$'`),
    check("platform_tax_profile_rate_check", sql`${t.gstRate} between 1 and 40`),
    check("platform_tax_profile_prefix_check", sql`${t.invoicePrefix} ~ '^[A-Z0-9]{1,3}$'`),
    check("platform_tax_profile_lengths_check", sql`length(${t.legalName}) <= 200 and length(${t.address}) <= 500`),
  ],
);

/** An agency's billing details for ASR's plan invoices (B2B): asked when the owner subscribes. */
export const agencyBillingProfiles = pgTable(
  "agency_billing_profiles",
  {
    agencyId: uuid("agency_id")
      .primaryKey()
      .references(() => agencies.id, { onDelete: "cascade" }),
    legalName: text("legal_name").notNull(),
    gstin: text("gstin"),
    /** Two-digit GST state code: the place of supply (IGST when it isn't ASR's own state). */
    stateCode: text("state_code").notNull(),
    address: text("address"),
    ...timestamps,
  },
  (t) => [
    check("agency_billing_profiles_gstin_check", sql`${t.gstin} is null or ${t.gstin} ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'`),
    check("agency_billing_profiles_state_check", sql`${t.stateCode} ~ '^[0-9]{2}$' and (${t.gstin} is null or left(${t.gstin}, 2) = ${t.stateCode})`),
    check("agency_billing_profiles_lengths_check", sql`length(${t.legalName}) between 1 and 200 and length(${t.address}) <= 500`),
  ],
);

/** ASR's tax invoices to agencies, one per plan charge (ASR/2026-27/0001). Written only by app.issue_agency_invoice. */
export const agencyInvoices = pgTable(
  "agency_invoices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    number: text("number").notNull(),
    fy: text("fy").notNull(),
    seq: integer("seq").notNull(),
    provider: text("provider").notNull(),
    providerPaymentId: text("provider_payment_id").notNull(),
    plan: text("plan").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
    seller: jsonb("seller").$type<InvoiceSeller>().notNull(),
    buyer: jsonb("buyer").$type<InvoiceBuyer>().notNull(),
    placeOfSupply: text("place_of_supply").notNull(),
    lines: jsonb("lines").$type<InvoiceLineRow[]>().notNull(),
    currency: text("currency").notNull(),
    taxable: integer("taxable").notNull(),
    cgst: integer("cgst").notNull(),
    sgst: integer("sgst").notNull(),
    igst: integer("igst").notNull(),
    total: integer("total").notNull(),
    ...timestamps,
  },
  (t) => [
    unique("agency_invoices_payment_key").on(t.provider, t.providerPaymentId),
    unique("agency_invoices_number_key").on(t.fy, t.seq),
    index("agency_invoices_agency_idx").on(t.agencyId, t.issuedAt.desc()),
  ],
);
