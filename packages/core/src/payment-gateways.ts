import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { ProviderError, type CheckoutRequest, type CheckoutResult, type Credentials, type RefundRequest } from "./payment-provider-base";
import { gatewayE164 } from "./phone";

/**
 * PayU, Cashfree and Instamojo: hosted one-time checkouts with the client's own keys (plain fetch, no SDKs), next to
 * Razorpay and Stripe in payment-providers.ts, which calls into here. Money goes straight to the client; we only
 * make the payment page, confirm it was paid and send refunds. Subscriptions stay Razorpay / Stripe only.
 * docs/PAYMENTS.md "PayU, Cashfree and Instamojo".
 */

export type HostedGateway = "payu" | "cashfree" | "instamojo";
export const HOSTED_GATEWAYS = ["payu", "cashfree", "instamojo"] as const satisfies readonly HostedGateway[];
export const isHostedGateway = (p: string): p is HostedGateway => (HOSTED_GATEWAYS as readonly string[]).includes(p);
/** The buyer's phone is required by these gateways (the checkout asks for it). */
export const PHONE_REQUIRED_GATEWAYS: readonly string[] = ["payu", "cashfree"];
/** These gateways charge in rupees only. */
export const INR_ONLY_GATEWAYS: readonly string[] = ["payu", "instamojo"];

/** Every host these clients call, per mode (test = the gateway's sandbox). */
export const GATEWAY_HOSTS = {
  cashfree: { test: "https://sandbox.cashfree.com/pg", live: "https://api.cashfree.com/pg" },
  instamojo: { test: "https://test.instamojo.com", live: "https://api.instamojo.com" },
  /** Where the buyer's browser posts the payment form. */
  payu: { test: "https://test.payu.in", live: "https://secure.payu.in" },
  /** PayU's server-to-server API (verify_payment, refunds). */
  payuApi: { test: "https://test.payu.in", live: "https://info.payu.in" },
} as const;

/** Cashfree's API version for every call (the webhook format follows the account's setting). */
export const CASHFREE_API_VERSION = "2023-08-01";

type Fetch = typeof fetch;
const mode = (c: Credentials) => (c.testMode ? "test" : "live");
const label = { payu: "PayU", cashfree: "Cashfree", instamojo: "Instamojo" } as const;

/** 49900 paise → "499.00". */
export const rupees = (paise: number) => (paise / 100).toFixed(2);
const paise = (v: unknown) => Math.round(Number(v ?? 0) * 100);

/** A 10-digit Indian mobile number from what the buyer typed (+91…, 0…), or the digits as they are. */
export function gatewayPhone(phone: string) {
  // Also when the country code is there twice ("+91 +91 98765…").
  const full = gatewayE164(phone);
  if (full.startsWith("+91")) return full.slice(3);
  const d = (phone ?? "").replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) return d.slice(2);
  if (d.length === 11 && d.startsWith("0")) return d.slice(1);
  return d;
}

const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Our refund id as sent without dashes (Cashfree), back to the uuid; a uuid stays a uuid. */
function uuidOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  if (UUID.test(v)) return v.toLowerCase();
  const m = /^([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/i.exec(v);
  return m ? m.slice(1).join("-").toLowerCase() : null;
}

/** The gateway's error message, if its reply has one (never echoes our request). */
function errorText(b: Record<string, unknown>): string | null {
  for (const k of ["message", "error_description", "error", "msg", "detail"]) {
    const v = b[k];
    if (typeof v === "string" && v.trim()) return v.trim().slice(0, 300);
    if (v && typeof v === "object") {
      // Instamojo: { message: { amount: ["Ensure this value is greater than or equal to 9."] } }
      const [field, msg] = Object.entries(v as Record<string, unknown>)[0] ?? [];
      const text = Array.isArray(msg) ? msg[0] : msg;
      if (typeof text === "string") return `${field}: ${text}`.slice(0, 300);
    }
  }
  return null;
}

async function reply(res: Response, gateway: HostedGateway): Promise<Record<string, unknown>> {
  const text = await res.text().catch(() => "");
  let b: Record<string, unknown> = {};
  try {
    const parsed = text ? JSON.parse(text) : {};
    b = parsed && typeof parsed === "object" ? (Array.isArray(parsed) ? { items: parsed } : parsed) : {};
  } catch {
    b = {};
  }
  if (!res.ok) throw new ProviderError(errorText(b) ?? `${label[gateway]} returned ${res.status}`);
  return b;
}

function rejected(res: Response, gateway: HostedGateway) {
  if (res.status === 401 || res.status === 403) throw new ProviderError(`${label[gateway]} rejected these keys. Check them, and that Test / Live matches the keys.`);
}

const httpsOnly = (url: string | null | undefined) => (url && url.startsWith("https://") ? url : undefined);
const formBody = (data: Record<string, string | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(data)) if (v !== undefined && v !== "") p.set(k, v);
  return p;
};

function rupeesOnly(c: Credentials, currency: string) {
  if (INR_ONLY_GATEWAYS.includes(c.provider) && currency.toUpperCase() !== "INR") throw new ProviderError(`${label[c.provider as HostedGateway]} takes payments in INR only.`);
}

function phoneFor(c: Credentials, phone: string) {
  const p = gatewayPhone(phone);
  if (PHONE_REQUIRED_GATEWAYS.includes(c.provider) && p.length < 10) throw new ProviderError(`${label[c.provider as HostedGateway]} needs the buyer's phone number.`);
  return p;
}

// ── Cashfree (Payment Links, PG API 2023-08-01) ─────────────────────────────────────

const cfBase = (c: Credentials) => GATEWAY_HOSTS.cashfree[mode(c)];
const cfHeaders = (c: Credentials, extra: Record<string, string> = {}) => ({
  "x-client-id": c.publicKey ?? "",
  "x-client-secret": c.secret,
  "x-api-version": CASHFREE_API_VERSION,
  Accept: "application/json",
  ...extra,
});
/** Our order id as Cashfree's link id (letters, digits, - and _; at most 50). */
export const cashfreeLinkId = (orderId: string) => orderId.replace(/-/g, "");

async function cashfreeCheckout(c: Credentials, req: CheckoutRequest, f: Fetch): Promise<CheckoutResult> {
  const phone = phoneFor(c, req.customer.phone);
  const linkId = cashfreeLinkId(req.orderId);
  const notify = httpsOnly(req.notifyUrl);
  const b = await reply(
    await f(`${cfBase(c)}/links`, {
      method: "POST",
      headers: cfHeaders(c, { "Content-Type": "application/json", "x-idempotency-key": linkId }),
      body: JSON.stringify({
        link_id: linkId,
        link_amount: Number(rupees(req.amount)),
        link_currency: req.currency.toUpperCase(),
        link_purpose: req.productName.slice(0, 500),
        customer_details: { customer_phone: phone, customer_name: req.customer.name.slice(0, 100), ...(req.customer.email ? { customer_email: req.customer.email } : {}) },
        link_meta: { return_url: req.returnUrl.slice(0, 250), ...(notify ? { notify_url: notify } : {}) },
        link_notify: { send_sms: false, send_email: false },
        link_notes: { order_id: req.orderId },
      }),
    }),
    "cashfree",
  );
  if (typeof b.link_url !== "string") throw new ProviderError("Cashfree didn't return a payment link.");
  return { providerRef: String(b.link_id ?? linkId), url: b.link_url };
}

/** Orders made for the pop-up start with this, which tells them from payment links. */
const CF_ORDER = "asr_";
const cashfreeMode = (c: Credentials) => (mode(c) === "test" ? ("sandbox" as const) : ("production" as const));

/** Cashfree's phone: ten digits for India, in full with "+" for anywhere else. */
function cashfreePhone(c: Credentials, phone: string) {
  const full = gatewayE164(phone);
  return full && !full.startsWith("+91") ? full : phoneFor(c, phone);
}

/** An order for Cashfree's own window (JS SDK v3): its reference and the payment session the browser opens. */
export async function cashfreeOrder(c: Credentials, req: CheckoutRequest, f: Fetch): Promise<{ providerRef: string; sessionId: string; mode: "sandbox" | "production" }> {
  const phone = cashfreePhone(c, req.customer.phone);
  const compact = req.orderId.replace(/-/g, "");
  // An offer paid again a day later keeps our order id, so Cashfree's carries a few characters of its own (at most 45).
  const id = `${CF_ORDER}${compact}_${randomBytes(3).toString("hex")}`;
  const notify = httpsOnly(req.notifyUrl);
  const b = await reply(
    await f(`${cfBase(c)}/orders`, {
      method: "POST",
      headers: cfHeaders(c, { "Content-Type": "application/json", "x-idempotency-key": id }),
      body: JSON.stringify({
        order_id: id,
        order_amount: Number(rupees(req.amount)),
        order_currency: req.currency.toUpperCase(),
        order_note: req.productName.slice(0, 200),
        customer_details: { customer_id: compact, customer_phone: phone, customer_name: req.customer.name.slice(0, 100), ...(req.customer.email ? { customer_email: req.customer.email } : {}) },
        order_meta: { return_url: req.returnUrl.slice(0, 250), ...(notify ? { notify_url: notify } : {}) },
        order_tags: { order_id: req.orderId },
      }),
    }),
    "cashfree",
  );
  if (typeof b.payment_session_id !== "string") throw new ProviderError("Cashfree didn't return a payment session.");
  return { providerRef: String(b.order_id ?? id), sessionId: b.payment_session_id, mode: cashfreeMode(c) };
}

/** The payment session of an order that isn't paid yet, to open its window again (null: paid, expired or a link). */
export async function cashfreeSession(c: Credentials, ref: string, f: Fetch): Promise<{ sessionId: string; mode: "sandbox" | "production" } | null> {
  if (!ref.startsWith(CF_ORDER)) return null;
  const b = await reply(await f(`${cfBase(c)}/orders/${encodeURIComponent(ref)}`, { headers: cfHeaders(c) }), "cashfree");
  return b.order_status === "ACTIVE" && typeof b.payment_session_id === "string" ? { sessionId: b.payment_session_id, mode: cashfreeMode(c) } : null;
}

/** A link is paid when its status is PAID; the payment id we keep is the Cashfree order behind it (refunds need it). */
async function cashfreeCheckPaid(c: Credentials, linkId: string, f: Fetch) {
  if (linkId.startsWith(CF_ORDER)) {
    const order = await reply(await f(`${cfBase(c)}/orders/${encodeURIComponent(linkId)}`, { headers: cfHeaders(c) }), "cashfree");
    const paid = order.order_status === "PAID";
    return { paid, paymentId: paid ? linkId : null };
  }
  const link = await reply(await f(`${cfBase(c)}/links/${encodeURIComponent(linkId)}`, { headers: cfHeaders(c) }), "cashfree");
  if (link.link_status !== "PAID") return { paid: false, paymentId: null };
  const orders = await reply(await f(`${cfBase(c)}/links/${encodeURIComponent(linkId)}/orders`, { headers: cfHeaders(c) }), "cashfree").catch(() => ({ items: [] }));
  const list = (Array.isArray(orders.items) ? orders.items : []) as { order_id?: string; order_status?: string }[];
  const paidOrder = list.find((o) => o.order_status === "PAID") ?? null;
  return { paid: true, paymentId: paidOrder?.order_id ?? null };
}

async function cashfreeRefund(c: Credentials, req: RefundRequest, f: Fetch) {
  const refundId = req.refundId.replace(/-/g, "").slice(0, 40);
  const b = await reply(
    await f(`${cfBase(c)}/orders/${encodeURIComponent(req.paymentId)}/refunds`, {
      method: "POST",
      headers: cfHeaders(c, { "Content-Type": "application/json", "x-idempotency-key": refundId }),
      body: JSON.stringify({ refund_amount: Number(rupees(req.amount)), refund_id: refundId, ...(req.reason ? { refund_note: req.reason.slice(0, 100) } : {}) }),
    }),
    "cashfree",
  );
  const status = String(b.refund_status ?? "");
  return { id: String(b.cf_refund_id ?? b.refund_id ?? refundId), ok: status !== "CANCELLED" && status !== "FAILED" };
}

async function cashfreeVerify(c: Credentials, f: Fetch) {
  // A link that can't exist: good keys get "not found", bad keys "authentication failed".
  const res = await f(`${cfBase(c)}/links/asr_key_check_0`, { headers: cfHeaders(c) });
  rejected(res, "cashfree");
  if (res.status === 404 || res.ok) return;
  await reply(res, "cashfree");
}

/** Cashfree's webhook signature: base64 HMAC-SHA256 of timestamp + raw body with the secret key, refused when older than 5 minutes. */
export function verifyCashfreeSignature(secret: string, rawBody: string, headers: Headers, now = Date.now()) {
  const sig = headers.get("x-webhook-signature") ?? "";
  const ts = headers.get("x-webhook-timestamp") ?? "";
  const t = Number(ts);
  const ms = t > 1e12 ? t : t * 1000; // sent in milliseconds; seconds accepted too
  const expected = createHmac("sha256", secret).update(ts + rawBody).digest("base64");
  if (!sig || !ts || !Number.isFinite(t) || !safeEqual(sig, expected) || Math.abs(now - ms) > 300_000) throw new ProviderError("Bad signature");
}

export type GatewayWebhookEvent =
  | { kind: "paid"; providerRef: string; paymentId: string | null }
  | { kind: "refund"; ok: boolean; paymentId: string | null; providerRefundId: string; amount: number; appRefundId: string | null }
  | { kind: "ignored" };

function parseCashfree(secret: string, rawBody: string, headers: Headers, now: number): GatewayWebhookEvent {
  verifyCashfreeSignature(secret, rawBody, headers, now);
  const body = JSON.parse(rawBody) as { type?: string; data?: Record<string, unknown> };
  const data = body.data ?? {};
  if (body.type === "PAYMENT_LINK_EVENT") {
    const order = (data.order ?? {}) as { order_id?: string; transaction_status?: string };
    return data.link_status === "PAID" && typeof data.link_id === "string" ? { kind: "paid", providerRef: data.link_id, paymentId: order.order_id ?? null } : { kind: "ignored" };
  }
  if (body.type === "PAYMENT_SUCCESS_WEBHOOK") {
    // The order behind a payment link carries the link in its tags (when the account sends payment events too).
    const order = (data.order ?? {}) as { order_id?: string; order_tags?: Record<string, unknown> | null };
    const payment = (data.payment ?? {}) as { payment_status?: string };
    // An order made for the pop-up is its own reference.
    const own = typeof order.order_id === "string" && order.order_id.startsWith(CF_ORDER) ? order.order_id : null;
    const link = own ?? order.order_tags?.link_id;
    return payment.payment_status === "SUCCESS" && typeof link === "string" ? { kind: "paid", providerRef: link, paymentId: order.order_id ?? null } : { kind: "ignored" };
  }
  if (body.type === "REFUND_STATUS_WEBHOOK") {
    const r = (data.refund ?? {}) as { cf_refund_id?: unknown; refund_id?: string; order_id?: string; refund_amount?: unknown; refund_status?: string };
    const ok = r.refund_status === "SUCCESS";
    const failed = r.refund_status === "CANCELLED" || r.refund_status === "FAILED";
    if ((!ok && !failed) || !(r.cf_refund_id ?? r.refund_id)) return { kind: "ignored" };
    return { kind: "refund", ok, paymentId: r.order_id ?? null, providerRefundId: String(r.cf_refund_id ?? r.refund_id), amount: paise(r.refund_amount), appRefundId: uuidOf(r.refund_id) };
  }
  return { kind: "ignored" };
}

// ── Instamojo (API v2, OAuth client credentials) ────────────────────────────────────

const imBase = (c: Credentials) => GATEWAY_HOSTS.instamojo[mode(c)];
const imTokens = new Map<string, { token: string; until: number }>();
/** Forgets cached Instamojo tokens (tests). */
export function clearGatewayTokens() {
  imTokens.clear();
}

async function instamojoToken(c: Credentials, f: Fetch) {
  const key = `${mode(c)}:${c.publicKey}:${createHash("sha256").update(c.secret).digest("hex").slice(0, 16)}`;
  const hit = imTokens.get(key);
  if (hit && hit.until > Date.now()) return hit.token;
  const res = await f(`${imBase(c)}/oauth2/token/`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: formBody({ grant_type: "client_credentials", client_id: c.publicKey ?? "", client_secret: c.secret }),
  });
  if (res.status === 400 || res.status === 401 || res.status === 403) throw new ProviderError("Instamojo rejected these keys. Check them, and that Test / Live matches the keys.");
  const b = await reply(res, "instamojo");
  if (typeof b.access_token !== "string") throw new ProviderError("Instamojo didn't return an access token.");
  // Kept for its lifetime less a minute (Instamojo's last 10 hours).
  const life = Math.max(60, Number(b.expires_in ?? 3600) - 60) * 1000;
  if (imTokens.size > 500) imTokens.clear();
  imTokens.set(key, { token: b.access_token, until: Date.now() + life });
  return b.access_token;
}

const imAuth = async (c: Credentials, f: Fetch) => ({ Authorization: `Bearer ${await instamojoToken(c, f)}`, Accept: "application/json" });

async function instamojoCheckout(c: Credentials, req: CheckoutRequest, f: Fetch): Promise<CheckoutResult> {
  rupeesOnly(c, req.currency);
  const phone = phoneFor(c, req.customer.phone);
  const b = await reply(
    await f(`${imBase(c)}/v2/payment_requests/`, {
      method: "POST",
      headers: { ...(await imAuth(c, f)), "Content-Type": "application/x-www-form-urlencoded" },
      body: formBody({
        purpose: req.productName.slice(0, 30),
        amount: rupees(req.amount),
        buyer_name: req.customer.name.slice(0, 100),
        email: req.customer.email || undefined,
        phone: phone.length >= 10 ? phone : undefined,
        redirect_url: req.returnUrl,
        webhook: httpsOnly(req.notifyUrl),
        allow_repeated_payments: "false",
        send_email: "false",
        send_sms: "false",
      }),
    }),
    "instamojo",
  );
  if (typeof b.id !== "string" || typeof b.longurl !== "string") throw new ProviderError("Instamojo didn't return a payment page.");
  return { providerRef: b.id, url: b.longurl };
}

/** The payment page of a request that isn't paid yet, for Instamojo's own window (null: paid or gone). */
export async function instamojoPage(c: Credentials, requestId: string, f: Fetch): Promise<string | null> {
  const b = await reply(await f(`${imBase(c)}/v2/payment_requests/${encodeURIComponent(requestId)}/`, { headers: await imAuth(c, f) }), "instamojo");
  return b.status !== "Completed" && typeof b.longurl === "string" ? b.longurl : null;
}

/** A payment request's payments are links (".../v2/payments/MOJO…/") or objects, depending on the account. */
function instamojoPaymentIds(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  return list
    .map((p) => (typeof p === "string" ? (/\/payments\/([A-Za-z0-9]+)\/?$/.exec(p)?.[1] ?? null) : p && typeof p === "object" ? String((p as { id?: unknown }).id ?? "") || null : null))
    .filter((x): x is string => !!x && /^[A-Za-z0-9]{4,60}$/.test(x))
    .slice(0, 5);
}

async function instamojoCheckPaid(c: Credentials, requestId: string, f: Fetch) {
  const auth = await imAuth(c, f);
  const b = await reply(await f(`${imBase(c)}/v2/payment_requests/${encodeURIComponent(requestId)}/`, { headers: auth }), "instamojo");
  if (b.status !== "Completed") return { paid: false, paymentId: null };
  for (const id of instamojoPaymentIds(b.payments)) {
    const p = await reply(await f(`${imBase(c)}/v2/payments/${id}/`, { headers: auth }), "instamojo").catch(() => null);
    if (p && (p.status === true || p.status === "Credit")) return { paid: true, paymentId: id };
  }
  return { paid: false, paymentId: null };
}

async function instamojoRefund(c: Credentials, req: RefundRequest, f: Fetch) {
  const b = await reply(
    await f(`${imBase(c)}/v2/payments/${encodeURIComponent(req.paymentId)}/refund/`, {
      method: "POST",
      headers: { ...(await imAuth(c, f)), "Content-Type": "application/x-www-form-urlencoded" },
      body: formBody({ transaction_id: req.refundId, type: "RFD", body: (req.reason ?? "Refund").slice(0, 250), refund_amount: rupees(req.amount) }),
    }),
    "instamojo",
  );
  const refund = (b.refund ?? b) as { id?: unknown; status?: unknown };
  return { id: String(refund.id ?? req.refundId), ok: b.success !== false };
}

/**
 * Instamojo's webhook MAC: hex HMAC-SHA1, with the private salt, of every other field's value in the order of their
 * names (ignoring case), joined with "|".
 */
export function instamojoMac(salt: string, fields: Record<string, string>) {
  const keys = Object.keys(fields)
    .filter((k) => k !== "mac")
    .sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0));
  return createHmac("sha1", salt).update(keys.map((k) => fields[k]).join("|")).digest("hex");
}

function parseInstamojo(salt: string, rawBody: string): GatewayWebhookEvent {
  const fields = Object.fromEntries(new URLSearchParams(rawBody));
  if (!fields.mac || !safeEqual(fields.mac.toLowerCase(), instamojoMac(salt, fields))) throw new ProviderError("Bad signature");
  if (fields.status !== "Credit" || !fields.payment_request_id) return { kind: "ignored" };
  return { kind: "paid", providerRef: fields.payment_request_id, paymentId: fields.payment_id || null };
}

// ── PayU (India hosted checkout) ────────────────────────────────────────────────────

const sha512 = (s: string) => createHash("sha512").update(s).digest("hex");
/** Our order id as a PayU transaction id: the uuid in base 36 (PayU allows 25 characters). */
export const payuTxnId = (orderId: string) => BigInt(`0x${orderId.replace(/-/g, "")}`).toString(36);
/** Text that goes into a PayU hash can't contain the separator. */
const payuText = (s: string, max: number) => (s ?? "").replace(/[|\r\n]/g, " ").trim().slice(0, max);

export type PayuFields = { key: string; txnid: string; amount: string; productinfo: string; firstname: string; email: string; phone: string; surl: string; furl: string; udf1: string };

/** sha512(key|txnid|amount|productinfo|firstname|email|udf1|udf2|udf3|udf4|udf5||||||SALT). */
export function payuRequestHash(p: Pick<PayuFields, "key" | "txnid" | "amount" | "productinfo" | "firstname" | "email" | "udf1">, salt: string) {
  return sha512([p.key, p.txnid, p.amount, p.productinfo, p.firstname, p.email, p.udf1, "", "", "", "", "", "", "", "", "", salt].join("|"));
}

/**
 * The reverse hash on PayU's reply (surl / furl / webhook):
 * sha512([additional_charges|]SALT|status||||||udf5|udf4|udf3|udf2|udf1|email|firstname|productinfo|amount|txnid|key).
 */
export function verifyPayuResponseHash(salt: string, p: Record<string, string | undefined>) {
  const v = (k: string) => p[k] ?? "";
  const parts = [salt, v("status"), "", "", "", "", "", v("udf5"), v("udf4"), v("udf3"), v("udf2"), v("udf1"), v("email"), v("firstname"), v("productinfo"), v("amount"), v("txnid"), v("key")];
  const extra = p.additional_charges ?? p.additionalCharges;
  if (extra) parts.unshift(extra);
  const hash = v("hash").toLowerCase();
  return !!hash && safeEqual(hash, sha512(parts.join("|")));
}

/** The form the buyer's browser posts to PayU (our start page submits it straight away). */
export function payuPaymentForm(
  c: Credentials,
  o: { txnid: string; amount: number; productInfo: string; firstname: string; email: string; phone: string; surl: string; furl: string; udf1: string },
) {
  if (c.provider !== "payu" || !c.publicKey) throw new ProviderError("PayU isn't connected.");
  const fields: PayuFields = {
    key: c.publicKey,
    txnid: o.txnid,
    amount: rupees(o.amount),
    productinfo: payuText(o.productInfo, 100) || "Order",
    firstname: payuText(o.firstname, 60) || "Buyer",
    email: payuText(o.email, 100),
    phone: gatewayPhone(o.phone),
    surl: o.surl,
    furl: o.furl,
    udf1: payuText(o.udf1, 255),
  };
  return { action: `${GATEWAY_HOSTS.payu[mode(c)]}/_payment`, fields: { ...fields, hash: payuRequestHash(fields, c.secret) } };
}

async function payuCommand(c: Credentials, command: string, vars: string[], f: Fetch) {
  const key = c.publicKey ?? "";
  const res = await f(`${GATEWAY_HOSTS.payuApi[mode(c)]}/merchant/postservice.php?form=2`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: formBody({ key, command, var1: vars[0], var2: vars[1], var3: vars[2], hash: sha512([key, command, vars[0] ?? "", c.secret].join("|")) }),
  });
  rejected(res, "payu");
  const b = await reply(res, "payu");
  return b;
}

/** PayU answers a bad key or hash with status 0 and a message, not an HTTP error. */
const payuAuthError = (b: Record<string, unknown>) => Number(b.status) === 0 && typeof b.msg === "string" && !/fetched/i.test(b.msg) && /hash|key|merchant|authenti|invalid/i.test(b.msg);

async function payuCheckPaid(c: Credentials, txnid: string, f: Fetch) {
  const b = await payuCommand(c, "verify_payment", [txnid], f);
  if (payuAuthError(b)) throw new ProviderError(`PayU: ${String(b.msg)}`);
  const details = ((b.transaction_details ?? {}) as Record<string, { status?: string; mihpayid?: unknown }>)[txnid];
  const paid = details?.status === "success";
  return { paid, paymentId: paid && details?.mihpayid ? String(details.mihpayid) : null };
}

/** Whether PayU has seen this transaction id fail or be cancelled: it won't take the same one again. */
export async function payuUsed(c: Credentials, txnid: string, f: Fetch): Promise<boolean> {
  const b = await payuCommand(c, "verify_payment", [txnid], f);
  const status = ((b.transaction_details ?? {}) as Record<string, { status?: string }>)[txnid]?.status;
  return status === "failure" || status === "failed" || status === "cancelled" || status === "userCancelled" || status === "dropped" || status === "bounced";
}

async function payuRefund(c: Credentials, req: RefundRequest, f: Fetch) {
  // PayU's token for the refund: ours, short (it's unique per refund request).
  const token = req.refundId.replace(/-/g, "").slice(0, 23);
  const b = await payuCommand(c, "cancel_refund_transaction", [req.paymentId, token, rupees(req.amount)], f);
  if (Number(b.status) !== 1) throw new ProviderError(typeof b.msg === "string" && b.msg ? b.msg.slice(0, 300) : "PayU couldn't make this refund.");
  return { id: String(b.request_id ?? token), ok: true };
}

async function payuVerify(c: Credentials, f: Fetch) {
  const b = await payuCommand(c, "verify_payment", ["asrkeycheck0"], f);
  if (payuAuthError(b)) throw new ProviderError("PayU rejected these keys. Check the merchant key and salt, and that Test / Live matches them.");
}

function parsePayu(salt: string, rawBody: string): GatewayWebhookEvent {
  let fields: Record<string, string>;
  if (rawBody.trim().startsWith("{")) {
    const parsed = JSON.parse(rawBody) as Record<string, unknown>;
    fields = Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, v === null || v === undefined ? "" : String(v)]));
  } else fields = Object.fromEntries(new URLSearchParams(rawBody));
  if (!verifyPayuResponseHash(salt, fields)) throw new ProviderError("Bad signature");
  if (fields.status !== "success" || !fields.txnid) return { kind: "ignored" };
  return { kind: "paid", providerRef: fields.txnid, paymentId: fields.mihpayid || null };
}

// ── Dispatch (called from payment-providers.ts) ─────────────────────────────────────

export function gatewayCheckout(c: Credentials, req: CheckoutRequest, f: Fetch): Promise<CheckoutResult> {
  if (c.provider === "cashfree") return cashfreeCheckout(c, req, f);
  if (c.provider === "instamojo") return instamojoCheckout(c, req, f);
  rupeesOnly(c, req.currency);
  phoneFor(c, req.customer.phone);
  if (!req.startUrl) throw new ProviderError("PayU needs our start page.");
  // Nothing to create at PayU: the buyer's browser posts the signed form from our start page.
  return Promise.resolve({ providerRef: payuTxnId(req.orderId), url: req.startUrl });
}

export function gatewayCheckPaid(c: Credentials, providerRef: string, f: Fetch): Promise<{ paid: boolean; paymentId: string | null }> {
  if (c.provider === "cashfree") return cashfreeCheckPaid(c, providerRef, f);
  if (c.provider === "instamojo") return instamojoCheckPaid(c, providerRef, f);
  return payuCheckPaid(c, providerRef, f);
}

export function gatewayRefund(c: Credentials, req: RefundRequest, f: Fetch): Promise<{ id: string; ok: boolean }> {
  if (c.provider === "cashfree") return cashfreeRefund(c, req, f);
  if (c.provider === "instamojo") return instamojoRefund(c, req, f);
  return payuRefund(c, req, f);
}

export async function gatewayVerify(c: Credentials, f: Fetch) {
  if (c.provider === "cashfree") return cashfreeVerify(c, f);
  if (c.provider === "instamojo") return void (await instamojoToken(c, f));
  return payuVerify(c, f);
}

/** Verifies a webhook from PayU, Cashfree or Instamojo (throws on a bad signature) and reads it. */
export function parseGatewayWebhook(provider: HostedGateway, secret: string, rawBody: string, headers: Headers, now = Date.now()): GatewayWebhookEvent {
  if (provider === "cashfree") return parseCashfree(secret, rawBody, headers, now);
  if (provider === "instamojo") return parseInstamojo(secret, rawBody);
  return parsePayu(secret, rawBody);
}
