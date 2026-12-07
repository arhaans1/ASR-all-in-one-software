import { createHash } from "node:crypto";
import { ProviderError, type CheckoutRequest, type CheckoutResult, type Credentials, type RefundRequest } from "./payment-provider-base";

/**
 * PayPal (REST, Orders v2) with the client's own app keys: a hosted one-time checkout for buyers abroad, plain fetch,
 * no SDK. The buyer approves on PayPal, then we capture the order (on the return page or from the webhook); the
 * capture is the payment. Refunds go to the capture. docs/PAYMENTS.md "PayPal".
 */

type Fetch = typeof fetch;

export const PAYPAL_HOSTS = { test: "https://api-m.sandbox.paypal.com", live: "https://api-m.paypal.com" } as const;
/** What PayPal takes from our product currencies (no INR for accounts outside India, no AED at all). */
export const PAYPAL_CURRENCIES: readonly string[] = ["USD", "EUR", "GBP", "SGD", "AUD"];

const base = (c: Credentials) => PAYPAL_HOSTS[c.testMode ? "test" : "live"];
/** 4900 (cents) → "49.00"; every currency PayPal takes here has two decimals. */
const major = (minor: number) => (minor / 100).toFixed(2);
const minor = (v: unknown) => Math.round(Number(v ?? 0) * 100);
const PAYPAL_ID = /^[A-Z0-9]{8,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function body(res: Response): Promise<Record<string, unknown>> {
  return (await res.json().catch(() => ({}))) as Record<string, unknown>;
}

/** PayPal's own words for a refused call: the first detail's description, else its message. */
function errorText(b: Record<string, unknown>) {
  const details = Array.isArray(b.details) ? (b.details as { issue?: string; description?: string }[]) : [];
  const d = details[0];
  const text = d?.description ?? (typeof b.message === "string" ? b.message : null) ?? (typeof b.error_description === "string" ? b.error_description : null);
  return text ? `PayPal: ${text}` : null;
}

async function reply(res: Response) {
  const b = await body(res);
  if (res.status === 401 || res.status === 403) throw new ProviderError("PayPal rejected these keys. Check them, and that Test / Live matches the keys.");
  if (!res.ok) throw new ProviderError(errorText(b) ?? `PayPal answered ${res.status}. Try again in a minute.`);
  return b;
}

// ── Access tokens (client credentials, kept for their lifetime less a minute) ─────────

const tokens = new Map<string, { token: string; until: number }>();
/** Forgets cached PayPal tokens (tests). */
export function clearPaypalTokens() {
  tokens.clear();
}

async function paypalToken(c: Credentials, f: Fetch) {
  const key = `${base(c)}:${c.publicKey}:${createHash("sha256").update(c.secret).digest("hex").slice(0, 16)}`;
  const hit = tokens.get(key);
  if (hit && hit.until > Date.now()) return hit.token;
  const res = await f(`${base(c)}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${c.publicKey ?? ""}:${c.secret}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: "grant_type=client_credentials",
  });
  if (res.status === 400 || res.status === 401 || res.status === 403) throw new ProviderError("PayPal rejected these keys. Check them, and that Test / Live matches the keys.");
  const b = await reply(res);
  if (typeof b.access_token !== "string") throw new ProviderError("PayPal didn't return an access token.");
  const life = Math.max(60, Number(b.expires_in ?? 3600) - 60) * 1000;
  if (tokens.size > 500) tokens.clear();
  tokens.set(key, { token: b.access_token, until: Date.now() + life });
  return b.access_token;
}

async function headers(c: Credentials, f: Fetch, extra: Record<string, string> = {}) {
  return { Authorization: `Bearer ${await paypalToken(c, f)}`, "Content-Type": "application/json", Accept: "application/json", ...extra };
}

// ── Checkout, paid check, refund, key check ─────────────────────────────────────────

export async function paypalCheckout(c: Credentials, req: CheckoutRequest, f: Fetch): Promise<CheckoutResult> {
  if (!PAYPAL_CURRENCIES.includes(req.currency)) throw new ProviderError(`PayPal takes ${PAYPAL_CURRENCIES.join(", ")} here, not ${req.currency}.`);
  const b = await reply(
    await f(`${base(c)}/v2/checkout/orders`, {
      method: "POST",
      // The same order id twice gives back the same PayPal order instead of a second one.
      headers: await headers(c, f, { "PayPal-Request-Id": req.orderId, Prefer: "return=representation" }),
      body: JSON.stringify({
        intent: "CAPTURE",
        purchase_units: [
          {
            reference_id: req.orderId,
            custom_id: req.orderId,
            description: (req.description ? `${req.productName}: ${req.description}` : req.productName).slice(0, 127),
            amount: { currency_code: req.currency, value: major(req.amount) },
          },
        ],
        payment_source: {
          paypal: {
            email_address: req.customer.email || undefined,
            experience_context: { user_action: "PAY_NOW", shipping_preference: "NO_SHIPPING", return_url: req.returnUrl, cancel_url: req.cancelUrl },
          },
        },
      }),
    }),
  );
  const links = Array.isArray(b.links) ? (b.links as { rel?: string; href?: string }[]) : [];
  const approve = links.find((l) => l.rel === "payer-action" || l.rel === "approve")?.href;
  if (typeof b.id !== "string" || !approve) throw new ProviderError("PayPal didn't return a payment page.");
  return { providerRef: b.id, url: approve };
}

type Capture = { id?: string; status?: string; amount?: { value?: string; currency_code?: string } };
/** The order's first capture (PayPal puts it under the purchase unit). */
function captureOf(order: Record<string, unknown>): Capture | null {
  const units = Array.isArray(order.purchase_units) ? (order.purchase_units as { payments?: { captures?: Capture[] } }[]) : [];
  return units[0]?.payments?.captures?.[0] ?? null;
}
const paidResult = (cap: Capture | null) => (cap?.status === "COMPLETED" && typeof cap.id === "string" ? { paid: true, paymentId: cap.id } : { paid: false, paymentId: null });

/** Our order id on a PayPal order (custom_id), when it's one of ours. */
export function paypalOurOrderId(order: Record<string, unknown>): string | null {
  const units = Array.isArray(order.purchase_units) ? (order.purchase_units as { custom_id?: unknown }[]) : [];
  const id = units[0]?.custom_id;
  return typeof id === "string" && UUID.test(id) ? id.toLowerCase() : null;
}

/**
 * Paid = the order's capture is COMPLETED. An order the buyer approved but nobody captured yet is captured here
 * (once: PayPal-Request-Id), so coming back from PayPal is enough. A PENDING capture (PayPal reviewing it) isn't paid
 * yet; PAYMENT.CAPTURE.COMPLETED follows.
 */
export async function paypalCheckPaid(c: Credentials, orderId: string, f: Fetch) {
  if (!PAYPAL_ID.test(orderId)) return { paid: false, paymentId: null };
  const h = await headers(c, f);
  const order = await reply(await f(`${base(c)}/v2/checkout/orders/${orderId}`, { headers: h }));
  if (order.status === "COMPLETED") return paidResult(captureOf(order));
  if (order.status !== "APPROVED") return { paid: false, paymentId: null };
  const res = await f(`${base(c)}/v2/checkout/orders/${orderId}/capture`, { method: "POST", headers: { ...h, "PayPal-Request-Id": `capture-${orderId}`, Prefer: "return=representation" }, body: "{}" });
  if (res.status === 422) {
    // Captured meanwhile (the webhook and the return page at once), or the buyer's payment was declined.
    const again = await reply(await f(`${base(c)}/v2/checkout/orders/${orderId}`, { headers: h }));
    return paidResult(captureOf(again));
  }
  return paidResult(captureOf(await reply(res)));
}

export async function paypalRefund(c: Credentials, req: RefundRequest, f: Fetch) {
  if (!PAYPAL_ID.test(req.paymentId)) throw new ProviderError("This payment can't be found at PayPal.");
  const h = await headers(c, f);
  // The refund needs the capture's currency.
  const cap = (await reply(await f(`${base(c)}/v2/payments/captures/${req.paymentId}`, { headers: h }))) as Capture;
  const b = await reply(
    await f(`${base(c)}/v2/payments/captures/${req.paymentId}/refund`, {
      method: "POST",
      headers: { ...h, "PayPal-Request-Id": req.refundId, Prefer: "return=representation" },
      body: JSON.stringify({
        amount: { value: major(req.amount), currency_code: cap.amount?.currency_code ?? "USD" },
        invoice_id: req.refundId,
        note_to_payer: (req.reason ?? "Refund").slice(0, 255),
      }),
    }),
  );
  return { id: String(b.id ?? req.refundId), ok: b.status !== "FAILED" && b.status !== "CANCELLED" };
}

/** The key check: PayPal gives an access token only for a working client id and secret on that host. */
export async function paypalVerify(c: Credentials, f: Fetch) {
  await paypalToken(c, f);
}

// ── Webhooks ────────────────────────────────────────────────────────────────────────

const TRANSMISSION_HEADERS = ["paypal-auth-algo", "paypal-cert-url", "paypal-transmission-id", "paypal-transmission-sig", "paypal-transmission-time"] as const;

/**
 * Asks PayPal whether a webhook is really theirs, for the account's webhook (its id, from PayPal's app page). The
 * event goes back as the raw text it came as, so nothing is lost by parsing and printing it again.
 */
export async function verifyPaypalWebhook(c: Credentials, webhookId: string, rawBody: string, h: Headers, f: Fetch) {
  const v = Object.fromEntries(TRANSMISSION_HEADERS.map((k) => [k, h.get(k) ?? ""]));
  if (TRANSMISSION_HEADERS.some((k) => !v[k]) || !/^[A-Z0-9]{8,40}$/.test(webhookId)) return false;
  // PayPal's certificate must come from PayPal.
  if (!/^https:\/\/api(-m)?(\.sandbox)?\.paypal\.com\//.test(v["paypal-cert-url"]!)) return false;
  const fields = JSON.stringify({
    auth_algo: v["paypal-auth-algo"],
    cert_url: v["paypal-cert-url"],
    transmission_id: v["paypal-transmission-id"],
    transmission_sig: v["paypal-transmission-sig"],
    transmission_time: v["paypal-transmission-time"],
    webhook_id: webhookId,
  });
  const res = await f(`${base(c)}/v1/notifications/verify-webhook-signature`, {
    method: "POST",
    headers: await headers(c, f),
    body: `${fields.slice(0, -1)},"webhook_event":${rawBody}}`,
  });
  if (!res.ok) return false;
  return (await body(res)).verification_status === "SUCCESS";
}

export type PaypalWebhookEvent =
  | { kind: "paid"; providerRef: string; paymentId: string }
  /** The buyer approved and left before coming back: capture it if it's one of our orders. */
  | { kind: "approved"; providerRef: string; ourOrderId: string | null }
  | { kind: "refund"; ok: boolean; paymentId: string | null; providerRefundId: string; amount: number; appRefundId: string | null }
  | { kind: "ignored" };

/** Reads a webhook PayPal confirmed (verifyPaypalWebhook) into what we act on. */
export function parsePaypalEvent(rawBody: string): PaypalWebhookEvent {
  const e = JSON.parse(rawBody) as { event_type?: string; resource?: Record<string, unknown> };
  const r = e.resource ?? {};
  if (e.event_type === "PAYMENT.CAPTURE.COMPLETED") {
    const order = ((r.supplementary_data as { related_ids?: { order_id?: unknown } } | undefined)?.related_ids?.order_id ?? null) as string | null;
    return typeof r.id === "string" && typeof order === "string" && r.status === "COMPLETED" ? { kind: "paid", providerRef: order, paymentId: r.id } : { kind: "ignored" };
  }
  if (e.event_type === "CHECKOUT.ORDER.APPROVED") {
    return typeof r.id === "string" && PAYPAL_ID.test(r.id) ? { kind: "approved", providerRef: r.id, ourOrderId: paypalOurOrderId(r) } : { kind: "ignored" };
  }
  if (e.event_type === "PAYMENT.CAPTURE.REFUNDED" || e.event_type === "PAYMENT.CAPTURE.REVERSED") {
    // The resource is the refund; its "up" link is the capture it refunds.
    const links = Array.isArray(r.links) ? (r.links as { rel?: string; href?: string }[]) : [];
    const capture = /\/captures\/([A-Z0-9]+)$/.exec(links.find((l) => l.rel === "up")?.href ?? "")?.[1] ?? null;
    // A refund PayPal is still working on isn't an outcome yet; the next event says how it ended.
    if (typeof r.id !== "string" || !["COMPLETED", "FAILED", "CANCELLED"].includes(String(r.status))) return { kind: "ignored" };
    const amount = (r.amount ?? {}) as { value?: string };
    const invoice = typeof r.invoice_id === "string" && UUID.test(r.invoice_id) ? r.invoice_id.toLowerCase() : null;
    return { kind: "refund", ok: r.status === "COMPLETED", paymentId: capture, providerRefundId: r.id, amount: minor(amount.value), appRefundId: invoice };
  }
  return { kind: "ignored" };
}
