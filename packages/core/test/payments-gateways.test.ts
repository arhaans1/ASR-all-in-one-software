import { withService, withUser, type UserTx } from "@asr/db";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  clearGatewayTokens,
  clearPaypalTokens,
  confirmOrder,
  confirmPayuReturn,
  connectPaymentAccount,
  createAgency,
  createProduct,
  createSubAccount,
  getPublicProduct,
  handlePaymentWebhook,
  listOrders,
  listPaymentAccounts,
  payuStartForm,
  payuTxnId,
  processRefund,
  requestRefund,
  startCheckout,
  updateProduct,
  verifyCredentials,
} from "../src";

// PayU, Cashfree, Instamojo and PayPal through the real checkout, webhook and refund paths (database + mocked fetch only).

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const base = { description: null, tags: ["buyer"], successMessage: null, redirectUrl: null };
const CF_SECRET = "cfsk_ma_test_abcdef123456";
const SALT = "eCwWELxi12";
const sha512 = (s: string) => createHash("sha512").update(s).digest("hex");

type Call = { url: string; method: string; body: string };
function fake(handler: (c: Call) => Response) {
  const calls: Call[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    const c = { url: String(url), method: init?.method ?? "GET", body: String(init?.body ?? "") };
    calls.push(c);
    return handler(c);
  }) as unknown as typeof fetch;
  return { f, calls };
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Yoga Studio" }));
  clearGatewayTokens();
});

afterAll(async () => {
  await t?.cleanup();
});

describe("PayU, Cashfree and Instamojo", () => {
  it("connects with Test / Live and checks the keys on the right host; the webhook secret is the secret key or salt", async () => {
    const ok = async () => {};
    await expect(as((tx) => connectPaymentAccount(tx, scope(), { provider: "cashfree", mode: "test", publicKey: "x", secret: CF_SECRET }, ok))).rejects.toThrow("Cashfree App ID");
    await expect(as((tx) => connectPaymentAccount(tx, scope(), { provider: "cashfree", mode: "live", publicKey: "TEST12345APP", secret: CF_SECRET }, ok))).rejects.toThrow("pick Test");
    // @ts-expect-error mode is required for these gateways
    await expect(as((tx) => connectPaymentAccount(tx, scope(), { provider: "payu", publicKey: "gtKFFx", secret: SALT }, ok))).rejects.toThrow();
    await expect(
      // @ts-expect-error Instamojo needs the private salt
      as((tx) => connectPaymentAccount(tx, scope(), { provider: "instamojo", mode: "test", publicKey: "clientid1234567890", secret: "clientsecret1234567890" }, ok)),
    ).rejects.toThrow();

    // The real key check, against a fake Cashfree sandbox: it must use the sandbox host for test mode.
    const cf = fake((c) => (c.url.startsWith("https://sandbox.cashfree.com/pg/links/") ? Response.json({ code: "link_not_found" }, { status: 404 }) : Response.json({ message: "authentication Failed" }, { status: 401 })));
    await as((tx) => connectPaymentAccount(tx, scope(), { provider: "cashfree", mode: "test", publicKey: "TEST12345APP", secret: CF_SECRET }, (c) => verifyCredentials(c, cf.f)));
    expect(cf.calls).toHaveLength(1);
    await expect(as((tx) => connectPaymentAccount(tx, scope(), { provider: "cashfree", mode: "live", publicKey: "LIVEAPP12345", secret: "cfsk_ma_prod_abcdef123456" }, (c) => verifyCredentials(c, cf.f)))).rejects.toThrow(
      "Cashfree rejected these keys",
    );
    await as((tx) => connectPaymentAccount(tx, scope(), { provider: "payu", mode: "test", publicKey: "gtKFFx", secret: SALT }, ok));
    await as((tx) => connectPaymentAccount(tx, scope(), { provider: "instamojo", mode: "live", publicKey: "clientid1234567890", secret: "clientsecret1234567890", webhookSecret: "privatesalt12345" }, ok));
    const accounts = await as((tx) => listPaymentAccounts(tx, subAccountId));
    expect(accounts.find((a) => a.provider === "cashfree")).toMatchObject({ publicKey: "TEST12345APP", keyHint: "3456", testMode: 1, hasWebhookSecret: true });
    expect(accounts.find((a) => a.provider === "payu")).toMatchObject({ testMode: 1, hasWebhookSecret: true });
    expect(accounts.find((a) => a.provider === "instamojo")).toMatchObject({ testMode: 0, hasWebhookSecret: true });
  });

  it("products: one-time only (and INR for PayU / Instamojo)", async () => {
    await expect(
      as((tx) => createProduct(tx, { agencyId, subAccountId }, { ...base, name: "Club", price: 999, currency: "INR", provider: "cashfree", billing: "subscription", billingInterval: "month", billingIntervalCount: 1 })),
    ).rejects.toThrow("Cashfree takes one-time payments only");
    await expect(as((tx) => createProduct(tx, { agencyId, subAccountId }, { ...base, name: "Course", price: 99, currency: "USD", provider: "payu" }))).rejects.toThrow("PayU takes INR prices only");
    // A subscription product moved to a one-time-only gateway without restating its billing: the database refuses it.
    const club = await as((tx) => createProduct(tx, { agencyId, subAccountId }, { ...base, name: "Club", price: 999, currency: "INR", provider: "razorpay", billing: "subscription", billingInterval: "month", billingIntervalCount: 1 }));
    await expect(as((tx) => updateProduct(tx, subAccountId, club, { ...base, name: "Club", price: 999, currency: "INR", provider: "cashfree" }))).rejects.toThrow("Subscriptions and instalments need Razorpay or Stripe");
  });

  it("Cashfree: the checkout makes a sandbox payment link, the signed webhook marks the order paid, and a refund goes to the order", async () => {
    const productId = await as((tx) => createProduct(tx, { agencyId, subAccountId }, { ...base, name: "Yoga course", price: 499.5, currency: "INR", provider: "cashfree" }));
    expect(await service((tx) => getPublicProduct(tx, productId))).toMatchObject({ provider: "cashfree", ready: true, phoneRequired: true });
    const cf = fake((c) => {
      if (c.method === "POST" && c.url.endsWith("/links")) return Response.json({ link_id: JSON.parse(c.body).link_id, link_url: "https://payments-test.cashfree.com/links/xyz" });
      if (c.url.includes("/refunds")) return Response.json({ cf_refund_id: 777, refund_status: "SUCCESS" });
      return Response.json({ link_status: "ACTIVE" });
    });
    await expect(service((tx) => startCheckout(tx, productId, { name: "Kavya Rao", email: "kavya@example.com", phone: "" }, "https://app.test", cf.f))).rejects.toThrow("Enter your phone number.");
    const { orderId, url } = await service((tx) => startCheckout(tx, productId, { name: "Kavya Rao", email: "kavya@example.com", phone: "+91 98450 12347" }, "https://app.test", cf.f));
    expect(url).toBe("https://payments-test.cashfree.com/links/xyz");
    expect(cf.calls[0]!.url).toBe("https://sandbox.cashfree.com/pg/links"); // test mode, loaded from the account
    const sent = JSON.parse(cf.calls[0]!.body);
    expect(sent).toMatchObject({ link_id: orderId.replace(/-/g, ""), link_amount: 499.5, customer_details: { customer_phone: "9845012347" } });
    expect(sent.link_meta).toEqual({ return_url: `https://app.test/pay/return?order=${orderId}`, notify_url: `https://app.test/api/payments/webhook/cashfree/${subAccountId}` });

    const body = JSON.stringify({ type: "PAYMENT_LINK_EVENT", data: { link_id: orderId.replace(/-/g, ""), link_status: "PAID", order: { order_id: "CFPay_xyz_1", transaction_status: "SUCCESS" } } });
    const ts = String(Date.now());
    const sign = (secret: string) => new Headers({ "x-webhook-timestamp": ts, "x-webhook-signature": createHmac("sha256", secret).update(ts + body).digest("base64") });
    expect(await service((tx) => handlePaymentWebhook(tx, "cashfree", subAccountId, body, sign("wrong")))).toBe(false);
    expect(await service((tx) => handlePaymentWebhook(tx, "cashfree", subAccountId, body, sign(CF_SECRET)))).toBe(true);
    const order = (await as((tx) => listOrders(tx, subAccountId))).find((o) => o.id === orderId)!;
    expect(order).toMatchObject({ status: "paid", provider: "cashfree", providerPaymentId: "CFPay_xyz_1", amount: 49_950 });

    const refundId = await as((tx) => requestRefund(tx, scope(), orderId, { amount: 100, reason: "Changed plans", revokeAccess: false }));
    expect(await processRefund(service, refundId, cf.f)).toEqual({ status: "succeeded", error: null });
    const refundCall = cf.calls.find((c) => c.url.includes("/refunds"))!;
    expect(refundCall.url).toBe("https://sandbox.cashfree.com/pg/orders/CFPay_xyz_1/refunds");
    expect(JSON.parse(refundCall.body)).toMatchObject({ refund_amount: 100, refund_id: refundId.replace(/-/g, "") });
    expect((await as((tx) => listOrders(tx, subAccountId))).find((o) => o.id === orderId)).toMatchObject({ refundedAmount: 10_000 });
  });

  it("PayU: the checkout goes to our start page, which signs the form; the return is checked with the reverse hash and verify_payment", async () => {
    const productId = await as((tx) => createProduct(tx, { agencyId, subAccountId }, { ...base, name: "Mat", price: 1200, currency: "INR", provider: "payu" }));
    const none = fake(() => Response.json({}));
    const { orderId, url } = await service((tx) => startCheckout(tx, productId, { name: "Kavya Rao", email: "kavya@example.com", phone: "9845012347" }, "https://app.test", none.f));
    expect(url).toBe(`https://app.test/api/pay/payu/start/${orderId}`);
    expect(none.calls).toHaveLength(0);
    const txnid = payuTxnId(orderId);

    const form = (await service((tx) => payuStartForm(tx, orderId, "https://app.test")))!;
    expect(form.action).toBe("https://test.payu.in/_payment");
    expect(form.fields).toMatchObject({ key: "gtKFFx", txnid, amount: "1200.00", productinfo: "Mat", firstname: "Kavya Rao", email: "kavya@example.com", phone: "9845012347", udf1: orderId, surl: `https://app.test/api/pay/payu/return/${orderId}` });
    expect(form.fields.hash).toBe(sha512(`gtKFFx|${txnid}|1200.00|Mat|Kavya Rao|kavya@example.com|${orderId}||||||||||${SALT}`));
    expect(await service((tx) => payuStartForm(tx, "11111111-2222-4333-8444-555555555555", "https://app.test"))).toBeNull();

    let status = "pending";
    const payu = fake(() => Response.json({ status: 1, msg: "1 out of 1 Transactions Fetched Successfully", transaction_details: { [txnid]: { mihpayid: "403993715", status } } }));
    const reply: Record<string, string> = { key: "gtKFFx", txnid, amount: "1200.00", productinfo: "Mat", firstname: "Kavya Rao", email: "kavya@example.com", udf1: orderId, status: "success", mihpayid: "403993715" };
    reply.hash = sha512(`${SALT}|success||||||||||${orderId}|kavya@example.com|Kavya Rao|Mat|1200.00|${txnid}|gtKFFx`);
    // A forged reply is refused before PayU is asked.
    expect(await service((tx) => confirmPayuReturn(tx, orderId, { ...reply, hash: "0".repeat(128) }, payu.f))).toBe(false);
    expect(payu.calls).toHaveLength(0);
    // A good hash, but PayU doesn't confirm it: still pending.
    expect(await service((tx) => confirmPayuReturn(tx, orderId, reply, payu.f))).toBe(true);
    expect((await as((tx) => listOrders(tx, subAccountId))).find((o) => o.id === orderId)).toMatchObject({ status: "pending" });
    status = "success";
    expect(await service((tx) => confirmPayuReturn(tx, orderId, reply, payu.f))).toBe(true);
    expect((await as((tx) => listOrders(tx, subAccountId))).find((o) => o.id === orderId)).toMatchObject({ status: "paid", providerPaymentId: "403993715" });
    // Paid: no start page any more.
    expect(await service((tx) => payuStartForm(tx, orderId, "https://app.test"))).toBeNull();
  });
});

describe("PayPal", () => {
  const PP_ID = "AeA1QIZXiflr1_-r0U2UbWTziOWX1GRQer5tEFLz";
  const PP_SECRET = "EGnHDxD_qRPdaLdZz8iCr8N7_MzF-YHPTkjs6NKYQ";
  const WEBHOOK_ID = "8PT597110X687430LKGECATA";
  const PP_ORDER = "5O190127TN364715T";
  const CAPTURE = "3C679366HH908993F";
  const ppHeaders = () =>
    new Headers({
      "paypal-auth-algo": "SHA256withRSA",
      "paypal-cert-url": "https://api.sandbox.paypal.com/v1/notifications/certs/CERT-1",
      "paypal-transmission-id": "69cd13f0-d67a-11e5-baa3-778b53f4ae55",
      "paypal-transmission-sig": "c2lnbmF0dXJl",
      "paypal-transmission-time": "2026-12-07T10:00:00Z",
    });

  /** A fake PayPal sandbox: orders are created PAYER_ACTION_REQUIRED, `approve()` stands in for the buyer. */
  function sandbox(PP_ORDER = "5O190127TN364715T", CAPTURE = "3C679366HH908993F") {
    let status = "PAYER_ACTION_REQUIRED";
    let ours = "";
    let verified = true;
    const unit = () => ({ custom_id: ours, ...(status === "COMPLETED" ? { payments: { captures: [{ id: CAPTURE, status: "COMPLETED", amount: { value: "49.00", currency_code: "USD" } }] } } : {}) });
    const { f, calls } = fake((c) => {
      if (!c.url.startsWith("https://api-m.sandbox.paypal.com/")) return Response.json({ error: "live host in test mode" }, { status: 500 });
      if (c.url.endsWith("/v1/oauth2/token")) return Response.json({ access_token: "A21AA.tok", expires_in: 32400 });
      if (c.url.endsWith("/v2/checkout/orders")) {
        ours = JSON.parse(c.body).purchase_units[0].custom_id;
        return Response.json({ id: PP_ORDER, status, links: [{ rel: "payer-action", href: `https://www.sandbox.paypal.com/checkoutnow?token=${PP_ORDER}` }] }, { status: 201 });
      }
      if (c.url.endsWith(`/v2/checkout/orders/${PP_ORDER}/capture`)) {
        status = "COMPLETED";
        return Response.json({ id: PP_ORDER, status, purchase_units: [unit()] }, { status: 201 });
      }
      if (c.url.endsWith(`/v2/checkout/orders/${PP_ORDER}`)) return Response.json({ id: PP_ORDER, status, purchase_units: [unit()] });
      if (c.url.endsWith("/v1/notifications/verify-webhook-signature")) return Response.json({ verification_status: verified ? "SUCCESS" : "FAILURE" });
      if (c.url.endsWith(`/v2/payments/captures/${CAPTURE}`)) return Response.json({ id: CAPTURE, amount: { value: "49.00", currency_code: "USD" } });
      if (c.url.endsWith(`/v2/payments/captures/${CAPTURE}/refund`)) return Response.json({ id: "1JU08902781691411", status: "COMPLETED" }, { status: 201 });
      return Response.json({ message: `not mocked: ${c.method} ${c.url}` }, { status: 404 });
    });
    return { f, calls, approve: () => void (status = "APPROVED"), forge: () => void (verified = false), ours: () => ours };
  }

  it("connects in test mode with an optional webhook ID; prices in USD, EUR, GBP, SGD or AUD, one-time only", async () => {
    clearPaypalTokens();
    const ok = async () => {};
    await expect(as((tx) => connectPaymentAccount(tx, scope(), { provider: "paypal", mode: "test", publicKey: "short", secret: PP_SECRET }, ok))).rejects.toThrow("PayPal client ID");
    await expect(as((tx) => connectPaymentAccount(tx, scope(), { provider: "paypal", mode: "test", publicKey: PP_ID, secret: PP_SECRET, webhookSecret: "lower-case" }, ok))).rejects.toThrow("PayPal webhook ID");
    const pp = sandbox();
    await as((tx) => connectPaymentAccount(tx, scope(), { provider: "paypal", mode: "test", publicKey: PP_ID, secret: PP_SECRET, webhookSecret: WEBHOOK_ID }, (c) => verifyCredentials(c, pp.f)));
    expect(pp.calls.map((c) => c.url)).toEqual(["https://api-m.sandbox.paypal.com/v1/oauth2/token"]);
    expect((await as((tx) => listPaymentAccounts(tx, subAccountId))).find((a) => a.provider === "paypal")).toMatchObject({ testMode: 1, hasWebhookSecret: true, keyHint: "NKYQ" });

    await expect(as((tx) => createProduct(tx, { agencyId, subAccountId }, { ...base, name: "Course", price: 999, currency: "INR", provider: "paypal" }))).rejects.toThrow("PayPal takes USD, EUR, GBP, SGD, AUD prices (not INR)");
    await expect(as((tx) => createProduct(tx, { agencyId, subAccountId }, { ...base, name: "Course", price: 99, currency: "AED", provider: "paypal" }))).rejects.toThrow("not AED");
    await expect(
      as((tx) => createProduct(tx, { agencyId, subAccountId }, { ...base, name: "Club", price: 49, currency: "USD", provider: "paypal", billing: "subscription", billingInterval: "month", billingIntervalCount: 1 })),
    ).rejects.toThrow("PayPal takes one-time payments only");
  });

  it("checkout → PayPal order; coming back captures it; the verified webhook and a refund follow", async () => {
    clearPaypalTokens();
    const productId = await as((tx) => createProduct(tx, { agencyId, subAccountId }, { ...base, name: "Online course", price: 49, currency: "USD", provider: "paypal" }));
    expect(await service((tx) => getPublicProduct(tx, productId))).toMatchObject({ provider: "paypal", ready: true, phoneRequired: false });
    const pp = sandbox();
    const { orderId, url } = await service((tx) => startCheckout(tx, productId, { name: "Jane Doe", email: "jane@example.com", phone: "" }, "https://app.test", pp.f));
    expect(url).toBe(`https://www.sandbox.paypal.com/checkoutnow?token=${PP_ORDER}`);
    expect(pp.ours()).toBe(orderId);

    // Back before approving (cancelled): still pending, nothing captured.
    expect(await service((tx) => confirmOrder(tx, orderId, pp.f))).toMatchObject({ status: "pending" });
    expect(pp.calls.some((c) => c.url.endsWith("/capture"))).toBe(false);
    pp.approve();
    expect(await service((tx) => confirmOrder(tx, orderId, pp.f))).toMatchObject({ status: "paid", amount: 4_900, currency: "USD" });
    expect((await as((tx) => listOrders(tx, subAccountId))).find((o) => o.id === orderId)).toMatchObject({ status: "paid", provider: "paypal", providerRef: PP_ORDER, providerPaymentId: CAPTURE });

    // The webhook for the same capture: checked with PayPal, then idempotent.
    const completed = JSON.stringify({ event_type: "PAYMENT.CAPTURE.COMPLETED", resource: { id: CAPTURE, status: "COMPLETED", supplementary_data: { related_ids: { order_id: PP_ORDER } } } });
    expect(await service((tx) => handlePaymentWebhook(tx, "paypal", subAccountId, completed, ppHeaders(), undefined, pp.f))).toBe(true);
    const verify = pp.calls.filter((c) => c.url.endsWith("/verify-webhook-signature")).at(-1)!;
    expect(JSON.parse(verify.body)).toMatchObject({ webhook_id: WEBHOOK_ID });
    // PayPal says it isn't theirs: refused.
    pp.forge();
    expect(await service((tx) => handlePaymentWebhook(tx, "paypal", subAccountId, completed, ppHeaders(), undefined, pp.f))).toBe(false);

    const refundId = await as((tx) => requestRefund(tx, scope(), orderId, { amount: 12.5, reason: "Asked", revokeAccess: false }));
    expect(await processRefund(service, refundId, pp.f)).toEqual({ status: "succeeded", error: null });
    const refund = pp.calls.find((c) => c.url.endsWith(`/v2/payments/captures/${CAPTURE}/refund`))!;
    expect(JSON.parse(refund.body)).toMatchObject({ amount: { value: "12.50", currency_code: "USD" }, invoice_id: refundId });
    expect((await as((tx) => listOrders(tx, subAccountId))).find((o) => o.id === orderId)).toMatchObject({ refundedAmount: 1_250 });
  });

  it("an approved order the buyer never came back from is captured from the webhook (ours only)", async () => {
    clearPaypalTokens();
    const PP_ORDER = "7XK54321AB1234567";
    const CAPTURE = "9ZZ11111AB2222222";
    const productId = await as((tx) => createProduct(tx, { agencyId, subAccountId }, { ...base, name: "Workshop", price: 49, currency: "USD", provider: "paypal" }));
    const pp = sandbox(PP_ORDER, CAPTURE);
    const { orderId } = await service((tx) => startCheckout(tx, productId, { name: "Jane Doe", email: "jane@example.com", phone: "" }, "https://app.test", pp.f));
    pp.approve();
    // Someone else's order on the same PayPal account (not one of ours): not captured.
    const foreign = JSON.stringify({ event_type: "CHECKOUT.ORDER.APPROVED", resource: { id: PP_ORDER, status: "APPROVED", purchase_units: [{ custom_id: "11111111-2222-4333-8444-555555555555" }] } });
    expect(await service((tx) => handlePaymentWebhook(tx, "paypal", subAccountId, foreign, ppHeaders(), undefined, pp.f))).toBe(true);
    expect(pp.calls.some((c) => c.url.endsWith("/capture"))).toBe(false);

    const approved = JSON.stringify({ event_type: "CHECKOUT.ORDER.APPROVED", resource: { id: PP_ORDER, status: "APPROVED", purchase_units: [{ custom_id: orderId }] } });
    expect(await service((tx) => handlePaymentWebhook(tx, "paypal", subAccountId, approved, ppHeaders(), undefined, pp.f))).toBe(true);
    expect((await as((tx) => listOrders(tx, subAccountId))).find((o) => o.id === orderId)).toMatchObject({ status: "paid", providerPaymentId: CAPTURE });
  });
});
