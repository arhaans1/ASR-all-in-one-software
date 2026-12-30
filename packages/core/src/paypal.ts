import { createHash, randomUUID } from "node:crypto";
import { ProviderError, type CheckoutRequest, type CheckoutResult, type Credentials, type RefundRequest } from "./payment-provider-base";

/**
 * PayPal: the client's own PayPal Business account (their REST app's client id and secret), plain fetch, no SDK.
 * One-time payments use the Orders v2 API and are always captured here, on the server, after the amount, currency and
 * our own order id were checked; subscriptions and instalments use the Subscriptions v1 API. docs/PAYMENTS.md "PayPal".
 */

export const PAYPAL_HOSTS = { test: "https://api-m.sandbox.paypal.com", live: "https://api-m.paypal.com" } as const;

/**
 * The app's currencies PayPal can take (https://developer.paypal.com/reference/currency-codes). INR and AED aren't on
 * PayPal's list. The same list is in the database: app.gateway_takes() and products_paypal_currency_check (1538).
 */
export const PAYPAL_CURRENCIES = ["USD", "EUR", "GBP", "SGD", "AUD"] as const;
export const paypalTakes = (currency: string) => (PAYPAL_CURRENCIES as readonly string[]).includes(currency.toUpperCase());
/** Whether a gateway can take a currency, as far as PayPal's own limits go (PayU and Instamojo: INR_ONLY_GATEWAYS). */
export const gatewayTakes = (provider: string, currency: string) => provider !== "paypal" || paypalTakes(currency);
export const PAYPAL_CURRENCY_ERROR = "PayPal can't take payments in this currency. It takes USD, EUR, GBP, SGD and AUD, not INR or AED.";

/** What our webhook asks PayPal to send. */
export const PAYPAL_EVENTS = [
  "CHECKOUT.ORDER.APPROVED",
  "PAYMENT.CAPTURE.COMPLETED",
  "PAYMENT.CAPTURE.REFUNDED",
  "PAYMENT.CAPTURE.REVERSED",
  "PAYMENT.SALE.COMPLETED",
  "PAYMENT.SALE.REFUNDED",
  "PAYMENT.SALE.REVERSED",
  "BILLING.SUBSCRIPTION.ACTIVATED",
  "BILLING.SUBSCRIPTION.UPDATED",
  "BILLING.SUBSCRIPTION.EXPIRED",
  "BILLING.SUBSCRIPTION.CANCELLED",
  "BILLING.SUBSCRIPTION.SUSPENDED",
  "BILLING.SUBSCRIPTION.PAYMENT.FAILED",
] as const;

/** An unapproved PayPal order lasts three hours; a new one is made a little before that. */
const ORDER_FRESH_MS = 2.5 * 3600_000;
/** PayPal suspends a subscription after this many failed payments (it retries by itself in between). */
const FAILURES_BEFORE_SUSPEND = 3;

type Fetch = typeof fetch;
type Json = Record<string, unknown>;
type Money = { currency_code?: string; value?: string };

const host = (c: Credentials) => PAYPAL_HOSTS[c.testMode ? "test" : "live"];
/** 4999 → "49.99" (every currency in PAYPAL_CURRENCIES has two decimals). */
const money = (minor: number, currency: string) => ({ currency_code: currency.toUpperCase(), value: (minor / 100).toFixed(2) });
export const paypalMinor = (value: unknown) => Math.round(Number(value ?? 0) * 100);
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const list = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);
const text = (v: unknown) => (typeof v === "string" && v ? v : null);
const date = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v) : null);
const ID = /^[\w-]{4,200}$/;
const path = (id: string) => {
  if (!ID.test(id)) throw new ProviderError("This payment can't be found at PayPal.");
  return encodeURIComponent(id);
};

function takes(currency: string) {
  if (!paypalTakes(currency)) throw new ProviderError(PAYPAL_CURRENCY_ERROR);
}

/** A refused PayPal call: `issue` is PayPal's own reason (INSTRUMENT_DECLINED, ORDER_ALREADY_CAPTURED…). */
export class PayPalError extends ProviderError {
  constructor(
    message: string,
    readonly status: number,
    readonly issue: string | null,
  ) {
    super(message);
  }
}

// ── Access tokens ─────────────────────────────────────────────────────────────────────

/** Tokens last hours: kept in memory, by keys and mode, until a minute before they lapse. */
const tokens = new Map<string, { token: string; until: number }>();
export const clearPayPalTokens = () => tokens.clear();
const tokenKey = (c: Credentials) => createHash("sha256").update(`${host(c)}|${c.publicKey}|${c.secret}`).digest("hex");

async function accessToken(c: Credentials, f: Fetch): Promise<string> {
  const key = tokenKey(c);
  const kept = tokens.get(key);
  if (kept && kept.until > Date.now()) return kept.token;
  const res = await f(`${host(c)}/v1/oauth2/token`, {
    method: "POST",
    headers: { Authorization: `Basic ${Buffer.from(`${c.publicKey ?? ""}:${c.secret}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials",
  });
  if (res.status === 401 || res.status === 403) throw new ProviderError("PayPal rejected these keys. Check them, and that Sandbox / Live matches the app they came from.");
  const body = obj(await res.json().catch(() => ({})));
  if (!res.ok || typeof body.access_token !== "string") throw new ProviderError(`PayPal returned ${res.status}`);
  if (tokens.size > 500) tokens.clear();
  tokens.set(key, { token: body.access_token, until: Date.now() + Math.max(30, Number(body.expires_in ?? 300) - 60) * 1000 });
  return body.access_token;
}

async function call(c: Credentials, method: "GET" | "POST" | "PATCH", url: string, f: Fetch, opts: { body?: string | object; requestId?: string } = {}): Promise<Json> {
  const send = async () =>
    f(`${host(c)}${url}`, {
      method,
      headers: {
        Authorization: `Bearer ${await accessToken(c, f)}`,
        "Content-Type": "application/json",
        ...(method === "POST" ? { Prefer: "return=representation" } : {}),
        ...(opts.requestId ? { "PayPal-Request-Id": opts.requestId } : {}),
      },
      ...(method === "GET" ? {} : { body: typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body ?? {}) }),
    });
  let res = await send();
  if (res.status === 401 && tokens.delete(tokenKey(c))) res = await send(); // The kept token was revoked.
  const body = obj(await res.json().catch(() => ({})));
  if (res.ok) return body;
  const detail = list(body.details)[0] ?? {};
  // PayPal's own sentence, never our request.
  const message = text(detail.description) ?? text(body.message) ?? `PayPal returned ${res.status}`;
  throw new PayPalError(message.slice(0, 300), res.status, text(detail.issue) ?? text(body.name));
}

/** Checks the keys work and match the mode (used when a client connects their account). */
export async function paypalVerify(c: Credentials, f: Fetch = fetch): Promise<void> {
  tokens.delete(tokenKey(c));
  await accessToken(c, f);
}

// ── One-time payments (Orders v2) ─────────────────────────────────────────────────────

/** The page where the buyer approves an order. */
const approveLink = (o: Json) => {
  const links = list(o.links);
  const url = text((links.find((l) => l.rel === "payer-action") ?? links.find((l) => l.rel === "approve"))?.href);
  return url?.startsWith("https://") ? url : null;
};

/**
 * Makes a PayPal order. The same order works in PayPal's window and on its page, so a buyer who moves from one to the
 * other can't pay twice. Nothing is taken until paypalCheckPaid() captures it.
 */
export async function paypalOrder(c: Credentials, req: CheckoutRequest & { brand?: { name: string } }, f: Fetch = fetch): Promise<CheckoutResult> {
  takes(req.currency);
  const o = await call(c, "POST", "/v2/checkout/orders", f, {
    requestId: randomUUID(),
    body: {
      intent: "CAPTURE",
      purchase_units: [{ custom_id: req.orderId, description: req.productName.slice(0, 127), amount: money(req.amount, req.currency) }],
      payment_source: {
        paypal: {
          experience_context: {
            ...(req.brand?.name ? { brand_name: req.brand.name.slice(0, 127) } : {}),
            shipping_preference: "NO_SHIPPING",
            user_action: "PAY_NOW",
            return_url: req.returnUrl,
            cancel_url: req.cancelUrl,
          },
        },
      },
    },
  });
  const url = approveLink(o);
  if (typeof o.id !== "string" || !ID.test(o.id) || !url) throw new ProviderError("PayPal didn't return an order.");
  return { providerRef: o.id, url };
}

/**
 * Whether the buyer can still approve an order: `open` (with its page), `lapsed` (a new one is needed) or `done` (PayPal
 * already has its payment, even one it still reviews, so another order would charge the buyer twice).
 */
export async function paypalOrderState(c: Credentials, ref: string, f: Fetch = fetch): Promise<{ state: "open"; url: string } | { state: "lapsed" | "done" }> {
  let o: Json;
  try {
    o = await call(c, "GET", `/v2/checkout/orders/${path(ref)}`, f);
  } catch (error) {
    if (error instanceof PayPalError && error.status === 404) return { state: "lapsed" };
    throw error;
  }
  if (o.status === "COMPLETED") return { state: "done" };
  const made = date(o.create_time);
  const url = approveLink(o);
  if (o.status === "VOIDED" || !url || (made && Date.now() - made.getTime() > ORDER_FRESH_MS)) return { state: "lapsed" };
  return { state: "open", url };
}

/** What we recorded for the order: a PayPal order is only captured when it says exactly the same. */
export type ExpectedPayment = { orderId: string; amount: number; currency: string };
export type PaidCheck = { paid: boolean; paymentId: string | null; declined?: boolean; /** PayPal has the payment but still reviews it. */ pending?: boolean };
const UNPAID: PaidCheck = { paid: false, paymentId: null };

function matches(o: Json, e: ExpectedPayment) {
  const units = list(o.purchase_units);
  const u = units[0] ?? {};
  const amount = obj(u.amount) as Money;
  return units.length === 1 && u.custom_id === e.orderId && amount.currency_code === e.currency.toUpperCase() && paypalMinor(amount.value) === e.amount;
}

/** The money taken for an order. A pending capture (an eCheck, a review) isn't money yet. */
function captured(o: Json, e?: ExpectedPayment): PaidCheck {
  const caps = list(obj(obj(list(o.purchase_units)[0]).payments).captures);
  for (const cap of caps) {
    if (!["COMPLETED", "PARTIALLY_REFUNDED", "REFUNDED"].includes(String(cap.status)) || typeof cap.id !== "string") continue;
    const amount = obj(cap.amount) as Money;
    if (e && (amount.currency_code !== e.currency.toUpperCase() || paypalMinor(amount.value) !== e.amount)) continue;
    return { paid: true, paymentId: cap.id };
  }
  return caps.some((x) => x.status === "PENDING") ? { ...UNPAID, pending: true } : UNPAID;
}

/**
 * Whether an order was paid. With `expected`, an order the buyer approved is captured here first (server-side), and only
 * when it's for our order, amount and currency. Without it (looking up an old payment) nothing is ever captured.
 */
export async function paypalCheckPaid(c: Credentials, ref: string, f: Fetch = fetch, expected?: ExpectedPayment, capture = true): Promise<PaidCheck> {
  const get = async () => {
    try {
      return await call(c, "GET", `/v2/checkout/orders/${path(ref)}`, f);
    } catch (error) {
      if (error instanceof PayPalError && error.status === 404) return null;
      throw error;
    }
  };
  const o = await get();
  if (!o) return UNPAID;
  if (expected && !matches(o, expected)) {
    console.error("paypal order doesn't match ours", expected.orderId);
    return UNPAID;
  }
  if (o.status !== "APPROVED") return captured(o, expected);
  if (!expected || !capture) return UNPAID;
  try {
    // The same id for calls made at once; another after the buyer approved again (a declined card).
    const requestId = `capture-${createHash("sha256").update(`${ref}|${String(o.update_time ?? "")}`).digest("hex").slice(0, 40)}`;
    const done = await call(c, "POST", `/v2/checkout/orders/${path(ref)}/capture`, f, { requestId });
    const paid = captured(done, expected);
    if (paid.paid || paid.pending) return paid;
    const cap = list(obj(obj(list(done.purchase_units)[0]).payments).captures)[0];
    return { ...UNPAID, declined: cap?.status === "DECLINED" || cap?.status === "FAILED" };
  } catch (error) {
    if (!(error instanceof PayPalError)) throw error;
    // Another request got there first.
    if (error.issue === "ORDER_ALREADY_CAPTURED") {
      const again = await get();
      return again && matches(again, expected) ? captured(again, expected) : UNPAID;
    }
    if (error.status === 422) return { ...UNPAID, declined: ["INSTRUMENT_DECLINED", "TRANSACTION_REFUSED", "PAYER_CANNOT_PAY"].includes(error.issue ?? "") };
    throw error;
  }
}

/**
 * The one of an order's PayPal orders that was paid (a lapsed one may have been replaced). All are looked at before any is
 * captured, and only one ever is, so a buyer who approved two is charged once.
 */
export async function paypalPaidRef(c: Credentials, refs: string[], expected: ExpectedPayment, f: Fetch = fetch): Promise<{ ref: string | null; paymentId: string | null; declined: boolean }> {
  const none = { ref: null, paymentId: null, declined: false };
  for (const capture of [false, true]) {
    for (const ref of refs) {
      const r = await paypalCheckPaid(c, ref, f, expected, capture);
      if (r.paid) return { ref, paymentId: r.paymentId, declined: false };
      if (r.pending) return none;
      if (r.declined) return { ...none, declined: true };
    }
  }
  return none;
}

// ── Refunds ───────────────────────────────────────────────────────────────────────────

/** Refunds (part of) a capture; a subscription's payment that isn't one is refunded as a sale. */
export async function paypalRefund(c: Credentials, req: RefundRequest, f: Fetch = fetch): Promise<{ id: string; ok: boolean }> {
  if (!req.currency) throw new ProviderError("PayPal needs the refund's currency.");
  const requestId = `refund-${req.refundId}`;
  const note = req.reason ? { note_to_payer: req.reason.slice(0, 255) } : {};
  const amount = money(req.amount, req.currency);
  let r: Json;
  try {
    r = await call(c, "POST", `/v2/payments/captures/${path(req.paymentId)}/refund`, f, { requestId, body: { amount, custom_id: req.refundId, ...note } });
  } catch (error) {
    if (!(error instanceof PayPalError) || error.status !== 404) throw error;
    r = await call(c, "POST", `/v1/payments/sale/${path(req.paymentId)}/refund`, f, {
      requestId: `${requestId}-sale`,
      body: { amount: { total: amount.value, currency: amount.currency_code }, invoice_number: req.refundId },
    });
  }
  if (typeof r.id !== "string") throw new ProviderError("PayPal didn't confirm the refund.");
  return { id: r.id, ok: !["FAILED", "CANCELLED"].includes(String(r.status ?? r.state ?? "").toUpperCase()) };
}

// ── Subscriptions and instalments (Subscriptions v1) ──────────────────────────────────

export type PayPalPlanRequest = {
  amount: number;
  currency: string;
  interval: "week" | "month" | "year";
  intervalCount: number;
  /** Instalments: the number of charges. Null: until cancelled. */
  totalCount: number | null;
  productName: string;
  /** One-time charges on top of the first payment (a recurring estimate's one-time items). */
  firstExtra?: number;
};

/** Which kept plan belongs to a price: PayPal's plans also differ by account, mode and number of charges. */
export const paypalPlanKey = (c: Credentials, r: Omit<PayPalPlanRequest, "productName" | "firstExtra">) =>
  `paypal|${c.testMode ? "test" : "live"}|${createHash("sha256").update(c.publicKey ?? "").digest("hex").slice(0, 16)}|${r.amount}|${r.currency}|${r.interval}|${r.intervalCount}|${r.totalCount ?? 0}`;

/** A PayPal billing plan (and the catalog product it needs). */
export async function createPayPalPlan(c: Credentials, req: PayPalPlanRequest, f: Fetch = fetch): Promise<string> {
  takes(req.currency);
  const name = req.productName.trim().slice(0, 127) || "Subscription";
  const product = await call(c, "POST", "/v1/catalogs/products", f, { requestId: randomUUID(), body: { name, type: "SERVICE" } });
  const cycle = (sequence: number, tenure: "TRIAL" | "REGULAR", amount: number, total: number) => ({
    frequency: { interval_unit: req.interval.toUpperCase(), interval_count: req.intervalCount },
    tenure_type: tenure,
    sequence,
    total_cycles: total,
    pricing_scheme: { fixed_price: money(amount, req.currency) },
  });
  const total = req.totalCount ?? 0; // 0: until cancelled.
  const plan = await call(c, "POST", "/v1/billing/plans", f, {
    requestId: randomUUID(),
    body: {
      product_id: product.id,
      name,
      status: "ACTIVE",
      // A first payment of its own price is what PayPal calls a trial cycle.
      billing_cycles: req.firstExtra ? [cycle(1, "TRIAL", req.amount + req.firstExtra, 1), cycle(2, "REGULAR", req.amount, total ? total - 1 : 0)] : [cycle(1, "REGULAR", req.amount, total)],
      payment_preferences: { auto_bill_outstanding: true, payment_failure_threshold: FAILURES_BEFORE_SUSPEND },
    },
  });
  if (typeof plan.id !== "string") throw new ProviderError("PayPal didn't return a plan.");
  return plan.id;
}

export async function createPayPalSubscription(
  c: Credentials,
  req: { subscriptionId: string; planId: string; trialDays?: number; businessName?: string | null; returnUrl: string; cancelUrl: string },
  f: Fetch = fetch,
): Promise<{ providerRef: string; providerSubscriptionId: string; url: string }> {
  const s = await call(c, "POST", "/v1/billing/subscriptions", f, {
    requestId: `subscription-${req.subscriptionId}`,
    body: {
      plan_id: req.planId,
      custom_id: req.subscriptionId,
      // A free trial: the first payment is when it ends.
      ...(req.trialDays ? { start_time: new Date(Date.now() + req.trialDays * 86_400_000).toISOString().replace(/\.\d+Z$/, "Z") } : {}),
      application_context: {
        ...(req.businessName ? { brand_name: req.businessName.slice(0, 127) } : {}),
        shipping_preference: "NO_SHIPPING",
        user_action: "SUBSCRIBE_NOW",
        return_url: req.returnUrl,
        cancel_url: req.cancelUrl,
      },
    },
  });
  const url = approveLink(s);
  if (typeof s.id !== "string" || !url) throw new ProviderError("PayPal didn't return a subscription.");
  return { providerRef: s.id, providerSubscriptionId: s.id, url };
}

export type PayPalSubscription = {
  id: string;
  /** APPROVAL_PENDING, APPROVED, ACTIVE, SUSPENDED, CANCELLED or EXPIRED. */
  status: string;
  /** Our subscription id. */
  customId: string | null;
  startTime: Date | null;
  nextBilling: Date | null;
  /** What PayPal couldn't collect yet. */
  outstanding: number;
  failedPayments: number;
  failReason: string | null;
};

export async function getPayPalSubscription(c: Credentials, id: string, f: Fetch = fetch): Promise<PayPalSubscription> {
  const s = await call(c, "GET", `/v1/billing/subscriptions/${path(id)}`, f);
  const b = obj(s.billing_info);
  return {
    id: String(s.id ?? ""),
    status: String(s.status ?? ""),
    customId: text(s.custom_id),
    startTime: date(s.start_time),
    nextBilling: date(b.next_billing_time),
    outstanding: paypalMinor(obj(b.outstanding_balance).value),
    failedPayments: Number(b.failed_payments_count ?? 0) || 0,
    failReason: text(obj(b.last_failed_payment).reason_code)?.toLowerCase().replaceAll("_", " ") ?? null,
  };
}

export type PayPalTransaction = { id: string; amount: number; currency: string; time: Date };

/** The payments PayPal took for a subscription, oldest first. */
export async function paypalTransactions(c: Credentials, id: string, since: Date, f: Fetch = fetch): Promise<PayPalTransaction[]> {
  const q = new URLSearchParams({ start_time: since.toISOString(), end_time: new Date(Date.now() + 60_000).toISOString() });
  const r = await call(c, "GET", `/v1/billing/subscriptions/${path(id)}/transactions?${q}`, f);
  return list(r.transactions)
    .filter((t) => t.status === "COMPLETED" && typeof t.id === "string")
    .map((t) => {
      const gross = obj(obj(t.amount_with_breakdown).gross_amount) as Money;
      return { id: String(t.id), amount: paypalMinor(gross.value), currency: String(gross.currency_code ?? ""), time: date(t.time) ?? new Date() };
    })
    .filter((t) => t.amount > 0)
    .sort((a, b) => a.time.getTime() - b.time.getTime());
}

/** PayPal stops at once: what's already paid for stays on our side until the period ends (app.end_paypal_cancelled). */
export async function cancelPayPalSubscription(c: Credentials, id: string, f: Fetch = fetch): Promise<void> {
  try {
    await call(c, "POST", `/v1/billing/subscriptions/${path(id)}/cancel`, f, { body: { reason: "Cancelled by the seller" } });
  } catch (error) {
    if (!(error instanceof PayPalError) || error.status !== 422) throw error;
    // Already over, or never approved: nothing left to cancel.
    if (!["CANCELLED", "EXPIRED", "APPROVAL_PENDING"].includes((await getPayPalSubscription(c, id, f)).status)) throw error;
  }
}

export async function pausePayPalSubscription(c: Credentials, id: string, pause: boolean, f: Fetch = fetch): Promise<void> {
  try {
    await call(c, "POST", `/v1/billing/subscriptions/${path(id)}/${pause ? "suspend" : "activate"}`, f, { body: { reason: pause ? "Paused by the seller" : "Resumed by the seller" } });
  } catch (error) {
    if (!(error instanceof PayPalError) || error.status !== 422) throw error;
    if ((await getPayPalSubscription(c, id, f)).status !== (pause ? "SUSPENDED" : "ACTIVE")) throw error;
  }
}

/** Collects what a failed renewal left unpaid, from the payment method the buyer has at PayPal. */
export async function collectPayPalOutstanding(c: Credentials, id: string, amount: number, currency: string, f: Fetch = fetch): Promise<void> {
  await call(c, "POST", `/v1/billing/subscriptions/${path(id)}/capture`, f, {
    // Two clicks in the same minute are one charge.
    requestId: `outstanding-${id}-${amount}-${Math.floor(Date.now() / 60_000)}`,
    body: { note: "Payment for a missed renewal", capture_type: "OUTSTANDING_BALANCE", amount: money(amount, currency) },
  });
}

// ── Webhooks ──────────────────────────────────────────────────────────────────────────

/** Adds our webhook to the client's PayPal app (or finds it there) and returns its id, which checking signatures needs. */
export async function ensurePayPalWebhook(c: Credentials, url: string, f: Fetch = fetch): Promise<string> {
  const event_types = PAYPAL_EVENTS.map((name) => ({ name }));
  const found = list((await call(c, "GET", "/v1/notifications/webhooks", f)).webhooks).find((w) => w.url === url);
  if (typeof found?.id === "string") {
    const has = new Set(list(found.event_types).map((e) => e.name));
    if (!has.has("*") && !PAYPAL_EVENTS.every((e) => has.has(e))) {
      await call(c, "PATCH", `/v1/notifications/webhooks/${path(found.id)}`, f, { body: [{ op: "replace", path: "/event_types", value: event_types }] });
    }
    return found.id;
  }
  const w = await call(c, "POST", "/v1/notifications/webhooks", f, { body: { url, event_types } });
  if (typeof w.id !== "string" || !ID.test(w.id)) throw new ProviderError("PayPal didn't return the webhook.");
  return w.id;
}

/** Asks PayPal whether it sent this webhook. The body goes back exactly as it came, or the signature won't match. */
export async function verifyPayPalWebhook(c: Credentials, webhookId: string, raw: string, headers: Headers, f: Fetch = fetch): Promise<boolean> {
  const h = (name: string) => headers.get(`paypal-${name}`) ?? "";
  const signed = {
    auth_algo: h("auth-algo"),
    cert_url: h("cert-url"),
    transmission_id: h("transmission-id"),
    transmission_sig: h("transmission-sig"),
    transmission_time: h("transmission-time"),
    webhook_id: webhookId,
  };
  if (!webhookId || Object.values(signed).some((v) => !v)) return false;
  try {
    JSON.parse(raw);
  } catch {
    return false;
  }
  const r = await call(c, "POST", "/v1/notifications/verify-webhook-signature", f, { body: `${JSON.stringify(signed).slice(0, -1)},"webhook_event":${raw}}` });
  return r.verification_status === "SUCCESS";
}
