import { coupons, orders, paymentAccounts, products, type UserTx } from "@asr/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { decryptSecret, encryptSecret } from "./ai";
import { isPermissionDenied, UserFacingError } from "./errors";
import { safeHref } from "./page-schema";
import { checkPaid, createCheckout, parseWebhook, ProviderError, verifyCredentials, type ProviderKey } from "./payment-providers";

export const PAYMENT_PROVIDERS = { razorpay: "Razorpay", stripe: "Stripe" } as const;
export const CURRENCIES = ["INR", "USD", "EUR", "GBP", "AED", "SGD", "AUD"] as const;

/** "₹4,999.00" from 499900 paise. */
export function formatMoney(amount: number, currency: string) {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency }).format(amount / 100);
}

// ── Connected accounts ──────────────────────────────────────────────────────────────

export const paymentAccountInput = z.discriminatedUnion("provider", [
  z.object({
    provider: z.literal("razorpay"),
    publicKey: z.string().trim().regex(/^rzp_(test|live)_\w{6,}$/, "Razorpay key ids start with rzp_test_ or rzp_live_"),
    secret: z.string().trim().min(10, "Paste the key secret").max(200),
    webhookSecret: z.string().trim().max(200).optional(),
  }),
  z.object({
    provider: z.literal("stripe"),
    secret: z.string().trim().regex(/^(sk|rk)_(test|live)_\w{10,}$/, "Stripe secret keys start with sk_test_, sk_live_ or rk_"),
    webhookSecret: z.string().trim().max(200).optional(),
  }),
]);

export async function listPaymentAccounts(tx: UserTx, subAccountId: string) {
  return tx
    .select({ provider: paymentAccounts.provider, publicKey: paymentAccounts.publicKey, keyHint: paymentAccounts.keyHint, testMode: paymentAccounts.testMode, updatedAt: paymentAccounts.updatedAt })
    .from(paymentAccounts)
    .where(eq(paymentAccounts.subAccountId, subAccountId));
}

/** Checks the keys with the provider, then stores them encrypted (replacing any earlier ones). */
export async function connectPaymentAccount(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  input: z.input<typeof paymentAccountInput>,
  verify: typeof verifyCredentials = verifyCredentials,
) {
  const data = paymentAccountInput.parse(input);
  const publicKey = data.provider === "razorpay" ? data.publicKey : null;
  try {
    await verify({ provider: data.provider, publicKey, secret: data.secret });
  } catch (error) {
    if (error instanceof ProviderError) throw new UserFacingError(error.message);
    throw new UserFacingError(`Couldn't reach ${PAYMENT_PROVIDERS[data.provider]}. Try again in a minute.`);
  }
  const values = {
    publicKey,
    encryptedSecret: encryptSecret(data.secret),
    encryptedWebhookSecret: data.webhookSecret ? encryptSecret(data.webhookSecret) : null,
    keyHint: data.secret.slice(-4),
    testMode: /_test_/.test(publicKey ?? data.secret) ? 1 : 0,
  };
  try {
    await tx
      .insert(paymentAccounts)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, provider: data.provider, createdBy: scope.userId, ...values })
      .onConflictDoUpdate({ target: [paymentAccounts.subAccountId, paymentAccounts.provider], set: values });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can connect payment accounts.");
    throw error;
  }
}

export async function disconnectPaymentAccount(tx: UserTx, subAccountId: string, provider: ProviderKey) {
  await tx.delete(paymentAccounts).where(and(eq(paymentAccounts.subAccountId, subAccountId), eq(paymentAccounts.provider, provider)));
}

// ── Products ────────────────────────────────────────────────────────────────────────

export const productInput = z.object({
  name: z.string().trim().min(1, "Name the product").max(200),
  description: z.string().trim().max(2000).nullable(),
  price: z.coerce.number().min(1, "Price must be at least 1").max(1_000_000),
  currency: z.enum(CURRENCIES),
  provider: z.enum(["razorpay", "stripe"]),
  tags: z.array(z.string().trim().min(1).max(50)).max(20),
  successMessage: z.string().trim().max(1000).nullable(),
  redirectUrl: z
    .string()
    .trim()
    .max(500)
    .nullable()
    .refine((v) => !v || safeHref(v)?.startsWith("http"), "Use a full https:// link"),
  courseId: z.string().uuid().nullable().default(null),
  communityId: z.string().uuid().nullable().default(null),
  /** Agency only: buying this creates a client account on this client plan (undefined = leave as is). */
  saasPlanId: z.preprocess((v) => (v === "" ? null : v), z.uuid().nullable().optional()),
});

const toRow = (d: z.infer<typeof productInput>) => ({
  name: d.name,
  description: d.description || null,
  amount: Math.round(d.price * 100),
  currency: d.currency,
  provider: d.provider,
  tags: d.tags,
  successMessage: d.successMessage || null,
  redirectUrl: d.redirectUrl || null,
  courseId: d.courseId,
  communityId: d.communityId,
  ...(d.saasPlanId !== undefined ? { saasPlanId: d.saasPlanId } : {}),
});

export async function listProducts(tx: UserTx, subAccountId: string) {
  return tx
    .select({
      id: products.id,
      name: products.name,
      amount: products.amount,
      currency: products.currency,
      provider: products.provider,
      status: products.status,
      bumpProductId: products.bumpProductId,
      bumpHeadline: products.bumpHeadline,
      bumpDescription: products.bumpDescription,
      sales: sql<number>`(select count(*)::int from ${orders} o where o.product_id = products.id and o.status = 'paid')`,
      revenue: sql<number>`(select coalesce(sum(o.amount), 0)::int from ${orders} o where o.product_id = products.id and o.status = 'paid')`,
    })
    .from(products)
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
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can add products.");
    throw error;
  }
}

export async function updateProduct(tx: UserTx, subAccountId: string, productId: string, input: z.input<typeof productInput>) {
  await saasPlanGuard(() => tx.update(products).set(toRow(productInput.parse(input))).where(and(eq(products.subAccountId, subAccountId), eq(products.id, productId))));
}

/** The database refuses a client plan on a product it can't sell (app.check_product_saas_plan); say why. */
async function saasPlanGuard<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const cause = (error as { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code === "22023" && cause.message) throw new UserFacingError(cause.message.charAt(0).toUpperCase() + cause.message.slice(1) + ".");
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
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can change products.");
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
  })
  .superRefine((d, ctx) => {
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
      expiresAt: coupons.expiresAt,
      status: coupons.status,
      redemptions: sql<number>`(select count(*)::int from ${orders} o where o.coupon_id = coupons.id and o.status = 'paid')`,
      discounted: sql<number>`(select coalesce(sum(o.discount), 0)::int from ${orders} o where o.coupon_id = coupons.id and o.status = 'paid')`,
    })
    .from(coupons)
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
        expiresAt: d.expiresAt ?? null,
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

export async function setProductStatus(tx: UserTx, subAccountId: string, productId: string, status: "active" | "archived") {
  await tx
    .update(products)
    .set({ status: z.enum(["active", "archived"]).parse(status) })
    .where(and(eq(products.subAccountId, subAccountId), eq(products.id, productId)));
}

export async function listOrders(tx: UserTx, subAccountId: string, opts: { contactId?: string; limit?: number } = {}) {
  const where = [eq(orders.subAccountId, subAccountId)];
  if (opts.contactId) where.push(eq(orders.contactId, opts.contactId));
  return tx
    .select()
    .from(orders)
    .where(and(...where))
    .orderBy(desc(orders.createdAt))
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
  /** The order bump offered on this checkout, if any. */
  bump: { productId: string; name: string; amount: number; headline: string | null; description: string | null } | null;
  /** Show the coupon box (the account has an active coupon that can apply here). */
  hasCoupons: boolean;
};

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
  return {
    bump: x?.bump_product_id ? { productId: x.bump_product_id, name: x.bump_name!, amount: x.bump_amount!, headline: x.bump_headline, description: x.bump_description } : null,
    hasCoupons: !!x?.has_coupons,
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
    ready: r.status === "active" && !!r.encrypted_secret,
  };
}

export const checkoutInput = z.object({
  name: z.string().trim().min(1, "Enter your name").max(120),
  email: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email")),
  phone: z.string().trim().max(40).refine((v) => v === "" || v.replace(/\D/g, "").length >= 7, "Enter a valid phone number"),
});

export const quoteInput = z.object({
  bump: z.boolean().default(false),
  coupon: z.string().trim().max(30).default(""),
});

export type CheckoutQuote = {
  subtotal: number;
  bumpAmount: number;
  discount: number;
  amount: number;
  currency: string;
  couponCode: string | null;
  couponError: string | null;
};

type QuoteRow = { subtotal: number; bump_product_id: string | null; bump_amount: number; discount: number; amount: number; currency: string; coupon_id: string | null; coupon_code: string | null; coupon_error: string | null };

/** The price with the order bump (if ticked) and coupon (if any), worked out by the database (withService). */
export async function quoteCheckout(tx: UserTx, productId: string, input: z.input<typeof quoteInput>): Promise<CheckoutQuote | null> {
  if (!/^[0-9a-f-]{36}$/i.test(productId)) return null;
  const d = quoteInput.parse(input);
  // price_checkout raises for a product that isn't on sale, which would end the transaction.
  const r = await checkoutRow(tx, productId);
  if (!r || r.status !== "active") return null;
  const [q] = await tx.execute<QuoteRow>(sql`select * from app.price_checkout(${productId}, ${d.bump}, ${d.coupon || null})`);
  if (!q) return null;
  return { subtotal: q.subtotal, bumpAmount: q.bump_amount, discount: q.discount, amount: q.amount, currency: q.currency, couponCode: q.coupon_code, couponError: q.coupon_error };
}

/** Creates the hosted checkout with the client's provider and records a pending order. */
export async function startCheckout(
  tx: UserTx,
  productId: string,
  input: z.input<typeof checkoutInput> & { bump?: boolean; coupon?: string },
  origin: string,
  f: typeof fetch = fetch,
) {
  const customer = checkoutInput.parse(input);
  const extras = quoteInput.parse({ bump: input.bump === true, coupon: input.coupon ?? "" });
  const r = await checkoutRow(tx, productId);
  if (!r || r.status !== "active" || !r.encrypted_secret) throw new UserFacingError("This product can't be bought right now.");
  const quote = await quoteCheckout(tx, productId, extras);
  if (!quote) throw new UserFacingError("This product can't be bought right now.");
  if (quote.couponError) throw new UserFacingError(quote.couponError);
  let bumpName: string | null = null;
  if (quote.bumpAmount > 0) {
    const [x] = await tx.execute<{ bump_name: string | null }>(sql`select bump_name from app.get_checkout_extras(${productId})`);
    bumpName = x?.bump_name ?? null;
  }
  const productName = bumpName ? `${r.name} + ${bumpName}`.slice(0, 250) : r.name;
  const description = [r.description, quote.couponCode ? `Coupon ${quote.couponCode}: ${formatMoney(quote.discount, quote.currency)} off` : null].filter(Boolean).join(" · ") || null;
  const orderId = randomUUID();
  const ret = `${origin}/pay/return?order=${orderId}`;
  let result;
  try {
    result = await createCheckout(
      { provider: r.provider, publicKey: r.public_key, secret: decryptSecret(r.encrypted_secret) },
      { orderId, amount: quote.amount, currency: r.currency, productName, description, customer, returnUrl: ret, cancelUrl: `${origin}/pay/${productId}` },
      f,
    );
  } catch (error) {
    if (error instanceof ProviderError) throw new UserFacingError(`Payment couldn't start: ${error.message}`);
    console.error("payment provider unreachable", error);
    throw new UserFacingError("Payment couldn't start. Please try again in a minute.");
  }
  await guardedOrder(() =>
    tx.execute(
      sql`select app.create_checkout_order(${orderId}, ${productId}, ${result.providerRef}, ${JSON.stringify(customer)}::jsonb, ${extras.bump}, ${extras.coupon || null}, ${quote.amount})`,
    ),
  );
  return { orderId, url: result.url };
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

type OrderRow = {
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
 * After the visitor returns from checkout: asks the provider whether it was paid (never trusts
 * the return URL alone) and marks the order paid if so.
 */
export async function confirmOrder(tx: UserTx, orderId: string, f: typeof fetch = fetch, afterPaid?: (orderId: string) => Promise<void>) {
  if (!/^[0-9a-f-]{36}$/i.test(orderId)) return null;
  const [o] = await tx.execute<OrderRow>(sql`select * from app.get_order(${orderId})`);
  if (!o) return null;
  let status = o.status;
  if (status === "pending" && o.encrypted_secret) {
    const res = await checkPaid({ provider: o.provider, publicKey: o.public_key, secret: decryptSecret(o.encrypted_secret) }, o.provider_ref, f).catch(() => null);
    if (res?.paid) {
      await tx.execute(sql`select app.mark_order_paid(${o.sub_account_id}, ${o.provider}, ${o.provider_ref}, ${res.paymentId})`);
      status = "paid";
      await afterPaid?.(o.id);
    }
  }
  return {
    status,
    productName: o.product_name,
    amount: o.amount,
    currency: o.currency,
    businessName: o.business_name,
    successMessage: o.success_message,
    redirectUrl: status === "paid" && o.redirect_url ? safeHref(o.redirect_url) : null,
  };
}

/** Webhook from the client's provider account. Returns false if the signature doesn't check out. */
export async function handlePaymentWebhook(tx: UserTx, provider: ProviderKey, subAccountId: string, rawBody: string, headers: Headers, afterPaid?: (orderId: string) => Promise<void>) {
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId)) return false;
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
  return true;
}
