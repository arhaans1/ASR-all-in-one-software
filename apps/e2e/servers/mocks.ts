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
 *
 * - Cashfree (sandbox.cashfree.com): key check, payment links with a stand-in hosted page (`/cf/<link id>`, "Pay now"
 *   marks it paid and returns to the app), the link's orders and refunds. Instamojo (test.instamojo.com): tokens and
 *   payment requests. PayU (test.payu.in): verify_payment (the key check and payment status) and refunds.
 * - PayPal (api-m.sandbox.paypal.com): tokens (the secret "wrong" is refused), orders with a stand-in approval page
 *   (`/pp/<order id>`, "Pay with PayPal" approves it and returns to the app), capture, refunds, and the webhook
 *   signature check (transmission sig "e2e-valid" passes).
 * - Google: OAuth token swaps and the account's email (always GOOGLE_ACCOUNT), and Calendar free/busy and
 *   events (created with a Meet link when asked, moved, deleted). POST /__mock/google sets the busy times
 *   (`{ busy }`) or moves an event as its owner would in Google Calendar (`{ move: { id, start, end } }`).
 *
 * Tests read what was sent with GET /__mock/requests?service=ses|razorpay|resend|graph|google|cashfree|instamojo|payu|paypal.
 */
import { execFileSync } from "node:child_process";
import { createHmac, createSign, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GOOGLE_ACCOUNT, GRAPH_PAGE_ID, PLATFORM_PLANS } from "./env";

type Recorded = { service: string; method: string; path: string; body: unknown; at: number };
type Sub = { id: string; planId: string; amount: number; currency: string; secret: string; status: "created" | "authenticated" | "active" | "cancelled"; startAt: number | null; payments: string[]; authPayment: string | null };
type GEvent = { id: string; status: "confirmed" | "cancelled"; summary?: string; description?: string; start: { dateTime: string }; end: { dateTime: string }; hangoutLink?: string };
type Link = { id: string; amount: number; currency: string; callbackUrl: string; referenceId: string; secret: string; status: "created" | "paid"; paymentId: string | null; description: string };
type PpOrder = { id: string; amount: string; currency: string; customId: string; returnUrl: string; cancelUrl: string; description: string; status: "PAYER_ACTION_REQUIRED" | "APPROVED" | "COMPLETED"; captureId: string | null; refunded: number };
type CfLink = { id: string; amount: number; currency: string; returnUrl: string; purpose: string; phone: string; status: "ACTIVE" | "PAID"; orderId: string | null };

/** A throwaway self-signed certificate for signing SNS messages (made with openssl at start). */
function snsKeys() {
  const dir = mkdtempSync(join(tmpdir(), "e2e-sns-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem"), "-days", "2", "-subj", "/CN=sns.e2e.test"], { stdio: "ignore" });
  return { key: readFileSync(join(dir, "key.pem"), "utf8"), cert: readFileSync(join(dir, "cert.pem"), "utf8") };
}

export function startMocks(port: number) {
  const recorded: Recorded[] = [];
  const links = new Map<string, Link>();
  const cfLinks = new Map<string, CfLink>();
  const ppOrders = new Map<string, PpOrder>();
  // ASR's own plans for agencies (PLATFORM_RAZORPAY_PLAN_*), made once in ASR's Razorpay dashboard.
  const plans = new Map<string, { amount: number; currency: string }>(Object.entries(PLATFORM_PLANS));
  const subs = new Map<string, Sub>();
  const sns = snsKeys();
  const google = { busy: [] as { start: string; end: string }[], events: new Map<string, GEvent>() };
  const publicUrl = `http://localhost:${port}`;

  const readRaw = async (req: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString("utf8");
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
      const l = [...links.values()].find((x) => x.paymentId === pay[1]);
      return json(res, l ? 200 : 404, l ? { id: pay[1], status: "captured", amount: l.amount, currency: l.currency, method: "upi" } : { error: { description: "not found" } });
    }
    const refund = /^\/v1\/payments\/(pay_\w+)\/refund$/.exec(path);
    if (req.method === "POST" && refund) {
      const l = [...links.values()].find((x) => x.paymentId === refund[1]);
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
    const refund = /^\/pg\/orders\/([\w-]+)\/refunds$/.exec(path);
    if (req.method === "POST" && refund) {
      const b = JSON.parse(raw) as { refund_amount: number; refund_id: string };
      return json(res, 200, { cf_refund_id: Date.now(), refund_id: b.refund_id, order_id: refund[1], refund_amount: b.refund_amount, refund_status: "SUCCESS" });
    }
    return json(res, 400, { message: `mock cashfree: ${req.method} ${path} isn't implemented` });
  }

  /** PayPal (sandbox): client credentials, Orders v2, captures, refunds, webhook signature checks. */
  function paypal(req: IncomingMessage, res: ServerResponse, path: string, raw: string) {
    if (req.method === "POST" && path === "/v1/oauth2/token") {
      const [, secret] = Buffer.from(String(req.headers.authorization ?? "").replace(/^Basic /, ""), "base64").toString().split(":");
      if (!secret || secret === "wrong") return json(res, 401, { error: "invalid_client", error_description: "Client Authentication failed" });
      return json(res, 200, { access_token: `A21AA.e2e_${randomBytes(6).toString("hex")}`, token_type: "Bearer", expires_in: 32400 });
    }
    if (!/^Bearer A21AA\.e2e_/.test(String(req.headers.authorization ?? ""))) return json(res, 401, { name: "AUTHENTICATION_FAILURE", message: "Authentication failed due to invalid authentication credentials" });
    const unit = (o: PpOrder) => ({
      reference_id: o.customId,
      custom_id: o.customId,
      amount: { currency_code: o.currency, value: o.amount },
      ...(o.captureId ? { payments: { captures: [{ id: o.captureId, status: "COMPLETED", amount: { currency_code: o.currency, value: o.amount } }] } } : {}),
    });
    if (req.method === "POST" && path === "/v2/checkout/orders") {
      const b = JSON.parse(raw) as { purchase_units: { custom_id: string; description: string; amount: { currency_code: string; value: string } }[]; payment_source: { paypal: { experience_context: { return_url: string; cancel_url: string } } } };
      const u = b.purchase_units[0]!;
      if (u.amount.currency_code === "INR") return json(res, 422, { name: "UNPROCESSABLE_ENTITY", details: [{ issue: "CURRENCY_NOT_SUPPORTED", description: "Currency code is not supported." }] });
      const id = randomBytes(9).toString("hex").toUpperCase().slice(0, 17);
      const ctx = b.payment_source.paypal.experience_context;
      ppOrders.set(id, { id, amount: u.amount.value, currency: u.amount.currency_code, customId: u.custom_id, returnUrl: ctx.return_url, cancelUrl: ctx.cancel_url, description: u.description, status: "PAYER_ACTION_REQUIRED", captureId: null, refunded: 0 });
      return json(res, 200, { id, status: "PAYER_ACTION_REQUIRED", links: [{ rel: "self", href: `https://api-m.sandbox.paypal.com/v2/checkout/orders/${id}` }, { rel: "payer-action", href: `${publicUrl}/pp/${id}` }] });
    }
    const ord = /^\/v2\/checkout\/orders\/([A-Z0-9]+)(\/capture)?$/.exec(path);
    if (ord) {
      const o = ppOrders.get(ord[1]!);
      if (!o) return json(res, 404, { name: "RESOURCE_NOT_FOUND", details: [{ issue: "INVALID_RESOURCE_ID", description: "Specified resource ID does not exist." }] });
      if (ord[2] && req.method === "POST") {
        if (o.status !== "APPROVED") return json(res, 422, { name: "UNPROCESSABLE_ENTITY", details: [{ issue: o.status === "COMPLETED" ? "ORDER_ALREADY_CAPTURED" : "ORDER_NOT_APPROVED" }] });
        o.status = "COMPLETED";
        o.captureId = randomBytes(9).toString("hex").toUpperCase().slice(0, 17);
      }
      return json(res, 200, { id: o.id, status: o.status, purchase_units: [unit(o)] });
    }
    const cap = /^\/v2\/payments\/captures\/([A-Z0-9]+)(\/refund)?$/.exec(path);
    if (cap) {
      const o = [...ppOrders.values()].find((x) => x.captureId === cap[1]);
      if (!o) return json(res, 404, { name: "RESOURCE_NOT_FOUND" });
      if (!cap[2]) return json(res, 200, { id: o.captureId, status: "COMPLETED", amount: { currency_code: o.currency, value: o.amount } });
      const b = JSON.parse(raw) as { amount: { value: string } };
      o.refunded += Number(b.amount.value);
      return json(res, 201, { id: randomBytes(9).toString("hex").toUpperCase().slice(0, 17), status: "COMPLETED" });
    }
    if (req.method === "POST" && path === "/v1/notifications/verify-webhook-signature") {
      const b = JSON.parse(raw) as { transmission_sig: string; webhook_id: string };
      return json(res, 200, { verification_status: b.transmission_sig === "e2e-valid" && b.webhook_id ? "SUCCESS" : "FAILURE" });
    }
    return json(res, 400, { name: "INVALID_REQUEST", message: `mock paypal: ${req.method} ${path} isn't implemented` });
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
      return json(res, 201, { id, status: "Pending", longurl: `${publicUrl}/im/${id}`, amount: new URLSearchParams(raw).get("amount") });
    }
    return json(res, 400, { success: false, message: `mock instamojo: ${req.method} ${path} isn't implemented` });
  }

  /** PayU (test): postservice commands; the salt "wrong" makes every hash fail. */
  function payu(req: IncomingMessage, res: ServerResponse, path: string, raw: string) {
    if (req.method !== "POST" || path !== "/merchant/postservice.php") return json(res, 404, { status: 0, msg: "Not found" });
    const b = new URLSearchParams(raw);
    if (!b.get("key") || !b.get("hash") || b.get("key") === "wrong") return json(res, 200, { status: 0, msg: "Invalid Hash." });
    if (b.get("command") === "verify_payment") {
      const txnid = b.get("var1") ?? "";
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
      const b = JSON.parse(raw) as { summary?: string; description?: string; start: { dateTime: string }; end: { dateTime: string }; conferenceData?: { createRequest?: unknown } };
      const id = `e2e${randomBytes(8).toString("hex")}`;
      const code = randomBytes(5).toString("hex");
      const event: GEvent = { id, status: "confirmed", summary: b.summary, description: b.description, start: b.start, end: b.end, hangoutLink: b.conferenceData?.createRequest ? `https://meet.google.com/${code.slice(0, 3)}-${code.slice(3, 7)}-${code.slice(7)}` : undefined };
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

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", publicUrl);
      const raw = req.method === "GET" || req.method === "HEAD" ? "" : await readRaw(req);
      const svc = /^\/svc\/([^/]+)(\/.*)?$/.exec(url.pathname);
      if (svc) {
        const host = svc[1]!;
        const path = svc[2] ?? "/";
        const service = /\.googleapis\.com$/.test(host)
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
                        : host.split(".")[0]!;
        recorded.push({ service, method: req.method ?? "GET", path: `${path}${url.search}`, body: parse(raw), at: Date.now() });
        if (service === "razorpay") return razorpay(req, res, path, raw);
        if (service === "cashfree") return cashfree(req, res, path, raw);
        if (service === "instamojo") return instamojo(req, res, path, raw);
        if (service === "payu") return payu(req, res, path, raw);
        if (service === "paypal") return paypal(req, res, path, raw);
        if (service === "resend") return json(res, 200, { id: `re_${randomBytes(6).toString("hex")}` });
        if (host.endsWith(".amazonaws.com")) return aws(req, res, host, path, raw);
        if (host === "graph.facebook.com") return graph(req, res, path, url.searchParams, raw);
        if (service === "google") return googleApi(req, res, host, path, raw);
        if (host === "backend.composio.dev") return composio(req, res, path, raw);
        return json(res, 400, { error: { message: `mock: ${host} isn't implemented` } });
      }

      // The stand-in for Razorpay's hosted payment page.
      const page = /^\/rzp\/(plink_\w+)(\/pay)?$/.exec(url.pathname);
      if (page) {
        const l = links.get(page[1]!);
        if (!l) return json(res, 404, { error: "unknown link" });
        if (!page[2]) {
          res.writeHead(200, { "content-type": "text/html" });
          return res.end(
            `<!doctype html><title>Razorpay test checkout</title><h1>Razorpay (test mode)</h1><p>${l.description}</p><p data-amount>${l.currency} ${(l.amount / 100).toFixed(2)}</p><a href="/rzp/${l.id}/pay">Pay now</a>`,
          );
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

      // The stand-in for PayPal's approval page: "Pay with PayPal" approves the order and returns to the app with
      // PayPal's token and PayerID, as PayPal does; "Cancel" goes back to the cancel URL.
      const ppPage = /^\/pp\/([A-Z0-9]+)(\/pay)?$/.exec(url.pathname);
      if (ppPage) {
        const o = ppOrders.get(ppPage[1]!);
        if (!o) return json(res, 404, { error: "unknown order" });
        if (!ppPage[2]) {
          res.writeHead(200, { "content-type": "text/html" });
          return res.end(`<!doctype html><title>PayPal sandbox</title><h1>PayPal (sandbox)</h1><p>${o.description}</p><p data-amount>${o.currency} ${o.amount}</p><a href="/pp/${o.id}/pay">Pay with PayPal</a> <a href="${o.cancelUrl}">Cancel</a>`);
        }
        o.status = o.status === "COMPLETED" ? o.status : "APPROVED";
        const back = new URL(o.returnUrl);
        back.searchParams.set("token", o.id);
        back.searchParams.set("PayerID", "E2EPAYER123");
        res.writeHead(302, { location: back.href });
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
      if (url.pathname === "/__mock/google") return json(res, 200, { busy: google.busy, events: [...google.events.values()] });
      if (url.pathname === "/__mock/composio" && req.method === "POST") {
        composioState.badKey = !!(JSON.parse(raw) as { badKey?: boolean }).badKey;
        return json(res, 200, { badKey: composioState.badKey });
      }
      if (url.pathname === "/__mock/links") return json(res, 200, [...links.values()].map(({ secret: _, ...l }) => l));
      if (url.pathname === "/__mock/cashfree-links") return json(res, 200, [...cfLinks.values()]);
      if (url.pathname === "/__mock/paypal-orders") return json(res, 200, [...ppOrders.values()]);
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
