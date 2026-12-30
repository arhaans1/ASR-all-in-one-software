import { orders, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  clearGatewayTokens,
  confirmOrder,
  confirmPayuReturn,
  connectPaymentAccount,
  createAgency,
  createCoupon,
  createProduct,
  createSubAccount,
  gatewayE164,
  handlePaymentWebhook,
  listContacts,
  listOrders,
  listPaymentAccounts,
  openOrder,
  orderFallback,
  payuTxnId,
  processRefund,
  requestRefund,
  runPaymentChecks,
  saveStripePublishableKey,
  saveTaxProfile,
  setOrderBump,
  setProductQuantity,
  startCheckout,
  type ProviderKey,
} from "../src";

// Checkout pop-ups (docs/PAYMENTS.md "Checkout pop-ups") for every gateway but PayPal (paypal.test.ts): database and fake gateways, no network.

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
const ORIGIN = "https://crm.example.com";
const SECRET = { razorpay: "rzp_secret_value", stripe: "sk_test_secret_value_1", cashfree: "cfsk_ma_test_abcdef123456", payu: "eCwWELxi12", instamojo: "imClientSecretValue1" };
const HOOK = { razorpay: "whsec_rzp", stripe: "whsec_stripe", instamojo: "imPrivateSaltValue1" };
const buyer = { name: "Asha Iyer", email: "asha@buyer.test", phone: "+919876543210" };
const sha512 = (s: string) => createHash("sha512").update(s).digest("hex");

let t: TestDb;
let owner: string;
let agencyId: string;
let sub: string;
const products = {} as Record<ProviderKey, string>;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const row = async (id: string) => (await t.admin.select().from(orders).where(eq(orders.id, id)))[0]!;

type Call = { url: string; method: string; body: string; headers: Record<string, string> };
let n = 0;
/** Every gateway at once. `paid`: refs that were paid; `held`: Razorpay orders only authorised; `down`: hosts that fail. */
function gateways() {
  const calls: Call[] = [];
  const paid = new Set<string>();
  const held = new Set<string>();
  const failed = new Set<string>();
  const refuse = new Set<string>();
  const amounts = new Map<string, number>();
  const f = (async (input: string, init?: RequestInit) => {
    const url = String(input);
    const c = { url, method: init?.method ?? "GET", body: String(init?.body ?? ""), headers: { ...(init?.headers as Record<string, string>) } };
    calls.push(c);
    const post = c.method === "POST";
    for (const part of refuse) if (post && url.endsWith(part)) return Response.json({ error: { description: "Not enabled for this account" }, message: "Not enabled" }, { status: 400 });
    // Razorpay
    if (url.endsWith("/v1/orders") && post) {
      const id = `order_T${++n}`;
      amounts.set(id, JSON.parse(c.body).amount);
      return Response.json({ id, status: "created" });
    }
    const pays = url.match(/v1\/orders\/(order_\w+)\/payments$/)?.[1];
    if (pays) return Response.json({ items: paid.has(pays) ? [{ id: "pay_failed1", status: "failed" }, { id: `pay_${pays}`, status: "captured", amount: amounts.get(pays) }] : held.has(pays) ? [{ id: `pay_${pays}`, status: "authorized", amount: amounts.get(pays) }] : [] });
    const cap = url.match(/v1\/payments\/pay_(order_\w+)\/capture$/)?.[1];
    if (cap) {
      held.delete(cap);
      paid.add(cap);
      return Response.json({ id: `pay_${cap}`, status: "captured" });
    }
    const pay = url.match(/v1\/payments\/pay_(order_\w+)$/)?.[1];
    if (pay) return Response.json({ id: `pay_${pay}`, status: paid.has(pay) ? "captured" : "authorized", amount: amounts.get(pay) });
    const ord = url.match(/v1\/orders\/(order_\w+)$/)?.[1];
    if (ord) return Response.json({ id: ord, amount: amounts.get(ord), currency: "INR", status: paid.has(ord) ? "paid" : held.has(ord) ? "attempted" : "created" });
    if (url.endsWith("/payment_links") && post) {
      const id = `plink_p${++n}`;
      return Response.json({ id, short_url: `https://rzp.io/i/${id}` });
    }
    const link = url.match(/payment_links\/(plink_\w+)/)?.[1];
    if (link) return Response.json({ id: link, status: paid.has(link) ? "paid" : "created", payments: paid.has(link) ? [{ payment_id: `pay_${link}`, status: "captured" }] : [] });
    if (/payments\/\w+\/refund$/.test(url)) return Response.json({ id: `rfnd_${++n}`, status: "processed" });
    // Stripe
    if (url.endsWith("/v1/checkout/sessions") && post) {
      const id = `cs_test${++n}`;
      return Response.json(c.body.includes("ui_mode=embedded") ? { id, client_secret: `${id}_secret_x` } : { id, url: `https://checkout.stripe.com/${id}` });
    }
    const session = url.match(/checkout\/sessions\/(cs_test\d+)/)?.[1];
    if (session) return Response.json({ id: session, status: paid.has(session) ? "complete" : "open", ui_mode: "embedded", client_secret: `${session}_secret_x`, payment_status: paid.has(session) ? "paid" : "unpaid", payment_intent: `pi_${session}` });
    // Cashfree
    if (url.endsWith("/pg/orders") && post) return Response.json({ order_id: JSON.parse(c.body).order_id, payment_session_id: `session_${++n}`, order_status: "ACTIVE" });
    if (url.endsWith("/pg/links") && post) return Response.json({ link_id: JSON.parse(c.body).link_id, link_url: "https://payments.cashfree.com/links/x" });
    const cf = url.match(/pg\/orders\/(asr_\w+)$/)?.[1];
    if (cf) return Response.json({ order_id: cf, order_status: paid.has(cf) ? "PAID" : "ACTIVE", payment_session_id: "session_again" });
    if (/pg\/links\//.test(url)) return Response.json({ link_status: "ACTIVE" });
    if (/pg\/orders\/asr_\w+\/refunds$/.test(url)) return Response.json({ cf_refund_id: "cfr_1", refund_status: "SUCCESS" });
    // PayU
    if (url.includes("postservice.php")) {
      const q = new URLSearchParams(c.body);
      const id = q.get("var1")!;
      return Response.json({ status: 1, msg: "1 out of 1 Transactions Fetched Successfully", transaction_details: { [id]: { status: paid.has(id) ? "success" : failed.has(id) ? "failure" : "Not Found", mihpayid: paid.has(id) ? "4039" : undefined } } });
    }
    // Instamojo
    if (url.includes("/oauth2/token")) return Response.json({ access_token: "tok", expires_in: 3600 });
    if (url.endsWith("/v2/payment_requests/") && post) {
      const id = `im${++n}`;
      return Response.json({ id, longurl: `https://test.instamojo.com/@shop/${id}` });
    }
    const im = url.match(/payment_requests\/(im\d+)\//)?.[1];
    if (im) return Response.json({ id: im, status: paid.has(im) ? "Completed" : "Pending", longurl: `https://test.instamojo.com/@shop/${im}`, payments: paid.has(im) ? ["https://test.instamojo.com/v2/payments/MOJO1/"] : [] });
    return Response.json({});
  }) as unknown as typeof fetch;
  return { f, calls, paid, held, failed, refuse };
}

const start = (p: ProviderKey, g: ReturnType<typeof gateways>, input: Partial<Parameters<typeof startCheckout>[2]> = {}) =>
  service((tx) => startCheckout(tx, products[p], { ...buyer, popup: true, ...input }, ORIGIN, g.f)) as Promise<{ orderId: string; url: string; popup: import("../src").CheckoutPopup | null }>;
const hook = (p: ProviderKey, body: string, g: ReturnType<typeof gateways>, headers: Record<string, string> = {}) =>
  service((tx) => handlePaymentWebhook(tx, p, sub, body, new Headers(headers), undefined, g.f));
const razorpayHook = (body: string, g: ReturnType<typeof gateways>) => hook("razorpay", body, g, { "x-razorpay-signature": createHmac("sha256", HOOK.razorpay).update(body).digest("hex") });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  sub = await as((tx) => createSubAccount(tx, { agencyId, name: "Yoga Studio" }));
  // The account's own look (Brand kit colour, Settings logo) and its GST details.
  await as((tx) => saveTaxProfile(tx, { agencyId, subAccountId: sub }, { gstin: "27AAPFU0939F1ZV", legalName: "Yoga Studio LLP", address: "12 MG Road\nPune 411001", hsnSac: "999293", gstRate: 18, invoicePrefix: "yog" }));
  await t.admin.execute(sql`update public.tax_profiles set logo_url = 'https://cdn.example.com/logo.png' where sub_account_id = ${sub}::uuid`);
  await t.admin.execute(sql`update public.agencies set branding = '{"primaryColor":"#12ab34"}'::jsonb where id = ${agencyId}::uuid`);
  const scope = { agencyId, subAccountId: sub, userId: owner };
  const ok = async () => {};
  await as((tx) => connectPaymentAccount(tx, scope, { provider: "razorpay", publicKey: "rzp_test_abc123", secret: SECRET.razorpay, webhookSecret: HOOK.razorpay }, ok));
  await as((tx) => connectPaymentAccount(tx, scope, { provider: "stripe", publicKey: "pk_test_abcdefghijkl", secret: SECRET.stripe, webhookSecret: HOOK.stripe }, ok));
  await as((tx) => connectPaymentAccount(tx, scope, { provider: "cashfree", mode: "test", publicKey: "TEST_APP", secret: SECRET.cashfree }, ok));
  await as((tx) => connectPaymentAccount(tx, scope, { provider: "payu", mode: "test", publicKey: "gtKFFx", secret: SECRET.payu }, ok));
  await as((tx) => connectPaymentAccount(tx, scope, { provider: "instamojo", mode: "test", publicKey: "imClientIdValue1", secret: SECRET.instamojo, webhookSecret: HOOK.instamojo }, ok));
  for (const provider of ["razorpay", "stripe", "cashfree", "payu", "instamojo"] as const)
    products[provider] = await as((tx) => createProduct(tx, { agencyId, subAccountId: sub }, { name: `${provider} course`, description: null, price: 499, currency: provider === "stripe" ? "USD" : "INR", provider, tags: [`bought-${provider}`], successMessage: null, redirectUrl: null }));
});
beforeEach(() => clearGatewayTokens());
afterAll(async () => t?.cleanup());

describe("buyers' numbers for gateways", () => {
  it.each([
    ["+919876543210", "+919876543210"],
    ["9876543210", "+919876543210"],
    ["919876543210", "+919876543210"],
    ["+91 98765 43210", "+919876543210"],
    ["+91919876543210", "+919876543210"],
    ["+91 +91 98765 43210", "+919876543210"],
    ["+91 09876543210", "+919876543210"],
    ["+1 415 555 2671", "+14155552671"],
    ["+1 1 415 555 2671", "+14155552671"],
    ["+971501234567", "+971501234567"],
    ["", ""],
    ["12", ""],
  ])("%s → %s", (raw, want) => expect(gatewayE164(raw)).toBe(want));
});

describe("what each gateway's window gets", () => {
  it("Razorpay: an auto-captured order, the buyer, the brand and the exact total", async () => {
    const g = gateways();
    const r = await start("razorpay", g, { phone: "+91919876543210" });
    const body = JSON.parse(g.calls.find((c) => c.url.endsWith("/v1/orders"))!.body);
    expect(body).toMatchObject({ amount: 49900, currency: "INR", receipt: r.orderId.replace(/-/g, ""), notes: { order_id: r.orderId }, payment: { capture: "automatic" } });
    expect(g.calls.some((c) => c.url.includes("payment_links"))).toBe(false);
    const ref = (await row(r.orderId)).providerRef;
    expect(r.popup).toEqual({
      gateway: "razorpay",
      options: {
        key: "rzp_test_abc123",
        order_id: ref,
        amount: 49900,
        currency: "INR",
        name: "Yoga Studio",
        description: "razorpay course",
        image: "https://cdn.example.com/logo.png",
        prefill: { name: "Asha Iyer", email: "asha@buyer.test", contact: "+919876543210" },
        notes: { order_id: r.orderId },
        theme: { color: "#12ab34" },
        retry: { enabled: true },
        callback_url: `${ORIGIN}/api/pay/razorpay/order/${r.orderId}`,
      },
    });
    expect(r.url).toBe(`${ORIGIN}/api/pay/fallback/${r.orderId}`);
  });

  it("Stripe: an embedded session with the email, and the publishable key only", async () => {
    const g = gateways();
    const r = await start("stripe", g);
    const call = g.calls.find((c) => c.url.endsWith("/checkout/sessions"))!;
    const q = new URLSearchParams(call.body);
    expect(call.headers["Stripe-Version"]).toBe("2024-06-20");
    expect(Object.fromEntries(q)).toMatchObject({ ui_mode: "embedded", customer_email: "asha@buyer.test", "line_items[0][price_data][unit_amount]": "49900", return_url: `${ORIGIN}/pay/return?order=${r.orderId}` });
    expect(q.has("success_url")).toBe(false);
    expect(r.popup).toMatchObject({ gateway: "stripe", publishableKey: "pk_test_abcdefghijkl", brand: { name: "Yoga Studio", logoUrl: "https://cdn.example.com/logo.png", color: "#12ab34" } });
  });

  it("Cashfree: an order and its payment session, with a phone it takes", async () => {
    const g = gateways();
    const r = await start("cashfree", g);
    const body = JSON.parse(g.calls.find((c) => c.url.endsWith("/pg/orders"))!.body);
    expect(body).toMatchObject({ order_amount: 499, order_currency: "INR", customer_details: { customer_phone: "9876543210", customer_name: "Asha Iyer", customer_email: "asha@buyer.test" }, order_meta: { notify_url: `${ORIGIN}/api/payments/webhook/cashfree/${sub}` } });
    expect(body.order_id).toMatch(/^asr_[0-9a-f]{32}_[0-9a-f]{6}$/);
    expect(body.order_id.length).toBeLessThanOrEqual(45);
    expect(r.popup).toMatchObject({ gateway: "cashfree", mode: "sandbox", sessionId: expect.stringMatching(/^session_/) });
    await start("cashfree", g, { phone: "+14155552671" });
    expect(JSON.parse(g.calls.filter((c) => c.url.endsWith("/pg/orders"))[1]!.body).customer_details.customer_phone).toBe("+14155552671");
  });

  it("PayU: the signed form for Bolt, never the salt", async () => {
    const g = gateways();
    const r = await start("payu", g);
    expect(r.popup).toMatchObject({ gateway: "payu", mode: "test", fields: { key: "gtKFFx", txnid: payuTxnId(r.orderId), amount: "499.00", firstname: "Asha Iyer", email: "asha@buyer.test", phone: "9876543210", udf1: r.orderId, surl: `${ORIGIN}/api/pay/payu/return/${r.orderId}` } });
    if (r.popup?.gateway !== "payu") throw new Error("payu");
    const x = r.popup.fields;
    expect(x.hash).toBe(sha512(`${x.key}|${x.txnid}|${x.amount}|${x.productinfo}|${x.firstname}|${x.email}|${x.udf1}||||||||||${SECRET.payu}`));
  });

  it("Instamojo: the payment request's page", async () => {
    const g = gateways();
    const r = await start("instamojo", g);
    expect(r.popup).toEqual({ gateway: "instamojo", url: r.url });
  });

  it("no gateway's secret is ever in what the browser gets", async () => {
    for (const p of ["razorpay", "stripe", "cashfree", "payu", "instamojo"] as const) {
      const text = JSON.stringify(await start(p, gateways()));
      for (const s of [...Object.values(SECRET), ...Object.values(HOOK)]) expect(text).not.toContain(s);
    }
  });

  it("quantity, order bump, coupon and GST: the window's amount is the order's exact total", async () => {
    const scope = { agencyId, subAccountId: sub, userId: owner };
    const make = (name: string, price: number, more = {}) => as((tx) => createProduct(tx, scope, { name, description: null, price, currency: "INR", provider: "razorpay", tags: [], successMessage: null, redirectUrl: null, ...more }));
    const workbook = await make("Workbook", 500);
    const plan = await make("Yoga plan", 2000, { gstApplicable: true, gstInclusive: false });
    await as((tx) => setOrderBump(tx, sub, plan, { bumpProductId: workbook }));
    await as((tx) => setProductQuantity(tx, sub, plan, 5));
    await as((tx) => createCoupon(tx, scope, { code: "TEN", kind: "percent", value: 10 }));
    const g = gateways();
    const r = (await service((tx) => startCheckout(tx, plan, { ...buyer, popup: true, quantity: 2, bump: true, coupon: "TEN" }, ORIGIN, g.f))) as Awaited<ReturnType<typeof start>>;
    // 2 × ₹2,000 less 10% plus 18% GST, and the ₹500 workbook (no GST) less 10%.
    const total = 424800 + 45000;
    expect((await row(r.orderId)).amount).toBe(total);
    expect(JSON.parse(g.calls.find((c) => c.url.endsWith("/v1/orders"))!.body).amount).toBe(total);
    if (r.popup?.gateway !== "razorpay") throw new Error("razorpay");
    expect(r.popup.options).toMatchObject({ amount: total, currency: "INR" });
    expect(r.popup.options.description).toMatch(/Yoga plan.*Workbook/);
    const again = await service((tx) => openOrder(tx, r.orderId, ORIGIN, null, g.f));
    expect(again).toMatchObject({ amount: total, title: "2 × Yoga plan + Workbook", popup: { options: { amount: total } } });
  });
});

describe("counted once, however the news arrives", () => {
  const REFS: Record<Exclude<ProviderKey, "paypal">, (g: ReturnType<typeof gateways>, id: string) => Promise<void>> = {
    razorpay: async (g, id) => {
      const ref = (await row(id)).providerRef;
      for (const body of [
        JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: `pay_${ref}`, order_id: ref } } } }),
        JSON.stringify({ event: "order.paid", payload: { order: { entity: { id: ref } }, payment: { entity: { id: `pay_${ref}`, order_id: ref } } } }),
      ])
        await razorpayHook(body, g);
    },
    stripe: async (g, id) => {
      const ref = (await row(id)).providerRef;
      const body = JSON.stringify({ type: "checkout.session.completed", data: { object: { id: ref, mode: "payment", payment_status: "paid", payment_intent: `pi_${ref}` } } });
      const ts = Math.floor(Date.now() / 1000);
      await hook("stripe", body, g, { "stripe-signature": `t=${ts},v1=${createHmac("sha256", HOOK.stripe).update(`${ts}.${body}`).digest("hex")}` });
    },
    cashfree: async (g, id) => {
      const ref = (await row(id)).providerRef;
      const body = JSON.stringify({ type: "PAYMENT_SUCCESS_WEBHOOK", data: { order: { order_id: ref, order_tags: { order_id: id } }, payment: { payment_status: "SUCCESS", cf_payment_id: 1 } } });
      const ts = String(Date.now());
      await hook("cashfree", body, g, { "x-webhook-timestamp": ts, "x-webhook-signature": createHmac("sha256", SECRET.cashfree).update(ts + body).digest("base64") });
    },
    payu: async (g, id) => {
      const o = await row(id);
      const x: Record<string, string> = { key: "gtKFFx", txnid: o.providerRef, amount: "499.00", productinfo: "payu course", firstname: "Asha Iyer", email: "asha@buyer.test", udf1: id, status: "success", mihpayid: "4039" };
      x.hash = sha512(`${SECRET.payu}|success||||||||||${x.udf1}|${x.email}|${x.firstname}|${x.productinfo}|${x.amount}|${x.txnid}|${x.key}`);
      await hook("payu", new URLSearchParams(x).toString(), g);
    },
    instamojo: async (g, id) => {
      const x: Record<string, string> = { payment_id: "MOJO1", payment_request_id: (await row(id)).providerRef, status: "Credit", amount: "499.00" };
      const mac = createHmac("sha1", HOOK.instamojo).update(Object.keys(x).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())).map((k) => x[k]).join("|")).digest("hex");
      await hook("instamojo", new URLSearchParams({ ...x, mac }).toString(), g);
    },
  };

  it.each(["razorpay", "stripe", "cashfree", "payu", "instamojo"] as const)("%s: tab closed (webhook only), then the return page and the tick too", async (p) => {
    const g = gateways();
    const email = `${p}@buyer.test`;
    const r = await start(p, g, { email });
    g.paid.add((await row(r.orderId)).providerRef);
    await REFS[p](g, r.orderId); // no one came back
    const first = await row(r.orderId);
    expect(first).toMatchObject({ status: "paid" });
    const again: string[] = [];
    const confirmed = await service((tx) => confirmOrder(tx, r.orderId, g.f, async (id) => void again.push(id)));
    expect(confirmed!.status).toBe("paid");
    await REFS[p](g, r.orderId);
    expect(again).toEqual([]);
    const after = await row(r.orderId);
    expect(after.paidAt).toEqual(first.paidAt);
    const { rows } = await as((tx) => listContacts(tx, sub, { q: email }));
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0])).toContain(`bought-${p}`);
  });

  it("Razorpay: the window's signed answer pays it at once; a forged one, or an uncaptured payment, doesn't", async () => {
    const g = gateways();
    const r = await start("razorpay", g);
    const ref = (await row(r.orderId)).providerRef;
    const signed = { razorpay_order_id: ref, razorpay_payment_id: `pay_${ref}`, razorpay_signature: createHmac("sha256", SECRET.razorpay).update(`${ref}|pay_${ref}`).digest("hex") };
    expect((await service((tx) => confirmOrder(tx, r.orderId, g.f, undefined, { ...signed, razorpay_signature: "0".repeat(64) })))!.status).toBe("pending");
    expect((await service((tx) => confirmOrder(tx, r.orderId, g.f, undefined, signed)))!.status).toBe("pending"); // Razorpay says not captured
    g.paid.add(ref);
    expect((await service((tx) => confirmOrder(tx, r.orderId, g.f, undefined, signed)))!.status).toBe("paid");
    expect((await row(r.orderId)).providerPaymentId).toBe(`pay_${ref}`);
  });

  it("Razorpay: a payment that was only authorised is captured, then counted", async () => {
    const g = gateways();
    const r = await start("razorpay", g);
    const ref = (await row(r.orderId)).providerRef;
    g.held.add(ref);
    expect((await service((tx) => confirmOrder(tx, r.orderId, g.f)))!.status).toBe("paid");
    expect(JSON.parse(g.calls.find((c) => c.url.endsWith("/capture"))!.body)).toEqual({ amount: 49900, currency: "INR" });
  });

  it("a webhook sent again after a refund doesn't make the order paid again", async () => {
    const g = gateways();
    const r = await start("razorpay", g);
    g.paid.add((await row(r.orderId)).providerRef);
    await REFS.razorpay(g, r.orderId);
    const refundId = await as((tx) => requestRefund(tx, { agencyId, subAccountId: sub, userId: owner }, r.orderId, {}));
    expect(await processRefund(service, refundId, g.f)).toEqual({ status: "succeeded", error: null });
    expect(g.calls.at(-1)!.url).toBe(`https://api.razorpay.com/v1/payments/pay_${(await row(r.orderId)).providerRef}/refund`);
    expect((await row(r.orderId)).status).toBe("refunded");
    await REFS.razorpay(g, r.orderId);
    expect((await row(r.orderId)).status).toBe("refunded");
  });
});

describe("the payment page as the fallback", () => {
  it("is made once, and either one being paid pays the order once", async () => {
    const g = gateways();
    const r = await start("razorpay", g);
    const popupRef = (await row(r.orderId)).providerRef;
    const url = await service((tx) => orderFallback(tx, r.orderId, ORIGIN, {}, g.f));
    expect(url).toMatch(/^https:\/\/rzp\.io\/i\/plink_/);
    expect(await service((tx) => orderFallback(tx, r.orderId, ORIGIN, {}, g.f))).toBe(url);
    expect(g.calls.filter((c) => c.method === "POST" && c.url.endsWith("/payment_links"))).toHaveLength(1);
    const link = (await row(r.orderId)).fallbackRef!;
    const body = JSON.stringify({ event: "payment_link.paid", payload: { payment_link: { entity: { id: link } }, payment: { entity: { id: "pay_L" } } } });
    await razorpayHook(body, g);
    // The paid reference is the order's now, so refunds find the payment.
    expect(await row(r.orderId)).toMatchObject({ status: "paid", providerRef: link, fallbackRef: popupRef, providerPaymentId: "pay_L" });
    expect(await service((tx) => orderFallback(tx, r.orderId, ORIGIN, {}, g.f))).toBe(`${ORIGIN}/pay/return?order=${r.orderId}`);
  });

  it("the return page finds a payment made on either reference", async () => {
    const g = gateways();
    const r = await start("razorpay", g);
    await service((tx) => orderFallback(tx, r.orderId, ORIGIN, {}, g.f));
    g.paid.add((await row(r.orderId)).fallbackRef!);
    expect((await service((tx) => confirmOrder(tx, r.orderId, g.f)))!.status).toBe("paid");
  });

  it("Stripe closes the embedded checkout once its page is used", async () => {
    const g = gateways();
    const r = await start("stripe", g);
    const ref = (await row(r.orderId)).providerRef;
    expect(await service((tx) => orderFallback(tx, r.orderId, ORIGIN, { cancelUrl: "https://shop.example.com/offer" }, g.f))).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    expect(g.calls.some((c) => c.url.endsWith(`/checkout/sessions/${ref}/expire`))).toBe(true);
    expect(new URLSearchParams(g.calls.filter((c) => c.url.endsWith("/checkout/sessions")).at(-1)!.body).get("cancel_url")).toBe("https://shop.example.com/offer");
  });

  it.each([["razorpay", "/v1/orders", "rzp.io"], ["cashfree", "/pg/orders", "payments.cashfree.com"]] as const)("%s refusing the pop-up's order: its payment page straight away", async (p, path, host) => {
    const g = gateways();
    g.refuse.add(path);
    const r = await start(p, g);
    expect(r.popup).toBeNull();
    expect(new URL(r.url).host).toContain(host);
  });

  it("callers that can't open a window (and links sent before) still get a payment page, paid as always", async () => {
    const g = gateways();
    const r = await start("razorpay", g, { popup: undefined });
    expect(r).toMatchObject({ popup: null, url: expect.stringMatching(/^https:\/\/rzp\.io\/i\//) });
    const o = await row(r.orderId);
    expect(o.providerRef).toMatch(/^plink_/);
    // Its own page has no window for it, only the link it already has.
    const open = await service((tx) => openOrder(tx, r.orderId, ORIGIN, null, g.f));
    expect(open).toMatchObject({ status: "pending", popup: null });
    const body = JSON.stringify({ event: "payment_link.paid", payload: { payment_link: { entity: { id: o.providerRef } }, payment: { entity: { id: "pay_old" } } } });
    await razorpayHook(body, g);
    expect((await row(r.orderId)).status).toBe("paid");
  });

  it("an order from days ago can't be paid any more", async () => {
    const g = gateways();
    const r = await start("razorpay", g);
    await t.admin.execute(sql`update public.orders set created_at = now() - interval '2 days' where id = ${r.orderId}::uuid`);
    expect(await service((tx) => orderFallback(tx, r.orderId, ORIGIN, {}, g.f))).toBeNull();
  });
});

describe("trying again", () => {
  it.each(["razorpay", "stripe", "cashfree", "instamojo"] as const)("%s: the same payment opens again, no second order at the gateway", async (p) => {
    const g = gateways();
    const r = await start(p, g);
    const posts = g.calls.filter((c) => c.method === "POST" && !c.url.includes("oauth2")).length;
    const open = await service((tx) => openOrder(tx, r.orderId, ORIGIN, null, g.f));
    expect(open).toMatchObject({ title: `${p} course`, amount: 49900, brand: { name: "Yoga Studio" }, popup: { gateway: p } });
    expect(g.calls.filter((c) => c.method === "POST" && !c.url.includes("oauth2"))).toHaveLength(posts);
  });

  it("PayU: a new transaction id after a failed one; a late success on the first still counts", async () => {
    const g = gateways();
    const r = await start("payu", g);
    const first = (await row(r.orderId)).providerRef;
    const same = await service((tx) => openOrder(tx, r.orderId, ORIGIN, null, g.f));
    expect(same!.popup).toMatchObject({ fields: { txnid: first } }); // never tried: still good
    g.failed.add(first);
    const again = await service((tx) => openOrder(tx, r.orderId, ORIGIN, null, g.f));
    const second = (await row(r.orderId)).providerRef;
    expect(second).not.toBe(first);
    expect(again!.popup).toMatchObject({ fields: { txnid: second } });
    g.failed.delete(first);
    g.paid.add(first);
    const x: Record<string, string> = { key: "gtKFFx", txnid: first, amount: "499.00", productinfo: "payu course", firstname: "Asha Iyer", email: "asha@buyer.test", udf1: r.orderId, status: "success" };
    x.hash = sha512(`${SECRET.payu}|success||||||||||${x.udf1}|${x.email}|${x.firstname}|${x.productinfo}|${x.amount}|${x.txnid}|${x.key}`);
    expect(await service((tx) => confirmPayuReturn(tx, r.orderId, x, g.f))).toBe(true);
    expect(await row(r.orderId)).toMatchObject({ status: "paid", providerRef: first });
  });
});

describe("the jobs tick's payment checks", () => {
  it("counts a payment nobody told us about, once, and leaves abandoned ones pending", async () => {
    await t.admin.execute(sql`update public.orders set checked_at = now()`);
    const g = gateways();
    const paid = await start("razorpay", g, { email: "closed-tab@buyer.test" });
    const left = await start("cashfree", g);
    const young = await start("razorpay", g);
    await t.admin.execute(sql`update public.orders set created_at = now() - interval '10 minutes' where id in (${paid.orderId}::uuid, ${left.orderId}::uuid)`);
    g.paid.add((await row(paid.orderId)).providerRef);
    g.paid.add((await row(young.orderId)).providerRef);
    const done: string[] = [];
    const run = () => runPaymentChecks(service, () => async (id) => void done.push(id), {}, g.f);
    expect(await run()).toEqual({ checked: 2, paid: 1 });
    expect(await run()).toEqual({ checked: 0, paid: 0 });
    expect(done).toEqual([paid.orderId]);
    expect((await row(paid.orderId)).status).toBe("paid");
    expect((await row(left.orderId)).status).toBe("pending");
    expect((await row(young.orderId)).status).toBe("pending"); // too new: the buyer is still paying
  });
});

describe("around it", () => {
  it("orders look the same to the team and to AI tools", async () => {
    const g = gateways();
    const popup = await start("razorpay", g, { email: "same@buyer.test" });
    const link = await start("razorpay", g, { email: "same@buyer.test", popup: undefined });
    const list = JSON.parse(JSON.stringify(await as((tx) => listOrders(tx, sub)))) as Record<string, unknown>[];
    const pick = (id: string) => list.find((o) => o.id === id)!;
    expect(Object.keys(pick(popup.orderId)).sort()).toEqual(Object.keys(pick(link.orderId)).sort());
    expect(pick(popup.orderId)).toMatchObject({ status: "pending", provider: "razorpay", amount: 49900 });
  });

  it("Stripe without a publishable key keeps its own page until the key is added", async () => {
    const scope = { agencyId, subAccountId: sub, userId: owner };
    await as((tx) => connectPaymentAccount(tx, scope, { provider: "stripe", secret: SECRET.stripe, webhookSecret: HOOK.stripe }, async () => {}));
    const g = gateways();
    expect(await start("stripe", g)).toMatchObject({ popup: null, url: expect.stringMatching(/^https:\/\/checkout\.stripe\.com/) });
    await expect(as((tx) => saveStripePublishableKey(tx, sub, "pk_live_abcdefghijkl"))).rejects.toThrow(/both be test keys/);
    await expect(as((tx) => saveStripePublishableKey(tx, sub, "sk_test_abcdefghijkl"))).rejects.toThrow(/start with pk_/);
    await as((tx) => saveStripePublishableKey(tx, sub, "pk_test_abcdefghijkl"));
    expect((await as((tx) => listPaymentAccounts(tx, sub))).find((a) => a.provider === "stripe")).toMatchObject({ publicKey: "pk_test_abcdefghijkl", hasWebhookSecret: true });
    expect((await start("stripe", g)).popup).toMatchObject({ gateway: "stripe" });
  });

  it("the new database functions are for the server only", async () => {
    const id = "00000000-0000-4000-8000-000000000000";
    for (const q of [sql`select app.order_payment_details(${id}::uuid)`, sql`select app.order_set_fallback(${id}::uuid, 'a', 'b')`, sql`select app.orders_to_check(1)`, sql`select app.order_new_ref(${id}::uuid, 'a', 'b')`]) {
      await expect(as((tx) => tx.execute(q))).rejects.toThrow();
      await expect(withAnon(t.admin, (tx) => tx.execute(q))).rejects.toThrow();
    }
  });
});
