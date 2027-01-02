import { contacts, orders, paymentAccounts, products, subscriptions, withService, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  acceptOffer,
  clearPayPalTokens,
  confirmOrder,
  confirmSubscription,
  connectPaymentAccount,
  createAgency,
  createContact,
  createCoupon,
  createCourse,
  createDocument,
  createProduct,
  createSubAccount,
  decryptSecret,
  defaultOneTimeGateway,
  endPayPalCancelled,
  getPublicDocument,
  getRetryTarget,
  handlePaymentWebhook,
  offerToken,
  openOrder,
  orderFallback,
  paymentAccountInput,
  payPayPalDue,
  processRefund,
  processSubscriptionCancel,
  processSubscriptionPause,
  publishDocument,
  requestRefund,
  requestSubscriptionCancel,
  requestSubscriptionPause,
  respondToDocument,
  recordDocumentPayment,
  retryToken,
  updateDocument,
  runPaymentChecks,
  setOrderBump,
  setProductOffers,
  startCheckout,
  startDocumentCheckout,
  startDocumentPayment,
  saveTaxProfile,
  type CheckoutPopup,
} from "../src";

// PayPal (docs/PAYMENTS.md "PayPal") against the database and a stand-in PayPal that keeps its own books. No network.

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
const ORIGIN = "https://crm.example.com";
const CLIENT = "AYSq3RDGsmBLJE-otTkBtM-jBRd1TCQwFf9RGfwddNXWz0uFU9ztymylOhRS";
const SECRET = "EGnHDxD_qRPdaLdZz8iCr8N7_MzF-YHPTkjs6NKYQvQSBngp4PTTVWkPZRbL";
const buyer = { name: "Asha Iyer", email: "asha@buyer.test", phone: "+14155552671" };
const DAY = 86_400_000;

let t: TestDb;
let owner: string;
let agencyId: string;
let sub: string;
let courseId: string;
let course: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId: sub, userId: owner });
const row = async (id: string) => (await t.admin.select().from(orders).where(eq(orders.id, id)))[0]!;
const subRow = async (id: string) => (await t.admin.select().from(subscriptions).where(eq(subscriptions.id, id)))[0]!;
const make = (name: string, price: number, more: Partial<Parameters<typeof createProduct>[2]> = {}) =>
  as((tx) => createProduct(tx, scope(), { name, description: null, price, currency: "USD", provider: "paypal", tags: [], successMessage: null, redirectUrl: null, ...more } as Parameters<typeof createProduct>[2]));

type Order = { id: string; status: string; create_time: string; update_time: string; purchase_units: Record<string, unknown>[]; req: Record<string, unknown> };
type Sub = { id: string; status: string; custom_id: string; plan_id: string; start_time: string; next?: string; outstanding: number; failed: number; tx: { id: string; status: string; time: string; amount: number; currency: string }[] };
let n = 0;
/** A PayPal that keeps its own books. */
function paypal() {
  const books = new Map<string, Order>();
  const subs = new Map<string, Sub>();
  const plans: Record<string, unknown>[] = [];
  const calls: { method: string; url: string; body: Record<string, unknown>; raw: string; headers: Record<string, string> }[] = [];
  const opts = { decline: false, pending: false, webhookOk: true, webhooksRefused: false, collectFails: false };
  const seen = new Map<string, unknown>();
  const page = (id: string) => [{ rel: "payer-action", href: `https://www.sandbox.paypal.com/checkoutnow?token=${id}` }];
  const shown = (o: Order) => ({ id: o.id, status: o.status, create_time: o.create_time, update_time: o.update_time, purchase_units: o.purchase_units, links: page(o.id) });
  const refuse = (issue: string, status = 422) => Response.json({ name: "UNPROCESSABLE_ENTITY", message: "Refused", details: [{ issue, description: `PayPal says ${issue}` }] }, { status });
  const f = (async (input: string, init?: RequestInit) => {
    const u = new URL(String(input));
    const method = init?.method ?? "GET";
    const raw = String(init?.body ?? "");
    const body = raw.startsWith("{") || raw.startsWith("[") ? JSON.parse(raw) : {};
    const headers = init?.headers as Record<string, string>;
    calls.push({ method, url: String(input), body, raw, headers });
    if (!u.hostname.endsWith("paypal.com")) throw new Error(`unexpected host ${u.hostname}`);
    if (u.pathname === "/v1/oauth2/token") return Response.json({ access_token: "tok", expires_in: 30_000 });
    const key = headers["PayPal-Request-Id"];
    if (key && seen.has(key)) return Response.json(seen.get(key));
    const answer = (x: unknown) => {
      if (key) seen.set(key, JSON.parse(JSON.stringify(x)));
      return Response.json(x);
    };
    if (u.pathname === "/v2/checkout/orders" && method === "POST") {
      const now = new Date().toISOString();
      const o: Order = { id: `PPORDER${++n}`, status: "PAYER_ACTION_REQUIRED", create_time: now, update_time: now, purchase_units: body.purchase_units, req: body };
      books.set(o.id, o);
      return answer(shown(o));
    }
    const at = u.pathname.match(/^\/v2\/checkout\/orders\/(\w+)(\/capture)?$/);
    if (at) {
      const o = books.get(at[1]!);
      if (!o) return refuse("INVALID_RESOURCE_ID", 404);
      if (!at[2]) return Response.json(shown(o));
      if (o.status === "COMPLETED") return refuse("ORDER_ALREADY_CAPTURED");
      if (o.status !== "APPROVED") return refuse("ORDER_NOT_APPROVED");
      if (opts.decline) return refuse("INSTRUMENT_DECLINED");
      o.status = "COMPLETED";
      const unit = o.purchase_units[0]!;
      unit.payments = { captures: [{ id: `CAP${o.id}`, status: opts.pending ? "PENDING" : "COMPLETED", amount: unit.amount, custom_id: unit.custom_id }] };
      return answer(shown(o));
    }
    if (/^\/v2\/payments\/captures\/CAP\w+\/refund$/.test(u.pathname)) return answer({ id: `REF${++n}`, status: "COMPLETED" });
    if (/^\/v2\/payments\/captures\//.test(u.pathname)) return refuse("INVALID_RESOURCE_ID", 404);
    if (/^\/v1\/payments\/sale\/\w+\/refund$/.test(u.pathname)) return answer({ id: `REF${++n}`, state: "completed" });
    if (u.pathname === "/v1/catalogs/products") return answer({ id: `PROD${++n}` });
    if (u.pathname === "/v1/billing/plans") {
      plans.push(body);
      return answer({ id: `P-PLAN${++n}` });
    }
    if (u.pathname === "/v1/billing/subscriptions" && method === "POST") {
      const s: Sub = { id: `I-SUB${++n}`, status: "APPROVAL_PENDING", custom_id: body.custom_id, plan_id: body.plan_id, start_time: body.start_time ?? new Date().toISOString(), outstanding: 0, failed: 0, tx: [] };
      subs.set(s.id, s);
      return answer({ id: s.id, status: s.status, links: [{ rel: "approve", href: `https://www.sandbox.paypal.com/webapps/billing/subscriptions?ba_token=${s.id}` }] });
    }
    const b = u.pathname.match(/^\/v1\/billing\/subscriptions\/([\w-]+)(?:\/(\w+))?$/);
    if (b) {
      const s = subs.get(b[1]!);
      if (!s) return refuse("INVALID_RESOURCE_ID", 404);
      if (!b[2]) return Response.json({ id: s.id, status: s.status, custom_id: s.custom_id, start_time: s.start_time, billing_info: { next_billing_time: s.next, failed_payments_count: s.failed, outstanding_balance: { currency_code: "USD", value: (s.outstanding / 100).toFixed(2) } } });
      if (b[2] === "transactions") return Response.json({ transactions: s.tx.map((x) => ({ id: x.id, status: x.status, time: x.time, amount_with_breakdown: { gross_amount: { currency_code: x.currency, value: (x.amount / 100).toFixed(2) } } })) });
      if (b[2] === "cancel") s.status = "CANCELLED";
      if (b[2] === "suspend") s.status = "SUSPENDED";
      if (b[2] === "activate") s.status = "ACTIVE";
      if (b[2] === "capture") {
        if (opts.collectFails) return refuse("INSTRUMENT_DECLINED");
        s.tx.push({ id: `SALE${++n}`, status: "COMPLETED", time: new Date().toISOString(), amount: s.outstanding, currency: "USD" });
        s.outstanding = 0;
        s.failed = 0;
      }
      return new Response(null, { status: 204 });
    }
    if (u.pathname === "/v1/notifications/verify-webhook-signature") return Response.json({ verification_status: opts.webhookOk ? "SUCCESS" : "FAILURE" });
    if (u.pathname === "/v1/notifications/webhooks") return opts.webhooksRefused ? refuse("WEBHOOK_URL_INVALID", 400) : Response.json(method === "GET" ? { webhooks: [] } : { id: "WH123456789012" });
    throw new Error(`unexpected call ${method} ${u.pathname}`);
  }) as unknown as typeof fetch;
  const approve = (ref: string) => {
    const o = books.get(ref)!;
    o.status = "APPROVED";
    o.update_time = new Date(Date.now() + ++n).toISOString();
  };
  /** A renewal (or first payment) PayPal took. */
  const pays = (id: string, amount: number, currency = "USD") => {
    const s = subs.get(id)!;
    s.status = "ACTIVE";
    s.next = new Date(Date.now() + 30 * DAY).toISOString();
    const x = { id: `SALE${++n}`, status: "COMPLETED", time: new Date(Date.now() + n).toISOString(), amount, currency };
    s.tx.push(x);
    return x;
  };
  return { f, books, subs, plans, calls, opts, approve, pays, captures: () => calls.filter((c) => c.url.endsWith("/capture") && c.url.includes("/orders/")).length };
}
type PP = ReturnType<typeof paypal>;

const SIGNED = { "paypal-auth-algo": "SHA256withRSA", "paypal-cert-url": "https://api.paypal.com/c.pem", "paypal-transmission-id": "t-1", "paypal-transmission-sig": "sig", "paypal-transmission-time": "2026-01-01T00:00:00Z" };
const hook = (g: PP, event_type: string, resource: Record<string, unknown>, headers: Record<string, string> = SIGNED, account = sub, after?: (id: string) => Promise<void>) =>
  service((tx) => handlePaymentWebhook(tx, "paypal", account, JSON.stringify({ id: "WH-1", event_type, resource }), new Headers(headers), after, g.f));
type Started = { orderId: string; url: string; popup: CheckoutPopup | null };
const start = (g: PP, productId = course, input: Partial<Parameters<typeof startCheckout>[2]> = {}) => service((tx) => startCheckout(tx, productId, { ...buyer, popup: true, ...input }, ORIGIN, g.f)) as Promise<Started>;
const confirm = (g: PP, id: string, after?: (id: string) => Promise<void>) => service((tx) => confirmOrder(tx, id, g.f, after));
const enrolled = async (email: string) =>
  (await t.admin.execute<{ status: string }>(sql`select e.status from public.course_enrollments e join public.contacts c on c.id = e.contact_id where c.email = ${email} and e.course_id = ${courseId}`))[0]?.status;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  sub = await as((tx) => createSubAccount(tx, { agencyId, name: "Yoga Studio" }));
  await as((tx) => connectPaymentAccount(tx, scope(), { provider: "paypal", mode: "test", publicKey: CLIENT, secret: SECRET, webhookSecret: "WH123456789012" }, async () => {}));
  courseId = await as((tx) => createCourse(tx, scope(), "Breathwork"));
  course = await make("Breathwork course", 49.99, { courseId, tags: ["bought-paypal"] });
});
beforeEach(() => clearPayPalTokens());
afterAll(async () => t?.cleanup());

describe("connecting", () => {
  const other = async (name: string) => ({ agencyId, subAccountId: await as((tx) => createSubAccount(tx, { agencyId, name })), userId: owner });
  const input = { provider: "paypal", mode: "live", publicKey: CLIENT, secret: SECRET } as const;

  it("checks the keys at the right host, adds the webhook and stores the secrets encrypted", async () => {
    const g = paypal();
    const s = await other("Live Co");
    const url = `${ORIGIN}/api/payments/webhook/paypal/${s.subAccountId}`;
    const { verifyCredentials } = await import("../src");
    const { ensurePayPalWebhook } = await import("../src");
    expect(await as((tx) => connectPaymentAccount(tx, s, input, (c) => verifyCredentials(c, g.f), { webhookUrl: url, addWebhook: (c, u) => ensurePayPalWebhook(c, u, g.f) }))).toEqual({ webhookMissing: false });
    expect(g.calls.every((c) => c.url.startsWith("https://api-m.paypal.com/"))).toBe(true);
    expect(g.calls.find((c) => c.method === "POST" && c.url.endsWith("/webhooks"))!.body).toMatchObject({ url });
    const [a] = await t.admin.select().from(paymentAccounts).where(eq(paymentAccounts.subAccountId, s.subAccountId));
    expect(a).toMatchObject({ provider: "paypal", publicKey: CLIENT, testMode: 0 });
    expect(JSON.stringify(a)).not.toContain(SECRET);
    expect(decryptSecret(a!.encryptedSecret)).toBe(SECRET);
    expect(decryptSecret(a!.encryptedWebhookSecret!)).toBe("WH123456789012");
  });

  it("still connects when PayPal refuses the webhook, and says so", async () => {
    const g = paypal();
    g.opts.webhooksRefused = true;
    const { ensurePayPalWebhook } = await import("../src");
    const s = await other("No Hook Co");
    expect(await as((tx) => connectPaymentAccount(tx, s, input, async () => {}, { webhookUrl: `${ORIGIN}/x`, addWebhook: (c, u) => ensurePayPalWebhook(c, u, g.f) }))).toEqual({ webhookMissing: true });
  });

  it("refuses wrong keys with a clear message, and stores nothing", async () => {
    const s = await other("Wrong Keys Co");
    const { verifyCredentials } = await import("../src");
    const no = (async () => Response.json({ error: "invalid_client" }, { status: 401 })) as unknown as typeof fetch;
    await expect(as((tx) => connectPaymentAccount(tx, s, input, (c) => verifyCredentials(c, no)))).rejects.toThrow(/PayPal rejected these keys/);
    // The shape is checked first, with its own words: a filled-in field never reads as an empty one.
    const said = (more: object) => paymentAccountInput.safeParse({ ...input, ...more }).error?.issues.map((i) => i.message);
    expect(said({ publicKey: "test", secret: "test" })?.[0]).toBe("That doesn't look like a PayPal client ID. Copy it from developer.paypal.com → Apps & Credentials.");
    expect(said({ secret: "test" })).toEqual(["That doesn't look like a PayPal secret. Copy it from developer.paypal.com → Apps & Credentials."]);
    expect(said({ publicKey: " " })).toEqual(["Paste the PayPal client ID"]);
    expect(said({ secret: "" })).toEqual(["Paste the PayPal secret"]);
    expect(said({ publicKey: ` ${CLIENT} ` })).toBeUndefined();
    expect(await t.admin.select().from(paymentAccounts).where(eq(paymentAccounts.subAccountId, s.subAccountId))).toEqual([]);
  });
});

describe("currencies", () => {
  it.each(["INR", "AED"] as const)("%s can't be sold through PayPal: in the form, and in the database", async (currency) => {
    await expect(make("Nope", 10, { currency })).rejects.toThrow(`PayPal can't take ${currency}`);
    await expect(t.admin.update(products).set({ currency }).where(eq(products.id, course))).rejects.toThrow();
  });

  it("is never picked by itself for INR, even as the only gateway", async () => {
    expect(await as((tx) => defaultOneTimeGateway(tx, sub))).not.toBe("paypal");
    expect(await as((tx) => defaultOneTimeGateway(tx, sub, "USD"))).toBe("paypal");
  });
});

describe("one-time payments", () => {
  it("the window gets the client id, the order made on the server and the exact amount, never a secret", async () => {
    const g = paypal();
    const r = await start(g);
    const o = await row(r.orderId);
    expect(r).toMatchObject({ url: `${ORIGIN}/api/pay/fallback/${r.orderId}`, popup: { gateway: "paypal", clientId: CLIENT, orderRef: o.providerRef, currency: "USD", amount: 4999, brand: { name: "Yoga Studio" } } });
    expect(JSON.stringify(r)).not.toContain(SECRET);
    const body = g.calls.find((c) => c.url.endsWith("/v2/checkout/orders"))!;
    expect(body.url).toBe("https://api-m.sandbox.paypal.com/v2/checkout/orders");
    expect(body.body).toMatchObject({ intent: "CAPTURE", purchase_units: [{ custom_id: r.orderId, amount: { currency_code: "USD", value: "49.99" } }] });
  });

  it("order bump, coupon and GST: PayPal is asked for the order's exact total", async () => {
    const taxed = { agencyId, subAccountId: await as((tx) => createSubAccount(tx, { agencyId, name: "Bump Co" })), userId: owner };
    await as((tx) => saveTaxProfile(tx, taxed, { gstin: "27AAPFU0939F1ZV", legalName: "Bump LLP", address: "Pune", hsnSac: "999293", gstRate: 18, invoicePrefix: "bmp" }));
    await as((tx) => connectPaymentAccount(tx, taxed, { provider: "paypal", mode: "test", publicKey: CLIENT, secret: SECRET }, async () => {}));
    const mk = (name: string, price: number) => as((tx) => createProduct(tx, taxed, { name, description: null, price, currency: "USD", provider: "paypal", tags: [], successMessage: null, redirectUrl: null }));
    const [plan, workbook] = [await mk("Plan", 100), await mk("Workbook", 20)];
    await as((tx) => setOrderBump(tx, taxed.subAccountId, plan, { bumpProductId: workbook }));
    await as((tx) => createCoupon(tx, taxed, { code: "TEN", kind: "percent", value: 10 }));
    const g = paypal();
    const r = await start(g, plan, { bump: true, coupon: "TEN" });
    expect((await row(r.orderId)).amount).toBe(10_800);
    expect(g.calls.find((c) => c.url.endsWith("/v2/checkout/orders"))!.body).toMatchObject({ purchase_units: [{ amount: { value: "108.00" } }] });
    expect(r.popup).toMatchObject({ amount: 10_800 });
  });

  it("captures on the server once approved, records it once and gives access; nothing before", async () => {
    const g = paypal();
    const email = "one@buyer.test";
    const r = await start(g, course, { email });
    expect((await confirm(g, r.orderId))!.status).toBe("pending");
    expect(g.captures()).toBe(0);
    const ref = (await row(r.orderId)).providerRef;
    g.approve(ref);
    const after: string[] = [];
    const note = async (id: string) => void after.push(id);
    expect((await confirm(g, r.orderId, note))!.status).toBe("paid");
    // The return page again, both webhooks (twice) and the tick: nothing more happens.
    await confirm(g, r.orderId, note);
    for (let i = 0; i < 2; i++) {
      expect(await hook(g, "CHECKOUT.ORDER.APPROVED", { id: ref, purchase_units: [{ custom_id: r.orderId }] }, SIGNED, sub, note)).toBe(true);
      expect(await hook(g, "PAYMENT.CAPTURE.COMPLETED", { id: `CAP${ref}`, custom_id: r.orderId }, SIGNED, sub, note)).toBe(true);
    }
    expect(after).toEqual([r.orderId]);
    expect(g.captures()).toBe(1);
    expect(await row(r.orderId)).toMatchObject({ status: "paid", providerPaymentId: `CAP${ref}` });
    expect(await enrolled(email)).toBe("active");
    const people = await t.admin.select().from(contacts).where(and(eq(contacts.subAccountId, sub), eq(contacts.email, email)));
    expect(people).toHaveLength(1);
    expect(JSON.stringify(people[0])).toContain("bought-paypal");
  });

  it("tab closed after approving: the webhook alone takes the payment, and so does the tick", async () => {
    const g = paypal();
    const a = await start(g, course, { email: "closed@buyer.test" });
    const ref = (await row(a.orderId)).providerRef;
    g.approve(ref);
    expect(await hook(g, "CHECKOUT.ORDER.APPROVED", { id: ref, purchase_units: [{ custom_id: a.orderId }] })).toBe(true);
    expect((await row(a.orderId)).status).toBe("paid");
    const b = await start(g, course, { email: "tick@buyer.test" });
    g.approve((await row(b.orderId)).providerRef);
    await t.admin.update(orders).set({ createdAt: new Date(Date.now() - 6 * 60_000) }).where(eq(orders.id, b.orderId));
    await runPaymentChecks(service, () => async () => {}, { limit: 20 }, g.f);
    expect((await row(b.orderId)).status).toBe("paid");
  });

  it.each([
    ["another amount", { amount: { currency_code: "USD", value: "0.01" } }],
    ["another currency", { amount: { currency_code: "AUD", value: "49.99" } }],
    ["another order", { custom_id: "11111111-1111-4111-8111-111111111111" }],
  ])("an approved PayPal order for %s is never captured", async (_, change) => {
    const g = paypal();
    const r = await start(g);
    const ref = (await row(r.orderId)).providerRef;
    Object.assign(g.books.get(ref)!.purchase_units[0]!, change);
    g.approve(ref);
    expect((await confirm(g, r.orderId))!.status).toBe("pending");
    expect(g.captures()).toBe(0);
  });

  it("a declined card isn't paid, says so, and the buyer can approve again with another one", async () => {
    const g = paypal();
    const r = await start(g);
    const ref = (await row(r.orderId)).providerRef;
    g.approve(ref);
    g.opts.decline = true;
    expect(await confirm(g, r.orderId)).toMatchObject({ status: "pending", declined: true });
    g.opts.decline = false;
    g.approve(ref);
    expect(await confirm(g, r.orderId)).toMatchObject({ status: "paid", declined: false });
  });

  it("a payment PayPal still reviews isn't paid yet, can't be paid twice, and counts once it clears", async () => {
    const g = paypal();
    const r = await start(g);
    const ref = (await row(r.orderId)).providerRef;
    g.approve(ref);
    g.opts.pending = true;
    expect((await confirm(g, r.orderId))!.status).toBe("pending");
    await service((tx) => openOrder(tx, r.orderId, ORIGIN, null, g.f));
    await service((tx) => orderFallback(tx, r.orderId, ORIGIN, {}, g.f)).catch(() => null);
    expect(g.books.size).toBe(1);
    (g.books.get(ref)!.purchase_units[0]!.payments as { captures: { status: string }[] }).captures[0]!.status = "COMPLETED";
    expect(await hook(g, "PAYMENT.CAPTURE.COMPLETED", { id: `CAP${ref}`, custom_id: r.orderId })).toBe(true);
    expect((await row(r.orderId)).status).toBe("paid");
  });

  it("the redirect for phones is the same PayPal order; a lapsed one is replaced, and only one is ever taken", async () => {
    const g = paypal();
    const r = await start(g);
    const first = (await row(r.orderId)).providerRef;
    expect(await service((tx) => orderFallback(tx, r.orderId, ORIGIN, {}, g.f))).toBe(`https://www.sandbox.paypal.com/checkoutnow?token=${first}`);
    expect(g.books.size).toBe(1);
    g.books.get(first)!.create_time = new Date(Date.now() - 4 * 3600_000).toISOString();
    const again = await service((tx) => orderFallback(tx, r.orderId, ORIGIN, {}, g.f));
    const second = (await row(r.orderId)).providerRef;
    expect(second).not.toBe(first);
    expect(again).toContain(second);
    g.approve(first);
    g.approve(second);
    expect((await confirm(g, r.orderId))!.status).toBe("paid");
    expect(g.captures()).toBe(1);
  });

  it("an upsell after paying: a new PayPal order, paid once", async () => {
    const g = paypal();
    const [main, vip] = [await make("Ticket", 19), await make("VIP", 99)];
    await as((tx) => setProductOffers(tx, sub, main, { upsellProductId: vip }));
    const r = await start(g, main);
    g.approve((await row(r.orderId)).providerRef);
    await confirm(g, r.orderId);
    const token = offerToken(r.orderId, "upsell");
    const offer = await service((tx) => acceptOffer(tx, token, ORIGIN, g.f, { popup: true }));
    expect(offer.popup).toMatchObject({ gateway: "paypal", amount: 9900 });
    g.approve((await row(offer.orderId!)).providerRef);
    const back = await service((tx) => acceptOffer(tx, token, ORIGIN, g.f, { popup: true }));
    expect(back.url).toBe(`${ORIGIN}/pay/return?order=${offer.orderId}`);
    expect(await row(offer.orderId!)).toMatchObject({ status: "paid", amount: 9900 });
  });
});

describe("webhooks", () => {
  it("a forged one, one without PayPal's headers, or one for another account changes nothing", async () => {
    const g = paypal();
    const r = await start(g);
    g.approve((await row(r.orderId)).providerRef);
    const resource = { purchase_units: [{ custom_id: r.orderId }] };
    expect(await hook(g, "CHECKOUT.ORDER.APPROVED", resource, {})).toBe(false);
    g.opts.webhookOk = false;
    expect(await hook(g, "CHECKOUT.ORDER.APPROVED", resource)).toBe(false);
    g.opts.webhookOk = true;
    const other = { agencyId, subAccountId: await as((tx) => createSubAccount(tx, { agencyId, name: "Other Co" })), userId: owner };
    await as((tx) => connectPaymentAccount(tx, other, { provider: "paypal", mode: "test", publicKey: CLIENT, secret: SECRET, webhookSecret: "WH999999999999" }, async () => {}));
    expect(await hook(g, "CHECKOUT.ORDER.APPROVED", resource, SIGNED, other.subAccountId)).toBe(true);
    expect((await row(r.orderId)).status).toBe("pending");
    expect(g.captures()).toBe(0);
  });
});

describe("refunds", () => {
  const paid = async (g: PP, email: string) => {
    const r = await start(g, course, { email });
    g.approve((await row(r.orderId)).providerRef);
    await confirm(g, r.orderId);
    return r.orderId;
  };

  it("part, then the rest, in the order's currency", async () => {
    const g = paypal();
    const id = await paid(g, "refund@buyer.test");
    const part = await as((tx) => requestRefund(tx, scope(), id, { amount: 10 }));
    expect(await processRefund(service, part, g.f)).toEqual({ status: "succeeded", error: null });
    const call = g.calls.at(-1)!;
    expect(call.url).toContain(`/v2/payments/captures/CAP${(await row(id)).providerRef}/refund`);
    expect(call.body).toMatchObject({ amount: { currency_code: "USD", value: "10.00" } });
    expect((await row(id)).status).toBe("paid");
    const rest = await as((tx) => requestRefund(tx, scope(), id, {}));
    expect(await processRefund(service, rest, g.f)).toEqual({ status: "succeeded", error: null });
    expect(g.calls.at(-1)!.body).toMatchObject({ amount: { value: "39.99" } });
    expect((await row(id)).status).toBe("refunded");
  });

  it("one made in PayPal's dashboard is recorded once", async () => {
    const g = paypal();
    const id = await paid(g, "dash@buyer.test");
    const cap = (await row(id)).providerPaymentId;
    const resource = { id: "REFDASH1", amount: { currency_code: "USD", value: "49.99" }, links: [{ rel: "up", href: `https://api-m.sandbox.paypal.com/v2/payments/captures/${cap}` }] };
    for (let i = 0; i < 2; i++) expect(await hook(g, "PAYMENT.CAPTURE.REFUNDED", resource)).toBe(true);
    expect((await row(id)).status).toBe("refunded");
    const [c] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.refunds where order_id = ${id}::uuid`);
    expect(c!.n).toBe(1);
  });
});

describe("subscriptions and instalments", () => {
  // Each buyer has their own number: one number is one contact.
  let line = 2000;
  const begin = async (g: PP, productId: string, email: string) => {
    const r = await start(g, productId, { email, phone: `+1415555${++line}` });
    return { id: r.orderId, pp: (await subRow(r.orderId)).providerSubscriptionId!, url: r.url };
  };
  const sale = (g: PP, x: { id: string; amount: number }, pp: string, id: string) =>
    hook(g, "PAYMENT.SALE.COMPLETED", { id: x.id, billing_agreement_id: pp, custom: id, amount: { total: (x.amount / 100).toFixed(2), currency: "USD" }, create_time: new Date().toISOString() });
  const monthly = () => make("Membership", 29, { billing: "subscription", billingInterval: "month", billingIntervalCount: 1, courseId } as never);

  it("starts, renews once per payment, pauses access when a renewal fails, and brings it back once paid", async () => {
    const g = paypal();
    const product = await monthly();
    const email = "member@buyer.test";
    const s = await begin(g, product, email);
    expect(s.url).toContain("sandbox.paypal.com");
    expect(g.plans[0]).toMatchObject({ billing_cycles: [{ tenure_type: "REGULAR", total_cycles: 0, pricing_scheme: { fixed_price: { value: "29.00", currency_code: "USD" } } }] });
    // Not approved yet: nothing.
    expect((await service((tx) => confirmSubscription(tx, s.id, g.f)))!.status).toBe("pending");
    const one = g.pays(s.pp, 2900);
    expect((await service((tx) => confirmSubscription(tx, s.id, g.f)))!.status).toBe("active");
    await sale(g, one, s.pp, s.id);
    await sale(g, one, s.pp, s.id);
    expect(await subRow(s.id)).toMatchObject({ status: "active", paidCount: 1 });
    expect(await enrolled(email)).toBe("active");
    await sale(g, g.pays(s.pp, 2900), s.pp, s.id);
    expect((await subRow(s.id)).paidCount).toBe(2);

    // A failed renewal.
    const book = g.subs.get(s.pp)!;
    book.outstanding = 2900;
    book.failed = 1;
    for (let i = 0; i < 2; i++) await hook(g, "BILLING.SUBSCRIPTION.PAYMENT.FAILED", { id: s.pp, custom_id: s.id });
    expect((await subRow(s.id)).status).toBe("past_due");
    expect(await enrolled(email)).not.toBe("active");
    const [fails] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.subscription_payment_failures where subscription_id = ${s.id}::uuid`);
    expect(fails!.n).toBe(1);

    const token = retryToken(s.id);
    const realFetch = globalThis.fetch;
    globalThis.fetch = g.f;
    try {
      expect(await service((tx) => getRetryTarget(tx, token))).toMatchObject({ kind: "paypal", amount: 2900, currency: "USD", productName: "Membership" });
    } finally {
      globalThis.fetch = realFetch;
    }
    g.opts.collectFails = true;
    await expect(payPayPalDue(service, token, () => async () => {}, g.f, 1)).rejects.toThrow(/PayPal couldn't take the payment/);
    expect((await subRow(s.id)).status).toBe("past_due");
    g.opts.collectFails = false;
    book.status = "SUSPENDED"; // PayPal stops after the third failure.
    expect(await payPayPalDue(service, token, () => async () => {}, g.f, 1)).toBe("paid");
    expect(await subRow(s.id)).toMatchObject({ status: "active", paidCount: 3 });
    expect(await enrolled(email)).toBe("active");
    expect(book.status).toBe("ACTIVE");
    // The plan was kept: the next buyer uses the same one.
    await begin(g, product, "second@buyer.test");
    expect(g.plans).toHaveLength(1);
  });

  it("a payment for less, or in another currency, isn't counted", async () => {
    const g = paypal();
    const s = await begin(g, await monthly(), "less@buyer.test");
    g.pays(s.pp, 100);
    g.pays(s.pp, 2900, "AUD");
    expect((await service((tx) => confirmSubscription(tx, s.id, g.f)))!.status).toBe("pending");
    expect((await subRow(s.id)).paidCount).toBe(0);
  });

  it("instalments: PayPal charges the set number, then it's completed", async () => {
    const g = paypal();
    const s = await begin(g, await make("In two parts", 50, { billing: "instalments", billingInterval: "month", billingIntervalCount: 1, instalmentCount: 2 } as never), "parts@buyer.test");
    expect(g.plans[0]).toMatchObject({ billing_cycles: [{ total_cycles: 2 }] });
    for (let i = 0; i < 2; i++) await sale(g, g.pays(s.pp, 5000), s.pp, s.id);
    g.subs.get(s.pp)!.status = "EXPIRED";
    await hook(g, "BILLING.SUBSCRIPTION.EXPIRED", { id: s.pp, custom_id: s.id });
    expect(await subRow(s.id)).toMatchObject({ status: "completed", paidCount: 2 });
  });

  it("a free trial gives access without a charge, first billed when it ends", async () => {
    const g = paypal();
    const s = await begin(g, await make("Trial club", 15, { billing: "subscription", billingInterval: "month", billingIntervalCount: 1, trialDays: 7, courseId } as never), "trial@buyer.test");
    const body = g.calls.find((c) => c.method === "POST" && c.url.endsWith("/billing/subscriptions"))!.body;
    expect(Date.parse(String(body.start_time)) - Date.now()).toBeGreaterThan(6.9 * DAY);
    g.subs.get(s.pp)!.status = "ACTIVE";
    expect(await service((tx) => confirmSubscription(tx, s.id, g.f))).toMatchObject({ status: "active", trialEndsAt: expect.any(Date) });
    expect(await enrolled("trial@buyer.test")).toBe("active");
    expect((await subRow(s.id)).paidCount).toBe(0);
  });

  it("pauses and resumes; cancelling at the period's end keeps access until then", async () => {
    const g = paypal();
    const email = "leaver@buyer.test";
    const s = await begin(g, await monthly(), email);
    await sale(g, g.pays(s.pp, 2900), s.pp, s.id);
    for (const pause of [true, false]) {
      await as((tx) => requestSubscriptionPause(tx, s.id, pause));
      expect(await processSubscriptionPause(service, s.id, g.f)).toEqual({ status: pause ? "paused" : "resumed", error: null });
      expect(g.subs.get(s.pp)!.status).toBe(pause ? "SUSPENDED" : "ACTIVE");
      await hook(g, pause ? "BILLING.SUBSCRIPTION.SUSPENDED" : "BILLING.SUBSCRIPTION.ACTIVATED", { id: s.pp, custom_id: s.id });
      expect(!!(await subRow(s.id)).pausedAt).toBe(pause);
      expect((await subRow(s.id)).status).toBe("active");
    }
    await as((tx) => requestSubscriptionCancel(tx, s.id, true));
    expect(await processSubscriptionCancel(service, s.id, g.f)).toEqual({ status: "period_end", error: null });
    expect(g.subs.get(s.pp)!.status).toBe("CANCELLED");
    await hook(g, "BILLING.SUBSCRIPTION.CANCELLED", { id: s.pp, custom_id: s.id });
    expect(await subRow(s.id)).toMatchObject({ status: "active", cancelAtPeriodEnd: true });
    await endPayPalCancelled(service);
    expect(await enrolled(email)).toBe("active");
    await t.admin.update(subscriptions).set({ currentPeriodEnd: new Date(Date.now() - 1000) }).where(eq(subscriptions.id, s.id));
    expect(await endPayPalCancelled(service)).toBe(1);
    expect((await subRow(s.id)).status).toBe("cancelled");
    expect(await enrolled(email)).not.toBe("active");
  });

  it("cancelled now ends at once; a buyer who cancels at PayPal keeps what they paid for", async () => {
    const g = paypal();
    const product = await monthly();
    const a = await begin(g, product, "now@buyer.test");
    await sale(g, g.pays(a.pp, 2900), a.pp, a.id);
    await as((tx) => requestSubscriptionCancel(tx, a.id, false));
    expect((await processSubscriptionCancel(service, a.id, g.f)).status).toBe("cancelled");
    expect((await subRow(a.id)).status).toBe("cancelled");
    const b = await begin(g, product, "self@buyer.test");
    await sale(g, g.pays(b.pp, 2900), b.pp, b.id);
    g.subs.get(b.pp)!.status = "CANCELLED";
    await hook(g, "BILLING.SUBSCRIPTION.CANCELLED", { id: b.pp, custom_id: b.id });
    expect(await subRow(b.id)).toMatchObject({ status: "active", cancelAtPeriodEnd: true });
  });

  it("a renewal can be refunded", async () => {
    const g = paypal();
    const s = await begin(g, await monthly(), "back@buyer.test");
    await sale(g, g.pays(s.pp, 2900), s.pp, s.id);
    const [o] = await t.admin.select().from(orders).where(eq(orders.subscriptionId, s.id));
    const id = await as((tx) => requestRefund(tx, scope(), o!.id, { amount: 9 }));
    expect(await processRefund(service, id, g.f)).toEqual({ status: "succeeded", error: null });
    expect(g.calls.at(-1)).toMatchObject({ url: expect.stringMatching(/\/v1\/payments\/sale\/SALE\d+\/refund$/), body: { amount: { total: "9.00", currency: "USD" } } });
  });
});

describe("invoices and estimates", () => {
  const doc = async (kind: "invoice" | "estimate", currency: string, lines: { name: string; qty: number; unitPrice: number; productId?: string }[]) => {
    const contact = await as((tx) => createContact(tx, scope(), { firstName: "Ravi", email: `ravi${++n}@client.test` }));
    const id = await as((tx) => createDocument(tx, scope(), { kind, contactId: contact.id, title: "Work", gstMode: "non_gst", paymentLink: true, currency, lines: lines.map((l) => ({ ...l, rate: 0 })) } as never));
    const token = (await as((tx) => publishDocument(tx, sub, id, ORIGIN))).split("/").pop()!;
    if (kind === "estimate") await service((tx) => respondToDocument(tx, token, { accept: true, name: "Ravi" }));
    return { id, token };
  };

  it("a USD invoice opens PayPal and is paid by it; an INR one offers no online payment", async () => {
    const g = paypal();
    const inr = await doc("invoice", "INR", [{ name: "Audit", qty: 1, unitPrice: 5000 }]);
    expect((await service((tx) => getPublicDocument(tx, inr.token)))!.payOnline).toBe(false);
    const usd = await doc("invoice", "USD", [{ name: "Audit", qty: 1, unitPrice: 25_000 }]);
    expect((await service((tx) => getPublicDocument(tx, usd.token)))!.payOnline).toBe(true);
    const p = await service((tx) => startDocumentCheckout(tx, usd.token, ORIGIN, { popup: true }, g.f));
    expect(p.popup).toMatchObject({ gateway: "paypal", currency: "USD", amount: 25_000 });
    // Opened again: the same order, not another.
    const again = await service((tx) => startDocumentCheckout(tx, usd.token, ORIGIN, { popup: true }, g.f));
    expect(again.orderId).toBe(p.orderId);
    expect(g.books.size).toBe(1);
    g.approve((await row(p.orderId!)).providerRef);
    expect((await confirm(g, p.orderId!))!.status).toBe("paid");
    expect((await service((tx) => getPublicDocument(tx, usd.token)))!.payOnline).toBe(false);
  });

  it("a sent invoice switched to USD opens a new payment in USD; once part is paid the currency stays", async () => {
    const { id, token } = await doc("invoice", "GBP", [{ name: "Audit", qty: 1, unitPrice: 10_000 }]);
    const g = paypal();
    const one = await service((tx) => startDocumentCheckout(tx, token, ORIGIN, { popup: true }, g.f));
    await as((tx) => updateDocument(tx, sub, id, { currency: "USD" }));
    const two = await service((tx) => startDocumentCheckout(tx, token, ORIGIN, { popup: true }, g.f));
    expect(two.orderId).not.toBe(one.orderId);
    expect(two.popup).toMatchObject({ currency: "USD", amount: 10_000 });
    await as((tx) => recordDocumentPayment(tx, sub, id, { method: "bank", amount: 10 }));
    await expect(as((tx) => updateDocument(tx, sub, id, { currency: "GBP" }))).rejects.toThrow("Part of it is already paid");
  });

  it("a recurring estimate starts a PayPal subscription, its one-time items on the first payment", async () => {
    const g = paypal();
    const retainer = await make("Retainer", 200, { billing: "subscription", billingInterval: "month", billingIntervalCount: 1 } as never);
    const { token } = await doc("estimate", "USD", [
      { productId: retainer, name: "Retainer", qty: 1, unitPrice: 20_000 },
      { name: "Setup", qty: 1, unitPrice: 5000 },
    ]);
    expect(await service((tx) => startDocumentPayment(tx, token, ORIGIN, g.f))).toContain("sandbox.paypal.com");
    expect(g.plans[0]).toMatchObject({ billing_cycles: [{ tenure_type: "TRIAL", total_cycles: 1, pricing_scheme: { fixed_price: { value: "250.00" } } }, { tenure_type: "REGULAR", total_cycles: 0, pricing_scheme: { fixed_price: { value: "200.00" } } }] });
  });
});
