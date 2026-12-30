import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { cashfreeOrder, cashfreeSession, instamojoPage, payuPaymentForm, payuTxnId, payuUsed } from "./payment-gateways";
import { paypalOrder, paypalOrderState } from "./paypal";
import { createCheckout, providerForm, providerJson, razorpayAuth } from "./payment-providers";
import { ProviderError, type CheckoutBrand, type CheckoutPopup, type CheckoutRequest, type CheckoutResult, type Credentials, type RazorpayOrderOptions } from "./payment-provider-base";
import { gatewayE164 } from "./phone";

/**
 * Checkout pop-ups (docs/PAYMENTS.md "Checkout pop-ups"): one-time payments open the gateway's own window on top of our
 * page, filled in with the buyer's details, instead of sending the buyer to a payment page. Each gateway's payment page
 * (payment-providers.ts `createCheckout`) stays as the fallback. Subscriptions keep their own checkout.
 *
 * | Gateway   | Window                                            | Reference kept on the order |
 * | Razorpay  | Standard Checkout (Orders API, checkout.js)       | order_…                     |
 * | Stripe    | Embedded Checkout in our window (publishable key) | cs_…                        |
 * | Cashfree  | Orders API, JS SDK v3 in `_modal`                 | asr_…                       |
 * | PayU      | Bolt                                              | txnid                       |
 * | Instamojo | checkout.js with the payment request's page       | the payment request         |
 * | PayPal    | PayPal's button in our window (JS SDK)            | the PayPal order            |
 */

type Fetch = typeof fetch;

/** A checkout request with what a pop-up needs on top. */
export type PopupRequest = CheckoutRequest & {
  brand: CheckoutBrand;
  /** Where Razorpay posts the result in apps' own browsers. */
  razorpayCallbackUrl: string;
  /** PayU: surl and furl. */
  payuReturnUrl: string;
};

/** The account's name, logo and colour for its checkout (withService). */
export async function checkoutBrand(tx: UserTx, subAccountId: string, fallbackName = ""): Promise<CheckoutBrand> {
  const [b] = await tx.execute<{ business_name: string | null; logo_url: string | null; primary_color: string | null }>(sql`select * from app.portal_brand(${subAccountId}::uuid)`);
  return {
    name: (b?.business_name || fallbackName).slice(0, 100),
    // Gateways load the logo in their own https window.
    logoUrl: b?.logo_url && /^https:\/\//i.test(b.logo_url) ? b.logo_url : null,
    color: b?.primary_color && /^#[0-9a-f]{6}$/i.test(b.primary_color) ? b.primary_color : null,
  };
}

/** Whether this account's gateway can open on our page (Stripe needs the publishable key, which older connections lack). */
export const canPopup = (c: Pick<Credentials, "provider" | "publicKey">) => (c.provider === "stripe" ? /^pk_(test|live)_/.test(c.publicKey ?? "") : !!c.publicKey);

// ── Razorpay ────────────────────────────────────────────────────────────────────────

async function razorpayOrder(c: Credentials, req: PopupRequest, f: Fetch): Promise<string> {
  const body = await providerJson(
    await f("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: { Authorization: razorpayAuth(c), "Content-Type": "application/json" },
      body: JSON.stringify({
        amount: req.amount,
        currency: req.currency,
        receipt: req.orderId.replace(/-/g, "").slice(0, 40),
        notes: { order_id: req.orderId, product: req.productName.slice(0, 250) },
        // Captured by Razorpay whatever the account's own setting is, as payment links are.
        payment: { capture: "automatic", capture_options: { automatic_expiry_period: 12, manual_expiry_period: 7200, refund_speed: "optimum" } },
      }),
    }),
  );
  if (typeof body.id !== "string" || !body.id.startsWith("order_")) throw new ProviderError("Razorpay didn't return an order.");
  return body.id;
}

function razorpayOptions(c: Credentials, ref: string, req: PopupRequest): RazorpayOrderOptions {
  const contact = gatewayE164(req.customer.phone);
  return {
    key: c.publicKey ?? "",
    order_id: ref,
    amount: req.amount,
    currency: req.currency,
    name: req.brand.name || req.productName.slice(0, 100),
    description: req.productName.slice(0, 250),
    ...(req.brand.logoUrl ? { image: req.brand.logoUrl } : {}),
    prefill: { name: req.customer.name, ...(req.customer.email ? { email: req.customer.email } : {}), ...(contact ? { contact } : {}) },
    notes: { order_id: req.orderId },
    ...(req.brand.color ? { theme: { color: req.brand.color } } : {}),
    retry: { enabled: true },
    callback_url: req.razorpayCallbackUrl,
  };
}

// ── Stripe ──────────────────────────────────────────────────────────────────────────

/** Later versions renamed `ui_mode: embedded`; https://js.stripe.com/v3 goes with this one. */
export const STRIPE_EMBEDDED_VERSION = "2024-06-20";
const stripeHeaders = (c: Credentials) => ({ Authorization: `Bearer ${c.secret}`, "Stripe-Version": STRIPE_EMBEDDED_VERSION });

async function stripeSession(c: Credentials, req: PopupRequest, f: Fetch): Promise<{ id: string; clientSecret: string }> {
  const body = await providerJson(
    await f("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: { ...stripeHeaders(c), "Content-Type": "application/x-www-form-urlencoded" },
      body: providerForm({
        mode: "payment",
        ui_mode: "embedded",
        return_url: req.returnUrl,
        customer_email: req.customer.email || undefined,
        client_reference_id: req.orderId,
        "metadata[order_id]": req.orderId,
        "line_items[0][quantity]": 1,
        "line_items[0][price_data][currency]": req.currency.toLowerCase(),
        "line_items[0][price_data][unit_amount]": req.amount,
        "line_items[0][price_data][product_data][name]": req.productName,
        "line_items[0][price_data][product_data][description]": req.description ?? undefined,
        ...(req.saveCard ? { customer_creation: "always", "payment_intent_data[setup_future_usage]": "off_session" } : {}),
      }),
    }),
  );
  if (typeof body.id !== "string" || typeof body.client_secret !== "string") throw new ProviderError("Stripe didn't return a checkout.");
  return { id: body.id, clientSecret: body.client_secret };
}

/** Closes an embedded checkout once its fallback page is used, so only one of the two can be paid. */
export async function expireStripeSession(c: Credentials, ref: string, f: Fetch = fetch): Promise<void> {
  if (c.provider !== "stripe" || !/^cs_\w{4,200}$/.test(ref)) return;
  await f(`https://api.stripe.com/v1/checkout/sessions/${ref}/expire`, { method: "POST", headers: { Authorization: `Bearer ${c.secret}` } }).catch(() => null);
}

// ── Any gateway ─────────────────────────────────────────────────────────────────────

function payuPopup(c: Credentials, ref: string, req: PopupRequest): CheckoutPopup {
  const { fields } = payuPaymentForm(c, {
    txnid: ref,
    amount: req.amount,
    productInfo: req.productName,
    firstname: req.customer.name,
    email: req.customer.email,
    phone: req.customer.phone,
    surl: req.payuReturnUrl,
    furl: req.payuReturnUrl,
    udf1: req.orderId,
  });
  return { gateway: "payu", mode: c.testMode ? "test" : "live", fields };
}

const paypalPopup = (c: Credentials, ref: string, req: PopupRequest): CheckoutPopup => ({
  gateway: "paypal",
  clientId: c.publicKey ?? "",
  orderRef: ref,
  currency: req.currency.toUpperCase(),
  amount: req.amount,
  brand: req.brand,
});

/** Makes the payment at the gateway and what opens its window. */
async function createPopup(c: Credentials, req: PopupRequest, f: Fetch): Promise<{ providerRef: string; popup: CheckoutPopup; url: string | null }> {
  if (c.provider === "razorpay") {
    const ref = await razorpayOrder(c, req, f);
    return { providerRef: ref, popup: { gateway: "razorpay", options: razorpayOptions(c, ref, req) }, url: null };
  }
  if (c.provider === "stripe") {
    const s = await stripeSession(c, req, f);
    return { providerRef: s.id, popup: { gateway: "stripe", publishableKey: c.publicKey!, clientSecret: s.clientSecret, brand: req.brand }, url: null };
  }
  if (c.provider === "cashfree") {
    const o = await cashfreeOrder(c, req, f);
    return { providerRef: o.providerRef, popup: { gateway: "cashfree", sessionId: o.sessionId, mode: o.mode }, url: null };
  }
  if (c.provider === "paypal") {
    // Its own page is asked for only when it's needed (orderFallback), as PayPal's orders lapse after three hours.
    const o = await paypalOrder(c, req, f);
    return { providerRef: o.providerRef, popup: paypalPopup(c, o.providerRef, req), url: null };
  }
  // PayU and Instamojo: the same payment as their page, which is therefore its own fallback.
  const r = await createCheckout(c, req, f);
  return { ...r, url: c.provider === "payu" ? null : r.url, popup: c.provider === "payu" ? payuPopup(c, payuTxnId(req.orderId), req) : { gateway: "instamojo", url: r.url } };
}

/**
 * The reference to try a pending order's payment with again: PayU's transaction ids work once, so after a failed or
 * cancelled try it gets a new one, and a PayPal order that lapsed is made again (`req`). Other gateways take the same
 * order again.
 */
export async function retryRef(tx: UserTx, c: Credentials, orderId: string, ref: string, f: Fetch = fetch, req?: PopupRequest): Promise<string> {
  if (c.provider === "paypal") {
    if (!req || (await paypalOrderState(c, ref, f)).state !== "lapsed") return ref;
    const made = await paypalOrder(c, req, f);
    const [n] = await tx.execute<{ ref: string | null }>(sql`select app.order_new_ref(${orderId}::uuid, ${ref}, ${made.providerRef}) as ref`);
    return n?.ref ?? ref;
  }
  if (c.provider !== "payu" || !(await payuUsed(c, ref, f).catch(() => false))) return ref;
  const [r] = await tx.execute<{ ref: string | null }>(sql`select app.order_new_ref(${orderId}::uuid, ${ref}, ${payuTxnId(randomUUID())}) as ref`);
  return r?.ref ?? ref;
}

/** Opens a pending payment's window again (null: it can't be, e.g. a payment link from before pop-ups). */
export async function resumePopup(c: Credentials, ref: string, req: PopupRequest, f: Fetch = fetch): Promise<CheckoutPopup | null> {
  if (!canPopup(c)) return null;
  if (c.provider === "razorpay") return ref.startsWith("order_") ? { gateway: "razorpay", options: razorpayOptions(c, ref, req) } : null;
  if (c.provider === "payu") return payuPopup(c, ref, req);
  if (c.provider === "paypal") return (await paypalOrderState(c, ref, f)).state === "open" ? paypalPopup(c, ref, req) : null;
  if (c.provider === "cashfree") {
    const s = await cashfreeSession(c, ref, f);
    return s ? { gateway: "cashfree", ...s } : null;
  }
  if (c.provider === "instamojo") {
    const url = await instamojoPage(c, ref, f);
    return url ? { gateway: "instamojo", url } : null;
  }
  if (!/^cs_\w{4,200}$/.test(ref)) return null;
  const s = await providerJson(await f(`https://api.stripe.com/v1/checkout/sessions/${ref}`, { headers: stripeHeaders(c) }));
  return s.status === "open" && s.ui_mode === "embedded" && typeof s.client_secret === "string"
    ? { gateway: "stripe", publishableKey: c.publicKey!, clientSecret: s.client_secret, brand: req.brand }
    : null;
}

/** The page that opens the gateway's own payment page for an order whose pop-up couldn't be used. */
export const fallbackUrl = (origin: string, orderId: string, back?: string | null) =>
  `${origin.replace(/\/+$/, "")}/api/pay/fallback/${orderId}${back ? `?back=${encodeURIComponent(back)}` : ""}`;

/**
 * Starts a one-time payment. With `popup`, the gateway's own window (and `url`, the fallback); when the gateway can't do
 * that, or refuses to, its payment page as always. Without `popup`: the payment page, for callers that can only follow a link.
 */
export async function startPayment(
  c: Credentials,
  req: PopupRequest,
  opts: { popup: boolean; fallback: string },
  f: Fetch = fetch,
): Promise<CheckoutResult & { popup: CheckoutPopup | null }> {
  if (opts.popup && canPopup(c)) {
    try {
      const r = await createPopup(c, req, f);
      return { providerRef: r.providerRef, url: r.url ?? opts.fallback, popup: r.popup };
    } catch (error) {
      // Logged without details: a payment page is tried instead, and its own error (if any) reaches the buyer.
      console.warn("checkout pop-up not available, using the payment page", c.provider, error instanceof ProviderError ? error.message : ((error as { name?: string })?.name ?? "error"));
    }
  }
  return { ...(await createCheckout(c, req, f)), popup: null };
}
