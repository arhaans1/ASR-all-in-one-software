import { createHash, createHmac } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import {
  checkPaid,
  clearGatewayTokens,
  createCheckout,
  createRecurringCheckout,
  createRefund,
  instamojoMac,
  parseWebhook,
  payuPaymentForm,
  payuRequestHash,
  payuTxnId,
  ProviderError,
  verifyCredentials,
  verifyPayuResponseHash,
  type CheckoutRequest,
  type Credentials,
} from "../src/payment-providers";

// PayU, Cashfree and Instamojo with a fake fetch only: nothing here reaches a real gateway.

type Call = { url: string; method: string; headers: Record<string, string>; body: string };
function fakeFetch(handler: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    const c = { url: String(url), method: init?.method ?? "GET", headers: Object.fromEntries(new Headers(init?.headers).entries()), body: String(init?.body ?? "") };
    calls.push(c);
    return handler(c);
  }) as unknown as typeof fetch;
  return { f, calls };
}

const ORDER = "0f1e2d3c-4b5a-4678-9abc-def012345678";
const REFUND = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const req = (over: Partial<CheckoutRequest> = {}): CheckoutRequest => ({
  orderId: ORDER,
  amount: 49_950,
  currency: "INR",
  productName: "Yoga course",
  description: null,
  customer: { name: "Kavya Rao", email: "kavya@example.com", phone: "+919845012347" },
  returnUrl: `https://app.test/pay/return?order=${ORDER}`,
  cancelUrl: "https://app.test/pay/p1",
  notifyUrl: "https://app.test/api/payments/webhook/x/sub",
  startUrl: `https://app.test/api/pay/payu/start/${ORDER}`,
  ...over,
});

const cashfree = (testMode = true): Credentials => ({ provider: "cashfree", publicKey: "TEST123456APPID", secret: "cfsk_ma_test_secretvalue", testMode });
const instamojo = (testMode = true): Credentials => ({ provider: "instamojo", publicKey: "clientid1234567890", secret: "clientsecret1234567890", testMode });
const payu = (testMode = true): Credentials => ({ provider: "payu", publicKey: "gtKFFx", secret: "eCwWELxi", testMode });
const sha512 = (s: string) => createHash("sha512").update(s).digest("hex");

describe("Cashfree", () => {
  it("creates a payment link on the sandbox in test mode, live host otherwise", async () => {
    const { f, calls } = fakeFetch(() => Response.json({ link_id: ORDER.replace(/-/g, ""), link_url: "https://payments-test.cashfree.com/links/abc", link_status: "ACTIVE" }));
    const r = await createCheckout(cashfree(), req(), f);
    expect(r).toEqual({ providerRef: ORDER.replace(/-/g, ""), url: "https://payments-test.cashfree.com/links/abc" });
    expect(calls[0]!.url).toBe("https://sandbox.cashfree.com/pg/links");
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.headers).toMatchObject({ "x-client-id": "TEST123456APPID", "x-client-secret": "cfsk_ma_test_secretvalue", "x-api-version": "2023-08-01" });
    expect(JSON.parse(calls[0]!.body)).toEqual({
      link_id: ORDER.replace(/-/g, ""),
      link_amount: 499.5,
      link_currency: "INR",
      link_purpose: "Yoga course",
      customer_details: { customer_phone: "9845012347", customer_name: "Kavya Rao", customer_email: "kavya@example.com" },
      link_meta: { return_url: `https://app.test/pay/return?order=${ORDER}`, notify_url: "https://app.test/api/payments/webhook/x/sub" },
      link_notify: { send_sms: false, send_email: false },
      link_notes: { order_id: ORDER },
    });
    await createCheckout(cashfree(false), req(), f);
    expect(calls[1]!.url).toBe("https://api.cashfree.com/pg/links");
  });

  it("needs the buyer's phone and sends notify_url only over https", async () => {
    const { f, calls } = fakeFetch(() => Response.json({ link_id: "x", link_url: "https://cf.test/l" }));
    await expect(createCheckout(cashfree(), req({ customer: { name: "A", email: "a@b.co", phone: "" } }), f)).rejects.toThrow("Cashfree needs the buyer's phone number.");
    expect(calls).toHaveLength(0);
    await createCheckout(cashfree(), req({ notifyUrl: "http://localhost:3000/api/payments/webhook/cashfree/x" }), f);
    expect(JSON.parse(calls[0]!.body).link_meta).toEqual({ return_url: `https://app.test/pay/return?order=${ORDER}` });
  });

  it("checks a link: paid with the Cashfree order behind it, or not yet", async () => {
    let status = "ACTIVE";
    const { f, calls } = fakeFetch((c) =>
      c.url.endsWith("/orders") ? Response.json([{ order_id: "CFPay_1_failed", order_status: "ACTIVE" }, { order_id: "CFPay_1_abc", order_status: "PAID" }]) : Response.json({ link_id: "lnk1", link_status: status }),
    );
    expect(await checkPaid(cashfree(), "lnk1", f)).toEqual({ paid: false, paymentId: null });
    status = "PAID";
    expect(await checkPaid(cashfree(), "lnk1", f)).toEqual({ paid: true, paymentId: "CFPay_1_abc" });
    expect(calls.map((c) => c.url)).toEqual(["https://sandbox.cashfree.com/pg/links/lnk1", "https://sandbox.cashfree.com/pg/links/lnk1", "https://sandbox.cashfree.com/pg/links/lnk1/orders"]);
  });

  it("refunds the order in rupees with our refund id", async () => {
    const { f, calls } = fakeFetch(() => Response.json({ cf_refund_id: 1234, refund_id: REFUND.replace(/-/g, ""), refund_status: "PENDING" }));
    expect(await createRefund(cashfree(), { paymentId: "CFPay_1_abc", amount: 25_000, refundId: REFUND, reason: "Missed it" }, f)).toEqual({ id: "1234", ok: true });
    expect(calls[0]!.url).toBe("https://sandbox.cashfree.com/pg/orders/CFPay_1_abc/refunds");
    expect(JSON.parse(calls[0]!.body)).toEqual({ refund_amount: 250, refund_id: REFUND.replace(/-/g, ""), refund_note: "Missed it" });
  });

  it("checks keys: 404 for the test link is fine, 401 is rejected", async () => {
    await expect(verifyCredentials(cashfree(), fakeFetch(() => Response.json({ code: "link_not_found" }, { status: 404 })).f)).resolves.toBeUndefined();
    await expect(verifyCredentials(cashfree(), fakeFetch(() => Response.json({ message: "authentication Failed" }, { status: 401 })).f)).rejects.toThrow("Cashfree rejected these keys");
  });

  it("webhooks: signature with the secret key, fresh timestamp; paid links and refunds", () => {
    const secret = "cfsk_ma_test_secretvalue";
    const now = Date.now();
    const sign = (body: string, ts = String(now), key = secret) => new Headers({ "x-webhook-timestamp": ts, "x-webhook-signature": createHmac("sha256", key).update(ts + body).digest("base64") });
    const paid = JSON.stringify({ type: "PAYMENT_LINK_EVENT", data: { link_id: "lnk1", link_status: "PAID", order: { order_id: "CFPay_1_abc", transaction_status: "SUCCESS" } } });
    expect(parseWebhook("cashfree", secret, paid, sign(paid), now)).toEqual({ kind: "paid", providerRef: "lnk1", paymentId: "CFPay_1_abc" });
    expect(() => parseWebhook("cashfree", secret, paid, sign(paid, String(now), "other"), now)).toThrow("Bad signature");
    expect(() => parseWebhook("cashfree", secret, paid, sign(paid, String(now - 600_000)), now)).toThrow("Bad signature");
    expect(() => parseWebhook("cashfree", secret, paid, new Headers(), now)).toThrow("Bad signature");
    const partly = JSON.stringify({ type: "PAYMENT_LINK_EVENT", data: { link_id: "lnk1", link_status: "PARTIALLY_PAID" } });
    expect(parseWebhook("cashfree", secret, partly, sign(partly), now)).toEqual({ kind: "ignored" });
    const refund = JSON.stringify({ type: "REFUND_STATUS_WEBHOOK", data: { refund: { cf_refund_id: 1234, refund_id: REFUND.replace(/-/g, ""), order_id: "CFPay_1_abc", refund_amount: 250, refund_status: "SUCCESS" } } });
    expect(parseWebhook("cashfree", secret, refund, sign(refund), now)).toEqual({ kind: "refund", ok: true, paymentId: "CFPay_1_abc", providerRefundId: "1234", amount: 25_000, appRefundId: REFUND });
  });
});

describe("Instamojo", () => {
  beforeEach(() => clearGatewayTokens());
  const instamojoFetch = (status = "Pending", paymentOk = true) =>
    fakeFetch((c) => {
      if (c.url.endsWith("/oauth2/token/")) return Response.json({ access_token: "tok_1", token_type: "Bearer", expires_in: 36000 });
      if (c.url.endsWith("/v2/payment_requests/") && c.method === "POST") return Response.json({ id: "pr_abc123", longurl: "https://test.instamojo.com/@shop/pr_abc123", status: "Pending" });
      if (c.url.includes("/v2/payment_requests/pr_abc123/")) return Response.json({ id: "pr_abc123", status, payments: status === "Completed" ? ["https://test.instamojo.com/v2/payments/MOJO1234/"] : [] });
      if (c.url.includes("/v2/payments/MOJO1234/refund/")) return Response.json({ refund: { id: "C1234", status: "Refunded" }, success: true });
      if (c.url.includes("/v2/payments/MOJO1234/")) return Response.json({ id: "MOJO1234", status: paymentOk });
      return Response.json({ message: "not found" }, { status: 404 });
    });

  it("gets a token once, then creates a payment request (sandbox vs live)", async () => {
    const { f, calls } = instamojoFetch();
    expect(await createCheckout(instamojo(), req(), f)).toEqual({ providerRef: "pr_abc123", url: "https://test.instamojo.com/@shop/pr_abc123" });
    expect(calls[0]!.url).toBe("https://test.instamojo.com/oauth2/token/");
    expect(Object.fromEntries(new URLSearchParams(calls[0]!.body))).toEqual({ grant_type: "client_credentials", client_id: "clientid1234567890", client_secret: "clientsecret1234567890" });
    expect(calls[1]!.url).toBe("https://test.instamojo.com/v2/payment_requests/");
    expect(calls[1]!.headers.authorization).toBe("Bearer tok_1");
    expect(Object.fromEntries(new URLSearchParams(calls[1]!.body))).toEqual({
      purpose: "Yoga course",
      amount: "499.50",
      buyer_name: "Kavya Rao",
      email: "kavya@example.com",
      phone: "9845012347",
      redirect_url: `https://app.test/pay/return?order=${ORDER}`,
      webhook: "https://app.test/api/payments/webhook/x/sub",
      allow_repeated_payments: "false",
      send_email: "false",
      send_sms: "false",
    });
    await createCheckout(instamojo(), req(), f);
    expect(calls.filter((c) => c.url.endsWith("/oauth2/token/"))).toHaveLength(1); // cached
    await createCheckout(instamojo(false), req(), f);
    expect(calls.at(-1)!.url).toBe("https://api.instamojo.com/v2/payment_requests/");
    await expect(createCheckout(instamojo(), req({ currency: "USD" }), f)).rejects.toThrow("INR only");
  });

  it("checks a payment request and its payment", async () => {
    expect(await checkPaid(instamojo(), "pr_abc123", instamojoFetch("Pending").f)).toEqual({ paid: false, paymentId: null });
    expect(await checkPaid(instamojo(), "pr_abc123", instamojoFetch("Completed").f)).toEqual({ paid: true, paymentId: "MOJO1234" });
    expect(await checkPaid(instamojo(), "pr_abc123", instamojoFetch("Completed", false).f)).toEqual({ paid: false, paymentId: null });
  });

  it("refunds a payment", async () => {
    const { f, calls } = instamojoFetch();
    expect(await createRefund(instamojo(), { paymentId: "MOJO1234", amount: 49_950, refundId: REFUND, reason: null }, f)).toEqual({ id: "C1234", ok: true });
    const sent = calls.find((c) => c.url.endsWith("/refund/"))!;
    expect(sent.url).toBe("https://test.instamojo.com/v2/payments/MOJO1234/refund/");
    expect(Object.fromEntries(new URLSearchParams(sent.body))).toEqual({ transaction_id: REFUND, type: "RFD", body: "Refund", refund_amount: "499.50" });
  });

  it("rejected keys", async () => {
    await expect(verifyCredentials(instamojo(), fakeFetch(() => Response.json({ error: "invalid_client" }, { status: 401 })).f)).rejects.toThrow("Instamojo rejected these keys");
  });

  it("webhook MAC: HMAC-SHA1 of the other values sorted by name (ignoring case), joined with |", () => {
    const fields: Record<string, string> = { payment_id: "MOJO1234", payment_request_id: "pr_abc123", status: "Credit", amount: "499.50", buyer: "kavya@example.com", Buyer_name: "Kavya Rao", currency: "INR", fees: "9.99" };
    // amount, buyer, Buyer_name, currency, fees, payment_id, payment_request_id, status
    const expected = createHmac("sha1", "salt1234567890").update("499.50|kavya@example.com|Kavya Rao|INR|9.99|MOJO1234|pr_abc123|Credit").digest("hex");
    expect(instamojoMac("salt1234567890", fields)).toBe(expected);
    const body = new URLSearchParams({ ...fields, mac: expected }).toString();
    expect(parseWebhook("instamojo", "salt1234567890", body, new Headers())).toEqual({ kind: "paid", providerRef: "pr_abc123", paymentId: "MOJO1234" });
    expect(() => parseWebhook("instamojo", "other-salt", body, new Headers())).toThrow("Bad signature");
    const failed = { ...fields, status: "Failed" };
    expect(parseWebhook("instamojo", "salt1234567890", new URLSearchParams({ ...failed, mac: instamojoMac("salt1234567890", failed) }).toString(), new Headers())).toEqual({ kind: "ignored" });
  });
});

describe("PayU", () => {
  it("txnid is the order id in base 36 (at most 25 characters)", () => {
    const t = payuTxnId(ORDER);
    expect(t).toMatch(/^[0-9a-z]{1,25}$/);
    expect(BigInt(`0x${ORDER.replace(/-/g, "")}`).toString(36)).toBe(t);
    expect(payuTxnId("ffffffff-ffff-ffff-ffff-ffffffffffff")).toHaveLength(25);
  });

  it("checkout returns our start page; the form is signed with the salt (test and live hosts)", async () => {
    const { f, calls } = fakeFetch(() => Response.json({}));
    expect(await createCheckout(payu(), req(), f)).toEqual({ providerRef: payuTxnId(ORDER), url: `https://app.test/api/pay/payu/start/${ORDER}` });
    expect(calls).toHaveLength(0);
    await expect(createCheckout(payu(), req({ customer: { name: "A", email: "a@b.co", phone: "" } }), f)).rejects.toThrow("PayU needs the buyer's phone number.");
    await expect(createCheckout(payu(), req({ currency: "USD" }), f)).rejects.toThrow("INR only");

    const form = payuPaymentForm(payu(), { txnid: "abc123", amount: 49_950, productInfo: "Yoga | course", firstname: "Kavya", email: "kavya@example.com", phone: "+91 98450 12347", surl: "https://app.test/s", furl: "https://app.test/f", udf1: ORDER });
    expect(form.action).toBe("https://test.payu.in/_payment");
    expect(form.fields).toMatchObject({ key: "gtKFFx", txnid: "abc123", amount: "499.50", productinfo: "Yoga   course", firstname: "Kavya", phone: "9845012347", udf1: ORDER });
    expect(form.fields.hash).toBe(sha512(`gtKFFx|abc123|499.50|Yoga   course|Kavya|kavya@example.com|${ORDER}||||||||||eCwWELxi`));
    expect(form.fields.hash).toBe(payuRequestHash(form.fields, "eCwWELxi"));
    expect(payuPaymentForm(payu(false), { txnid: "abc123", amount: 100, productInfo: "x", firstname: "K", email: "k@x.co", phone: "9845012347", surl: "s", furl: "f", udf1: ORDER }).action).toBe("https://secure.payu.in/_payment");
  });

  it("verifies the reverse hash on PayU's reply", () => {
    const reply: Record<string, string> = { key: "gtKFFx", txnid: "abc123", amount: "499.50", productinfo: "Yoga", firstname: "Kavya", email: "kavya@example.com", udf1: ORDER, status: "success", mihpayid: "403993715" };
    reply.hash = sha512(`eCwWELxi|success||||||||||${ORDER}|kavya@example.com|Kavya|Yoga|499.50|abc123|gtKFFx`);
    expect(verifyPayuResponseHash("eCwWELxi", reply)).toBe(true);
    expect(verifyPayuResponseHash("other", reply)).toBe(false);
    expect(verifyPayuResponseHash("eCwWELxi", { ...reply, amount: "1.00" })).toBe(false);
    expect(verifyPayuResponseHash("eCwWELxi", { ...reply, hash: "" })).toBe(false);
    const withCharges = { ...reply, additional_charges: "10.00", hash: sha512(`10.00|eCwWELxi|success||||||||||${ORDER}|kavya@example.com|Kavya|Yoga|499.50|abc123|gtKFFx`) };
    expect(verifyPayuResponseHash("eCwWELxi", withCharges)).toBe(true);
    // The webhook posts the same fields.
    expect(parseWebhook("payu", "eCwWELxi", new URLSearchParams(reply).toString(), new Headers())).toEqual({ kind: "paid", providerRef: "abc123", paymentId: "403993715" });
    expect(parseWebhook("payu", "eCwWELxi", JSON.stringify(reply), new Headers())).toEqual({ kind: "paid", providerRef: "abc123", paymentId: "403993715" });
    expect(() => parseWebhook("payu", "other", new URLSearchParams(reply).toString(), new Headers())).toThrow("Bad signature");
  });

  it("checkPaid uses verify_payment (hash key|command|var1|salt) on the API host", async () => {
    let status = "pending";
    const { f, calls } = fakeFetch(() => Response.json({ status: 1, msg: "1 out of 1 Transactions Fetched Successfully", transaction_details: { abc123: { mihpayid: "403993715", status } } }));
    expect(await checkPaid(payu(), "abc123", f)).toEqual({ paid: false, paymentId: null });
    status = "success";
    expect(await checkPaid(payu(), "abc123", f)).toEqual({ paid: true, paymentId: "403993715" });
    expect(calls[0]!.url).toBe("https://test.payu.in/merchant/postservice.php?form=2");
    expect(Object.fromEntries(new URLSearchParams(calls[0]!.body))).toEqual({ key: "gtKFFx", command: "verify_payment", var1: "abc123", hash: sha512("gtKFFx|verify_payment|abc123|eCwWELxi") });
    await checkPaid(payu(false), "abc123", f);
    expect(calls.at(-1)!.url).toBe("https://info.payu.in/merchant/postservice.php?form=2");
  });

  it("refunds with cancel_refund_transaction", async () => {
    const { f, calls } = fakeFetch(() => Response.json({ status: 1, msg: "Refund Request Queued", request_id: "13305689", mihpayid: 403993715 }));
    expect(await createRefund(payu(), { paymentId: "403993715", amount: 25_000, refundId: REFUND, reason: null }, f)).toEqual({ id: "13305689", ok: true });
    expect(Object.fromEntries(new URLSearchParams(calls[0]!.body))).toEqual({
      key: "gtKFFx",
      command: "cancel_refund_transaction",
      var1: "403993715",
      var2: REFUND.replace(/-/g, "").slice(0, 23),
      var3: "250.00",
      hash: sha512("gtKFFx|cancel_refund_transaction|403993715|eCwWELxi"),
    });
    await expect(createRefund(payu(), { paymentId: "403993715", amount: 25_000, refundId: REFUND, reason: null }, fakeFetch(() => Response.json({ status: 0, msg: "Refund amount exceeds" })).f)).rejects.toThrow(
      "Refund amount exceeds",
    );
  });

  it("checks keys with a dummy verify_payment", async () => {
    await expect(verifyCredentials(payu(), fakeFetch(() => Response.json({ status: 0, msg: "0 out of 1 Transactions Fetched Successfully", transaction_details: {} })).f)).resolves.toBeUndefined();
    await expect(verifyCredentials(payu(), fakeFetch(() => Response.json({ status: 0, msg: "Invalid Hash." })).f)).rejects.toThrow("PayU rejected these keys");
  });
});

describe("one-time only", () => {
  it("subscriptions and instalments refuse PayU, Cashfree and Instamojo", async () => {
    const { f, calls } = fakeFetch(() => Response.json({}));
    for (const c of [payu(), cashfree(), instamojo()]) {
      await expect(
        createRecurringCheckout(
          c,
          { subscriptionId: ORDER, amount: 100, currency: "INR", productName: "x", description: null, interval: "month", intervalCount: 1, totalCount: null, customer: req().customer, returnUrl: "r", cancelUrl: "c" },
          f,
        ),
      ).rejects.toThrow(ProviderError);
    }
    expect(calls).toHaveLength(0);
  });
});
