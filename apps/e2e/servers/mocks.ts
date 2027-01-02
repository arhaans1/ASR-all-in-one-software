/**
 * Local stand-ins for the paid outside services the app calls, for the end-to-end tests only. The app's
 * server-side fetch is routed here by fetch-preload.mjs (`/svc/<host>/<path>`).
 *
 * - Razorpay (test mode): key check, payment links, a hosted "payment page" that pays and returns to the
 *   app's callback with a correctly signed result, payment lookups, plans and subscriptions (with
 *   `/rzp-sub/<id>/pay`, which stands in for Razorpay Checkout and posts the signed result to the callback).
 * - Amazon SES v2 (sending), STS, and SNS signing certificates: every send is recorded. `/__mock/sns-sign`
 *   signs an SNS message with this mock's own certificate, as SNS would (to post a reply to the app).
 * - Resend (platform emails): recorded.
 * - Facebook's Graph API (social planner): Facebook Login's token swaps, one granted Page ("E2E Clinic", no
 *   Instagram), webhook subscriptions, and publishing (feed posts, photos, first comments), all recorded.
 *   WhatsApp Cloud API messages (token "e2e-wa-token", or "e2e-agency-wa-token…" with its own number and templates) are taken too, and so are the WhatsApp (QR) worker's (service wa-worker).
 *
 * - Cashfree (sandbox.cashfree.com): key check, payment links with a stand-in hosted page (`/cf/<link id>`, "Pay now"
 *   marks it paid and returns to the app), the link's orders and refunds. Instamojo (test.instamojo.com): tokens and
 *   payment requests. PayU (test.payu.in): verify_payment (the key check and payment status) and refunds.
 *   PayPal (api-m.sandbox.paypal.com): tokens, orders (captured only once approved, in the stand-in window or on the
 *   stand-in page `/pp/<order id>`, where the tests' paypalPage sends PayPal's own address), refunds and webhooks.
 * - Google: OAuth token swaps and the account's email (always GOOGLE_ACCOUNT), and Calendar free/busy and
 *   events (created with a Meet link when asked, moved, deleted). POST /__mock/google sets the busy times
 *   (`{ busy }`) or moves an event as its owner would in Google Calendar (`{ move: { id, start, end } }`).
 *
 * - OpenAI's chat API (Build with AI, docs/AI-BUILDER.md): a scripted assistant that streams like the real one. A
 *   person's first message makes a custom HTML page with `create_website_page` (a sign-up form written as
 *   data-asr-form="auto"); a message that asks to change the headline edits it with `edit_page_html`; after a tool
 *   result it answers in text.
 * - Anthropic's Messages API (Build with AI on a Claude key): the same script, streamed as Claude does, each answer
 *   starting with a thinking block (empty text and a signature) that must come back unchanged in later requests.
 *
 * - Microsoft Clarity's Data Export API (www.clarity.ms): one day of UX numbers for the e2e token, 401 for any other.
 * - NeverBounce and Twilio Lookup (lead validation's paid checks): always a real mailbox and a mobile number.
 *
 * - Checkout pop-ups (docs/PAYMENTS.md "Checkout pop-ups"): Razorpay orders, Cashfree orders, Stripe's embedded checkout
 *   sessions, Instamojo payment requests and PayU transactions; the stand-in windows (tests/gateway-windows.ts) pay one
 *   with POST /__mock/window-pay { gateway, ref } and get back what the real window would tell the page.
 * Tests read what was sent with GET /__mock/requests?service=ses|razorpay|resend|graph|google|cashfree|instamojo|payu|paypal|openai|anthropic|xai|clarity|neverbounce|twilio.
 */
import { execFileSync } from "node:child_process";
import { createHmac, createSign, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeDrive, type FakeFile } from "../../../packages/core/test/fake-drive";
import { GOOGLE_ACCOUNT, GRAPH_PAGE_ID, PLATFORM_PLANS } from "./env";

/** Web Push (fcm) also keeps its urgency header and the encrypted payload (base64), which a test can decrypt with its keys. */
/** A chat webhook's receiver (93.184.216.34/hooks/…) keeps the headers and the raw body, to check the signature. */
type Recorded = { service: string; method: string; path: string; body: unknown; at: number; urgency?: string; bytes?: string; headers?: Record<string, unknown>; raw?: string };
type Sub = { id: string; planId: string; amount: number; currency: string; secret: string; status: "created" | "authenticated" | "active" | "cancelled"; startAt: number | null; payments: string[]; authPayment: string | null };
type GEvent = { id: string; status: "confirmed" | "cancelled"; summary?: string; description?: string; start: { dateTime: string }; end: { dateTime: string }; hangoutLink?: string; attendees?: { email: string }[]; transparency?: string };
type Link = { id: string; amount: number; currency: string; callbackUrl: string; referenceId: string; secret: string; status: "created" | "paid"; paymentId: string | null; description: string };
type CfLink = { id: string; amount: number; currency: string; returnUrl: string; purpose: string; phone: string; status: "ACTIVE" | "PAID"; orderId: string | null };

/** A payment made in a gateway's own window: what the app created at the gateway, and whether it was paid. */
type WindowPay = { gateway: string; ref: string; amount: number; currency: string; secret: string; paymentId: string | null; page: string };

type PayPalOrder = { id: string; unit: { custom_id: string; amount: { currency_code: string; value: string } }; returnUrl: string; approved: boolean; captured: boolean; at: string };

/** A throwaway self-signed certificate for signing SNS messages (made with openssl at start). */
function snsKeys() {
  const dir = mkdtempSync(join(tmpdir(), "e2e-sns-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem"), "-days", "2", "-subj", "/CN=sns.e2e.test"], { stdio: "ignore" });
  return { key: readFileSync(join(dir, "key.pem"), "utf8"), cert: readFileSync(join(dir, "cert.pem"), "utf8") };
}

export function startMocks(port: number) {
  const recorded: Recorded[] = [];
  const voice: { offer: string; session: unknown; done: (sdp: string) => void }[] = [];
  const links = new Map<string, Link>();
  const cfLinks = new Map<string, CfLink>();
  const windows = new Map<string, WindowPay>();
  const ppOrders = new Map<string, PayPalOrder>();
  const openWindow = (w: Omit<WindowPay, "paymentId">) => void windows.set(w.ref, { ...w, paymentId: null });
  // ASR's own plans for agencies (PLATFORM_RAZORPAY_PLAN_*), made once in ASR's Razorpay dashboard.
  const plans = new Map<string, { amount: number; currency: string }>(Object.entries(PLATFORM_PLANS));
  const subs = new Map<string, Sub>();
  const sns = snsKeys();
  const google = { busy: [] as { start: string; end: string }[], events: new Map<string, GEvent>() };
  const publicUrl = `http://localhost:${port}`;

  const readBytes = async (req: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    return Buffer.concat(chunks);
  };
  const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(body));
  };
  const parse = (raw: string) => {
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return raw;
    }
  };
  const basicSecret = (req: IncomingMessage) => {
    const auth = req.headers.authorization ?? "";
    const [, secret] = Buffer.from(auth.replace(/^Basic /, ""), "base64").toString().split(":");
    return secret ?? "";
  };

  async function razorpay(req: IncomingMessage, res: ServerResponse, path: string, raw: string) {
    const secret = basicSecret(req);
    if (!secret || secret === "wrong") return json(res, 401, { error: { code: "BAD_REQUEST_ERROR", description: "Authentication failed" } });
    if (req.method === "GET" && path === "/v1/payment_links") return json(res, 200, { payment_links: [], count: 0 });
    if (req.method === "POST" && path === "/v1/payment_links") {
      const b = JSON.parse(raw) as { amount: number; currency: string; callback_url: string; reference_id: string; description: string };
      const id = `plink_${randomBytes(7).toString("hex")}`;
      links.set(id, { id, amount: b.amount, currency: b.currency, callbackUrl: b.callback_url, referenceId: b.reference_id, secret, status: "created", paymentId: null, description: b.description });
      return json(res, 200, { id, short_url: `${publicUrl}/rzp/${id}`, status: "created", amount: b.amount, currency: b.currency, reference_id: b.reference_id });
    }
    const link = /^\/v1\/payment_links\/(plink_\w+)$/.exec(path);
    if (req.method === "GET" && link) {
      const l = links.get(link[1]!);
      if (!l) return json(res, 404, { error: { description: "not found" } });
      return json(res, 200, { id: l.id, status: l.status, amount: l.amount, amount_paid: l.status === "paid" ? l.amount : 0, payments: l.paymentId ? [{ payment_id: l.paymentId, status: "captured", amount: l.amount }] : null });
    }
    if (req.method === "POST" && path === "/v1/orders") {
      const b = JSON.parse(raw) as { amount: number; currency: string; receipt?: string };
      const id = `order_${randomBytes(7).toString("hex")}`;
      openWindow({ gateway: "razorpay", ref: id, amount: b.amount, currency: b.currency, secret, page: "" });
      return json(res, 200, { id, entity: "order", amount: b.amount, currency: b.currency, receipt: b.receipt, status: "created" });
    }
    const order = /^\/v1\/orders\/(order_\w+)(\/payments)?$/.exec(path);
    if (req.method === "GET" && order) {
      const w = windows.get(order[1]!);
      if (!w) return json(res, 400, { error: { description: "The id provided does not exist" } });
      if (order[2]) return json(res, 200, { items: w.paymentId ? [{ id: w.paymentId, order_id: w.ref, status: "captured", amount: w.amount, currency: w.currency }] : [] });
      return json(res, 200, { id: w.ref, status: w.paymentId ? "paid" : "created", amount: w.amount, currency: w.currency });
    }
    if (req.method === "POST" && path === "/v1/plans") {
      const b = JSON.parse(raw) as { item: { amount: number; currency: string } };
      const id = `plan_${randomBytes(7).toString("hex")}`;
      plans.set(id, { amount: b.item.amount, currency: b.item.currency });
      return json(res, 200, { id, entity: "plan", item: b.item });
    }
    if (req.method === "POST" && path === "/v1/subscriptions") {
      const b = JSON.parse(raw) as { plan_id: string; start_at?: number };
      const plan = plans.get(b.plan_id);
      if (!plan) return json(res, 400, { error: { description: "The id provided does not exist" } });
      const id = `sub_${randomBytes(7).toString("hex")}`;
      subs.set(id, { id, planId: b.plan_id, amount: plan.amount, currency: plan.currency, secret, status: "created", startAt: b.start_at ?? null, payments: [], authPayment: null });
      return json(res, 200, { id, entity: "subscription", plan_id: b.plan_id, status: "created", short_url: `${publicUrl}/rzp-sub/${id}` });
    }
    const subPath = /^\/v1\/subscriptions\/(sub_\w+)(\/cancel|\/cancel_scheduled_changes)?$/.exec(path);
    if (subPath) {
      const sub = subs.get(subPath[1]!);
      if (!sub) return json(res, 400, { error: { description: "The id provided does not exist" } });
      if (req.method === "POST" && subPath[2] === "/cancel") sub.status = "cancelled";
      if (req.method === "PATCH" && !subPath[2]) {
        // A plan change (schedule_change_at now or cycle_end): only active subscriptions can change.
        const b = JSON.parse(raw) as { plan_id?: string };
        const plan = b.plan_id ? plans.get(b.plan_id) : undefined;
        if (!plan) return json(res, 400, { error: { description: "The id provided does not exist" } });
        if (sub.status !== "active") return json(res, 400, { error: { description: "Subscription cannot be updated in its current state" } });
        sub.planId = b.plan_id!;
        sub.amount = plan.amount;
      }
      return json(res, 200, { id: sub.id, entity: "subscription", plan_id: sub.planId, status: sub.status, start_at: sub.startAt, paid_count: sub.payments.length });
    }
    const pay = /^\/v1\/payments\/(pay_\w+)$/.exec(path);
    if (req.method === "GET" && pay) {
      const sub = [...subs.values()].find((x) => x.payments.includes(pay[1]!));
      if (sub) return json(res, 200, { id: pay[1], status: "captured", amount: sub.amount, currency: sub.currency, method: "upi" });
      const w = [...windows.values()].find((x) => x.paymentId === pay[1]);
      if (w) return json(res, 200, { id: pay[1], order_id: w.ref, status: "captured", amount: w.amount, currency: w.currency, method: "upi" });
      const l = [...links.values()].find((x) => x.paymentId === pay[1]);
      return json(res, l ? 200 : 404, l ? { id: pay[1], status: "captured", amount: l.amount, currency: l.currency, method: "upi" } : { error: { description: "not found" } });
    }
    const refund = /^\/v1\/payments\/(pay_\w+)\/refund$/.exec(path);
    if (req.method === "POST" && refund) {
      const l = [...links.values(), ...windows.values()].find((x) => x.paymentId === refund[1]);
      if (!l) return json(res, 400, { error: { description: "The id provided does not exist" } });
      const b = JSON.parse(raw) as { amount?: number; notes?: Record<string, string> };
      return json(res, 200, { id: `rfnd_${randomBytes(7).toString("hex")}`, entity: "refund", payment_id: refund[1], amount: b.amount ?? l.amount, currency: l.currency, notes: b.notes ?? {}, status: "processed" });
    }
    return json(res, 400, { error: { description: `mock razorpay: ${req.method} ${path} isn't implemented` } });
  }

  /** Cashfree PG (sandbox): the secret "wrong" is refused; amounts are in rupees. */
  function cashfree(req: IncomingMessage, res: ServerResponse, path: string, raw: string) {
    const secret = String(req.headers["x-client-secret"] ?? "");
    if (!secret || secret === "wrong" || !req.headers["x-client-id"]) return json(res, 401, { message: "authentication Failed", code: "request_failed", type: "authentication_error" });
    if (req.headers["x-api-version"] !== "2023-08-01") return json(res, 400, { message: "x-api-version missing", type: "invalid_request_error" });
    if (req.method === "POST" && path === "/pg/links") {
      const b = JSON.parse(raw) as { link_id: string; link_amount: number; link_currency: string; link_purpose: string; customer_details: { customer_phone?: string }; link_meta: { return_url: string } };
      if (!b.customer_details?.customer_phone) return json(res, 400, { message: "customer_details.customer_phone : is missing in the request", type: "invalid_request_error" });
      if (cfLinks.has(b.link_id)) return json(res, 409, { message: "link_id already exists", type: "invalid_request_error" });
      cfLinks.set(b.link_id, { id: b.link_id, amount: b.link_amount, currency: b.link_currency, returnUrl: b.link_meta.return_url, purpose: b.link_purpose, phone: b.customer_details.customer_phone, status: "ACTIVE", orderId: null });
      return json(res, 200, { cf_link_id: Date.now(), link_id: b.link_id, link_status: "ACTIVE", link_amount: b.link_amount, link_currency: b.link_currency, link_url: `${publicUrl}/cf/${b.link_id}` });
    }
    const link = /^\/pg\/links\/([\w-]+)(\/orders)?$/.exec(path);
    if (req.method === "GET" && link) {
      const l = cfLinks.get(link[1]!);
      if (!l) return json(res, 404, { message: "link does not exist", code: "link_not_found", type: "invalid_request_error" });
      if (link[2]) return json(res, 200, l.orderId ? [{ order_id: l.orderId, order_status: "PAID", order_amount: l.amount }] : []);
      return json(res, 200, { link_id: l.id, link_status: l.status, link_amount: l.amount, link_amount_paid: l.status === "PAID" ? l.amount : 0, link_currency: l.currency });
    }
    if (req.method === "POST" && path === "/pg/orders") {
      const b = JSON.parse(raw) as { order_id: string; order_amount: number; order_currency: string; customer_details: { customer_phone?: string } };
      if (!b.customer_details?.customer_phone) return json(res, 400, { message: "customer_details.customer_phone : is missing in the request", type: "invalid_request_error" });
      openWindow({ gateway: "cashfree", ref: b.order_id, amount: Math.round(b.order_amount * 100), currency: b.order_currency, secret, page: "" });
      return json(res, 200, { order_id: b.order_id, order_status: "ACTIVE", payment_session_id: `session_${b.order_id}` });
    }
    const order = /^\/pg\/orders\/(asr_\w+)$/.exec(path);
    if (req.method === "GET" && order) {
      const w = windows.get(order[1]!);
      if (!w) return json(res, 404, { message: "Order Reference Id does not exist", type: "invalid_request_error" });
      return json(res, 200, { order_id: w.ref, order_status: w.paymentId ? "PAID" : "ACTIVE", order_amount: w.amount / 100, payment_session_id: `session_${w.ref}` });
    }
    const refund = /^\/pg\/orders\/([\w-]+)\/refunds$/.exec(path);
    if (req.method === "POST" && refund) {
      const b = JSON.parse(raw) as { refund_amount: number; refund_id: string };
      return json(res, 200, { cf_refund_id: Date.now(), refund_id: b.refund_id, order_id: refund[1], refund_amount: b.refund_amount, refund_status: "SUCCESS" });
    }
    return json(res, 400, { message: `mock cashfree: ${req.method} ${path} isn't implemented` });
  }

  /** Instamojo (test): client credentials, payment requests. */
  function instamojo(req: IncomingMessage, res: ServerResponse, path: string, raw: string) {
    if (req.method === "POST" && path === "/oauth2/token/") {
      const b = new URLSearchParams(raw);
      if (b.get("grant_type") !== "client_credentials" || !b.get("client_id") || b.get("client_secret") === "wrong") return json(res, 401, { error: "invalid_client" });
      return json(res, 200, { access_token: `imtok_${randomBytes(6).toString("hex")}`, token_type: "Bearer", expires_in: 36000, scope: "read write" });
    }
    if (!/^Bearer imtok_/.test(String(req.headers.authorization ?? ""))) return json(res, 401, { success: false, message: "Authentication credentials were not provided." });
    if (req.method === "POST" && path === "/v2/payment_requests/") {
      const id = randomBytes(16).toString("hex");
      const amount = new URLSearchParams(raw).get("amount");
      openWindow({ gateway: "instamojo", ref: id, amount: Math.round(Number(amount) * 100), currency: "INR", secret: "", page: `${publicUrl}/im/${id}` });
      return json(res, 201, { id, status: "Pending", longurl: `${publicUrl}/im/${id}`, amount });
    }
    const payment = /^\/v2\/payments\/(MOJO\w+)\/$/.exec(path);
    if (req.method === "GET" && payment) return json(res, 200, { id: payment[1], status: [...windows.values()].some((x) => x.paymentId === payment[1]) });
    const request = /^\/v2\/payment_requests\/(\w+)\/$/.exec(path);
    const w = request && windows.get(request[1]!);
    if (req.method === "GET" && w)
      return json(res, 200, { id: w.ref, status: w.paymentId ? "Completed" : "Pending", longurl: w.page, amount: (w.amount / 100).toFixed(2), payments: w.paymentId ? [`https://test.instamojo.com/v2/payments/${w.paymentId}/`] : [] });
    return json(res, 400, { success: false, message: `mock instamojo: ${req.method} ${path} isn't implemented` });
  }

  /** PayPal (sandbox): tokens, orders approved by the buyer and captured by the app, refunds, webhooks. */
  function paypal(req: IncomingMessage, res: ServerResponse, path: string, raw: string) {
    if (path === "/v1/oauth2/token") {
      const secret = basicSecret(req);
      return !secret || secret.startsWith("wrong") ? json(res, 401, { error: "invalid_client", error_description: "Client Authentication failed" }) : json(res, 200, { access_token: "pptok_e2e", token_type: "Bearer", expires_in: 32400 });
    }
    if (req.headers.authorization !== "Bearer pptok_e2e") return json(res, 401, { name: "AUTHENTICATION_FAILURE" });
    if (path === "/v1/notifications/webhooks") return req.method === "GET" ? json(res, 200, { webhooks: [] }) : json(res, 201, { id: "WHE2E0000000001" });
    const refuse = (status: number, issue: string) => json(res, status, { name: "UNPROCESSABLE_ENTITY", details: [{ issue, description: issue }] });
    const show = (o: PayPalOrder) =>
      json(res, 200, {
        id: o.id,
        status: o.captured ? "COMPLETED" : o.approved ? "APPROVED" : "PAYER_ACTION_REQUIRED",
        create_time: o.at,
        update_time: o.at,
        purchase_units: [{ ...o.unit, ...(o.captured ? { payments: { captures: [{ id: `CAP${o.id}`, status: "COMPLETED", amount: o.unit.amount, custom_id: o.unit.custom_id }] } } : {}) }],
        links: [{ rel: "payer-action", href: `https://www.sandbox.paypal.com/checkoutnow?token=${o.id}` }],
      });
    if (req.method === "POST" && path === "/v2/checkout/orders") {
      const b = JSON.parse(raw) as { purchase_units: PayPalOrder["unit"][]; payment_source: { paypal: { experience_context: { return_url: string } } } };
      if (b.purchase_units[0]!.amount.currency_code === "INR") return refuse(422, "CURRENCY_NOT_SUPPORTED");
      const o: PayPalOrder = { id: randomBytes(8).toString("hex").toUpperCase(), unit: b.purchase_units[0]!, returnUrl: b.payment_source.paypal.experience_context.return_url, approved: false, captured: false, at: new Date().toISOString() };
      ppOrders.set(o.id, o);
      return show(o);
    }
    const order = /^\/v2\/checkout\/orders\/(\w+)(\/capture)?$/.exec(path);
    if (order) {
      const o = ppOrders.get(order[1]!);
      if (!o) return refuse(404, "INVALID_RESOURCE_ID");
      if (order[2]) {
        if (o.captured) return refuse(422, "ORDER_ALREADY_CAPTURED");
        if (!o.approved) return refuse(422, "ORDER_NOT_APPROVED");
        o.captured = true;
      }
      return show(o);
    }
    if (/^\/v2\/payments\/captures\/CAP\w+\/refund$/.test(path)) return json(res, 201, { id: `REF${randomBytes(6).toString("hex")}`, status: "COMPLETED" });
    return json(res, 400, { message: `mock paypal: ${req.method} ${path} isn't implemented` });
  }

  /** Stripe (test): the key check, embedded checkout sessions and their hosted stand-ins (`/stripe/<id>`). */
  function stripe(req: IncomingMessage, res: ServerResponse, path: string, raw: string) {
    if (!/^Bearer sk_test_/.test(String(req.headers.authorization ?? ""))) return json(res, 401, { error: { message: "Invalid API Key provided" } });
    if (path === "/v1/balance") return json(res, 200, { object: "balance" });
    if (req.method === "POST" && path === "/v1/checkout/sessions") {
      const b = new URLSearchParams(raw);
      const id = `cs_test_${randomBytes(9).toString("hex")}`;
      const embedded = b.get("ui_mode") === "embedded";
      openWindow({ gateway: "stripe", ref: id, amount: Number(b.get("line_items[0][price_data][unit_amount]")), currency: "USD", secret: "", page: b.get("return_url") ?? b.get("success_url") ?? "" });
      return json(res, 200, embedded ? { id, ui_mode: "embedded", client_secret: `${id}_secret_e2e` } : { id, url: `${publicUrl}/stripe/${id}` });
    }
    const session = /^\/v1\/checkout\/sessions\/(cs_test_[0-9a-f]+)(\/expire)?$/.exec(path);
    const w = session && windows.get(session[1]!);
    if (w) return json(res, 200, { id: w.ref, status: w.paymentId ? "complete" : session[2] ? "expired" : "open", ui_mode: "embedded", client_secret: `${w.ref}_secret_e2e`, payment_status: w.paymentId ? "paid" : "unpaid", payment_intent: w.paymentId, amount_total: w.amount });
    return json(res, 400, { error: { message: `mock stripe: ${req.method} ${path} isn't implemented` } });
  }

  /** PayU (test): postservice commands; the salt "wrong" makes every hash fail. */
  function payu(req: IncomingMessage, res: ServerResponse, path: string, raw: string) {
    if (req.method !== "POST" || path !== "/merchant/postservice.php") return json(res, 404, { status: 0, msg: "Not found" });
    const b = new URLSearchParams(raw);
    if (!b.get("key") || !b.get("hash") || b.get("key") === "wrong") return json(res, 200, { status: 0, msg: "Invalid Hash." });
    if (b.get("command") === "verify_payment") {
      const txnid = b.get("var1") ?? "";
      // Paid in the Bolt window (the app never tells PayU about a transaction before that).
      const w = windows.get(txnid);
      if (w) return json(res, 200, { status: 1, msg: "1 out of 1 Transactions Fetched Successfully", transaction_details: { [txnid]: { mihpayid: w.paymentId, status: w.paymentId ? "success" : "failure", amt: (w.amount / 100).toFixed(2) } } });
      return json(res, 200, { status: 0, msg: "0 out of 1 Transactions Fetched Successfully", transaction_details: { [txnid]: { mihpayid: "Not Found", status: "Not Found" } } });
    }
    return json(res, 200, { status: 0, msg: `mock payu: ${b.get("command")} isn't implemented` });
  }

  async function aws(req: IncomingMessage, res: ServerResponse, host: string, path: string, raw: string) {
    if (/^sns\./.test(host) && path.endsWith(".pem")) {
      res.writeHead(200, { "content-type": "application/x-pem-file" });
      return res.end(sns.cert);
    }
    if (/^sns\./.test(host)) return json(res, 200, {}); // subscription confirmations
    if (/^sts\./.test(host)) {
      res.writeHead(200, { "content-type": "text/xml" });
      return res.end("<GetCallerIdentityResponse><GetCallerIdentityResult><Account>123456789012</Account></GetCallerIdentityResult></GetCallerIdentityResponse>");
    }
    if (/^email\./.test(host)) {
      if (req.method === "POST" && path === "/v2/email/outbound-emails") return json(res, 200, { MessageId: `0109e2e-${randomBytes(8).toString("hex")}-000000` });
      // Identities, tenants, configuration sets: accept everything.
      return json(res, 200, { IdentityType: "DOMAIN", VerifiedForSendingStatus: true, DkimAttributes: { Status: "SUCCESS", Tokens: ["a", "b", "c"] } });
    }
    return json(res, 404, { message: `mock aws: ${host}${path}` });
  }

  /** The Build with AI script (see the header): the tool call a person's message asks for, or null after a tool result. */
  function buildScript(asked: string, priorToolResults: string[]): { name: string; args: Record<string, unknown> } {
    if (/headline/i.test(asked)) {
      // The page this build made: the id at the start of create_website_page's result.
      const made = priorToolResults.find((t) => /^\{"id":"[0-9a-f-]{36}"/.test(t));
      const pageId = made ? /^\{"id":"([0-9a-f-]{36})"/.exec(made)![1] : "00000000-0000-4000-8000-000000000000";
      return { name: "edit_page_html", args: { page_id: pageId, edits: [{ find: "Morning yoga in Bandra", replace: "Evening yoga in Bandra" }] } };
    }
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Sunrise Yoga</title></head><body>
<h1>Morning yoga in Bandra</h1><p>A free trial class, Saturday at 7am.</p>
<form data-asr-form="auto" data-asr-form-name="Yoga trial">
<input name="first_name" placeholder="First name" required><input name="email" type="email" placeholder="Email" required>
<button type="submit">Book my free class</button><div data-asr-success hidden>See you on the mat!</div>
</form></body></html>`;
    return { name: "create_website_page", args: { title: "Sunrise Yoga", slug: "sunrise-yoga", html } };
  }

  /** Anthropic's streamed Messages API, scripted for the Build with AI test (see the header). */
  function anthropicChat(req: IncomingMessage, res: ServerResponse, path: string, raw: string) {
    if (req.method !== "POST" || path !== "/v1/messages") return json(res, 404, { type: "error", error: { type: "not_found_error", message: `mock: ${path}` } });
    type Block = { type: string; text?: string; content?: unknown; is_error?: boolean };
    const body = JSON.parse(raw) as { model: string; stream?: boolean; messages: { role: string; content: string | Block[] }[] };
    // A form's AI answer check (spec 358): one JSON answer. "asdf" answers are turned down, unless the team's
    // corrections say it's a real name; it takes a moment.
    const check = typeof body.messages[0]?.content === "string" && /^Form: [\s\S]*\n\nAnswers \(JSON\):\n(\[[\s\S]*\])$/.exec(body.messages[0].content);
    if (!body.stream && check) {
      const bad = (JSON.parse(check[1]!) as { number: number; answer: string }[]).filter((a) => /asdf/i.test(a.answer) && !/"right_call":"good applicant","why":"[^"]*ASDF/.test(body.messages[0]!.content as string));
      const text = JSON.stringify({ qualified: !bad.length, problems: bad.map((a) => ({ question: a.number, reason: "Please describe your business properly." })) });
      const answer = { id: "msg_e2e_check", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 400, output_tokens: 40 } };
      return void setTimeout(() => json(res, 200, answer), 1200);
    }
    const blocks = (c: string | Block[]) => (typeof c === "string" ? [{ type: "text", text: c }] : c);
    const last = body.messages.at(-1)!;
    const lastBlocks = blocks(last.content);
    const results = body.messages.flatMap((m) => blocks(m.content)).filter((b) => b.type === "tool_result").map((b) => (typeof b.content === "string" ? b.content : ""));
    const events: [string, unknown][] = [];
    const n = body.messages.length;
    events.push(["message_start", { type: "message_start", message: { id: `msg_e2e_${n}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1500, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }]);
    // Thinking first, as Claude's newer models answer (display omitted: empty text, a signature).
    events.push(["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } }]);
    events.push(["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: `sig-e2e-${n}` } }]);
    events.push(["content_block_stop", { type: "content_block_stop", index: 0 }]);
    let stop = "end_turn";
    if (lastBlocks.some((b) => b.type === "tool_result")) {
      const failed = lastBlocks.find((b) => b.type === "tool_result" && b.is_error);
      const reply = failed ? `That didn't work: ${String(failed.content).slice(0, 200)}` : "Done. Have a look at the preview.";
      events.push(["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }]);
      for (const part of reply.match(/.{1,12}/g) ?? []) events.push(["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: part } }]);
      events.push(["content_block_stop", { type: "content_block_stop", index: 1 }]);
    } else {
      const asked = lastBlocks.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
      const call = buildScript(asked, results);
      events.push(["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }]);
      events.push(["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "On it. " } }]);
      events.push(["content_block_stop", { type: "content_block_stop", index: 1 }]);
      events.push(["content_block_start", { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: `toolu_e2e_${n}`, name: call.name, input: {} } }]);
      const input = JSON.stringify(call.args);
      for (let i = 0; i < input.length; i += 400) events.push(["content_block_delta", { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: input.slice(i, i + 400) } }]);
      events.push(["content_block_stop", { type: "content_block_stop", index: 2 }]);
      stop = "tool_use";
    }
    events.push(["message_delta", { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 90 } }]);
    events.push(["message_stop", { type: "message_stop" }]);
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(""));
  }

  /** A whole funnel (spec 232): the next tool call of a "masterclass funnel" message, from the results so far in this
   * turn (null when it's built). Ids come from the earlier results: the funnel, the form, then each page. */
  function funnelScript(done: string[]): { name: string; args: Record<string, unknown> } | null {
    const id = (i: number) => /"id":"([0-9a-f-]{36})"/.exec(done[i] ?? "")?.[1] ?? "00000000-0000-4000-8000-000000000000";
    const page = (title: string, body: string) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
    const steps: (() => { name: string; args: Record<string, unknown> })[] = [
      () => ({ name: "create_funnel_from_template", args: { type: "blank", name: "Free masterclass" } }),
      () => ({ name: "create_form", args: { name: "Masterclass registration", funnel_id: id(0), fields: [{ kind: "first_name", required: true }, { kind: "email", required: true }] } }),
      () => ({
        name: "create_website_page",
        args: {
          title: "Masterclass opt-in",
          slug: "masterclass",
          html: page("Free masterclass", `<h1>Grow your coaching business</h1><p>Free masterclass, Saturday 7 PM.</p>
<form data-asr-form="${id(1)}"><input name="first_name" aria-label="First name" required><input name="email" type="email" aria-label="Email" required>
<div data-asr-error=""></div><button type="submit">Save my seat</button><div data-asr-success hidden>Saved!</div></form>`),
        },
      }),
      () => ({ name: "add_funnel_step", args: { funnel_id: id(0), page_id: id(2), page_type: "optin", name: "Opt-in" } }),
      () => ({
        name: "create_website_page",
        args: { title: "Masterclass thank you", slug: "masterclass-thanks", html: page("You're in", `<h1>You're in, <span data-asr-contact="first_name">there</span>!</h1><p><a href="https://chat.whatsapp.com/e2eGroup">Join the WhatsApp group</a></p>`) },
      }),
      () => ({ name: "add_funnel_step", args: { funnel_id: id(0), page_id: id(4), page_type: "thank_you", name: "Thank you" } }),
      () => ({ name: "create_website_page", args: { title: "Masterclass replay", slug: "masterclass-replay", html: page("Replay", `<h1>Watch the replay</h1><p>The Coaching Growth Program, ₹4,999.</p>`) } }),
      () => ({ name: "add_funnel_step", args: { funnel_id: id(0), page_id: id(6), page_type: "sales", name: "Replay sales page" } }),
    ];
    return done.length < steps.length ? steps[done.length]!() : null;
  }

  /** A strategy call funnel (spec 234): a custom booking page with the calendar named in the message (booking.js),
   * then the booked page. */
  function callFunnelScript(done: string[], calendarId: string): { name: string; args: Record<string, unknown> } | null {
    const id = (i: number) => /"id":"([0-9a-f-]{36})"/.exec(done[i] ?? "")?.[1] ?? "00000000-0000-4000-8000-000000000000";
    const page = (title: string, body: string) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
    const steps: (() => { name: string; args: Record<string, unknown> })[] = [
      () => ({ name: "create_funnel_from_template", args: { type: "blank", name: "Strategy call" } }),
      () => ({
        name: "create_website_page",
        args: {
          title: "Book a strategy call",
          slug: "strategy-call",
          html: page("Book a call", `<h1>Pick a time for your strategy call</h1>
<form data-asr-booking="${calendarId}"><div data-asr-slots></div>
<input name="name" aria-label="Your name" required><input name="email" type="email" aria-label="Your email" required>
<div data-asr-error=""></div><button type="submit">Book my call</button><div data-asr-success hidden>Booked!</div></form>`),
        },
      }),
      () => ({ name: "add_funnel_step", args: { funnel_id: id(0), page_id: id(1), page_type: "booking", name: "Book a call" } }),
      () => ({ name: "create_website_page", args: { title: "Call booked", slug: "strategy-call-booked", html: page("Booked", `<h1>Your call is booked, <span data-asr-contact="first_name">there</span>!</h1>`) } }),
      () => ({ name: "add_funnel_step", args: { funnel_id: id(0), page_id: id(3), page_type: "thank_you", name: "Booked" } }),
    ];
    return done.length < steps.length ? steps[done.length]!() : null;
  }

  /** A small website (spec 235): the website, two custom HTML pages with the same menu, both put in the site. */
  function websiteScript(done: string[]): { name: string; args: Record<string, unknown> } | null {
    const id = (i: number) => /"id":"([0-9a-f-]{36})"/.exec(done[i] ?? "")?.[1] ?? "00000000-0000-4000-8000-000000000000";
    const nav = `<nav><a href="smile-home">Home</a> <a href="smile-about">About us</a></nav>`;
    const page = (title: string, body: string) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${nav}${body}</body></html>`;
    const steps: (() => { name: string; args: Record<string, unknown> })[] = [
      () => ({ name: "create_website", args: { name: "Smile Dental" } }),
      () => ({ name: "create_website_page", args: { title: "Home", slug: "smile-home", html: page("Smile Dental", `<h1>Gentle dental care in Pune</h1>`) } }),
      () => ({ name: "create_website_page", args: { title: "About us", slug: "smile-about", html: page("About us", `<h1>Meet Dr. Mehta</h1>`) } }),
      () => ({ name: "add_page_to_website", args: { website_id: id(0), page_ids: [id(1), id(2)] } }),
    ];
    return done.length < steps.length ? steps[done.length]!() : null;
  }

  /** OpenAI's streamed chat completions, scripted for the Build with AI test (see the header). */
  const busyFailures = new Map<string, number>();
  function openAiChat(req: IncomingMessage, res: ServerResponse, path: string, raw: string) {
    if (req.method !== "POST" || path !== "/v1/chat/completions") return json(res, 200, { object: "list", data: [] });
    const body = JSON.parse(raw) as { model: string; messages: { role: string; content?: unknown }[] };
    const text = (c: unknown) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => (p as { text?: string }).text ?? "").join("") : "");
    const last = body.messages.at(-1)!;
    // "(provider busy)" in the person's message: the first two answers (the SDK's request and its one retry) are 503s,
    // so the builder shows the error and "Try again" goes on with the saved message.
    if (last.role === "user" && text(last.content).includes("(provider busy)")) {
      const key = text(last.content);
      const failed = busyFailures.get(key) ?? 0;
      if (failed < 2) {
        busyFailures.set(key, failed + 1);
        return json(res, 503, { error: { message: "The server is overloaded.", type: "server_error" } });
      }
    }
    const chunk = (delta: Record<string, unknown>, finish: string | null = null) => ({ id: "chatcmpl-e2e", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] });
    const out: unknown[] = [];
    const say = (reply: string) => {
      for (const part of reply.match(/.{1,12}/g) ?? []) out.push(chunk({ role: "assistant", content: part }));
      out.push(chunk({}, "stop"));
    };
    const callTool = (call: { name: string; args: Record<string, unknown> }, note = "On it. ") => {
      out.push(chunk({ role: "assistant", content: note }));
      out.push(chunk({ tool_calls: [{ index: 0, id: `call_${randomBytes(4).toString("hex")}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] }));
      out.push(chunk({}, "tool_calls"));
    };
    const results = body.messages.filter((m) => m.role === "tool").map((m) => text(m.content));
    // This turn: the person's latest message and the tool results after it.
    const asked = body.messages.map((m) => m.role).lastIndexOf("user");
    const askedText = text(body.messages[asked]?.content);
    const turnResults = body.messages.slice(asked + 1).filter((m) => m.role === "tool").map((m) => text(m.content));
    // The build made a website (its first tool call was create_website): publishing it is publish_website.
    const madeSite = JSON.stringify(body.messages).includes('"name":"create_website"');
    if (body.model.startsWith("sarvam")) {
      if (last.role === "tool") say(text(last.content).startsWith("The call") ? "" : "आपका review हर Monday चार बजे है. और कुछ?");
      else if (askedText.includes("bye")) callTool({ name: "end_call", args: {} }, "Bye, ध्यान रखिए!");
      else callTool({ name: "search_knowledge", args: { query: "review" } }, "एक second. ");
    } else if (last.role === "tool" && text(last.content).startsWith("Error")) say("That didn't work: " + text(last.content).slice(0, 200));
    else if (/masterclass funnel/i.test(askedText)) {
      const next = funnelScript(turnResults);
      if (next) callTool(next, turnResults.length ? "Next step. " : "On it. ");
      else say("Done. Have a look at the preview.");
    } else if (/strategy call funnel for calendar ([0-9a-f-]{36})/i.test(askedText)) {
      const next = callFunnelScript(turnResults, /calendar ([0-9a-f-]{36})/i.exec(askedText)![1]!);
      if (next) callTool(next, turnResults.length ? "Next step. " : "On it. ");
      else say("Done. Have a look at the preview.");
    } else if (/dental website/i.test(askedText)) {
      const next = websiteScript(turnResults);
      if (next) callTool(next, turnResults.length ? "Next page. " : "On it. ");
      else say("Done. Have a look at the preview.");
    } else if (/Make the home page warmer\./.test(askedText)) {
      // An edit build started from the website's "Edit with AI": its context lists the site's pages.
      const home = /"Home" page_id ([0-9a-f-]{36})/.exec(askedText)?.[1] ?? "00000000-0000-4000-8000-000000000000";
      if (turnResults.length) say("Done. Have a look at the preview.");
      else callTool({ name: "edit_page_html", args: { page_id: home, edits: [{ find: "Gentle dental care in Pune", replace: "Gentle, unhurried dental care in Pune" }] } });
    } else if (/Make this heading friendlier\./.test(askedText)) {
      // The page builder's AI chat (spec 236): "Ask AI" on a block sends it as the selection, with its node_id.
      const sel = /selected one element in the preview: .*?page_id ([0-9a-f-]{36}).*?node_id ([^\s,.\]]+)/.exec(askedText);
      if (turnResults.length) say("Done. The heading is friendlier now.");
      else if (!sel) say("Which block should I change?");
      else callTool({ name: "update_node", args: { page_id: sel[1], node_id: sel[2], props: { text: "Come on in, friend" } } });
    } else if (/Add a thank-you page\./.test(askedText)) {
      // A builder-blocks build makes a page with ready sections (spec 238): it is stored as a page tree right away.
      const hero = { type: "hero", eyebrow: null, heading: "Thank you for joining", subheading: "Your first class details are on the way.", ctaLabel: "See the schedule", ctaHref: "#schedule", secondaryCtaLabel: null, secondaryCtaHref: null, imageUrl: null, align: "center" };
      if (turnResults.length) say("Done. The thank-you page is ready.");
      else callTool({ name: "create_page", args: { title: "Thank you", page: { theme: { primaryColor: "#2f6f4f", style: "light", font: "sans" }, seo: { title: "Thank you", description: "Thanks for joining" }, sections: [hero] } } });
    } else if (/Make the page green\./.test(askedText)) {
      // A builder-blocks build changes the page's look with set_page_look (spec 238): update_page isn't offered on tree pages.
      const target = /Building: page[^(]*\(id ([0-9a-f-]{36})\)/.exec(askedText)?.[1] ?? "00000000-0000-4000-8000-000000000000";
      if (turnResults.length) say("Done. The page is green now.");
      else callTool({ name: "set_page_look", args: { page_id: target, primary_color: "#16a34a" } });
    } else if (/Build a builder-blocks lead magnet funnel\./.test(askedText)) {
      // A builder-blocks funnel from a template (spec 239): its opt-in and thank-you pages are section pages.
      if (turnResults.length) say("Done. The funnel is ready.");
      else callTool({ name: "create_funnel_from_template", args: { type: "lead_gen", name: "Yoga guide funnel" } });
    } else if (/Make the whole funnel green\./.test(askedText)) {
      // The whole funnel's look in one call (spec 239), with each page's draft before kept for Undo.
      const funnel = /Building: funnel[^(]*\(id ([0-9a-f-]{36})\)/.exec(askedText)?.[1] ?? "00000000-0000-4000-8000-000000000000";
      if (turnResults.length) say("Done. The whole funnel is green now.");
      else callTool({ name: "set_funnel_look", args: { funnel_id: funnel, primary_color: "#16a34a" } });
    } else if (/Make this part friendlier\./.test(askedText)) {
      // The HTML editor's AI panel (spec 237): the element picked with Find in code comes with its HTML.
      const pageId = /selected one element in the preview: .*?page_id ([0-9a-f-]{36})/.exec(askedText)?.[1];
      const inner = /Its current HTML:\n<[^>]+>([^<]+)</.exec(askedText)?.[1];
      if (turnResults.length) say("Done. That part is friendlier now.");
      else if (!pageId || !inner) say("Which part should I change?");
      else callTool({ name: "edit_page_html", args: { page_id: pageId, edits: [{ find: inner, replace: "Come in, we're glad you're here" }] } });
    } else if (/Publish it\.\s*$/.test(askedText)) say(madeSite ? "This will make the Smile Dental website live: Home and About us. Shall I publish it?" : "This will make the Free masterclass funnel live: Opt-in, Thank you and Replay sales page, and switch on its form. Shall I publish it?");
    else if (/Yes, publish\.\s*$/.test(askedText)) {
      const first = /"id":"([0-9a-f-]{36})"/.exec(results[0] ?? "")?.[1];
      if (turnResults.length) say("It's live.");
      else if (madeSite) callTool({ name: "publish_website", args: { website_id: first, person_confirmed: true } }, "Publishing. ");
      else callTool({ name: "publish_funnel", args: { funnel_id: first, person_confirmed: true } }, "Publishing. ");
    } else if (last.role === "tool") say("Done. Have a look at the preview.");
    else callTool(buildScript(text(last.content), results));
    out.push({ id: "chatcmpl-e2e", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: body.model, choices: [], usage: { prompt_tokens: 1200, completion_tokens: 80, total_tokens: 1280 } });
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(out.map((o) => `data: ${JSON.stringify(o)}\n\n`).join("") + "data: [DONE]\n\n");
  }

  /** WhatsApp message templates by business account (agencies' own numbers for sign-in codes). */
  const waTemplates = new Map<string, { id: string; name: string; language: string; category: string; status: string; components: unknown }[]>();

  /** Facebook's Graph API: just enough for connecting a Page, publishing to it, and Conversions API events. */
  function graph(req: IncomingMessage, res: ServerResponse, path: string, query: URLSearchParams, raw: string) {
    const p = path.replace(/^\/v\d+\.\d+/, "");
    // Login and publishing post form bodies; the Conversions API posts JSON (the token inside it).
    const body = req.method === "POST" && raw.trimStart().startsWith("{") ? (JSON.parse(raw) as Record<string, unknown>) : null;
    const params = body ? new URLSearchParams(typeof body.access_token === "string" ? { access_token: body.access_token } : {}) : req.method === "POST" ? new URLSearchParams(raw) : query;
    if (p === "/oauth/access_token") {
      if (params.get("client_secret") !== "e2e-social-secret") return json(res, 400, { error: { message: "Error validating client secret.", code: 1 } });
      return json(res, 200, { access_token: params.get("grant_type") === "fb_exchange_token" ? "e2e-long-user-token" : "e2e-short-user-token", token_type: "bearer" });
    }
    // An agency's own WhatsApp account for sign-in codes (343-agency-otp.spec.ts), any id with this token: its number,
    // and the templates it submitted. POST /__mock/wa-template { waba, status } is Meta's review.
    if (/^Bearer e2e-agency-wa-token/.test(req.headers.authorization ?? "")) {
      const [, id = "", edge] = p.split("/");
      if (edge === "phone_numbers") return json(res, 200, { data: [{ id: `${id}1`, display_phone_number: "+91 90000 12345", verified_name: "E2E Agency", platform_type: "CLOUD_API" }] });
      if (edge === "message_templates" && req.method === "GET") return json(res, 200, { data: waTemplates.get(id) ?? [] });
      if (edge === "message_templates" && body) {
        const made = { id: randomBytes(6).toString("hex"), name: String(body.name), language: String(body.language), category: String(body.category), status: "PENDING", components: body.components };
        waTemplates.set(id, [...(waTemplates.get(id) ?? []), made]);
        return json(res, 200, { id: made.id, status: made.status, category: made.category });
      }
      if (edge === "messages") return json(res, 200, { messages: [{ id: `wamid.${randomBytes(8).toString("hex")}` }] });
      return json(res, 200, { id, is_on_biz_app: false, platform_type: "CLOUD_API" });
    }
    // WhatsApp Cloud API: every message is taken (the token goes in the Authorization header).
    if (req.method === "POST" && /^\/\w+\/messages$/.test(p) && body?.messaging_product === "whatsapp") {
      if (req.headers.authorization !== "Bearer e2e-wa-token") return json(res, 401, { error: { message: "Invalid OAuth access token.", code: 190 } });
      return json(res, 200, { messages: [{ id: `wamid.${randomBytes(8).toString("hex")}` }] });
    }
    if (!params.get("access_token")) return json(res, 400, { error: { message: "An access token is required.", code: 104 } });
    if (p === "/me") return json(res, 200, { id: "100200300" });
    if (p === "/me/accounts") {
      return json(res, 200, { data: [{ id: GRAPH_PAGE_ID, name: "E2E Clinic", access_token: "e2e-page-token", picture: { data: { url: "https://e2e.test/page.png" } } }] });
    }
    const m = /^\/([\w-]+)(?:\/(\w+))?$/.exec(p);
    if (m && req.method === "POST") {
      const [, id, edge] = m;
      if (edge === "subscribed_apps") return json(res, 200, { success: true });
      if (edge === "events") {
        // Conversions API. "e2e-bad-token-0123456789" is refused the way Meta refuses an expired or revoked token.
        if (params.get("access_token") === "e2e-bad-token-0123456789") return json(res, 400, { error: { message: "Error validating access token: Session has expired. e2e-bad-token-0123456789", code: 190, fbtrace_id: "e2eTrace" } });
        return json(res, 200, { events_received: Array.isArray(body?.data) ? body.data.length : 0, messages: [], fbtrace_id: "e2eTrace" });
      }
      if (edge === "feed" || edge === "comments") return json(res, 200, { id: `${id}_${randomBytes(5).toString("hex")}` });
      if (edge === "photos") {
        const photo = randomBytes(5).toString("hex");
        return json(res, 200, { id: photo, post_id: `${id}_${photo}` });
      }
    }
    if (m && !m[2] && req.method === "GET" && params.get("fields") === "permalink_url") return json(res, 200, { id: m[1], permalink_url: `https://www.facebook.com/${m[1]}` });
    if (req.method === "GET") return json(res, 200, { data: [] });
    return json(res, 400, { error: { message: `mock graph: ${req.method} ${p} isn't implemented`, code: 100 } });
  }

  /** Google: OAuth for the calendar connection, the account's email, Calendar free/busy and events. */
  /** Microsoft Clarity's Data Export API: one day of numbers for the token "e2e-clarity-token-0123456789", 401 for any other. */
  function clarity(req: IncomingMessage, res: ServerResponse, path: string) {
    if (path !== "/export-data/api/v1/project-live-insights") return json(res, 404, { error: "not found" });
    if (req.headers.authorization !== "Bearer e2e-clarity-token-0123456789") return json(res, 401, { error: "Unauthorized" });
    const share = (percent: number, subTotal: number) => [{ sessionsCount: "2400", sessionsWithMetricPercentage: percent, subTotal: String(subTotal) }];
    return json(res, 200, [
      { metricName: "Traffic", information: [{ totalSessionCount: "2400", totalBotSessionCount: "12", distantUserCount: "1875", PagesPerSessionPercentage: 2.4 }] },
      { metricName: "ScrollDepth", information: [{ averageScrollDepth: 58.6 }] },
      { metricName: "EngagementTime", information: [{ totalTime: "210", activeTime: "95" }] },
      { metricName: "DeadClickCount", information: share(14.2, 512) },
      { metricName: "RageClickCount", information: share(3.4, 96) },
      { metricName: "QuickbackClick", information: share(8.1, 230) },
      { metricName: "ExcessiveScroll", information: share(1.5, 40) },
      { metricName: "ScriptErrorCount", information: share(0.8, 22) },
      { metricName: "ErrorClickCount", information: share(0.3, 9) },
      { metricName: "PopularPages", information: [{ url: "https://clinic.example/free-masterclass", visitsCount: "1600" }, { url: "https://clinic.example/", visitsCount: "800" }] },
      { metricName: "Device", information: [{ name: "Mobile", sessionsCount: "1900" }, { name: "PC", sessionsCount: "500" }] },
      { metricName: "Browser", information: [{ name: "Chrome", sessionsCount: "2000" }] },
      { metricName: "OS", information: [{ name: "Android", sessionsCount: "1700" }] },
      { metricName: "Country", information: [{ name: "India", sessionsCount: "2300" }] },
    ]);
  }

  function googleApi(req: IncomingMessage, res: ServerResponse, host: string, path: string, raw: string) {
    if (host === "oauth2.googleapis.com" && path === "/token") {
      const p = new URLSearchParams(raw);
      if (p.get("client_id") !== "e2e-google-client" || p.get("client_secret") !== "e2e-google-secret") return json(res, 401, { error: "invalid_client", error_description: "The OAuth client was not found." });
      if (p.get("grant_type") === "authorization_code" && p.get("code") === "e2e-google-code") {
        return json(res, 200, { access_token: "e2e-google-access", refresh_token: "e2e-google-refresh", expires_in: 3599, token_type: "Bearer" });
      }
      if (p.get("grant_type") === "refresh_token" && p.get("refresh_token") === "e2e-google-refresh") return json(res, 200, { access_token: "e2e-google-access", expires_in: 3599, token_type: "Bearer" });
      return json(res, 400, { error: "invalid_grant", error_description: "Bad Request" });
    }
    if (req.headers.authorization !== "Bearer e2e-google-access") return json(res, 401, { error: { code: 401, message: "Request had invalid authentication credentials." } });
    if (host === "openidconnect.googleapis.com" && path === "/v1/userinfo") return json(res, 200, { sub: "1029384756", email: GOOGLE_ACCOUNT, email_verified: true });
    if (host === "www.googleapis.com" && req.method === "POST" && path === "/calendar/v3/freeBusy") return json(res, 200, { kind: "calendar#freeBusy", calendars: { primary: { busy: google.busy } } });
    if (host === "www.googleapis.com" && req.method === "POST" && path === "/calendar/v3/calendars/primary/events") {
      const b = JSON.parse(raw) as { summary?: string; description?: string; start: { dateTime: string }; end: { dateTime: string }; conferenceData?: { createRequest?: unknown }; attendees?: { email: string }[]; transparency?: string };
      const id = `e2e${randomBytes(8).toString("hex")}`;
      const code = randomBytes(5).toString("hex");
      const event: GEvent = { id, status: "confirmed", summary: b.summary, description: b.description, start: b.start, end: b.end, attendees: b.attendees, transparency: b.transparency, hangoutLink: b.conferenceData?.createRequest ? `https://meet.google.com/${code.slice(0, 3)}-${code.slice(3, 7)}-${code.slice(7)}` : undefined };
      google.events.set(id, event);
      return json(res, 200, event);
    }
    const one = host === "www.googleapis.com" ? /^\/calendar\/v3\/calendars\/primary\/events\/([\w-]+)$/.exec(path) : null;
    if (one) {
      const event = google.events.get(one[1]!);
      if (!event) return json(res, 404, { error: { code: 404, message: "Not Found" } });
      if (event.status === "cancelled" && req.method !== "GET") return json(res, 410, { error: { code: 410, message: "Resource has been deleted" } });
      if (req.method === "GET") return json(res, 200, event);
      if (req.method === "PATCH") {
        const b = JSON.parse(raw) as Partial<GEvent>;
        Object.assign(event, b.start ? { start: b.start } : {}, b.end ? { end: b.end } : {});
        return json(res, 200, event);
      }
      if (req.method === "DELETE") {
        event.status = "cancelled";
        res.writeHead(204);
        return res.end();
      }
    }
    return json(res, 400, { error: { code: 400, message: `mock google: ${req.method} ${host}${path} isn't implemented` } });
  }

  /** Composio (Zoom connections): the managed Zoom auth config and connection links. `composioKey: "bad"` makes it reject the key, as it does an invalid COMPOSIO_API_KEY. */
  const composioState = { badKey: false, n: 0 };
  function composio(req: IncomingMessage, res: ServerResponse, path: string, raw: string) {
    if (composioState.badKey || req.headers["x-api-key"] !== "ak_e2e") return json(res, 401, { error: { message: "Invalid API key: ak_**e2e" } });
    if (path === "/api/v3.1/auth_configs" && req.method === "GET") return json(res, 200, { items: [{ id: "ac_zoom_off", status: "DISABLED", is_composio_managed: true }, { id: "ac_zoom_e2e", status: "ENABLED", is_composio_managed: true }] });
    if (path === "/api/v3.1/connected_accounts/link" && req.method === "POST") {
      const b = JSON.parse(raw) as { auth_config_id: string; user_id: string; callback_url?: string };
      if (b.auth_config_id !== "ac_zoom_e2e") return json(res, 400, { error: { message: "Auth config not found or disabled" } });
      const id = `ca_e2e_${++composioState.n}`;
      return json(res, 201, { link_token: "lt", redirect_url: `https://connect.composio.dev/link/${id}`, expires_at: new Date(Date.now() + 600_000).toISOString(), connected_account_id: id });
    }
    return json(res, 404, { error: { message: `mock composio: ${path}` } });
  }

  /** A prospect's website for Prospecting audits (docs/PROSPECTING.md): some things done, some missing. */
  function prospectSite(res: ServerResponse, path: string) {
    if (path === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(`<!doctype html><html lang="en"><head><title>Green Leaf Yoga Studio, Bandra</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head><body>
<h1>Yoga classes in Bandra</h1><img src="/class.jpg"><a href="tel:+919000022222">Call us</a>
<a href="https://www.instagram.com/greenleafyoga">Instagram</a></body></html>`);
    }
    if (path === "/robots.txt") {
      res.writeHead(200, { "content-type": "text/plain" });
      return res.end("User-agent: *\nAllow: /\n");
    }
    res.writeHead(404, { "content-type": "text/html" });
    return res.end("<h1>Not found</h1>");
  }

  // Google Drive for "Import from Google Drive" (tests/311-drive-import.spec.ts sets its files).
  const drive = new FakeDrive([]);
  const driveAnswer = (req: IncomingMessage, res: ServerResponse, host: string, path: string, search: string, raw: string) => {
    const a = drive.handle(`https://${host}${path}${search}`, new Headers(Object.entries(req.headers).map(([k, v]) => [k, String(v)] as [string, string])), new URLSearchParams(raw));
    const body = Buffer.from(a.body ?? "");
    res.writeHead(a.status, { ...a.headers, "content-length": String(body.length) });
    res.end(body);
  };

  let sarvamHeard = 0;
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", publicUrl);
      const bytes = req.method === "GET" || req.method === "HEAD" ? Buffer.alloc(0) : await readBytes(req);
      const raw = bytes.toString("utf8");
      const svc = /^\/svc\/([^/]+)(\/.*)?$/.exec(url.pathname);
      if (svc) {
        const host = svc[1]!;
        const path = svc[2] ?? "/";
        const service = host === "www.clarity.ms"
          ? "clarity"
          : host === "api.neverbounce.com"
          ? "neverbounce"
          : host === "lookups.twilio.com"
          ? "twilio"
          : host === "93.184.216.34" && path.startsWith("/hooks/")
          ? "hooks"
          : host === "fcm.googleapis.com"
          ? "fcm"
          : /\.googleapis\.com$/.test(host)
          ? "google"
          : host === "api.razorpay.com"
            ? "razorpay"
            : host === "api.resend.com"
              ? "resend"
              : host === "api.stripe.com"
                ? "stripe"
                : host === "sandbox.cashfree.com"
                  ? "cashfree"
                  : host === "test.instamojo.com"
                    ? "instamojo"
                    : host === "test.payu.in"
                      ? "payu"
                    : host === "api-m.sandbox.paypal.com"
                      ? "paypal"
                      : /^email\./.test(host)
                        ? "ses"
                        : host === "api.openai.com"
                          ? "openai"
                          : host === "api.anthropic.com"
                            ? "anthropic"
                            : host === "api.groq.com"
                              ? "groq"
                            : host === "api.x.ai"
                              ? "xai"
                              : host.split(".")[0]!;
        recorded.push({
          service,
          method: req.method ?? "GET",
          path: `${path}${url.search}`,
          body: parse(raw),
          at: Date.now(),
          ...(service === "hooks" ? { headers: req.headers, raw } : {}),
          ...(service === "fcm" ? { urgency: String(req.headers.urgency ?? ""), bytes: bytes.toString("base64") } : {}),
        });
        if (service === "razorpay") return razorpay(req, res, path, raw);
        if (service === "cashfree") return cashfree(req, res, path, raw);
        if (service === "instamojo") return instamojo(req, res, path, raw);
        if (service === "payu") return payu(req, res, path, raw);
        if (service === "paypal") return paypal(req, res, path, raw);
        if (service === "stripe") return stripe(req, res, path, raw);
        if (service === "resend") return json(res, 200, { id: `re_${randomBytes(6).toString("hex")}` });
        if (host === "generativelanguage.googleapis.com") return json(res, 200, { name: "auth_tokens/e2e" });
        // Sarvam AI, hearing, speaking and thinking (tests/358-voice-agent.spec.ts): every other thing it hears is a goodbye.
        if (host === "api.sarvam.ai") {
          if (path === "/speech-to-text") return json(res, 200, { transcript: ++sarvamHeard % 2 ? "मेरा next review कब है?" : "ठीक है, bye" });
          if (path === "/voices") return json(res, 200, { status: "success", data: { voices: [{ id: "svc-e2e", name: "Owner's voice", gender: "female", language: "hi-IN" }], total: 1 } });
          if (path === "/text-to-speech/stream") {
            const { text } = JSON.parse(raw) as { text: string };
            // Long for the answer, so the test can talk over it.
            const sound = Buffer.alloc(48_000 * (text.includes("Monday") ? 5 : 1));
            for (let i = 0; i < sound.length; i += 2) sound.writeInt16LE(Math.round(Math.sin(i / 20) * 3000), i);
            res.writeHead(200, { "content-type": "audio/pcm" });
            return res.end(sound);
          }
          return openAiChat(req, res, path, raw);
        }
        if (host.endsWith(".amazonaws.com")) return aws(req, res, host, path, raw);
        if (host === "graph.facebook.com") return graph(req, res, path, url.searchParams, raw);
        if (path.startsWith("/drive/v3/") || path === "/big-export" || path === "/revoke" || (path === "/token" && raw.includes("client_id=e2e-drive-client"))) return driveAnswer(req, res, host, path, url.search, raw);
        if (service === "google") return googleApi(req, res, host, path, raw);
        if (host === "backend.composio.dev") return composio(req, res, path, raw);
        // Web Push: accepted, except addresses ending in /gone (the device was unsubscribed).
        if (service === "fcm") return json(res, path.endsWith("/gone") ? 410 : 201, {});
        // A receiver of chat webhooks: takes everything, except at addresses ending in /down.
        if (service === "hooks") return json(res, path.endsWith("/down") ? 500 : 200, {});
        // The WhatsApp (QR) worker (apps/wa-worker): sends are taken, everything else is an empty answer.
        if (host === "wa-worker") return json(res, 200, path.endsWith("/send") ? { id: `3EB0${randomBytes(8).toString("hex").toUpperCase()}` } : {});
        if (host === "93.184.216.34") return prospectSite(res, path);
        // Lead validation's paid checks: every mailbox exists, every number is a mobile.
        if (service === "neverbounce") return json(res, 200, { status: "success", result: "valid" });
        if (service === "twilio") return json(res, 200, { valid: true, line_type_intelligence: { type: "mobile", carrier_name: "E2E", error_code: null } });
        if (service === "clarity") return clarity(req, res, path);
        // Grok's speech to text (call recordings, tests/329-call-recordings.spec.ts): the same words for any sound.
        if (service === "xai" && path === "/v1/stt") {
          const say = (text: string, start: number, speaker: number) => text.split(" ").map((w, i) => ({ text: w, start: start + i * 0.4, end: start + i * 0.4 + 0.3, speaker }));
          const words = [...say("Hello, how is the clinic doing?", 0, 0), ...say("We had twelve new patients this week.", 4, 1)];
          return json(res, 200, { text: words.map((w) => w.text).join(" "), language: "en", duration: 7, words });
        }
        // Groq: a meeting's words and its notes (tests/350-meeting-notetaker.spec.ts), the same for any sound.
        if (service === "groq" && path === "/openai/v1/audio/transcriptions") {
          const lines = ["Thanks for joining. How did the launch go?", "We got forty leads, so let us double the ad budget.", "Agreed. I will send the new creatives by Friday."];
          return json(res, 200, { text: lines.join(" "), language: "English", segments: lines.map((text, i) => ({ start: i * 5, end: i * 5 + 4, text: ` ${text}`, no_speech_prob: 0.01, avg_logprob: -0.2 })) });
        }
        if (service === "groq") {
          const notes = { summary: "Asha and Ravi reviewed the launch, which brought forty leads.", action_items: [{ text: "Send the new creatives by Friday", owner: "Asha Rao" }], decisions: ["Double the ad budget"] };
          return json(res, 200, { choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(notes) }, finish_reason: "stop" }] });
        }
        // Calls with the voice Account Manager (tests/358-voice-agent.spec.ts). OpenAI answers the page's WebRTC offer: the test
        // takes the offer (GET /__mock/voice) and gives the answer a stand-in page made (POST /__mock/voice).
        if (service === "openai" && path === "/v1/realtime/calls") {
          const form = await new Response(new Uint8Array(bytes), { headers: { "content-type": String(req.headers["content-type"]) } }).formData();
          const field = async (k: string) => { const v = form.get(k); return typeof v === "string" ? v : v ? await v.text() : ""; };
          const [offer, session] = [await field("sdp"), JSON.parse(await field("session")) as unknown];
          const answer = await new Promise<string>((done) => voice.push({ offer, session, done }));
          res.writeHead(201, { "content-type": "application/sdp", location: "/v1/realtime/calls/rtc_e2e" });
          return res.end(answer);
        }
        if (service === "xai" && path === "/v1/realtime/client_secrets") return json(res, 200, { value: "e2e-voice-token", expires_at: Math.floor(Date.now() / 1000) + 60 });
        if (host === "api.elevenlabs.io" && path === "/v2/voices") return json(res, 200, { voices: [{ voice_id: "premade1", name: "Roger", category: "premade", labels: { accent: "american" } }, { voice_id: "clone1", name: "Arti (my voice)", category: "cloned", labels: { language: "hi" } }] });
        if (host === "api.elevenlabs.io" && path === "/v1/shared-voices") return json(res, 200, { voices: [{ voice_id: "lib1", public_owner_id: "owner1", name: "Anika", accent: "indian", gender: "female", descriptive: "warm", preview_url: null }] });
        if (host === "api.elevenlabs.io" && path.startsWith("/v1/voices/add/")) return json(res, 200, { voice_id: "added1" });
        if (host === "api.elevenlabs.io") return json(res, 200, path.endsWith("/get-signed-url") ? { signed_url: "wss://api.elevenlabs.io/v1/convai/conversation?agent_id=ag_e2e&conversation_id=conv_e2e" } : { agent_id: "ag_e2e" });
        // What a call was about (same notes as Groq's above).
        if (service === "openai" && raw.includes("action_items")) {
          const notes = { summary: "Cleo asked when the next review is.", action_items: [{ text: "Send the review agenda", owner: null }], decisions: [] };
          return json(res, 200, { choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(notes) }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
        }
        // Grok (xAI) speaks OpenAI's chat API.
        if (service === "openai" || service === "xai") return openAiChat(req, res, path, raw);
        if (service === "anthropic") return anthropicChat(req, res, path, raw);
        return json(res, 400, { error: { message: `mock: ${host} isn't implemented` } });
      }

      // The stand-in for Razorpay's hosted payment page.
      const page = /^\/rzp\/(plink_\w+)(\/pay|\/cancel)?$/.exec(url.pathname);
      if (page) {
        const l = links.get(page[1]!);
        if (!l) return json(res, 404, { error: "unknown link" });
        if (!page[2]) {
          res.writeHead(200, { "content-type": "text/html" });
          return res.end(
            `<!doctype html><title>Razorpay test checkout</title><h1>Razorpay (test mode)</h1><p>${l.description}</p><p data-amount>${l.currency} ${(l.amount / 100).toFixed(2)}</p><a href="/rzp/${l.id}/pay">Pay now</a> <a href="/rzp/${l.id}/cancel">Cancel payment</a>`,
          );
        }
        // "Cancel payment": back to the app unpaid, as Razorpay does when the buyer gives up (no signature for a cancel).
        if (page[2] === "/cancel") {
          const back = new URL(l.callbackUrl);
          back.searchParams.set("razorpay_payment_link_id", l.id);
          back.searchParams.set("razorpay_payment_link_reference_id", l.referenceId);
          back.searchParams.set("razorpay_payment_link_status", "cancelled");
          res.writeHead(302, { location: back.toString() });
          return res.end();
        }
        l.status = "paid";
        l.paymentId ??= `pay_${randomBytes(7).toString("hex")}`;
        const sig = createHmac("sha256", l.secret).update(`${l.id}|${l.referenceId}|paid|${l.paymentId}`).digest("hex");
        const back = new URL(l.callbackUrl);
        back.searchParams.set("razorpay_payment_id", l.paymentId);
        back.searchParams.set("razorpay_payment_link_id", l.id);
        back.searchParams.set("razorpay_payment_link_reference_id", l.referenceId);
        back.searchParams.set("razorpay_payment_link_status", "paid");
        back.searchParams.set("razorpay_signature", sig);
        res.writeHead(302, { location: back.toString() });
        return res.end();
      }

      // The stand-in for a Cashfree payment link page: "Pay now" marks it paid and returns to the app's return_url.
      const cfPage = /^\/cf\/([\w-]+)(\/pay)?$/.exec(url.pathname);
      if (cfPage) {
        const l = cfLinks.get(cfPage[1]!);
        if (!l) return json(res, 404, { error: "unknown link" });
        if (!cfPage[2]) {
          res.writeHead(200, { "content-type": "text/html" });
          return res.end(`<!doctype html><title>Cashfree test checkout</title><h1>Cashfree (sandbox)</h1><p>${l.purpose}</p><p data-amount>${l.currency} ${l.amount.toFixed(2)}</p><p data-phone>${l.phone}</p><a href="/cf/${l.id}/pay">Pay now</a>`);
        }
        l.status = "PAID";
        l.orderId ??= `CFPay_${l.id.slice(0, 12)}_${randomBytes(3).toString("hex")}`;
        res.writeHead(302, { location: l.returnUrl });
        return res.end();
      }

      // The stand-in for Razorpay Checkout on a subscription (tests serve a checkout.js that comes here):
      // pays the first charge and posts the signed result to the app's callback, as Checkout does.
      const subPage = /^\/rzp-sub\/(sub_\w+)\/pay$/.exec(url.pathname);
      if (subPage) {
        const sub = subs.get(subPage[1]!);
        const callback = url.searchParams.get("callback") ?? "";
        if (!sub || !/^http:\/\/localhost:\d+\//.test(callback)) return json(res, 404, { error: "unknown subscription" });
        const paymentId = `pay_${randomBytes(7).toString("hex")}`;
        if (sub.startAt && sub.startAt * 1000 > Date.now()) {
          // A free trial: only the card or mandate is checked (a small refunded amount); the first charge is at start_at.
          sub.authPayment = paymentId;
          sub.status = "authenticated";
        } else {
          sub.payments.push(paymentId);
          sub.status = "active";
        }
        const sig = createHmac("sha256", sub.secret).update(`${paymentId}|${sub.id}`).digest("hex");
        const field = (k: string, v: string) => `<input type="hidden" name="${k}" value="${v}">`;
        res.writeHead(200, { "content-type": "text/html" });
        return res.end(
          `<!doctype html><title>Razorpay test checkout</title><form method="post" action="${callback.replace(/"/g, "&quot;")}">${field("razorpay_payment_id", paymentId)}${field("razorpay_subscription_id", sub.id)}${field("razorpay_signature", sig)}</form><script>document.forms[0].submit()</script>`,
        );
      }

      // PayPal's own page, for buyers whose browser can't open its window: "Pay now" approves and goes back to the app.
      const pp = /^\/pp\/(\w+)(\/pay)?$/.exec(url.pathname);
      if (pp) {
        const o = ppOrders.get(pp[1]!);
        if (!o) return json(res, 404, { error: "unknown order" });
        if (pp[2]) {
          o.approved = true;
          const back = new URL(o.returnUrl);
          back.searchParams.set("token", o.id);
          back.searchParams.set("PayerID", "E2EPAYER");
          res.writeHead(303, { location: back.toString() });
          return res.end();
        }
        res.writeHead(200, { "content-type": "text/html" });
        return res.end(`<!doctype html><title>PayPal test page</title><p data-amount>${o.unit.amount.currency_code} ${o.unit.amount.value}</p><a href="/pp/${o.id}/pay">Pay now</a>`);
      }

      // The payment page of Stripe's or Instamojo's stand-in, when the window couldn't open.
      const hosted = /^\/(?:stripe|im)\/(\w+)$/.exec(url.pathname);
      if (hosted) {
        const w = windows.get(hosted[1]!);
        if (!w) return json(res, 404, { error: "unknown payment" });
        res.writeHead(200, { "content-type": "text/html" });
        return res.end(`<!doctype html><title>Test payment page</title><h1>${w.gateway}</h1><p data-amount>${w.currency} ${(w.amount / 100).toFixed(2)}</p>`);
      }
      // A stand-in window (tests/gateway-windows.ts, on the app's page) pays: what the gateway's own window would answer.
      if (url.pathname === "/__mock/window-pay") {
        const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type" };
        if (req.method === "OPTIONS") {
          res.writeHead(204, cors);
          return res.end();
        }
        const b = JSON.parse(raw) as { gateway: string; ref: string; amount?: number; fail?: boolean };
        // PayU's transactions start in its window.
        if (b.gateway === "payu") openWindow({ gateway: "payu", ref: b.ref, amount: b.amount ?? 0, currency: "INR", secret: "", page: "" });
        if (b.gateway === "paypal") {
          const o = ppOrders.get(b.ref);
          if (o) o.approved = true;
          return json(res, o ? 200 : 404, {}, cors);
        }
        const w = windows.get(b.ref);
        if (!w) return json(res, 404, { error: "unknown payment" }, cors);
        if (b.fail) return json(res, 200, {}, cors);
        w.paymentId ??= `${w.gateway === "instamojo" ? "MOJO" : "pay_"}${randomBytes(7).toString("hex")}`;
        return json(res, 200, {
          page: w.page,
          razorpay_payment_id: w.paymentId,
          razorpay_order_id: w.ref,
          razorpay_signature: createHmac("sha256", w.secret).update(`${w.ref}|${w.paymentId}`).digest("hex"),
        }, cors);
      }

      if (url.pathname === "/__mock/voice") {
        if (req.method !== "POST") return json(res, 200, voice[0] ? { offer: voice[0].offer, session: voice[0].session } : null);
        voice.shift()?.done((JSON.parse(raw) as { sdp: string }).sdp);
        return json(res, 200, { ok: true });
      }
      if (url.pathname === "/__mock/health") return json(res, 200, { ok: true });
      if (url.pathname === "/__mock/requests") {
        const service = url.searchParams.get("service");
        return json(res, 200, recorded.filter((r) => !service || r.service === service));
      }
      if (url.pathname === "/__mock/google" && req.method === "POST") {
        const b = JSON.parse(raw) as { busy?: { start: string; end: string }[]; move?: { id: string; start: string; end: string } };
        if (b.busy) google.busy = b.busy;
        if (b.move) {
          const event = google.events.get(b.move.id);
          if (!event) return json(res, 404, { error: "unknown event" });
          Object.assign(event, { start: { dateTime: b.move.start }, end: { dateTime: b.move.end } });
        }
        return json(res, 200, { busy: google.busy, events: [...google.events.values()] });
      }
      if (url.pathname === "/__mock/drive" && req.method === "POST") {
        const b = JSON.parse(raw) as { email: string; files: (Omit<FakeFile, "data"> & { data?: string })[] };
        drive.email = b.email;
        drive.files = b.files.map((f) => ({ ...f, data: f.data === undefined ? undefined : Buffer.from(f.data, "base64") }));
        return json(res, 200, { ok: true });
      }
      if (url.pathname === "/__mock/google") return json(res, 200, { busy: google.busy, events: [...google.events.values()] });
      if (url.pathname === "/__mock/composio" && req.method === "POST") {
        composioState.badKey = !!(JSON.parse(raw) as { badKey?: boolean }).badKey;
        return json(res, 200, { badKey: composioState.badKey });
      }
      if (url.pathname === "/__mock/wa-template" && req.method === "POST") {
        const { waba, status } = JSON.parse(raw) as { waba: string; status: string };
        for (const t of waTemplates.get(waba) ?? []) t.status = status;
        return json(res, 200, waTemplates.get(waba) ?? []);
      }
      if (url.pathname === "/__mock/links") return json(res, 200, [...links.values()].map(({ secret: _, ...l }) => l));
      if (url.pathname === "/__mock/cashfree-links") return json(res, 200, [...cfLinks.values()]);
      if (url.pathname === "/__mock/sns-sign" && req.method === "POST") {
        // Body: { topicArn, message }. Returns a Notification signed like SNS (SignatureVersion 2).
        const b = JSON.parse(raw) as { topicArn: string; message: string };
        const m: Record<string, string> = {
          Type: "Notification",
          MessageId: crypto.randomUUID(),
          TopicArn: b.topicArn,
          Message: b.message,
          Timestamp: new Date().toISOString(),
          SignatureVersion: "2",
          SigningCertURL: "https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-e2e.pem",
        };
        const toSign = ["Message", "MessageId", "Timestamp", "TopicArn", "Type"].map((k) => `${k}\n${m[k]}\n`).join("");
        m.Signature = createSign("RSA-SHA256").update(toSign, "utf8").sign(sns.key, "base64");
        return json(res, 200, m);
      }
      return json(res, 404, { error: `mock: ${url.pathname}` });
    } catch (error) {
      console.error("[mocks]", error);
      return json(res, 500, { error: String(error) });
    }
  });
  server.listen(port);
  return { close: () => server.close() };
}
