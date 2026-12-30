import { createHmac, timingSafeEqual } from "node:crypto";
import { isRecurringProvider, ProviderError, type CheckoutRequest, type CheckoutResult, type Credentials, type ProviderKey, type RefundRequest } from "./payment-provider-base";
import { cancelPayPalSubscription, createPayPalSubscription, pausePayPalSubscription, paypalCheckPaid, paypalOrder, paypalRefund, paypalVerify, type ExpectedPayment, type PaidCheck } from "./paypal";
import { gatewayCheckout, gatewayCheckPaid, gatewayRefund, gatewayVerify, isHostedGateway, parseGatewayWebhook } from "./payment-gateways";

/**
 * Thin clients for the client's own payment gateway (plain fetch, no SDKs). Money goes straight to the client; we
 * only create a hosted checkout and confirm it was paid. Razorpay and Stripe live here; PayU, Cashfree and Instamojo
 * (one-time payments only) in payment-gateways.ts and PayPal in paypal.ts, reached through the same functions. Adding a gateway: see
 * docs/PAYMENTS.md "Adding a gateway".
 */

export * from "./payment-provider-base";
export * from "./payment-gateways";
export * from "./paypal";

/** Subscriptions and instalments are Razorpay, Stripe and PayPal only. */
function recurringOnly(c: Credentials) {
  if (!isRecurringProvider(c.provider)) throw new ProviderError("Subscriptions and instalments need Razorpay, Stripe or PayPal.");
}

type Fetch = typeof fetch;

export function providerForm(data: Record<string, string | number | undefined>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(data)) if (v !== undefined && v !== "") p.set(k, String(v));
  return p;
}

export async function providerJson(res: Response) {
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const err = body.error as { description?: string; message?: string } | undefined;
    throw new ProviderError(err?.description ?? err?.message ?? `Payment provider returned ${res.status}`);
  }
  return body;
}

export const razorpayAuth = (c: Credentials) => `Basic ${Buffer.from(`${c.publicKey}:${c.secret}`).toString("base64")}`;

export async function createCheckout(c: Credentials, req: CheckoutRequest, f: Fetch = fetch): Promise<CheckoutResult> {
  if (isHostedGateway(c.provider)) return gatewayCheckout(c, req, f);
  if (c.provider === "paypal") return paypalOrder(c, req, f);
  if (c.provider === "razorpay") {
    const body = await providerJson(
      await f("https://api.razorpay.com/v1/payment_links", {
        method: "POST",
        headers: { Authorization: razorpayAuth(c), "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: req.amount,
          currency: req.currency,
          description: req.productName.slice(0, 2048),
          reference_id: req.orderId.replace(/-/g, "").slice(0, 40),
          customer: { name: req.customer.name, email: req.customer.email, ...(req.customer.phone ? { contact: req.customer.phone } : {}) },
          notify: { sms: false, email: false },
          callback_url: req.returnUrl,
          callback_method: "get",
          notes: { order_id: req.orderId },
        }),
      }),
    );
    return { providerRef: String(body.id), url: String(body.short_url) };
  }
  const body = await providerJson(
    await f("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: { Authorization: `Bearer ${c.secret}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: providerForm({
        mode: "payment",
        success_url: req.returnUrl,
        cancel_url: req.cancelUrl,
        customer_email: req.customer.email,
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
  return { providerRef: String(body.id), url: String(body.url) };
}

/**
 * Asks the provider whether a checkout was paid. Returns the payment id when it was. PayPal: an order the buyer approved
 * is captured now, but only when `expected` (our order) matches it.
 */
export async function checkPaid(c: Credentials, providerRef: string, f: Fetch = fetch, expected?: ExpectedPayment): Promise<PaidCheck> {
  if (!/^[\w-]{4,200}$/.test(providerRef)) return { paid: false, paymentId: null };
  if (isHostedGateway(c.provider)) return gatewayCheckPaid(c, providerRef, f);
  if (c.provider === "paypal") return paypalCheckPaid(c, providerRef, f, expected);
  if (c.provider === "razorpay" && providerRef.startsWith("pay_")) {
    // A subscription charge: the order's ref is the payment itself.
    const body = await providerJson(await f(`https://api.razorpay.com/v1/payments/${providerRef}`, { headers: { Authorization: razorpayAuth(c) } }));
    return { paid: body.status === "captured", paymentId: body.status === "captured" ? providerRef : null };
  }
  if (c.provider === "razorpay" && providerRef.startsWith("order_")) return checkRazorpayOrder(c, providerRef, f);
  if (c.provider === "razorpay") {
    const body = await providerJson(await f(`https://api.razorpay.com/v1/payment_links/${providerRef}`, { headers: { Authorization: razorpayAuth(c) } }));
    const payments = (body.payments as { payment_id?: string; status?: string }[] | null) ?? [];
    const captured = payments.find((p) => p.status === "captured");
    return { paid: body.status === "paid", paymentId: captured?.payment_id ?? null };
  }
  if (providerRef.startsWith("in_")) {
    // A subscription charge: the order's ref is the Stripe invoice.
    const body = await providerJson(await f(`https://api.stripe.com/v1/invoices/${providerRef}`, { headers: { Authorization: `Bearer ${c.secret}` } }));
    return { paid: body.status === "paid", paymentId: invoicePaymentId(body) };
  }
  if (providerRef.startsWith("pi_")) {
    // A one-click upsell: charged straight to the saved card.
    const body = await providerJson(await f(`https://api.stripe.com/v1/payment_intents/${providerRef}`, { headers: { Authorization: `Bearer ${c.secret}` } }));
    return { paid: body.status === "succeeded", paymentId: body.status === "succeeded" ? providerRef : null };
  }
  const body = await providerJson(await f(`https://api.stripe.com/v1/checkout/sessions/${providerRef}`, { headers: { Authorization: `Bearer ${c.secret}` } }));
  return { paid: body.payment_status === "paid", paymentId: (body.payment_intent as string | null) ?? null };
}

/**
 * A Razorpay order (Standard Checkout): paid once a payment on it is captured. We ask Razorpay to capture by itself
 * (createRazorpayOrder); a payment it only authorised so far is captured here, so money is never counted before it's taken
 * and never left to lapse.
 */
async function checkRazorpayOrder(c: Credentials, orderRef: string, f: Fetch): Promise<{ paid: boolean; paymentId: string | null }> {
  const headers = { Authorization: razorpayAuth(c) };
  const order = await providerJson(await f(`https://api.razorpay.com/v1/orders/${orderRef}`, { headers }));
  if (order.status === "created") return { paid: false, paymentId: null };
  const list = await providerJson(await f(`https://api.razorpay.com/v1/orders/${orderRef}/payments`, { headers }));
  const payments = (Array.isArray(list.items) ? list.items : []) as { id?: string; status?: string; amount?: number; currency?: string }[];
  const captured = payments.find((p) => p.status === "captured") ?? (order.status === "paid" ? payments.find((p) => p.status === "refunded") : undefined);
  if (captured || order.status === "paid") return { paid: true, paymentId: captured?.id ?? null };
  const held = payments.find((p) => p.status === "authorized" && p.id && p.amount === order.amount);
  if (!held?.id || !(await captureRazorpayPayment(c, held.id, Number(order.amount), String(order.currency ?? "INR"), f))) return { paid: false, paymentId: null };
  return { paid: true, paymentId: held.id };
}

/** Takes an authorised payment. True once it's captured, also when Razorpay (or another request) got there first. */
async function captureRazorpayPayment(c: Credentials, paymentId: string, amount: number, currency: string, f: Fetch): Promise<boolean> {
  const res = await f(`https://api.razorpay.com/v1/payments/${paymentId}/capture`, {
    method: "POST",
    headers: { Authorization: razorpayAuth(c), "Content-Type": "application/json" },
    body: JSON.stringify({ amount, currency }),
  });
  const body = (await res.json().catch(() => ({}))) as { status?: string };
  if (res.ok) return body.status === "captured";
  return (await getRazorpayPayment(c, paymentId, f)).status === "captured";
}

// ── One-click offers (Stripe) ─────────────────────────────────────────────────────────

export type SavedCard = { customer: string; paymentMethod: string };

/** The card a paid Stripe checkout kept for later (only when it was started with `saveCard`). */
export async function stripeSavedCard(c: Credentials, sessionId: string, f: Fetch = fetch): Promise<SavedCard | null> {
  if (c.provider !== "stripe" || !/^cs_\w{4,200}$/.test(sessionId)) return null;
  const body = await providerJson(
    await f(`https://api.stripe.com/v1/checkout/sessions/${sessionId}?expand[]=payment_intent`, { headers: { Authorization: `Bearer ${c.secret}` } }),
  );
  const pi = body.payment_intent as { payment_method?: unknown; setup_future_usage?: unknown } | null;
  const customer = typeof body.customer === "string" ? body.customer : null;
  const pm = pi && typeof pi.payment_method === "string" ? pi.payment_method : null;
  if (body.payment_status !== "paid" || !customer || !pm || pi?.setup_future_usage !== "off_session") return null;
  return { customer, paymentMethod: pm };
}

/** Step 1: a payment intent on the saved card, not charged yet (so the order is recorded before any money moves). */
export async function createSavedCardPayment(
  c: Credentials,
  req: { card: SavedCard; amount: number; currency: string; description: string; orderId: string },
  f: Fetch = fetch,
): Promise<string> {
  const body = await providerJson(
    await f("https://api.stripe.com/v1/payment_intents", {
      method: "POST",
      headers: { Authorization: `Bearer ${c.secret}`, "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `offer-${req.orderId}` },
      body: providerForm({
        amount: req.amount,
        currency: req.currency.toLowerCase(),
        customer: req.card.customer,
        payment_method: req.card.paymentMethod,
        description: req.description.slice(0, 500),
        "metadata[order_id]": req.orderId,
      }),
    }),
  );
  return String(body.id);
}

/**
 * Step 2: charge it without the buyer present. Succeeded, or why not (a card that needs the buyer to
 * confirm, or a decline): the buyer then pays on a normal checkout page instead.
 */
export async function confirmSavedCardPayment(c: Credentials, paymentIntentId: string, card: SavedCard, f: Fetch = fetch): Promise<{ ok: boolean; reason: string | null }> {
  const res = await f(`https://api.stripe.com/v1/payment_intents/${paymentIntentId}/confirm`, {
    method: "POST",
    headers: { Authorization: `Bearer ${c.secret}`, "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `confirm-${paymentIntentId}` },
    body: providerForm({ payment_method: card.paymentMethod, off_session: "true" }),
  });
  const body = (await res.json().catch(() => ({}))) as { status?: string; error?: { code?: string } };
  if (res.ok && body.status === "succeeded") return { ok: true, reason: null };
  return { ok: false, reason: body.error?.code ?? body.status ?? `status ${res.status}` };
}

/** The payment intent (or, on older accounts, the charge) behind a Stripe invoice, when the invoice says. */
function invoicePaymentId(inv: Record<string, unknown>): string | null {
  const id = (v: unknown) => (typeof v === "string" ? v : v && typeof v === "object" && typeof (v as { id?: unknown }).id === "string" ? (v as { id: string }).id : null);
  return id(inv.payment_intent) ?? id(inv.charge) ?? null;
}

/**
 * Refunds (part of) a payment in the client's account. Our refund id goes in the provider's
 * notes / metadata so its webhooks can be matched back; Stripe also uses it as the idempotency key.
 * `ok` is false only when the provider says the refund failed.
 */
export async function createRefund(c: Credentials, req: RefundRequest, f: Fetch = fetch): Promise<{ id: string; ok: boolean }> {
  if (!/^[\w-]{4,200}$/.test(req.paymentId)) throw new ProviderError("This payment can't be found at the provider.");
  if (isHostedGateway(c.provider)) return gatewayRefund(c, req, f);
  if (c.provider === "paypal") return paypalRefund(c, req, f);
  if (c.provider === "razorpay") {
    const body = await providerJson(
      await f(`https://api.razorpay.com/v1/payments/${req.paymentId}/refund`, {
        method: "POST",
        headers: { Authorization: razorpayAuth(c), "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: req.amount,
          speed: "normal",
          receipt: req.refundId.slice(0, 40),
          notes: { refund_id: req.refundId, ...(req.reason ? { reason: req.reason.slice(0, 250) } : {}) },
        }),
      }),
    );
    return { id: String(body.id), ok: body.status !== "failed" };
  }
  const body = await providerJson(
    await f("https://api.stripe.com/v1/refunds", {
      method: "POST",
      headers: { Authorization: `Bearer ${c.secret}`, "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `refund-${req.refundId}` },
      body: providerForm({
        // Subscription charges on older Stripe accounts only have a charge id.
        ...(req.paymentId.startsWith("ch_") ? { charge: req.paymentId } : { payment_intent: req.paymentId }),
        amount: req.amount,
        reason: "requested_by_customer",
        "metadata[refund_id]": req.refundId,
        "metadata[reason]": req.reason?.slice(0, 450) ?? undefined,
      }),
    }),
  );
  return { id: String(body.id), ok: body.status !== "failed" && body.status !== "canceled" };
}

// ── Subscriptions and instalments ───────────────────────────────────────────────────

export type BillingInterval = "week" | "month" | "year";

export type RecurringCheckoutRequest = {
  /** Our subscription id: goes in the provider's notes / metadata so webhooks can be matched. */
  subscriptionId: string;
  amount: number;
  currency: string;
  productName: string;
  description: string | null;
  interval: BillingInterval;
  intervalCount: number;
  /** Instalments: the number of charges. Null: until cancelled. */
  totalCount: number | null;
  /** Subscriptions: days free before the first charge (0 or undefined: none). */
  trialDays?: number;
  customer: { name: string; email: string; phone: string };
  returnUrl: string;
  cancelUrl: string;
  /** Razorpay and PayPal: the plan for this price (createRazorpayPlan, createPayPalPlan). */
  planId?: string | null;
  /** Razorpay only: where Checkout posts the signed result (then the buyer goes to the thank-you page). */
  callbackUrl?: string | null;
  /** Razorpay and PayPal: the name shown on the checkout; the colour is Razorpay's only. */
  businessName?: string | null;
  themeColor?: string | null;
  /** One-time charges added to the first payment only (a recurring estimate's one-time items). */
  addons?: { name: string; amount: number }[];
};

/**
 * Razorpay can't bill "until cancelled": a subscription has a number of charges. We ask for about
 * ten years' worth (docs/PAYMENTS.md).
 */
export function razorpayCycles(interval: BillingInterval, intervalCount: number) {
  const perTenYears = interval === "week" ? 520 : interval === "month" ? 120 : 10;
  return Math.max(1, Math.floor(perTenYears / intervalCount));
}

/** A Razorpay plan: the price and how often it's charged (Razorpay needs one per price). */
export async function createRazorpayPlan(
  c: Credentials,
  req: { amount: number; currency: string; interval: BillingInterval; intervalCount: number; productName: string; description: string | null },
  f: Fetch = fetch,
): Promise<string> {
  const body = await providerJson(
    await f("https://api.razorpay.com/v1/plans", {
      method: "POST",
      headers: { Authorization: razorpayAuth(c), "Content-Type": "application/json" },
      body: JSON.stringify({
        period: { week: "weekly", month: "monthly", year: "yearly" }[req.interval],
        interval: req.intervalCount,
        item: { name: req.productName.slice(0, 200), amount: req.amount, currency: req.currency, ...(req.description ? { description: req.description.slice(0, 2000) } : {}) },
      }),
    }),
  );
  return String(body.id);
}

/**
 * Starts a subscription or instalment plan with the client's provider and returns the hosted page
 * where the buyer pays the first charge and sets up the mandate (Razorpay) or card (Stripe).
 */
export async function createRecurringCheckout(
  c: Credentials,
  req: RecurringCheckoutRequest,
  f: Fetch = fetch,
): Promise<{ providerRef: string; providerSubscriptionId: string | null; url: string; razorpay?: RazorpayCheckoutOptions | null }> {
  recurringOnly(c);
  if (c.provider === "paypal") {
    // The first payment's one-time items are part of the plan (createPayPalPlan's firstExtra).
    if (!req.planId) throw new ProviderError("No PayPal plan for this price.");
    return createPayPalSubscription(c, { ...req, planId: req.planId }, f);
  }
  if (c.provider === "razorpay") {
    if (!req.planId) throw new ProviderError("No Razorpay plan for this price.");
    const body = await providerJson(
      await f("https://api.razorpay.com/v1/subscriptions", {
        method: "POST",
        headers: { Authorization: razorpayAuth(c), "Content-Type": "application/json" },
        body: JSON.stringify({
          plan_id: req.planId,
          total_count: req.totalCount ?? razorpayCycles(req.interval, req.intervalCount),
          quantity: 1,
          customer_notify: 1,
          // A free trial: the first charge is on start_at; Checkout only checks the card or mandate
          // with a small amount Razorpay refunds.
          ...(req.trialDays ? { start_at: Math.floor(Date.now() / 1000) + req.trialDays * 86_400 } : {}),
          notes: { subscription_id: req.subscriptionId, name: req.customer.name.slice(0, 250), email: req.customer.email.slice(0, 250) },
          ...(req.addons?.length ? { addons: req.addons.map((x) => ({ item: { name: x.name.slice(0, 200), amount: x.amount, currency: req.currency } })) } : {}),
        }),
      }),
    );
    return {
      providerRef: String(body.id),
      providerSubscriptionId: String(body.id),
      url: String(body.short_url),
      razorpay: req.callbackUrl
        ? {
            key: c.publicKey ?? "",
            subscription_id: String(body.id),
            name: (req.businessName ?? req.productName).slice(0, 100),
            description: req.productName.slice(0, 250),
            callback_url: req.callbackUrl,
            redirect: true as const,
            prefill: { name: req.customer.name, email: req.customer.email, ...(req.customer.phone ? { contact: req.customer.phone } : {}) },
            ...(req.themeColor ? { theme: { color: req.themeColor } } : {}),
          }
        : null,
    };
  }
  const body = await providerJson(
    await f("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: { Authorization: `Bearer ${c.secret}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: providerForm({
        mode: "subscription",
        success_url: req.returnUrl,
        cancel_url: req.cancelUrl,
        customer_email: req.customer.email,
        client_reference_id: req.subscriptionId,
        "metadata[subscription_id]": req.subscriptionId,
        "subscription_data[metadata][subscription_id]": req.subscriptionId,
        "subscription_data[trial_period_days]": req.trialDays || undefined,
        "line_items[0][quantity]": 1,
        "line_items[0][price_data][currency]": req.currency.toLowerCase(),
        "line_items[0][price_data][unit_amount]": req.amount,
        "line_items[0][price_data][recurring][interval]": req.interval,
        "line_items[0][price_data][recurring][interval_count]": req.intervalCount,
        "line_items[0][price_data][product_data][name]": req.productName,
        "line_items[0][price_data][product_data][description]": req.description ?? undefined,
        ...Object.fromEntries(
          (req.addons ?? []).flatMap((x, i) => [
            [`line_items[${i + 1}][quantity]`, 1],
            [`line_items[${i + 1}][price_data][currency]`, req.currency.toLowerCase()],
            [`line_items[${i + 1}][price_data][unit_amount]`, x.amount],
            [`line_items[${i + 1}][price_data][product_data][name]`, x.name.slice(0, 200)],
          ]),
        ),
      }),
    }),
  );
  return { providerRef: String(body.id), providerSubscriptionId: null, url: String(body.url) };
}

export type SubscriptionCharge = { chargeRef: string; paymentId: string | null; amount: number; periodEnd: Date | null };

const unixDate = (v: unknown) => (typeof v === "number" && v > 0 ? new Date(v * 1000) : null);

/** The period a Stripe invoice paid for ends at its first line's period end. */
function invoiceCharge(inv: Record<string, unknown>): SubscriptionCharge | null {
  if (typeof inv.id !== "string" || inv.status !== "paid") return null;
  const line = ((inv.lines as { data?: { period?: { end?: number } }[] } | undefined)?.data ?? [])[0];
  return { chargeRef: inv.id, paymentId: invoicePaymentId(inv), amount: Number(inv.amount_paid ?? 0), periodEnd: unixDate(line?.period?.end) };
}

/**
 * Stripe: after the buyer's return, whether the subscription checkout was paid and its first charge,
 * or (a free trial) that it's finished and when the trial ends.
 */
export async function checkRecurringCheckout(
  c: Credentials,
  providerRef: string,
  f: Fetch = fetch,
): Promise<{ paid: boolean; providerSubscriptionId: string | null; charge: SubscriptionCharge | null; trialEnd: Date | null }> {
  if (c.provider !== "stripe" || !/^[\w-]{4,200}$/.test(providerRef)) return { paid: false, providerSubscriptionId: null, charge: null, trialEnd: null };
  const body = await providerJson(
    await f(`https://api.stripe.com/v1/checkout/sessions/${providerRef}?expand[]=invoice&expand[]=subscription`, { headers: { Authorization: `Bearer ${c.secret}` } }),
  );
  const sub = body.subscription;
  const subObj = sub && typeof sub === "object" ? (sub as { id?: string; status?: string; trial_end?: number }) : null;
  const subId = typeof sub === "string" ? sub : subObj ? String(subObj.id ?? "") || null : null;
  const inv = body.invoice && typeof body.invoice === "object" ? invoiceCharge(body.invoice as Record<string, unknown>) : null;
  const trialEnd = body.status === "complete" && subObj?.status === "trialing" ? unixDate(subObj.trial_end) : null;
  return { paid: body.status === "complete" && body.payment_status === "paid", providerSubscriptionId: subId, charge: inv && inv.amount > 0 ? inv : null, trialEnd };
}

/** Razorpay: a subscription's state, and when its first charge is (a free trial: start_at). */
export async function getRazorpaySubscription(c: Credentials, subscriptionId: string, f: Fetch = fetch) {
  if (!/^sub_\w{1,60}$/.test(subscriptionId)) throw new ProviderError("Unknown subscription.");
  const body = await providerJson(await f(`https://api.razorpay.com/v1/subscriptions/${subscriptionId}`, { headers: { Authorization: razorpayAuth(c) } }));
  return { status: String(body.status ?? ""), startAt: unixDate(body.start_at), paidCount: Number(body.paid_count ?? 0) };
}

/** Cancels a buyer's subscription in the client's account, now or at the end of the paid period. */
export async function cancelRecurring(c: Credentials, providerSubscriptionId: string, atPeriodEnd: boolean, f: Fetch = fetch) {
  if (!/^[\w-]{4,200}$/.test(providerSubscriptionId)) throw new ProviderError("This subscription can't be found at the provider.");
  recurringOnly(c);
  if (c.provider === "paypal") return cancelPayPalSubscription(c, providerSubscriptionId, f);
  if (c.provider === "razorpay") {
    await providerJson(
      await f(`https://api.razorpay.com/v1/subscriptions/${providerSubscriptionId}/cancel`, {
        method: "POST",
        headers: { Authorization: razorpayAuth(c), "Content-Type": "application/json" },
        body: JSON.stringify({ cancel_at_cycle_end: atPeriodEnd ? 1 : 0 }),
      }),
    );
    return;
  }
  await providerJson(
    atPeriodEnd
      ? await f(`https://api.stripe.com/v1/subscriptions/${providerSubscriptionId}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${c.secret}`, "Content-Type": "application/x-www-form-urlencoded" },
          body: providerForm({ cancel_at_period_end: "true" }),
        })
      : await f(`https://api.stripe.com/v1/subscriptions/${providerSubscriptionId}`, { method: "DELETE", headers: { Authorization: `Bearer ${c.secret}` } }),
  );
}

/**
 * Pauses or resumes a buyer's subscription (docs/PAYMENTS.md "Pausing"): no charges while paused.
 * Razorpay: `/pause` with `pause_at=now`, `/resume` with `resume_at=now`. Stripe: `pause_collection[behavior]=void`
 * (invoices while paused are voided), and an empty `pause_collection` to resume. PayPal: `/suspend` and `/activate`.
 */
export async function pauseRecurring(c: Credentials, providerSubscriptionId: string, pause: boolean, f: Fetch = fetch) {
  if (!/^[\w-]{4,200}$/.test(providerSubscriptionId)) throw new ProviderError("This subscription can't be found at the provider.");
  if (c.provider === "paypal") return pausePayPalSubscription(c, providerSubscriptionId, pause, f);
  if (c.provider === "razorpay") {
    await providerJson(
      await f(`https://api.razorpay.com/v1/subscriptions/${providerSubscriptionId}/${pause ? "pause" : "resume"}`, {
        method: "POST",
        headers: { Authorization: razorpayAuth(c), "Content-Type": "application/json" },
        body: JSON.stringify(pause ? { pause_at: "now" } : { resume_at: "now" }),
      }),
    );
    return;
  }
  await providerJson(
    await f(`https://api.stripe.com/v1/subscriptions/${providerSubscriptionId}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${c.secret}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: pause ? providerForm({ "pause_collection[behavior]": "void" }) : new URLSearchParams({ pause_collection: "" }), // providerForm() drops empty values
    }),
  );
}

/**
 * Moves a buyer's subscription to another price. `now` (an upgrade): the provider charges the
 * difference straight away (Razorpay: schedule_change_at=now; Stripe: always_invoice prorations).
 * `cycle_end` (a downgrade): the new price applies from the next renewal (Razorpay:
 * schedule_change_at=cycle_end; Stripe: the price changes now with no proration, so the next invoice
 * is at the new price).
 */
export async function changeRecurringPlan(
  c: Credentials,
  providerSubscriptionId: string,
  req: { mode: "now" | "cycle_end"; planId?: string | null; amount: number; currency: string; interval: BillingInterval; intervalCount: number; productName: string },
  f: Fetch = fetch,
) {
  if (!/^[\w-]{4,200}$/.test(providerSubscriptionId)) throw new ProviderError("This subscription can't be found at the provider.");
  recurringOnly(c);
  // The buyer would have to approve the new price at PayPal (app.plan_change_problem already says so).
  if (c.provider === "paypal") throw new ProviderError("PayPal subscriptions can't change plan here: cancel this one and let the buyer subscribe to the new plan.");
  if (c.provider === "razorpay") {
    if (!req.planId) throw new ProviderError("No Razorpay plan for the new price.");
    try {
      await providerJson(
        await f(`https://api.razorpay.com/v1/subscriptions/${providerSubscriptionId}`, {
          method: "PATCH",
          headers: { Authorization: razorpayAuth(c), "Content-Type": "application/json" },
          body: JSON.stringify({ plan_id: req.planId, schedule_change_at: req.mode, customer_notify: 1 }),
        }),
      );
    } catch (error) {
      // Razorpay can't move subscriptions paid by UPI or a bank mandate to another plan.
      if (error instanceof ProviderError && /upi|mandate|nach|not allowed|cannot be updated/i.test(error.message)) {
        throw new ProviderError(
          `${error.message}. Subscriptions paid by UPI or a bank mandate can't change plan at Razorpay: cancel this one and subscribe to the new plan instead.`,
        );
      }
      throw error;
    }
    return;
  }
  const auth = { Authorization: `Bearer ${c.secret}` };
  const sub = await providerJson(await f(`https://api.stripe.com/v1/subscriptions/${providerSubscriptionId}`, { headers: auth }));
  const itemId = ((sub.items as { data?: { id?: string }[] } | undefined)?.data ?? [])[0]?.id;
  if (!itemId) throw new ProviderError("This subscription has no price at Stripe.");
  const price = await providerJson(
    await f("https://api.stripe.com/v1/prices", {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/x-www-form-urlencoded" },
      body: providerForm({
        currency: req.currency.toLowerCase(),
        unit_amount: req.amount,
        "recurring[interval]": req.interval,
        "recurring[interval_count]": req.intervalCount,
        "product_data[name]": req.productName,
      }),
    }),
  );
  await providerJson(
    await f(`https://api.stripe.com/v1/subscriptions/${providerSubscriptionId}`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/x-www-form-urlencoded" },
      body: providerForm({
        "items[0][id]": itemId,
        "items[0][price]": String(price.id),
        proration_behavior: req.mode === "now" ? "always_invoice" : "none",
      }),
    }),
  );
}

/** Checks the keys work (used when a client connects their account). */
export async function verifyCredentials(c: Credentials, f: Fetch = fetch) {
  if (isHostedGateway(c.provider)) return gatewayVerify(c, f);
  if (c.provider === "paypal") return paypalVerify(c, f);
  const res =
    c.provider === "razorpay"
      ? await f("https://api.razorpay.com/v1/payment_links?count=1", { headers: { Authorization: razorpayAuth(c) } })
      : await f("https://api.stripe.com/v1/balance", { headers: { Authorization: `Bearer ${c.secret}` } });
  if (res.status === 401 || res.status === 403) throw new ProviderError("The payment provider rejected these keys.");
  await providerJson(res);
}

const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** What Razorpay appends to a payment link's callback URL (callback_method "get"). */
export type RazorpayLinkCallback = { paymentId: string; linkId: string; referenceId: string; status: string; signature: string };
/** What Razorpay Checkout posts to callback_url after a subscription payment (redirect: true). */
export type RazorpaySubscriptionCallback = { paymentId: string; subscriptionId: string; signature: string };

const hmacHex = (secret: string, payload: string) => createHmac("sha256", secret).update(payload).digest("hex");

/**
 * A payment link's callback is signed with the account's key secret over
 * "<link id>|<reference id>|<status>|<payment id>". True only when it matches.
 */
export function verifyRazorpayLinkCallback(keySecret: string, cb: RazorpayLinkCallback) {
  if (!cb.signature || !cb.paymentId || !cb.linkId) return false;
  return safeEqual(cb.signature, hmacHex(keySecret, `${cb.linkId}|${cb.referenceId}|${cb.status}|${cb.paymentId}`));
}

/** What Razorpay Checkout returns for an order: signed with the key secret over "<order id>|<payment id>". */
export type RazorpayOrderCallback = { paymentId: string; orderRef: string; signature: string };
export function verifyRazorpayOrderCallback(keySecret: string, cb: RazorpayOrderCallback) {
  if (!cb.signature || !cb.paymentId || !cb.orderRef) return false;
  return safeEqual(cb.signature, hmacHex(keySecret, `${cb.orderRef}|${cb.paymentId}`));
}

/** A subscription checkout's callback is signed with the key secret over "<payment id>|<subscription id>". */
export function verifyRazorpaySubscriptionCallback(keySecret: string, cb: RazorpaySubscriptionCallback) {
  if (!cb.signature || !cb.paymentId || !cb.subscriptionId) return false;
  return safeEqual(cb.signature, hmacHex(keySecret, `${cb.paymentId}|${cb.subscriptionId}`));
}

/** A Razorpay payment's status and amount (captured = the money is taken). */
export async function getRazorpayPayment(c: Credentials, paymentId: string, f: Fetch = fetch): Promise<{ status: string; amount: number }> {
  if (!/^pay_\w{4,60}$/.test(paymentId)) throw new ProviderError("Unknown payment.");
  const body = await providerJson(await f(`https://api.razorpay.com/v1/payments/${paymentId}`, { headers: { Authorization: razorpayAuth(c) } }));
  return { status: String(body.status ?? ""), amount: Number(body.amount ?? 0) };
}

/**
 * Options for Razorpay Checkout (checkout.razorpay.com/v1/checkout.js) on a subscription. With
 * `redirect: true` Razorpay posts the signed result to `callback_url`, which verifies it before
 * sending the buyer to the thank-you page.
 */
export type RazorpayCheckoutOptions = {
  key: string;
  subscription_id: string;
  name: string;
  description: string;
  callback_url: string;
  redirect: true;
  prefill: { name?: string; email?: string; contact?: string };
  theme?: { color: string };
};

/** Razorpay webhook signature: hex HMAC-SHA256 of the raw body. */
export function verifyRazorpaySignature(secret: string, rawBody: string, headers: Headers) {
  const sig = headers.get("x-razorpay-signature") ?? "";
  if (!safeEqual(sig, createHmac("sha256", secret).update(rawBody).digest("hex"))) throw new ProviderError("Bad signature");
}

/** Stripe webhook signature: HMAC of "<t>.<body>", rejected when older than 5 minutes. */
export function verifyStripeSignature(secret: string, rawBody: string, headers: Headers, now = Date.now()) {
  const header = headers.get("stripe-signature") ?? "";
  const parts = Object.fromEntries(header.split(",").map((kv) => kv.split("=") as [string, string]));
  const t = Number(parts.t);
  const expected = createHmac("sha256", secret).update(`${parts.t}.${rawBody}`).digest("hex");
  const ok = header.split(",").some((kv) => kv.startsWith("v1=") && safeEqual(kv.slice(3), expected));
  if (!ok || !Number.isFinite(t) || Math.abs(now / 1000 - t) > 300) throw new ProviderError("Bad signature");
}

export type WebhookEvent =
  | { kind: "paid"; providerRef: string; paymentId: string | null }
  /** A refund went through (ok) or failed. `appRefundId`: ours, when it was sent from the app. */
  | { kind: "refund"; ok: boolean; paymentId: string | null; providerRefundId: string; amount: number; appRefundId: string | null }
  /** A subscription or instalment charge went through. `ourId`: our subscription id from the notes / metadata. */
  | ({ kind: "subscription_charge"; providerSubscriptionId: string; ourId: string | null } & SubscriptionCharge)
  /** The buyer finished a free-trial checkout (card or mandate set up, nothing charged yet). */
  | { kind: "subscription_trial"; providerSubscriptionId: string; ourId: string | null; trialEnd: Date | null }
  | {
      kind: "subscription_status";
      providerSubscriptionId: string;
      ourId: string | null;
      status: "active" | "past_due" | "cancelled" | "completed";
      periodEnd: Date | null;
      cancelAtPeriodEnd: boolean | null;
      /** Paused or resumed at the provider (docs/PAYMENTS.md "Pausing"); null when the event doesn't say. */
      paused?: boolean | null;
      /** A charge failed (docs/PAYMENTS.md "When a recurring payment fails"): what it was and where the buyer can pay it. */
      failure?: SubscriptionFailure;
    }
  | { kind: "ignored" };

/** A failed recurring charge. ref is unique per failed charge (Stripe invoice id, or Razorpay "pending:<sub>:<paid count>"). */
export type SubscriptionFailure = { ref: string; amount: number | null; reason: string | null; payUrl: string | null };

const httpsUrl = (v: unknown) => (typeof v === "string" && /^https:\/\/[^\s]+$/.test(v) && v.length <= 2000 ? v : null);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ourRefundId = (v: unknown) => (typeof v === "string" && UUID.test(v) ? v : null);

/** Verifies a webhook's signature and extracts a "paid" event. Throws if the signature is wrong. PayPal's are in paypal-events.ts. */
export function parseWebhook(provider: ProviderKey, secret: string, rawBody: string, headers: Headers, now = Date.now()): WebhookEvent {
  if (isHostedGateway(provider)) return parseGatewayWebhook(provider, secret, rawBody, headers, now);
  if (provider === "razorpay") {
    verifyRazorpaySignature(secret, rawBody, headers);
    const body = JSON.parse(rawBody) as {
      event?: string;
      payload?: {
        payment_link?: { entity?: { id?: string } };
        order?: { entity?: { id?: string } };
        payment?: { entity?: { id?: string; order_id?: string | null } };
        refund?: { entity?: { id?: string; payment_id?: string; amount?: number; notes?: Record<string, unknown> | unknown[] } };
      };
    };
    if (body.event === "refund.processed" || body.event === "refund.failed") {
      const r = body.payload?.refund?.entity;
      if (!r?.id) return { kind: "ignored" };
      const notes = r.notes && !Array.isArray(r.notes) ? r.notes : {};
      return { kind: "refund", ok: body.event === "refund.processed", paymentId: r.payment_id ?? null, providerRefundId: r.id, amount: Number(r.amount ?? 0), appRefundId: ourRefundId(notes.refund_id) };
    }
    const sub = (
      body.payload as
        | { subscription?: { entity?: { id?: string; notes?: Record<string, unknown> | unknown[]; current_end?: number; start_at?: number; paid_count?: number; short_url?: string } } }
        | undefined
    )?.subscription?.entity;
    if (body.event?.startsWith("subscription.") && sub?.id) {
      const notes = sub.notes && !Array.isArray(sub.notes) ? sub.notes : {};
      const base = { providerSubscriptionId: sub.id, ourId: ourRefundId(notes.subscription_id), periodEnd: unixDate(sub.current_end) };
      if (body.event === "subscription.charged") {
        const pay = (body.payload?.payment?.entity ?? {}) as { id?: string; amount?: number };
        return pay.id ? { kind: "subscription_charge", ...base, chargeRef: pay.id, paymentId: pay.id, amount: Number(pay.amount ?? 0) } : { kind: "ignored" };
      }
      if (body.event === "subscription.authenticated") {
        // Only a free trial starts later; otherwise the first charge follows straight away.
        const startAt = unixDate(sub.start_at);
        return startAt && startAt.getTime() > now ? { kind: "subscription_trial", providerSubscriptionId: sub.id, ourId: base.ourId, trialEnd: startAt } : { kind: "ignored" };
      }
      // Paused at Razorpay: still a live subscription, with no charges until it's resumed.
      if (body.event === "subscription.paused") return { kind: "subscription_status", ...base, status: "active", cancelAtPeriodEnd: null, paused: true };
      if (body.event === "subscription.resumed") return { kind: "subscription_status", ...base, status: "active", cancelAtPeriodEnd: null, paused: false };
      const status = (
        {
          "subscription.activated": "active",
          "subscription.resumed": "active",
          "subscription.pending": "past_due",
          // Razorpay stopped retrying: no more charges, so the subscription has ended.
          "subscription.halted": "cancelled",
          "subscription.cancelled": "cancelled",
          "subscription.completed": "completed",
        } as const
      )[body.event as "subscription.activated"];
      if (body.event === "subscription.pending") {
        // A renewal or instalment failed; Razorpay retries it. One failure per payment number.
        const failure = { ref: `pending:${sub.id}:${Number(sub.paid_count ?? 0)}`, amount: null, reason: null, payUrl: httpsUrl(sub.short_url) };
        return { kind: "subscription_status", ...base, status: "past_due", cancelAtPeriodEnd: null, failure };
      }
      return status ? { kind: "subscription_status", ...base, status, cancelAtPeriodEnd: null } : { kind: "ignored" };
    }
    // Standard Checkout (the pop-up): both events name the order. For a payment link's or a subscription's own payment they
    // name an order of Razorpay's that isn't ours, which matches nothing.
    if (body.event === "order.paid" || body.event === "payment.captured") {
      const pay = body.payload?.payment?.entity;
      const orderRef = body.payload?.order?.entity?.id ?? pay?.order_id;
      return orderRef ? { kind: "paid", providerRef: orderRef, paymentId: pay?.id ?? null } : { kind: "ignored" };
    }
    if (body.event !== "payment_link.paid") return { kind: "ignored" };
    const ref = body.payload?.payment_link?.entity?.id;
    return ref ? { kind: "paid", providerRef: ref, paymentId: body.payload?.payment?.entity?.id ?? null } : { kind: "ignored" };
  }
  if (provider === "paypal") throw new ProviderError("PayPal checks its own webhooks (handlePayPalWebhook).");
  verifyStripeSignature(secret, rawBody, headers, now);
  const body = JSON.parse(rawBody) as {
    type?: string;
    data?: { object?: { id?: string; object?: string; payment_status?: string; payment_intent?: string; status?: string; amount?: number; metadata?: Record<string, unknown> } };
  };
  const obj = body.data?.object;
  if (obj?.object === "refund" && obj.id && ["refund.created", "refund.updated", "refund.failed", "charge.refund.updated"].includes(body.type ?? "")) {
    const ok = obj.status === "succeeded" && body.type !== "refund.failed";
    const failed = body.type === "refund.failed" || obj.status === "failed" || obj.status === "canceled";
    if (!ok && !failed) return { kind: "ignored" }; // pending or requires_action: wait for the next event
    return { kind: "refund", ok, paymentId: obj.payment_intent ?? null, providerRefundId: obj.id, amount: Number(obj.amount ?? 0), appRefundId: ourRefundId(obj.metadata?.refund_id) };
  }
  const raw = (body.data?.object ?? {}) as Record<string, unknown>;
  if (raw.object === "invoice" && (body.type === "invoice.paid" || body.type === "invoice.payment_failed")) {
    const parent = (raw.parent as { subscription_details?: { subscription?: unknown; metadata?: Record<string, unknown> } } | null)?.subscription_details;
    const subRef = raw.subscription ?? parent?.subscription;
    const subId = typeof subRef === "string" ? subRef : subRef && typeof subRef === "object" ? ((subRef as { id?: string }).id ?? null) : null;
    if (!subId) return { kind: "ignored" };
    const meta = (raw.subscription_details as { metadata?: Record<string, unknown> } | null)?.metadata ?? parent?.metadata ?? {};
    const lineMeta = ((raw.lines as { data?: { metadata?: Record<string, unknown> }[] } | undefined)?.data ?? [])[0]?.metadata ?? {};
    const ourId = ourRefundId(meta.subscription_id) ?? ourRefundId(lineMeta.subscription_id);
    if (body.type === "invoice.payment_failed") {
      const err = (raw.last_finalization_error as { message?: unknown } | null)?.message;
      const failure = {
        ref: typeof raw.id === "string" ? raw.id : `invoice:${subId}`,
        amount: typeof raw.amount_due === "number" ? raw.amount_due : null,
        reason: typeof err === "string" ? err.slice(0, 500) : null,
        payUrl: httpsUrl(raw.hosted_invoice_url),
      };
      return { kind: "subscription_status", providerSubscriptionId: subId, ourId, status: "past_due", periodEnd: null, cancelAtPeriodEnd: null, failure };
    }
    const charge = invoiceCharge(raw);
    if (!charge || charge.amount <= 0) return { kind: "ignored" };
    return { kind: "subscription_charge", providerSubscriptionId: subId, ourId, ...charge };
  }
  const subEvents = ["customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted"];
  if (raw.object === "subscription" && typeof raw.id === "string" && subEvents.includes(body.type ?? "")) {
    const st = String(raw.status ?? "");
    const ourSubId = ourRefundId((raw.metadata as Record<string, unknown> | undefined)?.subscription_id);
    if (st === "trialing" && body.type !== "customer.subscription.deleted") {
      return { kind: "subscription_trial", providerSubscriptionId: raw.id, ourId: ourSubId, trialEnd: unixDate(raw.trial_end) };
    }
    if (body.type === "customer.subscription.created") return { kind: "ignored" };
    const status =
      body.type === "customer.subscription.deleted" || st === "canceled" || st === "incomplete_expired"
        ? ("cancelled" as const)
        : st === "active"
          ? ("active" as const)
          : st === "past_due" || st === "unpaid"
            ? ("past_due" as const)
            : null;
    if (!status) return { kind: "ignored" };
    const item = ((raw.items as { data?: { current_period_end?: number }[] } | undefined)?.data ?? [])[0];
    return {
      kind: "subscription_status",
      providerSubscriptionId: raw.id,
      ourId: ourSubId,
      status,
      periodEnd: unixDate(raw.current_period_end ?? item?.current_period_end),
      cancelAtPeriodEnd: typeof raw.cancel_at_period_end === "boolean" ? raw.cancel_at_period_end : null,
      // Stripe keeps a paused subscription active and sets pause_collection; null again once resumed.
      ...(status === "active" && "pause_collection" in raw ? { paused: raw.pause_collection !== null } : {}),
    };
  }
  if (
    (body.type === "checkout.session.completed" || body.type === "checkout.session.async_payment_succeeded") &&
    raw.mode !== "subscription" &&
    obj?.payment_status === "paid" &&
    obj.id
  ) {
    return { kind: "paid", providerRef: obj.id, paymentId: obj.payment_intent ?? null };
  }
  return { kind: "ignored" };
}
