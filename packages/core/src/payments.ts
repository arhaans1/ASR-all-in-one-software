import { handoffMatches, type CheckoutHandoff } from "./checkout-handoff";
import { communities, coupons, courses, funnels, orders, paymentAccounts, products, refunds, subscriptions, type UserTx } from "@asr/db";
import { saveConversionTracking } from "./conversion-tracking";
import type { TrackingValues } from "./tracking";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { decryptSecret, encryptSecret } from "./ai";
import { hasPgCode, isPermissionDenied, UserFacingError } from "./errors";
import { storedPhone } from "./phone";
import { productHasOffers } from "./offers";
import { safeHref } from "./page-schema";
import {
  cancelRecurring,
  pauseRecurring,
  changeRecurringPlan,
  checkPaid,
  checkRecurringCheckout,
  createRazorpayPlan,
  createRecurringCheckout,
  createRefund,
  getRazorpayPayment,
  getRazorpaySubscription,
  isRecurringProvider,
  parseWebhook,
  payuPaymentForm,
  PHONE_REQUIRED_GATEWAYS,
  INR_ONLY_GATEWAYS,
  PROVIDER_KEYS,
  ProviderError,
  verifyCredentials,
  verifyPayuResponseHash,
  verifyRazorpayLinkCallback,
  verifyRazorpayOrderCallback,
  verifyRazorpaySubscriptionCallback,
  type BillingInterval,
  type Credentials,
  type ProviderKey,
  type RazorpayLinkCallback,
  type RazorpayOrderCallback,
} from "./payment-providers";
import { descNullsLast } from "./sql-order";
import { gatewayCredentials, paymentWebhookUrl, payuReturnUrl, payuStartUrl, popupUrls } from "./gateway-credentials";
import { checkoutBrand, fallbackUrl, startPayment } from "./payment-popups";
import { createPayPalPlan, ensurePayPalWebhook, gatewayTakes, PAYPAL_CURRENCIES, paypalPaidRef, paypalPlanKey, type ExpectedPayment } from "./paypal";
import { handlePayPalWebhook, syncPayPalSubscription } from "./paypal-events";
import { requirePlanCheckoutTarget } from "./saas-plan-link";

export const PAYMENT_PROVIDERS = { razorpay: "Razorpay", stripe: "Stripe", payu: "PayU", cashfree: "Cashfree", instamojo: "Instamojo", paypal: "PayPal" } as const satisfies Record<ProviderKey, string>;
export const CURRENCIES = ["INR", "USD", "EUR", "GBP", "AED", "SGD", "AUD"] as const;

// Making an Intl formatter costs 30-70 µs and pages format a value per row, so each currency's is made once.
const moneyFormats = new Map<string, Intl.NumberFormat>();
/** "₹4,999.00" from 499900 paise. */
export function formatMoney(amount: number, currency: string) {
  let f = moneyFormats.get(currency);
  if (!f) {
    f = new Intl.NumberFormat("en-IN", { style: "currency", currency }); // throws for an unknown code, as before
    if (moneyFormats.size < 200) moneyFormats.set(currency, f);
  }
  return f.format(amount / 100);
}

export const BILLING_KINDS = { one_time: "One-time payment", subscription: "Subscription", instalments: "Instalments" } as const;
export type BillingKind = keyof typeof BILLING_KINDS;
export type Billing = { billing: string; interval: string | null; intervalCount: number | null; instalmentCount: number | null };

/** "every month" / "every 3 weeks". */
export function billingEvery(interval: string, count: number) {
  return count === 1 ? `every ${interval}` : `every ${count} ${interval}s`;
}

/** "₹999.00", "₹999.00 / month", "₹999.00 every 3 months", "6 payments of ₹5,000.00 every month". */
export function priceLabel(amount: number, currency: string, b: Billing) {
  const money = formatMoney(amount, currency);
  if (b.billing === "one_time" || !b.interval) return money;
  const count = b.intervalCount ?? 1;
  if (b.billing === "instalments") return `${b.instalmentCount} payments of ${money} ${billingEvery(b.interval, count)}`;
  return count === 1 ? `${money} / ${b.interval}` : `${money} ${billingEvery(b.interval, count)}`;
}

/**
 * A member-portal page on the product's own account (/learn/<portal>/...) to send the buyer back to after paying, or null.
 * Only plain portal paths are accepted (no other sites or accounts): the account's first portal (its own id) or one of
 * `portalIds`, the account's other portals (docs/MULTI-PORTAL.md).
 */
export function portalReturnPath(back: unknown, subAccountId: string, portalIds: readonly string[] = []): string | null {
  if (typeof back !== "string" || back.length > 200 || back.includes("//")) return null;
  const m = back.match(/^\/learn\/([0-9a-f-]{36})(\/[A-Za-z0-9_-]+)*$/i);
  const id = m?.[1]!.toLowerCase();
  return id && (id === subAccountId.toLowerCase() || portalIds.some((p) => p.toLowerCase() === id)) ? back : null;
}

/** portalReturnPath with the account's own portals read (run withService: public checkout pages). */
export async function accountPortalReturnPath(tx: UserTx, back: unknown, subAccountId: string): Promise<string | null> {
  if (typeof back !== "string") return null;
  const id = /^\/learn\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/i.exec(back)?.[1];
  if (!id || id.toLowerCase() === subAccountId.toLowerCase()) return portalReturnPath(back, subAccountId);
  const [r] = await tx.execute<{ ok: boolean }>(sql`select app.portal_in_account(${id}::uuid, ${subAccountId}::uuid) as ok`);
  return portalReturnPath(back, subAccountId, r?.ok ? [id] : []);
}

// ── Connected accounts ──────────────────────────────────────────────────────────────

const gatewayMode = z.enum(["test", "live"], { error: "Pick Test or Live" });

const paypalKey = (what: "client ID" | "secret") =>
  z
    .string()
    .trim()
    .min(1, { error: `Paste the PayPal ${what}`, abort: true })
    .regex(/^[A-Za-z0-9_-]{20,200}$/, `That doesn't look like a PayPal ${what}. Copy it from developer.paypal.com → Apps & Credentials.`);

export const paymentAccountInput = z.discriminatedUnion("provider", [
  z.object({
    provider: z.literal("razorpay"),
    publicKey: z.string().trim().regex(/^rzp_(test|live)_\w{6,}$/, "Razorpay key ids start with rzp_test_ or rzp_live_"),
    secret: z.string().trim().min(10, "Paste the key secret").max(200),
    webhookSecret: z.string().trim().max(200).optional(),
  }),
  z.object({
    provider: z.literal("stripe"),
    // Opens Stripe on the checkout page itself; without it buyers go to Stripe's page (docs/PAYMENTS.md "Checkout pop-ups").
    publicKey: z.preprocess((v) => (typeof v === "string" && !v.trim() ? undefined : v), z.string().trim().regex(/^pk_(test|live)_\w{10,}$/, "Stripe publishable keys start with pk_test_ or pk_live_").optional()),
    secret: z.string().trim().regex(/^(sk|rk)_(test|live)_\w{10,}$/, "Stripe secret keys start with sk_test_, sk_live_ or rk_"),
    webhookSecret: z.string().trim().max(200).optional(),
  }),
  // PayU: the merchant key and salt (the salt also checks PayU's replies and webhooks).
  z.object({
    provider: z.literal("payu"),
    mode: gatewayMode,
    publicKey: z.string().trim().regex(/^[A-Za-z0-9]{4,20}$/, "Paste the PayU merchant key (letters and digits)"),
    secret: z.string().trim().regex(/^[A-Za-z0-9+/=_.-]{8,200}$/, "Paste the PayU salt"),
  }),
  // Cashfree: the App ID and secret key (the secret key also signs Cashfree's webhooks).
  z
    .object({
      provider: z.literal("cashfree"),
      mode: gatewayMode,
      publicKey: z.string().trim().regex(/^[A-Za-z0-9_-]{6,100}$/, "Paste the Cashfree App ID"),
      secret: z.string().trim().regex(/^[A-Za-z0-9_.-]{10,200}$/, "Paste the Cashfree secret key"),
    })
    .superRefine((d, ctx) => {
      // Cashfree's test keys say so (App ID TEST…, secret cfsk_ma_test_…); live keys used in test mode fail at Cashfree anyway.
      if (d.mode === "live" && (/^TEST/.test(d.publicKey) || /_test_/.test(d.secret))) ctx.addIssue({ code: "custom", path: ["mode"], message: "These are Cashfree test keys: pick Test" });
      if (d.mode === "test" && /_prod_/.test(d.secret)) ctx.addIssue({ code: "custom", path: ["mode"], message: "These are Cashfree live keys: pick Live" });
    }),
  // Instamojo: the API client id and secret, and the private salt (checks Instamojo's webhooks).
  z.object({
    provider: z.literal("instamojo"),
    mode: gatewayMode,
    publicKey: z.string().trim().regex(/^[A-Za-z0-9]{10,100}$/, "Paste the Instamojo client ID"),
    secret: z.string().trim().regex(/^[A-Za-z0-9]{10,200}$/, "Paste the Instamojo client secret"),
    webhookSecret: z.string().trim().regex(/^[A-Za-z0-9]{10,100}$/, "Paste the Instamojo private salt"),
  }),
  // PayPal: a REST app's client id and secret. Its webhook is added for them (its id is what checks PayPal's webhooks).
  z.object({
    provider: z.literal("paypal"),
    mode: z.enum(["test", "live"], { error: "Pick Sandbox or Live" }),
    // Only the shape: whether the keys are right is for PayPal to say (paypalVerify).
    publicKey: paypalKey("client ID"),
    secret: paypalKey("secret"),
    webhookSecret: z.preprocess((v) => (typeof v === "string" && !v.trim() ? undefined : v), z.string().trim().regex(/^[A-Za-z0-9]{10,60}$/, "Paste the webhook ID from PayPal (letters and digits)").optional()),
  }),
]);

export async function listPaymentAccounts(tx: UserTx, subAccountId: string) {
  return tx
    .select({
      provider: paymentAccounts.provider,
      publicKey: paymentAccounts.publicKey,
      keyHint: paymentAccounts.keyHint,
      testMode: paymentAccounts.testMode,
      hasWebhookSecret: paymentAccounts.hasWebhookSecret,
      updatedAt: paymentAccounts.updatedAt,
    })
    .from(paymentAccounts)
    .where(eq(paymentAccounts.subAccountId, subAccountId));
}

/**
 * The gateways the account has connected, without their keys: for people who add products or invoices but can't open the
 * gateways themselves (settings.edit).
 */
export async function connectedGateways(tx: UserTx, subAccountId: string): Promise<{ provider: ProviderKey; testMode: boolean; hasWebhookSecret: boolean }[]> {
  const rows = await tx.execute<{ provider: ProviderKey; test_mode: boolean; has_webhook_secret: boolean }>(sql`select * from app.connected_gateways(${subAccountId}::uuid)`);
  return rows.map((r) => ({ provider: r.provider, testMode: r.test_mode, hasWebhookSecret: r.has_webhook_secret }));
}

/**
 * The order a product made for the person (e.g. a funnel's own product) picks its gateway in: the first one connected that
 * takes the price's currency (PayPal can't take INR).
 */
export const DEFAULT_GATEWAY_ORDER = ["razorpay", "payu", "cashfree", "instamojo", "stripe", "paypal"] as const satisfies readonly ProviderKey[];

/** The gateway for a new one-time product the app makes: the first connected in DEFAULT_GATEWAY_ORDER, else Razorpay. */
export async function defaultOneTimeGateway(tx: UserTx, subAccountId: string, currency = "INR"): Promise<ProviderKey> {
  const connected = new Set((await connectedGateways(tx, subAccountId)).map((a) => a.provider));
  return DEFAULT_GATEWAY_ORDER.find((p) => connected.has(p) && gatewayTakes(p, currency)) ?? "razorpay";
}

/** Adds (or changes) a connected Stripe account's publishable key, without asking for its secret key again. */
export async function saveStripePublishableKey(tx: UserTx, subAccountId: string, raw: string) {
  const key = raw.trim();
  if (!/^pk_(test|live)_\w{10,}$/.test(key)) throw new UserFacingError("Stripe publishable keys start with pk_test_ or pk_live_");
  const row = (await listPaymentAccounts(tx, subAccountId)).find((a) => a.provider === "stripe");
  if (!row) throw new UserFacingError("Connect Stripe with its secret key first.");
  if (/_test_/.test(key) !== !!row.testMode) throw new UserFacingError("The publishable key and the secret key must both be test keys, or both live keys.");
  await tx.update(paymentAccounts).set({ publicKey: key }).where(and(eq(paymentAccounts.subAccountId, subAccountId), eq(paymentAccounts.provider, "stripe")));
}

/** Also how the intake knows the client can't connect it themselves, so the key goes to the team (client-intake.ts). */
export const GATEWAY_ADMINS_ONLY = "Only admins (people who can change the account's settings) can connect payment gateways.";

/**
 * Checks the keys with the provider, then stores them encrypted (replacing any earlier ones). PayPal: `webhookUrl` (this
 * account's, https) is added to the client's PayPal app too; when PayPal refuses that, the account is still connected
 * and `webhookMissing` says so (subscriptions need it).
 */
export async function connectPaymentAccount(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  input: z.input<typeof paymentAccountInput>,
  verify: typeof verifyCredentials = verifyCredentials,
  opts: { webhookUrl?: string | null; addWebhook?: typeof ensurePayPalWebhook } = {},
): Promise<{ webhookMissing: boolean }> {
  const data = paymentAccountInput.parse(input);
  const publicKey = ("publicKey" in data ? data.publicKey : null) ?? null;
  if (data.provider === "stripe" && publicKey && /_test_/.test(publicKey) !== /_test_/.test(data.secret)) {
    throw new UserFacingError("The publishable key and the secret key must both be test keys, or both live keys.");
  }
  // Razorpay and Stripe keys say whether they're test keys; the other gateways are told (Test / Live).
  const testMode = "mode" in data ? data.mode === "test" : /_test_/.test(data.provider === "razorpay" ? data.publicKey : data.secret);
  // PayU and Cashfree sign their webhooks with the salt / secret key itself; Instamojo with its private salt.
  let webhookSecret = data.provider === "payu" || data.provider === "cashfree" ? data.secret : data.webhookSecret;
  try {
    await verify({ provider: data.provider, publicKey, secret: data.secret, testMode });
  } catch (error) {
    if (error instanceof ProviderError) throw new UserFacingError(error.message);
    throw new UserFacingError(`Couldn't reach ${PAYMENT_PROVIDERS[data.provider]}. Try again in a minute.`);
  }
  if (data.provider === "paypal" && !webhookSecret && opts.webhookUrl?.startsWith("https://")) {
    webhookSecret = await (opts.addWebhook ?? ensurePayPalWebhook)({ provider: "paypal", publicKey, secret: data.secret, testMode }, opts.webhookUrl).catch((error) => {
      console.warn("paypal webhook not added", error instanceof ProviderError ? error.message : "error");
      return undefined;
    });
  }
  const values = {
    publicKey,
    encryptedSecret: encryptSecret(data.secret),
    encryptedWebhookSecret: webhookSecret ? encryptSecret(webhookSecret) : null,
    keyHint: data.secret.slice(-4),
    testMode: testMode ? 1 : 0,
  };
  try {
    await tx
      .insert(paymentAccounts)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, provider: data.provider, createdBy: scope.userId, ...values })
      .onConflictDoUpdate({ target: [paymentAccounts.subAccountId, paymentAccounts.provider], set: values });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError(GATEWAY_ADMINS_ONLY);
    throw error;
  }
  await alignFunnelProductGateways(tx, scope.subAccountId);
  return { webhookMissing: !webhookSecret };
}

export async function disconnectPaymentAccount(tx: UserTx, subAccountId: string, provider: ProviderKey) {
  await tx.delete(paymentAccounts).where(and(eq(paymentAccounts.subAccountId, subAccountId), eq(paymentAccounts.provider, provider)));
  await alignFunnelProductGateways(tx, subAccountId);
}

/**
 * Funnels' own products (e.g. the Paid VSL's ₹99 video access) follow the account's gateways: one that sells through a
 * gateway that isn't connected moves to the connected one (DEFAULT_GATEWAY_ORDER), so its checkout works as soon as
 * any gateway is connected and names the right one. Products with a connected gateway keep it (a choice made in the
 * funnel settings stays). Returns the products moved.
 */
export async function alignFunnelProductGateways(tx: UserTx, subAccountId: string): Promise<{ productId: string; from: ProviderKey; to: ProviderKey }[]> {
  const connected = new Set((await connectedGateways(tx, subAccountId)).map((a) => a.provider));
  if (!connected.size) return [];
  const rows = await tx
    .select({ id: products.id, provider: products.provider, currency: products.currency })
    .from(products)
    .innerJoin(funnels, and(eq(funnels.subAccountId, products.subAccountId), sql`(${funnels.assets}->>'productId' = ${products.id}::text or ${funnels.settings}->>'offerProductId' = ${products.id}::text)`))
    .where(eq(products.subAccountId, subAccountId));
  const moved: { productId: string; from: ProviderKey; to: ProviderKey }[] = [];
  for (const r of rows) {
    if (connected.has(r.provider as ProviderKey) || moved.some((m) => m.productId === r.id)) continue;
    const to = DEFAULT_GATEWAY_ORDER.find((p) => connected.has(p) && gatewayTakes(p, r.currency));
    if (!to) continue;
    await tx.update(products).set({ provider: to }).where(and(eq(products.subAccountId, subAccountId), eq(products.id, r.id)));
    moved.push({ productId: r.id, from: r.provider as ProviderKey, to });
  }
  return moved;
}

// ── Products ────────────────────────────────────────────────────────────────────────

const emptyNull = (v: unknown) => (v === "" || v === null || v === undefined ? null : v);
const planGroupField = z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(60, "At most 60 characters").nullable());

/** Quantity at checkout (docs/PAYMENTS.md "Quantity"): the most a buyer can choose, 2 to 100 (null: always 1). */
export const quantityMaxField = z.preprocess(emptyNull, z.coerce.number().int("Use a whole number").min(2, "At least 2").max(100, "At most 100").nullable());

export const productInput = z
  .object({
  name: z.string().trim().min(1, "Name the product").max(200),
  description: z.string().trim().max(2000).nullable(),
  price: z.coerce.number().min(1, "Price must be at least 1").max(1_000_000),
  currency: z.enum(CURRENCIES),
  provider: z.enum(PROVIDER_KEYS),
  tags: z.array(z.string().trim().min(1).max(50)).max(20),
  successMessage: z.string().trim().max(1000).nullable(),
  redirectUrl: z
    .string()
    .trim()
    .max(500)
    .nullable()
    .refine((v) => !v || safeHref(v)?.startsWith("http"), "Use a full https:// link"),
  /** Where buyers go when the payment fails or is cancelled (docs/PAYMENTS.md "When a payment fails"); undefined: as is. */
  failedUrl: z.preprocess(
    (v) => (typeof v === "string" ? v.trim() || null : v),
    z
      .string()
      .max(500)
      .nullable()
      .optional()
      .refine((v) => !v || /^https:\/\//.test(safeHref(v) ?? ""), "Use a full https:// link for the payment failed page"),
  ),
  courseId: z.string().uuid().nullable().default(null),
  communityId: z.string().uuid().nullable().default(null),
  /** Agency only: buying this creates a client account on this client plan (undefined = leave as is). */
  saasPlanId: z.preprocess((v) => (v === "" ? null : v), z.uuid().nullable().optional()),
  /** One-time (default), a subscription, or instalments (undefined = leave as is on updates). */
  billing: z.enum(["one_time", "subscription", "instalments"]).optional(),
  billingInterval: z.preprocess(emptyNull, z.enum(["week", "month", "year"]).nullable()).optional(),
  billingIntervalCount: z.preprocess(emptyNull, z.coerce.number().int().min(1, "At least 1").max(12, "At most 12").nullable()).optional(),
  instalmentCount: z.preprocess(emptyNull, z.coerce.number().int().min(2, "At least 2 instalments").max(60, "At most 60 instalments").nullable()).optional(),
  endRevokesAccess: z.boolean().optional(),
  /** Subscriptions: days free before the first charge (null: no trial; undefined = leave as is). */
  trialDays: z.preprocess(emptyNull, z.coerce.number().int().min(1, "At least 1 day").max(365, "At most 365 days").nullable()).optional(),
  /** Subscriptions with the same plan group can be switched between (undefined = leave as is). */
  planGroup: planGroupField.optional(),
  /** GST (INR only): whether it applies, whether the price includes it, and an HSN/SAC override (undefined = leave as is). */
  gstApplicable: z.boolean().optional(),
  gstInclusive: z.boolean().optional(),
  hsnSac: z.preprocess(emptyNull, z.string().trim().regex(/^[0-9]{4,8}$/, "HSN/SAC is 4 to 8 digits").nullable()).optional(),
  /** Revenue reports: what part of the sales path this is (null: worked out; undefined = leave as is). */
  salesRole: z.preprocess(emptyNull, z.enum(["l1", "course", "upsell", "bump", "subscription", "other"]).nullable()).optional(),
  /** Limited stock / seats: how many can be sold in all (null: unlimited; undefined = leave as is). */
  stockLimit: z.preprocess(emptyNull, z.coerce.number().int("Use a whole number").min(1, "At least 1").max(1_000_000, "At most 1,000,000").nullable()).optional(),
  /** Show "Only N left" on the checkout page (undefined = leave as is). */
  showStockLeft: z.boolean().optional(),
  /** Buyers choose how many, up to this (one-time products; null: always 1; undefined = leave as is). */
  quantityMax: quantityMaxField.optional(),
})
  .superRefine((d, ctx) => {
    if (d.gstApplicable && d.currency !== "INR") ctx.addIssue({ code: "custom", path: ["gstApplicable"], message: "GST applies to INR prices only" });
    if (d.quantityMax && d.billing && d.billing !== "one_time") ctx.addIssue({ code: "custom", path: ["quantityMax"], message: "Buyers choose a quantity on one-time products only" });
    if (INR_ONLY_GATEWAYS.includes(d.provider) && d.currency !== "INR") ctx.addIssue({ code: "custom", path: ["currency"], message: `${PAYMENT_PROVIDERS[d.provider]} takes INR prices only` });
    if (!gatewayTakes(d.provider, d.currency)) ctx.addIssue({ code: "custom", path: ["currency"], message: `PayPal can't take ${d.currency}. Use ${PAYPAL_CURRENCIES.join(", ")}, or another gateway` });
    if (!d.billing || d.billing === "one_time") return;
    if (!isRecurringProvider(d.provider)) {
      ctx.addIssue({ code: "custom", path: ["provider"], message: `${PAYMENT_PROVIDERS[d.provider]} takes one-time payments only: pick Razorpay, Stripe or PayPal for subscriptions and instalments` });
    }
    if (!d.billingInterval) ctx.addIssue({ code: "custom", path: ["billingInterval"], message: "Pick how often to charge" });
    if (d.billingInterval === "year" && (d.billingIntervalCount ?? 1) !== 1) ctx.addIssue({ code: "custom", path: ["billingIntervalCount"], message: "Yearly plans are charged every year" });
    if (d.trialDays && d.billing !== "subscription") ctx.addIssue({ code: "custom", path: ["trialDays"], message: "Free trials are for subscriptions only" });
    if (d.billing === "instalments" && !d.instalmentCount) ctx.addIssue({ code: "custom", path: ["instalmentCount"], message: "How many instalments?" });
  });

function billingRow(d: z.infer<typeof productInput>) {
  if (d.billing === undefined) return {};
  const recurring = d.billing !== "one_time";
  return {
    billing: d.billing,
    billingInterval: recurring ? (d.billingInterval ?? null) : null,
    billingIntervalCount: recurring ? (d.billingIntervalCount ?? 1) : null,
    instalmentCount: d.billing === "instalments" ? (d.instalmentCount ?? null) : null,
    ...(d.endRevokesAccess !== undefined ? { endRevokesAccess: d.endRevokesAccess } : {}),
    trialDays: d.billing === "subscription" ? (d.trialDays ?? null) : null,
    ...(recurring ? { quantityMax: null } : {}),
    ...(d.planGroup !== undefined || d.billing !== "subscription" ? { planGroup: d.billing === "subscription" ? (d.planGroup ?? null) : null } : {}),
  };
}

const toRow = (d: z.infer<typeof productInput>) => ({
  name: d.name,
  description: d.description || null,
  amount: Math.round(d.price * 100),
  currency: d.currency,
  provider: d.provider,
  tags: d.tags,
  successMessage: d.successMessage || null,
  redirectUrl: d.redirectUrl || null,
  ...(d.failedUrl !== undefined ? { failedUrl: d.failedUrl || null } : {}),
  courseId: d.courseId,
  communityId: d.communityId,
  ...(d.saasPlanId !== undefined ? { saasPlanId: d.saasPlanId } : {}),
  ...billingRow(d),
  ...(d.gstApplicable !== undefined ? { gstApplicable: d.gstApplicable && d.currency === "INR" } : {}),
  ...(d.gstInclusive !== undefined ? { gstInclusive: d.gstInclusive } : {}),
  ...(d.hsnSac !== undefined ? { hsnSac: d.hsnSac } : {}),
  ...(d.salesRole !== undefined ? { salesRole: d.salesRole } : {}),
  ...(d.stockLimit !== undefined ? { stockLimit: d.stockLimit } : {}),
  ...(d.showStockLeft !== undefined ? { showStockLeft: d.showStockLeft } : {}),
  ...(d.quantityMax !== undefined && d.billing !== "subscription" && d.billing !== "instalments" ? { quantityMax: d.quantityMax } : {}),
});

/** Most products offered in the email designer's Product block. */
export const EMAIL_PRODUCTS_MAX = 200;

/**
 * The account's active products for the email designer's Product block (docs/EMAIL-TEMPLATES.md "Product and coupon"):
 * name, description, price as shown at checkout, and the checkout path (`/pay/<id>`). Read as the person (RLS).
 */
export async function listProductsForEmail(tx: UserTx, subAccountId: string) {
  const rows = await tx
    .select({
      id: products.id,
      name: products.name,
      description: products.description,
      amount: products.amount,
      currency: products.currency,
      billing: products.billing,
      interval: products.billingInterval,
      intervalCount: products.billingIntervalCount,
      instalmentCount: products.instalmentCount,
    })
    .from(products)
    .where(and(eq(products.subAccountId, subAccountId), eq(products.status, "active")))
    .orderBy(products.name)
    .limit(EMAIL_PRODUCTS_MAX);
  return rows.map((r) => ({ id: r.id, name: r.name, description: r.description ?? "", price: priceLabel(r.amount, r.currency, r), path: `/pay/${r.id}` }));
}

export async function listProducts(tx: UserTx, subAccountId: string) {
  return tx
    .select({
      id: products.id,
      name: products.name,
      amount: products.amount,
      currency: products.currency,
      provider: products.provider,
      status: products.status,
      billing: products.billing,
      billingInterval: products.billingInterval,
      billingIntervalCount: products.billingIntervalCount,
      instalmentCount: products.instalmentCount,
      trialDays: products.trialDays,
      planGroup: products.planGroup,
      gstApplicable: products.gstApplicable,
      gstInclusive: products.gstInclusive,
      hsnSac: products.hsnSac,
      salesRole: products.salesRole,
      stockLimit: products.stockLimit,
      showStockLeft: products.showStockLeft,
      quantityMax: products.quantityMax,
      stockSold: sql<number | null>`stock.sold`,
      paymentOptions: products.paymentOptions,
      bumpProductId: products.bumpProductId,
      bumpHeadline: products.bumpHeadline,
      bumpDescription: products.bumpDescription,
      upsellProductId: products.upsellProductId,
      upsellHeadline: products.upsellHeadline,
      upsellDescription: products.upsellDescription,
      downsellProductId: products.downsellProductId,
      downsellHeadline: products.downsellHeadline,
      downsellDescription: products.downsellDescription,
      courseId: products.courseId,
      communityId: products.communityId,
      description: products.description,
      tags: products.tags,
      successMessage: products.successMessage,
      redirectUrl: products.redirectUrl,
      failedUrl: products.failedUrl,
      sales: sql<number>`paid.sales`,
      revenue: sql<number>`paid.revenue`,
    })
    .from(products)
    // One pass over the product's paid orders for both totals (each order row is checked by RLS once, not twice).
    .leftJoin(
      sql`lateral (select count(*)::int as sales, coalesce(sum(o.amount - o.refunded_amount), 0)::int as revenue from ${orders} o where o.product_id = products.id and o.status = 'paid') paid`,
      sql`true`,
    )
    // Limited stock: sold the way the checkout counts it (app.product_sold), only for products with a limit.
    .leftJoin(
      sql`lateral (select (select count(*) from ${orders} o where o.status = 'paid' and o.subscription_id is null and (o.product_id = products.id or o.bump_product_id = products.id))::int
        + (select count(*) from ${subscriptions} s where s.product_id = products.id and s.status <> 'pending' and (s.paid_count > 0 or s.trial_ends_at is not null))::int as sold
        where products.stock_limit is not null) stock`,
      sql`true`,
    )
    .where(eq(products.subAccountId, subAccountId))
    .orderBy(desc(products.createdAt));
}

export async function getProduct(tx: UserTx, subAccountId: string, productId: string) {
  const [row] = await tx.select().from(products).where(and(eq(products.subAccountId, subAccountId), eq(products.id, productId)));
  return row ?? null;
}

export async function createProduct(tx: UserTx, scope: { agencyId: string; subAccountId: string }, input: z.input<typeof productInput>) {
  try {
    return await saasPlanGuard(async () => {
    const [row] = await tx
      .insert(products)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, ...toRow(productInput.parse(input)) })
      .returning({ id: products.id });
    return row!.id;
    });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You need permission to manage payments to add products (one that sells a client plan needs an admin).");
    throw error;
  }
}

export async function updateProduct(tx: UserTx, subAccountId: string, productId: string, input: z.input<typeof productInput>) {
  await saasPlanGuard(() => tx.update(products).set(toRow(productInput.parse(input))).where(and(eq(products.subAccountId, subAccountId), eq(products.id, productId))));
}

/** "Edit details" on the Products tab: what a buyer sees and pays (docs/PAYMENTS.md "Editing a product"). */
export const productDetailsInput = z.object({
  name: productInput.shape.name,
  description: productInput.shape.description,
  price: productInput.shape.price,
  currency: productInput.shape.currency,
  provider: productInput.shape.provider,
  tags: productInput.shape.tags,
  successMessage: productInput.shape.successMessage,
  redirectUrl: productInput.shape.redirectUrl,
  failedUrl: productInput.shape.failedUrl,
});

/**
 * Change a product's name, description, price, currency, gateway, buyer tags and what happens after paying. Its
 * billing, access, offers, GST and stock stay as they are (they have their own settings). Past orders keep what they
 * paid; subscriptions already running keep charging their own plan, new buyers get the new price. A product linked to
 * others as an order bump, upsell, downsell or payment option can't change currency or gateway while linked, because
 * those must match. Runs as the person (RLS: admins only).
 */
export async function updateProductDetails(tx: UserTx, subAccountId: string, productId: string, input: z.input<typeof productDetailsInput>) {
  const p = await getProduct(tx, subAccountId, productId);
  if (!p) throw new UserFacingError("No product with that id in this client account.");
  const d = productDetailsInput.parse(input);
  // The full product rules (gateway takes the currency, subscriptions only on Razorpay or Stripe, GST in INR only).
  productInput.parse({
    ...d,
    courseId: p.courseId,
    communityId: p.communityId,
    billing: p.billing as "one_time",
    gstApplicable: p.gstApplicable,
    ...(p.billing !== "one_time" ? { billingInterval: p.billingInterval, billingIntervalCount: p.billingIntervalCount, instalmentCount: p.instalmentCount, trialDays: p.trialDays } : {}),
  });
  if (d.currency !== p.currency || d.provider !== p.provider) {
    const [linked] = await tx
      .select({ name: products.name })
      .from(products)
      .where(
        and(
          eq(products.subAccountId, subAccountId),
          sql`${products.id} <> ${productId}`,
          sql`(${products.bumpProductId} = ${productId} or ${products.upsellProductId} = ${productId} or ${products.downsellProductId} = ${productId}
            or coalesce(${products.paymentOptions}->'options', '[]'::jsonb) @> jsonb_build_array(jsonb_build_object('productId', ${productId}::text)))`,
        ),
      )
      .limit(1);
    const own = p.bumpProductId || p.upsellProductId || p.downsellProductId || p.paymentOptions?.options.length;
    if (linked || own) {
      throw new UserFacingError(
        linked
          ? `"${linked.name}" offers this product (order bump, upsell, downsell or payment option), so its currency and gateway must stay the same. Remove it there first.`
          : "This product has an order bump, upsell, downsell or payment options, which must use the same currency and gateway. Remove them first.",
      );
    }
  }
  try {
    const rows = await saasPlanGuard(() =>
      tx
        .update(products)
        .set({
          name: d.name,
          description: d.description || null,
          amount: Math.round(d.price * 100),
          currency: d.currency,
          provider: d.provider,
          tags: d.tags,
          successMessage: d.successMessage || null,
          redirectUrl: d.redirectUrl || null,
          ...(d.failedUrl !== undefined ? { failedUrl: d.failedUrl || null } : {}),
        })
        .where(and(eq(products.subAccountId, subAccountId), eq(products.id, productId)))
        .returning({ id: products.id }),
    );
    if (!rows.length) throw new UserFacingError("You need permission to manage payments to change products (one that sells a client plan needs an admin).");
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    if (isPermissionDenied(error)) throw new UserFacingError("You need permission to manage payments to change products (one that sells a client plan needs an admin).");
    throw error;
  }
}

/** The database refuses a client plan on a product it can't sell (app.check_product_saas_plan); say why. */
async function saasPlanGuard<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const cause = (error as { cause?: { code?: string; message?: string; constraint_name?: string } }).cause;
    if (cause?.code === "22023" && cause.message) throw new UserFacingError(cause.message.charAt(0).toUpperCase() + cause.message.slice(1) + ".");
    // A subscription or instalments product kept its billing while its gateway changed to a one-time-only one.
    if (cause?.code === "23514" && cause.constraint_name === "products_recurring_provider_check") {
      throw new UserFacingError("Subscriptions and instalments need Razorpay or Stripe: PayU, Cashfree and Instamojo take one-time payments only.");
    }
    throw error;
  }
}

export const productAccessInput = z.object({
  courseId: z.preprocess(emptyNull, z.uuid().nullable()).optional(),
  communityId: z.preprocess(emptyNull, z.uuid().nullable()).optional(),
});

/**
 * What buying a product gives: a course (which brings its group) and/or a community or group
 * (undefined = leave as is). It applies to future purchases; people who already bought keep what they have.
 */
export async function setProductAccess(tx: UserTx, subAccountId: string, productId: string, input: z.input<typeof productAccessInput>) {
  const d = productAccessInput.parse(input);
  const set = { ...(d.courseId !== undefined ? { courseId: d.courseId } : {}), ...(d.communityId !== undefined ? { communityId: d.communityId } : {}) };
  if (!Object.keys(set).length) return;
  if (d.courseId) {
    const [c] = await tx.select({ id: courses.id }).from(courses).where(and(eq(courses.subAccountId, subAccountId), eq(courses.id, d.courseId)));
    if (!c) throw new UserFacingError("That course isn't in this account.");
  }
  if (d.communityId) {
    const [c] = await tx.select({ id: communities.id }).from(communities).where(and(eq(communities.subAccountId, subAccountId), eq(communities.id, d.communityId)));
    if (!c) throw new UserFacingError("That community isn't in this account.");
  }
  try {
    const rows = await tx.update(products).set(set).where(and(eq(products.subAccountId, subAccountId), eq(products.id, productId))).returning({ id: products.id });
    if (!rows.length) throw new UserFacingError("You need permission to manage payments to change products (one that sells a client plan needs an admin).");
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    if (isPermissionDenied(error)) throw new UserFacingError("You need permission to manage payments to change products (one that sells a client plan needs an admin).");
    throw error;
  }
}

// ── Order bumps ─────────────────────────────────────────────────────────────────────

export const orderBumpInput = z.object({
  /** null: no order bump. */
  bumpProductId: z.preprocess((v) => (v === "" ? null : v), z.uuid().nullable()),
  headline: z.string().trim().max(200).nullable().default(null),
  description: z.string().trim().max(1000).nullable().default(null),
});

/**
 * Offers another product as a tick-box on this product's checkout ("Yes, add … for ₹199"). The
 * database checks it's one of the account's products with the same currency and provider.
 */
export const productGstInput = z.object({
  gstApplicable: z.boolean(),
  gstInclusive: z.boolean(),
  hsnSac: z.preprocess(emptyNull, z.string().trim().regex(/^[0-9]{4,8}$/, "HSN/SAC is 4 to 8 digits").nullable()),
});

/** Payments → product → GST: whether GST applies, whether the price includes it, and an HSN/SAC override. */
/** Limited stock / seats (docs/PAYMENTS.md "Limited stock"): how many can be sold in all, and whether the checkout shows what's left. Admins only. */
export async function setProductStock(tx: UserTx, subAccountId: string, productId: string, input: { stockLimit: unknown; showStockLeft: boolean }) {
  const stockLimit = z
    .preprocess(emptyNull, z.coerce.number().int("Use a whole number").min(1, "At least 1").max(1_000_000, "At most 1,000,000").nullable())
    .parse(input.stockLimit);
  let rows: { id: string }[];
  try {
    rows = await tx
      .update(products)
      .set({ stockLimit, showStockLeft: stockLimit !== null && input.showStockLeft })
      .where(and(eq(products.subAccountId, subAccountId), eq(products.id, productId)))
      .returning({ id: products.id });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You need permission to manage payments to change products (one that sells a client plan needs an admin).");
    throw error;
  }
  if (!rows.length) throw new UserFacingError("You need permission to manage payments to change products (one that sells a client plan needs an admin).");
}

/** Quantity at checkout (docs/PAYMENTS.md "Quantity"): the most a buyer can choose (null: always 1). One-time products; admins only. */
export async function setProductQuantity(tx: UserTx, subAccountId: string, productId: string, raw: unknown) {
  const quantityMax = quantityMaxField.parse(raw);
  let rows: { id: string }[];
  try {
    rows = await tx
      .update(products)
      .set({ quantityMax })
      .where(and(eq(products.subAccountId, subAccountId), eq(products.id, productId)))
      .returning({ id: products.id });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You need permission to manage payments to change products (one that sells a client plan needs an admin).");
    if (hasPgCode(error, "23514")) throw new UserFacingError("Buyers choose a quantity on one-time products only.");
    throw error;
  }
  if (!rows.length) throw new UserFacingError("You need permission to manage payments to change products (one that sells a client plan needs an admin).");
}

/** Revenue reports: what part of the sales path a product is (null: worked out from how it's used). Admins only. */
export async function setProductSalesRole(tx: UserTx, subAccountId: string, productId: string, role: string | null) {
  const salesRole = z.enum(["l1", "course", "upsell", "bump", "subscription", "other"]).nullable().parse(role || null);
  let rows: { id: string }[];
  try {
    rows = await tx.update(products).set({ salesRole }).where(and(eq(products.subAccountId, subAccountId), eq(products.id, productId))).returning({ id: products.id });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You need permission to manage payments to change products (one that sells a client plan needs an admin).");
    throw error;
  }
  if (!rows.length) throw new UserFacingError("You need permission to manage payments to change products (one that sells a client plan needs an admin).");
}

export async function setProductGst(tx: UserTx, subAccountId: string, productId: string, input: z.input<typeof productGstInput>) {
  const d = productGstInput.parse(input);
  const [p] = await tx.select({ currency: products.currency }).from(products).where(and(eq(products.subAccountId, subAccountId), eq(products.id, productId)));
  if (!p) throw new UserFacingError("Product not found.");
  if (d.gstApplicable && p.currency !== "INR") throw new UserFacingError("GST applies to INR prices only.");
  try {
    await tx.update(products).set(d).where(and(eq(products.subAccountId, subAccountId), eq(products.id, productId)));
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You need permission to manage payments to change products (one that sells a client plan needs an admin).");
    throw error;
  }
}

export async function setOrderBump(tx: UserTx, subAccountId: string, productId: string, input: z.input<typeof orderBumpInput>) {
  const d = orderBumpInput.parse(input);
  if (d.bumpProductId === productId) throw new UserFacingError("A product can't be its own order bump.");
  try {
    await saasPlanGuard(() =>
      tx
        .update(products)
        .set({ bumpProductId: d.bumpProductId, bumpHeadline: d.bumpProductId ? d.headline || null : null, bumpDescription: d.bumpProductId ? d.description || null : null })
        .where(and(eq(products.subAccountId, subAccountId), eq(products.id, productId))),
    );
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You need permission to manage payments to change products (one that sells a client plan needs an admin).");
    throw error;
  }
}

export const productOffersInput = z.object({
  /** null: none. */
  upsellProductId: z.preprocess(emptyNull, z.uuid().nullable()).optional(),
  upsellHeadline: z.string().trim().max(200).nullable().default(null),
  upsellDescription: z.string().trim().max(2000).nullable().default(null),
  downsellProductId: z.preprocess(emptyNull, z.uuid().nullable()).optional(),
  downsellHeadline: z.string().trim().max(200).nullable().default(null),
  downsellDescription: z.string().trim().max(2000).nullable().default(null),
});

/**
 * After-payment offers (docs/PAYMENTS.md "Upsells and downsells"): once this one-time product is paid,
 * the buyer sees the upsell, and the downsell if they say no. The database checks both are one-time
 * products of the account with the same currency and provider.
 */
export async function setProductOffers(tx: UserTx, subAccountId: string, productId: string, input: z.input<typeof productOffersInput>) {
  const parsed = productOffersInput.parse(input);
  const d = { ...parsed, upsellProductId: parsed.upsellProductId ?? null, downsellProductId: parsed.downsellProductId ?? null };
  if (d.upsellProductId === productId || d.downsellProductId === productId) throw new UserFacingError("A product can't be offered after itself.");
  if (!d.upsellProductId && d.downsellProductId) throw new UserFacingError("Pick an upsell first: the downsell is shown when the buyer says no to it.");
  try {
    await saasPlanGuard(() =>
      tx
        .update(products)
        .set({
          upsellProductId: d.upsellProductId,
          upsellHeadline: d.upsellProductId ? d.upsellHeadline || null : null,
          upsellDescription: d.upsellProductId ? d.upsellDescription || null : null,
          downsellProductId: d.downsellProductId,
          downsellHeadline: d.downsellProductId ? d.downsellHeadline || null : null,
          downsellDescription: d.downsellProductId ? d.downsellDescription || null : null,
        })
        .where(and(eq(products.subAccountId, subAccountId), eq(products.id, productId))),
    );
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You need permission to manage payments to change products (one that sells a client plan needs an admin).");
    throw error;
  }
}

// ── Coupons ─────────────────────────────────────────────────────────────────────────

export const couponInput = z
  .object({
    code: z.string().trim().regex(/^[A-Za-z0-9_-]{3,30}$/, "Use 3–30 letters, numbers, - or _"),
    kind: z.enum(["percent", "fixed"]),
    /** Percent (1–100) or an amount in the currency's main unit (e.g. 500 = ₹500). */
    value: z.coerce.number().positive("Enter the discount"),
    currency: z.enum(CURRENCIES).nullable().default(null),
    productIds: z.array(z.uuid()).max(100).default([]),
    maxRedemptions: z.preprocess((v) => (v === "" || v === null || v === undefined ? null : v), z.coerce.number().int().min(1).max(1_000_000).nullable()).optional(),
    expiresAt: z.preprocess((v) => (v === "" || v === null || v === undefined ? null : v), z.coerce.date().nullable()).optional(),
    /** Works from this moment (null: straight away). */
    startsAt: z.preprocess((v) => (v === "" || v === null || v === undefined ? null : v), z.coerce.date().nullable()).optional(),
    /** One paid order per buyer email with this code. */
    oncePerCustomer: z.boolean().optional(),
  })
  .superRefine((d, ctx) => {
    if (d.startsAt && d.expiresAt && d.startsAt >= d.expiresAt) ctx.addIssue({ code: "custom", path: ["startsAt"], message: "The start date must be before the last day" });
    if (d.kind === "percent" && (d.value > 100 || !Number.isInteger(d.value))) ctx.addIssue({ code: "custom", path: ["value"], message: "A percentage from 1 to 100" });
    if (d.kind === "fixed" && !d.currency) ctx.addIssue({ code: "custom", path: ["currency"], message: "Pick the currency" });
    if (d.kind === "fixed" && d.value < 1) ctx.addIssue({ code: "custom", path: ["value"], message: "At least 1" });
  });

export async function listCoupons(tx: UserTx, subAccountId: string) {
  return tx
    .select({
      id: coupons.id,
      code: coupons.code,
      kind: coupons.kind,
      value: coupons.value,
      currency: coupons.currency,
      productIds: coupons.productIds,
      maxRedemptions: coupons.maxRedemptions,
      startsAt: coupons.startsAt,
      expiresAt: coupons.expiresAt,
      oncePerCustomer: coupons.oncePerCustomer,
      status: coupons.status,
      redemptions: sql<number>`used.redemptions`,
      discounted: sql<number>`used.discounted`,
    })
    .from(coupons)
    .leftJoin(
      sql`lateral (select count(*)::int as redemptions, coalesce(sum(o.discount), 0)::int as discounted from ${orders} o where o.coupon_id = coupons.id and o.status = 'paid') used`,
      sql`true`,
    )
    .where(eq(coupons.subAccountId, subAccountId))
    .orderBy(desc(coupons.createdAt));
}

/** "20% off" / "₹500 off". */
export function describeCoupon(c: { kind: string; value: number; currency: string | null }) {
  return c.kind === "percent" ? `${c.value}% off` : `${formatMoney(c.value, c.currency ?? "INR")} off`;
}

export async function createCoupon(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, input: z.input<typeof couponInput>) {
  const d = couponInput.parse(input);
  try {
    const [row] = await tx
      .insert(coupons)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        code: d.code.toUpperCase(),
        kind: d.kind,
        value: d.kind === "percent" ? d.value : Math.round(d.value * 100),
        currency: d.kind === "fixed" ? d.currency : null,
        productIds: d.productIds,
        maxRedemptions: d.maxRedemptions ?? null,
        startsAt: d.startsAt ?? null,
        expiresAt: d.expiresAt ?? null,
        oncePerCustomer: d.oncePerCustomer ?? false,
        createdBy: scope.userId,
      })
      .returning({ id: coupons.id });
    return row!.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only people who manage payments can add coupons.");
    if ((error as { cause?: { code?: string } }).cause?.code === "23505") throw new UserFacingError("You already have a coupon with that code.");
    throw error;
  }
}

/**
 * Change a coupon (docs/PAYMENTS.md "Coupons"): its code, discount, products, use limit, start and last day, and once per
 * customer. Orders already paid keep the discount they got; checkouts started from now use the new terms. Runs as the
 * person (RLS: payments managers only).
 */
export async function updateCoupon(tx: UserTx, subAccountId: string, couponId: string, input: z.input<typeof couponInput>) {
  const d = couponInput.parse(input);
  if (d.productIds.length) {
    const found = await tx.select({ id: products.id }).from(products).where(and(eq(products.subAccountId, subAccountId), inArray(products.id, d.productIds)));
    if (found.length !== new Set(d.productIds).size) throw new UserFacingError("Some of those products aren't in this account.");
  }
  try {
    const rows = await tx
      .update(coupons)
      .set({
        code: d.code.toUpperCase(),
        kind: d.kind,
        value: d.kind === "percent" ? d.value : Math.round(d.value * 100),
        currency: d.kind === "fixed" ? d.currency : null,
        productIds: d.productIds,
        maxRedemptions: d.maxRedemptions ?? null,
        startsAt: d.startsAt ?? null,
        expiresAt: d.expiresAt ?? null,
        oncePerCustomer: d.oncePerCustomer ?? false,
      })
      .where(and(eq(coupons.subAccountId, subAccountId), eq(coupons.id, couponId)))
      .returning({ id: coupons.id });
    if (!rows.length) throw new UserFacingError("Coupon not found.");
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    if (isPermissionDenied(error)) throw new UserFacingError("Only people who manage payments can change coupons.");
    if ((error as { cause?: { code?: string } }).cause?.code === "23505") throw new UserFacingError("You already have a coupon with that code.");
    throw error;
  }
}

export async function setCouponStatus(tx: UserTx, subAccountId: string, couponId: string, status: "active" | "archived") {
  const rows = await tx
    .update(coupons)
    .set({ status: z.enum(["active", "archived"]).parse(status) })
    .where(and(eq(coupons.subAccountId, subAccountId), eq(coupons.id, couponId)))
    .returning({ id: coupons.id })
    .catch((error) => {
      if (isPermissionDenied(error)) throw new UserFacingError("Only people who manage payments can change coupons.");
      throw error;
    });
  if (!rows.length) throw new UserFacingError("Coupon not found.");
}

/** Subscriptions only: the plan group buyers can switch within (null: none). */
export async function setProductPlanGroup(tx: UserTx, subAccountId: string, productId: string, group: unknown) {
  const planGroup = planGroupField.parse(group);
  const [p] = await tx.select({ billing: products.billing }).from(products).where(and(eq(products.id, productId), eq(products.subAccountId, subAccountId)));
  if (!p) throw new UserFacingError("Product not found.");
  if (p.billing !== "subscription" && planGroup) throw new UserFacingError("Only subscriptions can be in a plan group.");
  await tx.update(products).set({ planGroup }).where(and(eq(products.id, productId), eq(products.subAccountId, subAccountId)));
}

export async function setProductStatus(tx: UserTx, subAccountId: string, productId: string, status: "active" | "archived") {
  await tx
    .update(products)
    .set({ status: z.enum(["active", "archived"]).parse(status) })
    .where(and(eq(products.subAccountId, subAccountId), eq(products.id, productId)));
}

/**
 * Deletes a product nobody has bought (the MCP tool delete_product; docs/PAYMENTS.md). One with a paid or refunded
 * order or a started subscription can't be deleted: archive it instead (setProductStatus), which stops new sales and
 * keeps its history. One that another product offers as its order bump, upsell or downsell can't go until that's
 * changed. Pages and links that pointed at it show it as unavailable. As the signed-in person (RLS: managers only).
 */
export async function deleteProduct(tx: UserTx, subAccountId: string, productId: string): Promise<{ id: string; name: string }> {
  const [p] = await tx.select({ id: products.id, name: products.name }).from(products).where(and(eq(products.subAccountId, subAccountId), eq(products.id, productId)));
  if (!p) throw new UserFacingError("Product not found.");
  const [sold] = await tx.execute<{ n: number }>(sql`
    select ((select count(*) from public.orders where sub_account_id = ${subAccountId} and product_id = ${productId} and status in ('paid', 'refunded'))
      + (select count(*) from public.subscriptions where sub_account_id = ${subAccountId} and product_id = ${productId} and status <> 'pending'))::int as n`);
  if (Number(sold?.n ?? 0) > 0)
    throw new UserFacingError(`"${p.name}" has been bought, so it can't be deleted. Archive it instead: that stops new sales and keeps its orders.`);
  const offeredBy = await tx.execute<{ name: string }>(sql`
    select name from public.products where sub_account_id = ${subAccountId} and id <> ${productId}
      and (bump_product_id = ${productId} or upsell_product_id = ${productId} or downsell_product_id = ${productId}) order by name limit 5`);
  if (offeredBy.length)
    throw new UserFacingError(`"${p.name}" is the order bump, upsell or downsell of ${offeredBy.map((o) => `"${o.name}"`).join(", ")}. Change that first.`);
  await tx.update(products).set({ bumpProductId: null, upsellProductId: null, downsellProductId: null }).where(and(eq(products.subAccountId, subAccountId), eq(products.id, productId)));
  const gone = await tx.delete(products).where(and(eq(products.subAccountId, subAccountId), eq(products.id, productId))).returning({ id: products.id });
  if (!gone.length) throw new UserFacingError("Only admins of this account can delete products.");
  return { id: p.id, name: p.name };
}

export async function listOrders(tx: UserTx, subAccountId: string, opts: { contactId?: string; limit?: number } = {}) {
  const where = [eq(orders.subAccountId, subAccountId)];
  if (opts.contactId) where.push(eq(orders.contactId, opts.contactId));
  return tx
    .select()
    .from(orders)
    .where(and(...where))
    .orderBy(descNullsLast(orders.createdAt))
    .limit(Math.min(opts.limit ?? 100, 500));
}

// ── Public checkout (withAnon) ──────────────────────────────────────────────────────

export type PublicProduct = {
  id: string;
  subAccountId: string;
  name: string;
  description: string | null;
  amount: number;
  currency: string;
  provider: ProviderKey;
  status: string;
  businessName: string;
  branding: { primaryColor?: string; logoUrl?: string };
  ready: boolean;
  /** Why it can't be bought now (null when ready): no gateway connected for the product's provider, the product is
   *  turned off, or a recurring product's gateway has no webhook secret / can't charge automatically. */
  unavailable: null | "no_gateway" | "inactive" | "no_webhook";
  /** The order bump offered on this checkout, if any. */
  bump: { productId: string; name: string; amount: number; headline: string | null; description: string | null } | null;
  /** Show the coupon box (the account has an active coupon that can apply here). */
  hasCoupons: boolean;
  /** How it's charged (one-time, subscription or instalments). */
  billing: Billing;
  /** GST on this product (null: none). `charge` is what one payment comes to, GST included. */
  gst: ProductGst | null;
  /** Subscriptions: days free before the first charge (0: none). One trial per buyer. */
  trialDays: number;
  /** Limited stock (null: no limit). */
  stock: { limit: number; left: number; soldOut: boolean; showLeft: boolean } | null;
  /** Buyers choose how many, up to this (docs/PAYMENTS.md "Quantity"; null: always 1). */
  quantityMax: number | null;
  /** The gateway needs the buyer's phone (PayU, Cashfree). */
  phoneRequired: boolean;
};

export type ProductGst = { rate: number; inclusive: boolean; charge: number; tax: number };

async function productGst(tx: UserTx, productId: string): Promise<ProductGst | null> {
  const [g] = await tx.execute<{ rate: number; inclusive: boolean; charge: number; tax: number }>(sql`select * from app.product_gst(${productId})`);
  return g && g.rate > 0 ? { rate: g.rate, inclusive: g.inclusive, charge: g.charge, tax: g.tax } : null;
}

type BillingRow = {
  billing: string;
  billing_interval: BillingInterval | null;
  billing_interval_count: number | null;
  instalment_count: number | null;
  end_revokes_access: boolean;
  razorpay_plan_id: string | null;
  razorpay_plan_key: string | null;
  has_webhook_secret: boolean;
};

/** Trial days this buyer gets on this product (0: none, or they've had it before). */
async function productTrialDays(tx: UserTx, productId: string, email: string | null) {
  const [t] = await tx.execute<{ d: number | null }>(sql`select app.product_trial_days(${productId}, ${email}) as d`);
  return t?.d ?? 0;
}

async function billingRowOf(tx: UserTx, productId: string): Promise<BillingRow | null> {
  const [b] = await tx.execute<BillingRow>(sql`select * from app.get_billing(${productId})`);
  return b ?? null;
}

const toBilling = (b: BillingRow | null): Billing =>
  b && b.billing !== "one_time"
    ? { billing: b.billing, interval: b.billing_interval, intervalCount: b.billing_interval_count, instalmentCount: b.instalment_count }
    : { billing: "one_time", interval: null, intervalCount: null, instalmentCount: null };

type CheckoutRow = {
  id: string;
  agency_id: string;
  sub_account_id: string;
  name: string;
  description: string | null;
  amount: number;
  currency: string;
  provider: ProviderKey;
  status: string;
  success_message: string | null;
  redirect_url: string | null;
  business_name: string;
  branding: PublicProduct["branding"] | null;
  public_key: string | null;
  encrypted_secret: string | null;
};

async function checkoutRow(tx: UserTx, productId: string): Promise<CheckoutRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(productId)) return null;
  const rows = await tx.execute<CheckoutRow>(sql`select * from app.get_checkout(${productId})`);
  return rows[0] ?? null;
}

export async function getPublicProduct(tx: UserTx, productId: string): Promise<PublicProduct | null> {
  const r = await checkoutRow(tx, productId);
  if (!r) return null;
  const [x] = await tx.execute<{ bump_product_id: string | null; bump_name: string | null; bump_amount: number | null; bump_headline: string | null; bump_description: string | null; has_coupons: boolean }>(
    sql`select * from app.get_checkout_extras(${productId})`,
  );
  const b = await billingRowOf(tx, productId);
  const recurring = !!b && b.billing !== "one_time";
  const stock = await productStock(tx, productId);
  // Renewals only arrive by webhook, so a recurring product needs the webhook secret saved (and Razorpay, Stripe or PayPal).
  const unavailable: PublicProduct["unavailable"] =
    r.status !== "active" ? "inactive" : !r.encrypted_secret ? "no_gateway" : recurring && !(b.has_webhook_secret && isRecurringProvider(r.provider)) ? "no_webhook" : null;
  return {
    stock,
    quantityMax: recurring ? null : await productQuantityMax(tx, productId),
    // Recurring products are one product per charge, at its own price.
    bump: !recurring && x?.bump_product_id ? { productId: x.bump_product_id, name: x.bump_name!, amount: x.bump_amount!, headline: x.bump_headline, description: x.bump_description } : null,
    hasCoupons: !recurring && !!x?.has_coupons,
    billing: toBilling(b),
    gst: await productGst(tx, productId),
    trialDays: recurring ? await productTrialDays(tx, productId, null) : 0,
    id: r.id,
    subAccountId: r.sub_account_id,
    name: r.name,
    description: r.description,
    amount: r.amount,
    currency: r.currency,
    provider: r.provider,
    status: r.status,
    businessName: r.business_name,
    branding: r.branding ?? {},
    phoneRequired: PHONE_REQUIRED_GATEWAYS.includes(r.provider),
    ready: unavailable === null,
    unavailable,
  };
}

/**
 * The look of the funnel a product is sold in (docs/FUNNELS.md "Checkout on your domain"): the theme of the funnel's
 * first section page, so its checkout matches the pages before it. Null outside a funnel (withService).
 */
export async function productFunnelLook(tx: UserTx, productId: string): Promise<Record<string, unknown> | null> {
  if (!/^[0-9a-f-]{36}$/i.test(productId)) return null;
  const [r] = await tx.execute<{ look: Record<string, unknown> | null }>(sql`select app.product_funnel_look(${productId}::uuid) as look`);
  return r?.look && typeof r.look === "object" && !Array.isArray(r.look) ? r.look : null;
}

type StockRow = { stock_limit: number; sold: number; left_count: number; show_left: boolean };

/** Limited stock (docs/PAYMENTS.md "Limited stock"): null when the product has no limit (withService). */
export async function productStock(tx: UserTx, productId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(productId)) return null;
  const [r] = await tx.execute<StockRow>(sql`select * from app.product_stock(${productId})`);
  if (!r) return null;
  return { limit: r.stock_limit, left: r.left_count, soldOut: r.left_count <= 0, showLeft: r.show_left };
}

export const checkoutInput = z.object({
  name: z.string().trim().min(1, "Enter your name").max(120),
  email: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email")),
  phone: z.string().trim().max(40).refine((v) => v === "" || v.replace(/\D/g, "").length >= 7, "Enter a valid phone number").transform(storedPhone),
});

/** The most a buyer can choose on this product's checkout (null: always 1; withService). */
export async function productQuantityMax(tx: UserTx, productId: string): Promise<number | null> {
  const [r] = await tx.execute<{ n: number | null }>(sql`select app.product_quantity_max(${productId}) as n`);
  return r?.n ?? null;
}

export const quoteInput = z.object({
  bump: z.boolean().default(false),
  /** How many of the main product (docs/PAYMENTS.md "Quantity"); the database checks it against the product. */
  quantity: z.coerce.number().int().min(1).max(100).catch(1).default(1),
  coupon: z.string().trim().max(30).default(""),
});

export type CheckoutQuote = {
  subtotal: number;
  bumpAmount: number;
  discount: number;
  amount: number;
  currency: string;
  couponCode: string | null;
  /** The coupon that applied (null: none, or it was refused). */
  couponId: string | null;
  couponError: string | null;
  /** GST added on top of exclusive prices (already inside `amount`). */
  tax: number;
  /** How many of the main product the price is for. */
  quantity: number;
};

type QuoteRow = { subtotal: number; bump_product_id: string | null; bump_amount: number; discount: number; amount: number; currency: string; coupon_id: string | null; coupon_code: string | null; coupon_error: string | null };

/** The price with the order bump (if ticked) and coupon (if any), worked out by the database (withService). */
export async function quoteCheckout(tx: UserTx, productId: string, input: z.input<typeof quoteInput>): Promise<CheckoutQuote | null> {
  if (!/^[0-9a-f-]{36}$/i.test(productId)) return null;
  const d = quoteInput.parse(input);
  // price_checkout raises for a product that isn't on sale, which would end the transaction.
  const r = await checkoutRow(tx, productId);
  if (!r || r.status !== "active") return null;
  // A quantity above what the product allows would make price_checkout raise: priced at the most allowed instead.
  const quantity = d.quantity > 1 ? Math.min(d.quantity, (await productQuantityMax(tx, productId)) ?? 1) : 1;
  const [q] = await tx.execute<QuoteRow>(sql`select * from app.price_checkout(${productId}, ${d.bump}, ${d.coupon || null}, ${quantity})`);
  if (!q) return null;
  return {
    subtotal: q.subtotal,
    bumpAmount: q.bump_amount,
    discount: q.discount,
    amount: q.amount,
    currency: q.currency,
    couponCode: q.coupon_code,
    couponId: q.coupon_id,
    couponError: q.coupon_error,
    tax: q.amount - (q.subtotal - q.discount),
    quantity,
  };
}

/** Creates the hosted checkout with the client's provider and records a pending order. */
export async function startCheckout(
  tx: UserTx,
  productId: string,
  input: z.input<typeof checkoutInput> & {
    bump?: boolean;
    coupon?: string;
    quantity?: unknown;
    back?: string;
    tracking?: TrackingValues;
    cancelUrl?: string;
    handoff?: CheckoutHandoff | null;
    /** The signed `?for=` token: a client plan paid for an existing client account (docs/HIERARCHY.md). */
    planFor?: unknown;
    /** The caller can open the gateway's own window (docs/PAYMENTS.md "Checkout pop-ups"); otherwise its payment page. */
    popup?: boolean;
  },
  origin: string,
  f: typeof fetch = fetch,
) {
  const customer = checkoutInput.parse(input);
  // Right after a funnel's form (docs/PAYMENTS.md "From a form to the checkout"): the order goes to that form's contact
  // when the buyer is the same person (same email or phone).
  const linkTo = input.handoff && handoffMatches(input.handoff, customer) ? input.handoff.contactId : null;
  const link = async (orderId: string) => {
    if (linkTo) await tx.execute(sql`select app.checkout_link_contact(${orderId}::uuid, ${linkTo}::uuid)`);
  };
  const extras = quoteInput.parse({ bump: input.bump === true, coupon: input.coupon ?? "", quantity: input.quantity ?? 1 });
  const r = await checkoutRow(tx, productId);
  if (!r || r.status !== "active" || !r.encrypted_secret) throw new UserFacingError("This product can't be bought right now.");
  // Paying a client plan for an existing account: checked before the provider is asked (and again when it's recorded).
  const target = await requirePlanCheckoutTarget(tx, productId, input.planFor);
  const setTarget = async (orderId: string | null, subscriptionId: string | null) => {
    if (target) await guardedOrder(() => tx.execute(sql`select app.set_checkout_target(${orderId}::uuid, ${subscriptionId}::uuid, ${target}::uuid)`));
  };
  const stock = await productStock(tx, productId);
  if (stock?.soldOut) throw new UserFacingError("Sorry, this is sold out.");
  // Quantity (docs/PAYMENTS.md "Quantity"): within what the product allows and what's left.
  if (extras.quantity > ((await productQuantityMax(tx, productId)) ?? 1)) throw new UserFacingError("That quantity isn't available.");
  if (stock && extras.quantity > stock.left) throw new UserFacingError(`Sorry, only ${stock.left} left.`);
  // Bought from the member portal: come back there (access is granted when the payment is confirmed).
  const back = await accountPortalReturnPath(tx, input.back, r.sub_account_id);
  const backQuery = back ? `&back=${encodeURIComponent(back)}` : "";
  // A paid booking passes its booking page (server callers only; never taken from the visitor).
  const cancelUrl = back ? `${origin}${back}` : (input.cancelUrl ?? `${origin}/pay/${productId}`);
  const billing = await billingRowOf(tx, productId);
  if (billing && billing.billing !== "one_time") return startRecurringCheckout(tx, r, billing, customer, origin, f, { backQuery, cancelUrl }, input.tracking, (id) => setTarget(null, id));
  if (PHONE_REQUIRED_GATEWAYS.includes(r.provider) && customer.phone.replace(/\D/g, "").length < 10) throw new UserFacingError("Enter your phone number.");
  const quote = await quoteCheckout(tx, productId, extras);
  if (!quote) throw new UserFacingError("This product can't be bought right now.");
  if (quote.couponError) throw new UserFacingError(quote.couponError);
  // Once per customer: refused before the provider is asked (create_checkout_order checks it again).
  if (quote.couponId) {
    const [used] = await tx.execute<{ used: boolean }>(sql`select app.coupon_used_by(${quote.couponId}::uuid, ${customer.email}) as used`);
    if (used?.used) throw new UserFacingError("You've already used that code.");
  }
  let bumpName: string | null = null;
  if (quote.bumpAmount > 0) {
    const [x] = await tx.execute<{ bump_name: string | null }>(sql`select bump_name from app.get_checkout_extras(${productId})`);
    bumpName = x?.bump_name ?? null;
  }
  const mainName = extras.quantity > 1 ? `${extras.quantity} × ${r.name}` : r.name;
  const productName = bumpName ? `${mainName} + ${bumpName}`.slice(0, 250) : mainName.slice(0, 250);
  const description = [r.description, quote.couponCode ? `Coupon ${quote.couponCode}: ${formatMoney(quote.discount, quote.currency)} off` : null].filter(Boolean).join(" · ") || null;
  const orderId = randomUUID();
  const ret = `${origin}/pay/return?order=${orderId}${backQuery}`;
  // A coupon took the whole order off: nothing to charge, so it's completed here without the provider.
  if (quote.amount === 0) {
    await guardedOrder(() =>
      tx.execute(
        sql`select app.create_checkout_order(${orderId}, ${productId}, ${`free_${orderId}`}, ${JSON.stringify(customer)}::jsonb, ${extras.bump}, ${extras.coupon || null}, ${0}, ${extras.quantity})`,
      ),
    );
    await link(orderId);
    await setTarget(orderId, null);
    await saveConversionTracking(tx, "order", orderId, input.tracking ?? {});
    const [done] = await tx.execute<{ id: string | null }>(sql`select app.complete_free_order(${orderId}) as id`);
    if (!done?.id) throw new UserFacingError("This order couldn't be completed. Please try again.");
    return { orderId, url: ret, popup: null };
  }
  const creds = await gatewayCredentials(tx, r.sub_account_id, { provider: r.provider, public_key: r.public_key, encrypted_secret: r.encrypted_secret });
  let result;
  try {
    result = await startPayment(
      creds,
      {
        orderId,
        amount: quote.amount,
        currency: r.currency,
        productName,
        description,
        customer,
        returnUrl: ret,
        cancelUrl,
        // Stripe keeps the card when an upsell or downsell follows, so saying yes to it is one click.
        saveCard: r.provider === "stripe" && !back && (await productHasOffers(tx, productId)),
        notifyUrl: paymentWebhookUrl(origin, r.provider, r.sub_account_id),
        startUrl: payuStartUrl(origin, orderId, back),
        ...popupUrls(origin, orderId, back),
        brand: await checkoutBrand(tx, r.sub_account_id, r.business_name),
      },
      { popup: input.popup === true, fallback: fallbackUrl(origin, orderId, back) },
      f,
    );
  } catch (error) {
    if (error instanceof ProviderError) throw new UserFacingError(`Payment couldn't start: ${error.message}`);
    console.error("payment provider unreachable", error);
    throw new UserFacingError("Payment couldn't start. Please try again in a minute.");
  }
  await guardedOrder(() =>
    tx.execute(
      sql`select app.create_checkout_order(${orderId}, ${productId}, ${result.providerRef}, ${JSON.stringify(customer)}::jsonb, ${extras.bump}, ${extras.coupon || null}, ${quote.amount}, ${extras.quantity})`,
    ),
  );
  await link(orderId);
  await setTarget(orderId, null);
  await saveConversionTracking(tx, "order", orderId, input.tracking ?? {});
  return { orderId, url: result.url, popup: result.popup };
}

/**
 * A subscription or instalment plan: the buyer pays the first charge on the provider's page and the
 * provider charges the rest. Razorpay needs a plan per price, made once and cached on the product.
 */
async function startRecurringCheckout(
  tx: UserTx,
  r: CheckoutRow,
  b: BillingRow,
  customer: z.infer<typeof checkoutInput>,
  origin: string,
  f: typeof fetch,
  ret: { backQuery: string; cancelUrl: string } = { backQuery: "", cancelUrl: `${origin}/pay/${r.id}` },
  tracking: TrackingValues = {},
  afterRecorded?: (subscriptionId: string) => Promise<void>,
) {
  if (!b.has_webhook_secret || !b.billing_interval || !isRecurringProvider(r.provider)) throw new UserFacingError("This product can't be bought right now.");
  const creds = await gatewayCredentials(tx, r.sub_account_id, { provider: r.provider, public_key: r.public_key, encrypted_secret: r.encrypted_secret! });
  const intervalCount = b.billing_interval_count ?? 1;
  const totalCount = b.billing === "instalments" ? b.instalment_count : null;
  const subscriptionId = randomUUID();
  // What each charge comes to: GST is added to exclusive prices.
  const amount = (await productGst(tx, r.id))?.charge ?? r.amount;
  const trialDays = b.billing === "subscription" ? await productTrialDays(tx, r.id, customer.email) : 0;
  let result;
  try {
    const planId = r.provider === "paypal" ? await paypalPlanFor(tx, creds, r, b, amount, totalCount, f) : r.provider === "razorpay" ? await razorpayPlanFor(tx, creds, r, b, amount, f) : null;
    result = await createRecurringCheckout(
      creds,
      {
        subscriptionId,
        amount,
        currency: r.currency,
        productName: r.name,
        description: r.description,
        interval: b.billing_interval,
        intervalCount,
        totalCount,
        trialDays,
        customer,
        planId,
        returnUrl: `${origin}/pay/return?subscription=${subscriptionId}${ret.backQuery}`,
        cancelUrl: ret.cancelUrl,
        callbackUrl: `${origin}/api/pay/razorpay/callback/${subscriptionId}${ret.backQuery.replace("&", "?")}`,
        businessName: r.business_name,
        themeColor: /^#[0-9a-f]{6}$/i.test(r.branding?.primaryColor ?? "") ? r.branding!.primaryColor! : null,
      },
      f,
    );
  } catch (error) {
    if (error instanceof ProviderError) throw new UserFacingError(`Payment couldn't start: ${error.message}`);
    console.error("payment provider unreachable", error);
    throw new UserFacingError("Payment couldn't start. Please try again in a minute.");
  }
  await guardedOrder(() =>
    tx.execute(
      sql`select app.create_subscription_checkout(${subscriptionId}, ${r.id}, ${result.providerRef}, ${result.providerSubscriptionId}, ${JSON.stringify(customer)}::jsonb, ${amount})`,
    ),
  );
  await afterRecorded?.(subscriptionId);
  if (trialDays > 0) await tx.execute(sql`select app.set_subscription_trial(${subscriptionId}, ${trialDays})`);
  await saveConversionTracking(tx, "subscription", subscriptionId, tracking);
  // Razorpay: the page opens Checkout with these options so Razorpay posts the signed result back
  // to us and the buyer lands on the thank-you page. `url` (the hosted page) is the fallback.
  return { orderId: subscriptionId, url: result.url, razorpay: result.razorpay ?? null };
}

/** The Razorpay plan for a product's price: made once, cached on the product, remade when the price changes. */
async function razorpayPlanFor(
  tx: UserTx,
  creds: Parameters<typeof createRazorpayPlan>[0],
  r: { id: string; name: string; description: string | null; currency: string },
  b: BillingRow,
  amount: number,
  f: typeof fetch,
) {
  const intervalCount = b.billing_interval_count ?? 1;
  const key = `${amount}|${r.currency}|${b.billing_interval}|${intervalCount}`;
  if (b.razorpay_plan_key === key && b.razorpay_plan_id) return b.razorpay_plan_id;
  const planId = await createRazorpayPlan(creds, { amount, currency: r.currency, interval: b.billing_interval!, intervalCount, productName: r.name, description: r.description }, f);
  await tx.execute(sql`select app.save_razorpay_plan(${r.id}, ${planId}, ${key})`);
  return planId;
}

/** The same for PayPal, whose plans also belong to one PayPal app and mode, and know how many instalments there are. */
async function paypalPlanFor(
  tx: UserTx,
  creds: Credentials,
  r: { id: string; name: string; currency: string },
  b: BillingRow,
  amount: number,
  totalCount: number | null,
  f: typeof fetch,
) {
  const plan = { amount, currency: r.currency, interval: b.billing_interval!, intervalCount: b.billing_interval_count ?? 1, totalCount };
  const key = paypalPlanKey(creds, plan);
  if (b.razorpay_plan_key === key && b.razorpay_plan_id) return b.razorpay_plan_id;
  const planId = await createPayPalPlan(creds, { ...plan, productName: r.name }, f);
  await tx.execute(sql`select app.save_razorpay_plan(${r.id}, ${planId}, ${key})`);
  return planId;
}

/** The database re-prices the order; if something changed in between, say so plainly. */
async function guardedOrder<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const cause = (error as { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code === "22023" && cause.message) throw new UserFacingError(cause.message.charAt(0).toUpperCase() + cause.message.slice(1));
    throw error;
  }
}

export type OrderRow = {
  id: string;
  sub_account_id: string;
  status: string;
  provider: ProviderKey;
  provider_ref: string;
  amount: number;
  currency: string;
  product_name: string;
  success_message: string | null;
  redirect_url: string | null;
  business_name: string;
  encrypted_secret: string | null;
  public_key: string | null;
};

/**
 * Runs after a payment (inside the trusted transaction): an order was paid, or a subscription's
 * first charge (or free trial) went through. Used to invite the owner of a client account it created.
 */
export type AfterPaid = (ref: string, kind?: "order" | "subscription") => Promise<void>;

/** The reference of a pending order's payment page, when its pop-up fell back to one (withService). */
async function orderFallbackRef(tx: UserTx, orderId: string): Promise<string | null> {
  const [r] = await tx.execute<{ ref: string | null }>(sql`select app.order_payment_details(${orderId}::uuid) ->> 'fallbackRef' as ref`);
  return r?.ref ?? null;
}

/**
 * The first of an order's references its gateway says was paid (null: none, or the gateway can't be reached). PayPal: an
 * order the buyer approved is captured, when it's for exactly `expected`; `onDeclined` is told when PayPal refused the card.
 */
export async function firstPaidRef(
  creds: Credentials,
  refs: string[],
  f: typeof fetch = fetch,
  expected?: ExpectedPayment,
  onDeclined?: () => void,
): Promise<{ ref: string; paymentId: string | null } | null> {
  if (creds.provider === "paypal") {
    if (!expected) return null;
    const r = await paypalPaidRef(creds, refs, expected, f).catch((error) => {
      console.error("paypal payment check failed", error instanceof ProviderError ? error.message : ((error as { name?: string })?.name ?? "error"));
      return null;
    });
    if (r?.declined) onDeclined?.();
    return r?.ref ? { ref: r.ref, paymentId: r.paymentId } : null;
  }
  for (const ref of refs) {
    const r = await checkPaid(creds, ref, f).catch(() => null);
    if (r?.paid) return { ref, paymentId: r.paymentId };
  }
  return null;
}

/**
 * After the visitor returns from checkout: asks the provider whether it was paid (never trusts
 * the return URL alone) and marks the order paid if so.
 */
export async function confirmOrder(
  tx: UserTx,
  orderId: string,
  f: typeof fetch = fetch,
  afterPaid?: AfterPaid,
  callback?: Record<string, string | string[] | undefined>,
) {
  if (!/^[0-9a-f-]{36}$/i.test(orderId)) return null;
  const [o] = await tx.execute<OrderRow>(sql`select * from app.get_order(${orderId})`);
  if (!o) return null;
  let status = o.status;
  let declined = false;
  if (status === "pending" && o.encrypted_secret) {
    const creds = await gatewayCredentials(tx, o.sub_account_id, { provider: o.provider, public_key: o.public_key, encrypted_secret: o.encrypted_secret });
    // Razorpay's payment link sends the buyer back with a signed result. A valid signature for
    // this order's link is proof of payment; otherwise we ask Razorpay (as for Stripe).
    const signed = o.provider === "razorpay" ? razorpayLinkCallback(callback) : null;
    // A pop-up's payment page fallback is this order's too: either one can have been paid.
    const refs = [o.provider_ref, await orderFallbackRef(tx, orderId)].filter((r): r is string => !!r);
    let res: { ref: string; paymentId: string | null } | null = null;
    if (signed && refs.includes(signed.linkId) && signed.status === "paid" && verifyRazorpayLinkCallback(creds.secret, signed)) res = { ref: signed.linkId, paymentId: signed.paymentId };
    // Razorpay's pop-up: the signature ties the payment to this order; it still has to be captured.
    const popup = o.provider === "razorpay" ? razorpayOrderCallback(callback) : null;
    if (!res && popup && refs.includes(popup.orderRef) && verifyRazorpayOrderCallback(creds.secret, popup)) {
      const p = await getRazorpayPayment(creds, popup.paymentId, f).catch(() => null);
      if (p?.status === "captured" && p.amount === o.amount) res = { ref: popup.orderRef, paymentId: popup.paymentId };
    }
    res ??= await firstPaidRef(creds, refs, f, { orderId: o.id, amount: o.amount, currency: o.currency }, () => (declined = true));
    if (res) {
      await tx.execute(sql`select app.mark_order_paid(${o.sub_account_id}, ${o.provider}, ${res.ref}, ${res.paymentId})`);
      status = "paid";
      await afterPaid?.(o.id);
    }
  }
  return {
    status,
    provider: o.provider,
    /** The gateway refused the buyer's card just now (PayPal): they can pick another way to pay. */
    declined,
    subAccountId: o.sub_account_id,
    productName: o.product_name,
    amount: o.amount,
    currency: o.currency,
    businessName: o.business_name,
    successMessage: o.success_message,
    redirectUrl: status === "paid" && o.redirect_url ? safeHref(o.redirect_url) : null,
  };
}


// ── PayU (a browser form post instead of an API call) ───────────────────────────────

/** A member-portal page to come back to, passed through PayU's return (checked again by /pay/return). */
export const portalBack = (back: string | null | undefined) => (back && /^\/learn\/[0-9a-f-]{36}(\/[A-Za-z0-9_-]+)*$/i.test(back) ? back : null);

/**
 * PayU's start page for a pending order (withService): the signed form the buyer's browser posts to PayU. Null when
 * the order isn't a pending PayU order made in the last day. Only the order id (a random uuid) is needed, like the
 * hosted pages of the other gateways; the hash proves the amount to PayU and holds no secret.
 */
export async function payuStartForm(service: UserTx, orderId: string, origin: string, back?: string | null) {
  if (!/^[0-9a-f-]{36}$/i.test(orderId)) return null;
  const [o] = await service.execute<OrderRow>(sql`select * from app.get_order(${orderId})`);
  if (!o || o.provider !== "payu" || o.status !== "pending" || !o.encrypted_secret) return null;
  const [payer] = await service.execute<{ c: { name?: string; email?: string; phone?: string } | null }>(sql`select app.pending_order_payer(${orderId}) as c`);
  if (!payer?.c) return null;
  const creds = await gatewayCredentials(service, o.sub_account_id, { provider: o.provider, public_key: o.public_key, encrypted_secret: o.encrypted_secret });
  const ret = payuReturnUrl(origin, orderId, portalBack(back));
  return payuPaymentForm(creds, {
    txnid: o.provider_ref,
    amount: o.amount,
    productInfo: o.product_name,
    firstname: payer.c.name ?? "",
    email: payer.c.email ?? "",
    phone: payer.c.phone ?? "",
    surl: ret,
    furl: ret,
    udf1: orderId,
  });
}

/**
 * PayU posts the result to our surl / furl. The reverse hash (with the salt) must match this order, and then PayU's
 * Verify Payment API must say "success" (confirmOrder → checkPaid) before the order is marked paid. Returns whether
 * the reply checked out; the buyer goes to /pay/return either way, which asks PayU again.
 */
export async function confirmPayuReturn(service: UserTx, orderId: string, fields: Record<string, string>, f: typeof fetch = fetch, afterPaid?: AfterPaid) {
  if (!/^[0-9a-f-]{36}$/i.test(orderId)) return false;
  const [o] = await service.execute<OrderRow>(sql`select * from app.get_order(${orderId})`);
  if (!o || o.provider !== "payu" || !o.encrypted_secret) return false;
  const salt = decryptSecret(o.encrypted_secret);
  // The last transaction id, or the one before it (another try was started meanwhile).
  if ((fields.txnid !== o.provider_ref && fields.txnid !== (await orderFallbackRef(service, orderId))) || fields.udf1 !== orderId || !verifyPayuResponseHash(salt, fields)) return false;
  if (fields.status === "success") await confirmOrder(service, orderId, f, afterPaid);
  return true;
}

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : Array.isArray(v) ? (v[0] ?? "") : "");

/** What Razorpay's pop-up returned for an order (razorpay_order_id), passed on to the return page. */
function razorpayOrderCallback(q?: Record<string, string | string[] | undefined>): RazorpayOrderCallback | null {
  if (!q || !one(q.razorpay_signature) || !one(q.razorpay_order_id)) return null;
  return { paymentId: one(q.razorpay_payment_id), orderRef: one(q.razorpay_order_id), signature: one(q.razorpay_signature) };
}

/** The razorpay_* query parameters a payment link adds to its callback URL, when present. */
function razorpayLinkCallback(q?: Record<string, string | string[] | undefined>): RazorpayLinkCallback | null {
  if (!q || !one(q.razorpay_signature)) return null;
  return {
    paymentId: one(q.razorpay_payment_id),
    linkId: one(q.razorpay_payment_link_id),
    referenceId: one(q.razorpay_payment_link_reference_id),
    status: one(q.razorpay_payment_link_status),
    signature: one(q.razorpay_signature),
  };
}

/** Webhook from the client's provider account. Returns false if the signature doesn't check out. */
export async function handlePaymentWebhook(
  tx: UserTx,
  provider: ProviderKey,
  subAccountId: string,
  rawBody: string,
  headers: Headers,
  afterPaid?: AfterPaid,
  f: typeof fetch = fetch,
) {
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId)) return false;
  if (provider === "paypal") return handlePayPalWebhook(tx, subAccountId, rawBody, headers, afterPaid, f);
  const [row] = await tx.execute<{ secret: string | null }>(sql`select app.get_webhook_secret(${subAccountId}, ${provider}) as secret`);
  if (!row?.secret) return false;
  let event;
  try {
    event = parseWebhook(provider, decryptSecret(row.secret), rawBody, headers);
  } catch {
    return false;
  }
  if (event.kind === "paid") {
    const [paid] = await tx.execute<{ id: string | null }>(sql`select app.mark_order_paid(${subAccountId}, ${provider}, ${event.providerRef}, ${event.paymentId}) as id`);
    if (paid?.id) await afterPaid?.(paid.id);
  }
  if (event.kind === "refund") {
    await tx.execute(
      sql`select app.record_provider_refund(${subAccountId}, ${provider}, ${event.paymentId}, ${event.providerRefundId}, ${event.amount}, ${event.appRefundId}, ${event.ok})`,
    );
  }
  if (event.kind === "subscription_charge") {
    await recordCharge(tx, subAccountId, provider, event.providerSubscriptionId, event.ourId, event, f, afterPaid);
  }
  if (event.kind === "subscription_trial") {
    await startTrial(tx, subAccountId, provider, event.providerSubscriptionId, event.ourId, event.trialEnd, afterPaid);
  }
  if (event.kind === "subscription_status" && event.failure) {
    // A failed charge: recorded, the subscription goes past due and its access is paused until it's paid.
    const f = event.failure;
    await tx.execute(
      sql`select app.subscription_payment_failed(${subAccountId}, ${provider}, ${event.providerSubscriptionId}, ${event.ourId}::uuid, ${f.ref}, ${f.amount}::int, ${f.reason}, ${f.payUrl})`,
    );
  } else if (event.kind === "subscription_status") {
    await tx.execute(
      sql`select app.subscription_status(${subAccountId}, ${provider}, ${event.providerSubscriptionId}, ${event.ourId}::uuid, ${event.status}, ${event.periodEnd?.toISOString() ?? null}::timestamptz, ${event.cancelAtPeriodEnd})`,
    );
    if (typeof event.paused === "boolean") {
      await tx.execute(sql`select app.subscription_paused(${subAccountId}, ${provider}, ${event.providerSubscriptionId}, ${event.ourId}::uuid, ${event.paused})`);
    }
  }
  return true;
}

type ChargeRow = { subscription_id: string; order_id: string; seq: number; completed: boolean; needs_cancel: boolean; is_new: boolean };

/** Records a subscription charge as a paid order. After the last Stripe instalment, asks Stripe to stop. */
export async function recordCharge(
  tx: UserTx,
  subAccountId: string,
  provider: ProviderKey,
  providerSubscriptionId: string | null,
  ourId: string | null,
  c: { chargeRef: string; paymentId: string | null; amount: number; periodEnd: Date | null },
  f: typeof fetch,
  afterPaid?: AfterPaid,
) {
  // A downgrade scheduled for the next renewal takes effect now, before the charge is recorded.
  await tx.execute(sql`select app.apply_due_plan_change(${subAccountId}, ${provider}, ${providerSubscriptionId}, ${ourId}::uuid)`);
  const [row] = await tx.execute<ChargeRow>(
    sql`select * from app.subscription_charged(${subAccountId}, ${provider}, ${providerSubscriptionId}, ${ourId}::uuid, ${c.chargeRef}, ${c.paymentId}, ${c.amount}, ${c.periodEnd?.toISOString() ?? null}::timestamptz)`,
  );
  if (row?.needs_cancel) await processSubscriptionCancel((fn) => fn(tx), row.subscription_id, f);
  if (row && row.seq === 1) await afterPaid?.(row.subscription_id, "subscription");
  return row ?? null;
}

/** The buyer finished a free-trial checkout: access now, first charge when the trial ends (idempotent). */
export async function startTrial(
  tx: UserTx,
  subAccountId: string,
  provider: ProviderKey,
  providerSubscriptionId: string | null,
  ourId: string | null,
  trialEnd: Date | null,
  afterPaid?: AfterPaid,
) {
  const [row] = await tx.execute<{ id: string | null }>(
    sql`select app.subscription_trial_started(${subAccountId}, ${provider}, ${providerSubscriptionId}, ${ourId}::uuid, ${trialEnd?.toISOString() ?? null}::timestamptz) as id`,
  );
  if (row?.id) await afterPaid?.(row.id, "subscription");
}

type TrialInfo = { trial_days: number | null; trial_ends_at: Date | string | null; paid_count: number };

export async function trialInfo(tx: UserTx, subscriptionId: string): Promise<TrialInfo | null> {
  const [t] = await tx.execute<TrialInfo>(sql`select * from app.subscription_trial_info(${subscriptionId})`);
  return t ?? null;
}

export type SubscriptionCheckoutRow = {
  id: string;
  sub_account_id: string;
  status: string;
  provider: ProviderKey;
  provider_ref: string;
  provider_subscription_id: string | null;
  amount: number;
  currency: string;
  product_name: string;
  billing: string;
  interval: string;
  interval_count: number;
  total_count: number | null;
  paid_count: number;
  success_message: string | null;
  redirect_url: string | null;
  business_name: string;
  encrypted_secret: string | null;
  public_key: string | null;
};

/**
 * Razorpay Checkout posts here (redirect: true) after the buyer pays a subscription's first charge.
 * Records the charge only when the signature checks out with the client's key secret and Razorpay
 * says the payment was captured; the webhook would record it too, and both are idempotent.
 * Returns whether it was verified; the caller then sends the buyer to the thank-you page.
 */
export async function confirmRazorpaySubscriptionCallback(
  tx: UserTx,
  subscriptionId: string,
  form: { paymentId: string; subscriptionId: string; signature: string },
  f: typeof fetch = fetch,
  afterPaid?: AfterPaid,
) {
  if (!/^[0-9a-f-]{36}$/i.test(subscriptionId)) return false;
  const [s] = await tx.execute<SubscriptionCheckoutRow>(sql`select * from app.get_subscription_checkout(${subscriptionId})`);
  if (!s || s.provider !== "razorpay" || !s.encrypted_secret || !s.provider_subscription_id) return false;
  if (form.subscriptionId !== s.provider_subscription_id) return false;
  const creds = { provider: s.provider, publicKey: s.public_key, secret: decryptSecret(s.encrypted_secret) };
  if (!verifyRazorpaySubscriptionCallback(creds.secret, form)) return false;
  const trial = await trialInfo(tx, s.id);
  if (trial?.trial_days && trial.paid_count === 0) {
    // A free trial: the payment was only Razorpay's refunded card or mandate check, not a charge.
    const rs = await getRazorpaySubscription(creds, s.provider_subscription_id, f).catch(() => null);
    if (rs && (rs.status === "authenticated" || rs.status === "active") && rs.paidCount === 0) {
      await startTrial(tx, s.sub_account_id, "razorpay", s.provider_subscription_id, s.id, rs.startAt, afterPaid);
    }
    return true;
  }
  const pay = await getRazorpayPayment(creds, form.paymentId, f).catch(() => null);
  if (pay?.status === "captured") {
    await recordCharge(tx, s.sub_account_id, "razorpay", s.provider_subscription_id, s.id, { chargeRef: form.paymentId, paymentId: form.paymentId, amount: pay.amount, periodEnd: null }, f, afterPaid);
  }
  return true;
}

/**
 * After the buyer returns from checkout: for Stripe and PayPal, asks them whether it was paid and records the
 * first charge (renewals arrive by webhook). Razorpay's first charge is recorded by its signed
 * callback (confirmRazorpaySubscriptionCallback) or its webhook.
 */
export async function confirmSubscription(tx: UserTx, subscriptionId: string, f: typeof fetch = fetch, afterPaid?: AfterPaid) {
  if (!/^[0-9a-f-]{36}$/i.test(subscriptionId)) return null;
  const [s] = await tx.execute<SubscriptionCheckoutRow>(sql`select * from app.get_subscription_checkout(${subscriptionId})`);
  if (!s) return null;
  let status = s.status;
  if (status === "pending" && s.paid_count === 0 && s.provider === "stripe" && s.encrypted_secret) {
    const res = await checkRecurringCheckout({ provider: s.provider, publicKey: s.public_key, secret: decryptSecret(s.encrypted_secret) }, s.provider_ref, f).catch(() => null);
    if (res?.paid && res.charge) {
      const row = await recordCharge(tx, s.sub_account_id, s.provider, res.providerSubscriptionId, s.id, res.charge, f, afterPaid);
      if (row) status = row.completed ? "completed" : "active";
    } else if (res?.trialEnd && res.providerSubscriptionId) {
      await startTrial(tx, s.sub_account_id, s.provider, res.providerSubscriptionId, s.id, res.trialEnd, afterPaid);
    }
  }
  if (status === "pending" && s.provider === "paypal" && s.encrypted_secret) {
    const creds = await gatewayCredentials(tx, s.sub_account_id, { provider: s.provider, public_key: s.public_key, encrypted_secret: s.encrypted_secret });
    // In a savepoint: a database error in it leaves this page's own reads working.
    await tx.transaction((t) => syncPayPalSubscription(t as unknown as UserTx, s, creds, f, afterPaid)).catch((error) => console.error("paypal subscription check failed", error instanceof ProviderError ? error.message : "error"));
    const [now] = await tx.execute<{ status: string }>(sql`select status from app.get_subscription_checkout(${subscriptionId})`);
    status = now?.status ?? status;
  }
  const trial = await trialInfo(tx, s.id);
  if (status === "pending" && trial?.trial_ends_at) status = "active";
  const live = status === "active" || status === "completed";
  return {
    status,
    provider: s.provider,
    subAccountId: s.sub_account_id,
    productName: s.product_name,
    amount: s.amount,
    currency: s.currency,
    price: priceLabel(s.amount, s.currency, { billing: s.billing, interval: s.interval, intervalCount: s.interval_count, instalmentCount: s.total_count }),
    businessName: s.business_name,
    successMessage: s.success_message,
    redirectUrl: live && s.redirect_url ? safeHref(s.redirect_url) : null,
    /** In a free trial: when it ends (the first charge). */
    trialEndsAt: trial?.trial_ends_at && trial.paid_count === 0 ? new Date(trial.trial_ends_at) : null,
  };
}

// ── Subscriptions (admin) ───────────────────────────────────────────────────────────

export const SUBSCRIPTION_STATUSES = { pending: "Checkout started", active: "Active", past_due: "Payment failed", cancelled: "Cancelled", completed: "Completed" } as const;

export async function listSubscriptions(tx: UserTx, subAccountId: string, opts: { contactId?: string; limit?: number; includePending?: boolean } = {}) {
  const where = [eq(subscriptions.subAccountId, subAccountId)];
  if (opts.contactId) where.push(eq(subscriptions.contactId, opts.contactId));
  // Checkouts nobody finished are noise; they're kept for a day in the list.
  if (!opts.includePending) where.push(sql`(${subscriptions.status} <> 'pending' or ${subscriptions.createdAt} > now() - interval '1 day')`);
  return tx
    .select()
    .from(subscriptions)
    .where(and(...where))
    .orderBy(descNullsLast(subscriptions.createdAt))
    .limit(Math.min(opts.limit ?? 100, 500));
}

/**
 * Cancels a buyer's subscription (needs payments.manage), now or at the end of the paid period.
 * Returns "cancelled" when nothing needs sending (an unfinished checkout); otherwise run
 * `processSubscriptionCancel` to send it to the provider.
 */
export async function requestSubscriptionCancel(tx: UserTx, subscriptionId: string, atPeriodEnd: boolean): Promise<"cancelled" | "requested"> {
  try {
    const [row] = await tx.execute<{ r: "cancelled" | "requested" }>(sql`select app.request_subscription_cancel(${subscriptionId}, ${atPeriodEnd}) as r`);
    return row!.r;
  } catch (error) {
    const cause = (error as { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code === "42501" || isPermissionDenied(error)) throw new UserFacingError("You don't have permission to cancel subscriptions.");
    if (cause?.code === "22023" && cause.message) throw new UserFacingError(cause.message.charAt(0).toUpperCase() + cause.message.slice(1) + ".");
    throw error;
  }
}

/**
 * Someone with payments.manage pauses or resumes a buyer's subscription (docs/PAYMENTS.md "Pausing"). Records the
 * request (checked in the database); run `processSubscriptionPause` next to tell the provider.
 */
export async function requestSubscriptionPause(tx: UserTx, subscriptionId: string, pause: boolean): Promise<void> {
  try {
    await tx.execute(sql`select app.request_subscription_pause(${subscriptionId}, ${pause})`);
  } catch (error) {
    const cause = (error as { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code === "42501" || isPermissionDenied(error)) throw new UserFacingError("You don't have permission to pause subscriptions.");
    if (cause?.code === "22023" && cause.message) throw new UserFacingError(cause.message.charAt(0).toUpperCase() + cause.message.slice(1) + ".");
    throw error;
  }
}

type PauseClaimRow = { id: string; provider: ProviderKey; provider_subscription_id: string; action: "pause" | "resume"; public_key: string | null; encrypted_secret: string | null };

/** The keys behind a claimed pause or cancellation. PayPal's also need the account's mode, which the claims don't carry. */
async function subscriptionCredentials(service: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>, subscriptionId: string, provider: ProviderKey, publicKey: string | null, sealed: string): Promise<Credentials> {
  if (provider !== "paypal") return { provider, publicKey, secret: decryptSecret(sealed) };
  return service(async (tx) => {
    const [s] = await tx.execute<{ sub_account_id: string }>(sql`select sub_account_id from app.get_subscription_checkout(${subscriptionId}::uuid)`);
    return gatewayCredentials(tx, s!.sub_account_id, { provider, public_key: publicKey, encrypted_secret: sealed });
  });
}

/** Sends a pause or resume with the client's own keys (trusted server step; claimed once). */
export async function processSubscriptionPause(
  service: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>,
  subscriptionId: string,
  f: typeof fetch = fetch,
): Promise<{ status: "paused" | "resumed" | "failed" | "skipped"; error: string | null }> {
  const [c] = await service((tx) => tx.execute<PauseClaimRow>(sql`select * from app.subscription_pause_claim(${subscriptionId})`));
  if (!c) return { status: "skipped", error: null };
  const name = PAYMENT_PROVIDERS[c.provider] ?? c.provider;
  const finish = async (ok: boolean, error: string | null) => {
    const [r] = await service((tx) => tx.execute<{ r: string | null }>(sql`select app.subscription_pause_result(${subscriptionId}, ${ok}, ${error}) as r`));
    return { status: (r?.r ?? "failed") as "paused" | "resumed" | "failed", error };
  };
  const verb = c.action === "pause" ? "pause" : "resume";
  if (!c.encrypted_secret) return finish(false, `${name} isn't connected any more. Connect it again, or ${verb} it in your ${name} dashboard.`);
  try {
    await pauseRecurring(await subscriptionCredentials(service, subscriptionId, c.provider, c.public_key, c.encrypted_secret), c.provider_subscription_id, c.action === "pause", f);
    return finish(true, null);
  } catch (error) {
    if (error instanceof ProviderError) return finish(false, `${name}: ${error.message}`);
    console.error("subscription pause: provider unreachable", error);
    return finish(false, `Couldn't reach ${name}. Try again, or ${verb} it in your ${name} dashboard.`);
  }
}

// ── Subscriptions (the buyer, in the member portal) ─────────────────────────────────

export type StudentSubscription = {
  id: string;
  product_name: string;
  billing: "subscription" | "instalments";
  status: keyof typeof SUBSCRIPTION_STATUSES;
  amount: number;
  currency: string;
  interval: string;
  interval_count: number;
  total_count: number | null;
  paid_count: number;
  current_period_end: string | null;
  ended_at: string | null;
  /** Cancelled by someone; ends at the end of the paid period. */
  ending: boolean;
  /** Still in its free trial: when it ends (the first charge). */
  trial_ends_at: string | null;
  /** Paused by the business (docs/PAYMENTS.md "Pausing"): no charges until it's resumed. */
  paused_at?: string | null;
  /** Plans it can switch to (the product's plan group). */
  plans: PlanOption[];
  /** A plan change on its way or scheduled for the next renewal: the new plan's name. */
  switching_to: string | null;
};

/** A plan a subscription can switch to: `now` = an upgrade (the difference is charged now), `cycle_end` = from the next renewal. */
export type PlanOption = { product_id: string; name: string; amount: number; currency: string; interval: string; interval_count: number; mode: "now" | "cycle_end" };

/** The signed-in buyer's subscriptions and instalment plans (withService, after checking the student session). */
export async function studentSubscriptions(service: UserTx, subAccountId: string, contactId: string): Promise<StudentSubscription[]> {
  const [r] = await service.execute<{ s: StudentSubscription[] }>(sql`select app.student_subscriptions(${subAccountId}, ${contactId}) as s`);
  return r?.s ?? [];
}

/** A paid (or refunded) order in the member portal's Purchases, with its GST invoice and credit notes. */
export type StudentOrder = {
  id: string;
  product_name: string;
  amount: number;
  refunded_amount: number;
  currency: string;
  status: "paid" | "refunded";
  paid_at: string | null;
  /** A subscription or instalment charge: its number (1 = the first payment). */
  subscription_seq: number | null;
  invoice: { id: string; number: string } | null;
  credit_notes: { id: string; number: string }[];
};

/** The signed-in buyer's purchases, newest first, at most 100 (withService, after checking the student session). */
export async function studentOrders(service: UserTx, subAccountId: string, contactId: string): Promise<StudentOrder[]> {
  const [r] = await service.execute<{ o: StudentOrder[] }>(sql`select app.student_orders(${subAccountId}, ${contactId}) as o`);
  return r?.o ?? [];
}

/**
 * The buyer cancels their own subscription (withService, after checking the student session). It
 * ends at the end of the paid period; run `processSubscriptionCancel` next to tell the provider.
 */
export async function studentCancelSubscription(service: UserTx, subAccountId: string, contactId: string, subscriptionId: string): Promise<"requested" | "already"> {
  if (!/^[0-9a-f-]{36}$/i.test(subscriptionId)) throw new UserFacingError("Subscription not found.");
  try {
    const [r] = await service.execute<{ r: "requested" | "already" }>(sql`select app.student_cancel_subscription(${subAccountId}, ${contactId}, ${subscriptionId}) as r`);
    return r!.r;
  } catch (error) {
    const cause = (error as { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code === "P0002") throw new UserFacingError("Subscription not found.");
    if (cause?.code === "22023" && cause.message) throw new UserFacingError(cause.message.charAt(0).toUpperCase() + cause.message.slice(1) + ".");
    throw error;
  }
}

type CancelClaimRow = { id: string; provider: ProviderKey; provider_subscription_id: string; cancel_mode: "now" | "period_end"; public_key: string | null; encrypted_secret: string | null };

/** Sends a cancellation with the client's own keys (trusted server step; claimed once). */
export async function processSubscriptionCancel(
  service: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>,
  subscriptionId: string,
  f: typeof fetch = fetch,
): Promise<{ status: "cancelled" | "period_end" | "failed" | "skipped"; error: string | null }> {
  const [c] = await service((tx) => tx.execute<CancelClaimRow>(sql`select * from app.subscription_cancel_claim(${subscriptionId})`));
  if (!c) return { status: "skipped", error: null };
  const name = PAYMENT_PROVIDERS[c.provider] ?? c.provider;
  const finish = async (ok: boolean, error: string | null) => {
    const [r] = await service((tx) => tx.execute<{ r: string }>(sql`select app.subscription_cancel_result(${subscriptionId}, ${ok}, ${error}) as r`));
    return { status: (r?.r ?? "failed") as "cancelled" | "period_end" | "failed", error };
  };
  if (!c.encrypted_secret) return finish(false, `${name} isn't connected any more. Connect it again, or cancel in your ${name} dashboard.`);
  const creds = await subscriptionCredentials(service, subscriptionId, c.provider, c.public_key, c.encrypted_secret);
  try {
    try {
      await cancelRecurring(creds, c.provider_subscription_id, c.cancel_mode === "period_end", f);
    } catch (error) {
      // Razorpay can't cancel "at the end of the cycle" before the first charge (a free trial):
      // cancel it now so the buyer is never charged.
      if (!(error instanceof ProviderError) || c.provider !== "razorpay" || c.cancel_mode !== "period_end") throw error;
      const trial = await service((tx) => trialInfo(tx, subscriptionId));
      if (!trial?.trial_days || trial.paid_count > 0) throw error;
      await cancelRecurring(creds, c.provider_subscription_id, false, f);
    }
    return finish(true, null);
  } catch (error) {
    if (error instanceof ProviderError) return finish(false, `${name}: ${error.message}`);
    console.error("subscription cancel: provider unreachable", error);
    return finish(false, `Couldn't reach ${name}. Try again, or cancel in your ${name} dashboard.`);
  }
}

// ── Plan changes ────────────────────────────────────────────────────────────────────

function planChangeError(error: unknown): never {
  const cause = (error as { cause?: { code?: string; message?: string } }).cause;
  if (cause?.code === "42501" || isPermissionDenied(error)) throw new UserFacingError("You don't have permission to change subscriptions.");
  if (cause?.code === "P0002") throw new UserFacingError("Subscription not found.");
  if (cause?.code === "22023" && cause.message) throw new UserFacingError(cause.message.charAt(0).toUpperCase() + cause.message.slice(1) + ".");
  throw error;
}

/** The plans a buyer's subscription can switch to (needs payments.manage; empty otherwise). */
export async function subscriptionPlanOptions(tx: UserTx, subscriptionId: string): Promise<PlanOption[]> {
  const [r] = await tx.execute<{ o: PlanOption[] }>(sql`select app.subscription_plan_options(${subscriptionId}) as o`);
  return r?.o ?? [];
}

/** Someone with payments.manage switches a buyer's plan. Run `processPlanChange` next. */
export async function requestPlanChange(tx: UserTx, subscriptionId: string, productId: string): Promise<"now" | "cycle_end"> {
  if (!/^[0-9a-f-]{36}$/i.test(productId)) throw new UserFacingError("Pick a plan.");
  try {
    const [r] = await tx.execute<{ m: "now" | "cycle_end" }>(sql`select app.request_plan_change(${subscriptionId}, ${productId}) as m`);
    return r!.m;
  } catch (error) {
    return planChangeError(error);
  }
}

/** The buyer switches plan from the member portal (withService, after checking the student session). */
export async function studentChangePlan(service: UserTx, subAccountId: string, contactId: string, subscriptionId: string, productId: string): Promise<"now" | "cycle_end"> {
  if (!/^[0-9a-f-]{36}$/i.test(subscriptionId) || !/^[0-9a-f-]{36}$/i.test(productId)) throw new UserFacingError("Pick a plan.");
  try {
    const [r] = await service.execute<{ m: "now" | "cycle_end" }>(sql`select app.student_change_plan(${subAccountId}, ${contactId}, ${subscriptionId}, ${productId}) as m`);
    return r!.m;
  } catch (error) {
    return planChangeError(error);
  }
}

type PlanClaimRow = { id: string; provider: ProviderKey; provider_subscription_id: string; mode: "now" | "cycle_end"; product_id: string; public_key: string | null; encrypted_secret: string | null };

/** Sends a plan change with the client's own keys (trusted server step; claimed once). */
export async function processPlanChange(
  service: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>,
  subscriptionId: string,
  f: typeof fetch = fetch,
): Promise<{ status: "changed" | "scheduled" | "failed" | "skipped"; error: string | null }> {
  const [c] = await service((tx) => tx.execute<PlanClaimRow>(sql`select * from app.plan_change_claim(${subscriptionId})`));
  if (!c) return { status: "skipped", error: null };
  const name = PAYMENT_PROVIDERS[c.provider] ?? c.provider;
  const finish = async (ok: boolean, error: string | null) => {
    const [r] = await service((tx) => tx.execute<{ r: string }>(sql`select app.plan_change_result(${subscriptionId}, ${ok}, ${error}) as r`));
    return { status: (r?.r ?? "failed") as "changed" | "scheduled" | "failed", error };
  };
  if (!c.encrypted_secret) return finish(false, `${name} isn't connected any more. Connect it again to change plans.`);
  const creds = { provider: c.provider, publicKey: c.public_key, secret: decryptSecret(c.encrypted_secret) };
  try {
    const target = await service(async (tx) => ({ r: await checkoutRow(tx, c.product_id), b: await billingRowOf(tx, c.product_id), gst: await productGst(tx, c.product_id) }));
    if (!target.r || !target.b?.billing_interval) return finish(false, "The new plan isn't available any more.");
    const amount = target.gst?.charge ?? target.r.amount;
    const planId = c.provider === "razorpay" ? await service((tx) => razorpayPlanFor(tx, creds, target.r!, target.b!, amount, f)) : null;
    await changeRecurringPlan(
      creds,
      c.provider_subscription_id,
      { mode: c.mode, planId, amount, currency: target.r.currency, interval: target.b.billing_interval, intervalCount: target.b.billing_interval_count ?? 1, productName: target.r.name },
      f,
    );
    return finish(true, null);
  } catch (error) {
    if (error instanceof ProviderError) return finish(false, `${name}: ${error.message}`);
    console.error("plan change: provider unreachable", error);
    return finish(false, `Couldn't reach ${name}. Try again in a minute.`);
  }
}

// ── Refunds ─────────────────────────────────────────────────────────────────────────

export const refundInput = z.object({
  /** In the currency's main unit (e.g. 500 = ₹500). Empty: everything not refunded yet. */
  amount: z.preprocess((v) => (v === "" || v === null || v === undefined ? undefined : v), z.coerce.number().positive("Enter the amount to refund").optional()),
  reason: z.string().trim().max(500).optional(),
  /** Full refunds only: take away the course and community this order gave. */
  revokeAccess: z.boolean().default(false),
});

export async function listRefunds(tx: UserTx, subAccountId: string, opts: { orderId?: string; limit?: number } = {}) {
  const where = [eq(refunds.subAccountId, subAccountId)];
  if (opts.orderId) where.push(eq(refunds.orderId, opts.orderId));
  return tx
    .select()
    .from(refunds)
    .where(and(...where))
    .orderBy(desc(refunds.createdAt))
    .limit(Math.min(opts.limit ?? 100, 500));
}

/**
 * Asks for a refund (needs payments.refund). The database checks the order is paid and the amount
 * is within what's left; `processRefund` then sends it to the provider.
 */
export async function requestRefund(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, orderId: string, input: z.input<typeof refundInput>) {
  const d = refundInput.parse(input);
  const [o] = await tx.select().from(orders).where(and(eq(orders.subAccountId, scope.subAccountId), eq(orders.id, orderId)));
  if (!o) throw new UserFacingError("Order not found.");
  const left = o.amount - o.refundedAmount;
  const amount = d.amount === undefined ? left : Math.round(d.amount * 100);
  if (amount < 1) throw new UserFacingError("Nothing is left to refund on this order.");
  try {
    const [row] = await tx
      .insert(refunds)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, orderId, amount, currency: o.currency, reason: d.reason || null, revokeAccess: d.revokeAccess, requestedBy: scope.userId })
      .returning({ id: refunds.id });
    return row!.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You don't have permission to refund payments.");
    const cause = (error as { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code === "22023" && cause.message) throw new UserFacingError(cause.message.charAt(0).toUpperCase() + cause.message.slice(1) + ".");
    throw error;
  }
}

type ClaimRow = {
  refund_id: string;
  order_id: string;
  sub_account_id: string;
  provider: ProviderKey;
  provider_ref: string;
  provider_payment_id: string | null;
  amount: number;
  currency: string;
  reason: string | null;
  public_key: string | null;
  encrypted_secret: string | null;
};

/**
 * Sends a requested refund with the client's own keys (trusted server step). Each part runs in its
 * own transaction: the request is claimed (so it's sent once), the provider is called outside any
 * transaction, then the answer is saved. If the provider can't be reached the refund is marked
 * failed; a later webhook corrects it if it did go through.
 */
export async function processRefund(
  service: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>,
  refundId: string,
  f: typeof fetch = fetch,
): Promise<{ status: "succeeded" | "failed" | "processing"; error: string | null }> {
  const [c] = await service((tx) => tx.execute<ClaimRow>(sql`select * from app.refund_claim(${refundId})`));
  if (!c) return { status: "processing", error: "This refund was already sent." };
  const name = PAYMENT_PROVIDERS[c.provider] ?? c.provider;
  const finish = async (ok: boolean, providerRefundId: string | null, error: string | null, paymentId: string | null) => {
    await service((tx) => tx.execute(sql`select app.refund_finish(${refundId}, ${ok}, ${providerRefundId}, ${error}, ${paymentId})`));
    return { status: ok ? ("succeeded" as const) : ("failed" as const), error };
  };
  if (!c.encrypted_secret) return finish(false, null, `${name} isn't connected any more. Connect it again, or refund in your ${name} dashboard.`, null);
  const sealed = c.encrypted_secret;
  const creds = await service((tx) => gatewayCredentials(tx, c.sub_account_id, { provider: c.provider, public_key: c.public_key, encrypted_secret: sealed }));
  let paymentId = c.provider_payment_id;
  let foundId: string | null = null;
  if (!paymentId) {
    foundId = (await checkPaid(creds, c.provider_ref, f).catch(() => null))?.paymentId ?? null;
    paymentId = foundId;
  }
  if (!paymentId) return finish(false, null, `Couldn't find this payment at ${name}. Refund it in your ${name} dashboard.`, null);
  try {
    const r = await createRefund(creds, { paymentId, amount: c.amount, refundId, reason: c.reason, currency: c.currency }, f);
    return finish(r.ok, r.id, r.ok ? null : `${name} couldn't make this refund.`, foundId);
  } catch (error) {
    if (error instanceof ProviderError) return finish(false, null, `${name}: ${error.message}`, foundId);
    console.error("refund: provider unreachable", error);
    return finish(false, null, `Couldn't reach ${name}. Check your ${name} dashboard before trying again.`, foundId);
  }
}
