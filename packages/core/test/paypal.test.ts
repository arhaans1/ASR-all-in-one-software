import { beforeEach, describe, expect, it } from "vitest";
import {
  checkPaid,
  clearPaypalTokens,
  createCheckout,
  createRecurringCheckout,
  createRefund,
  parsePaypalEvent,
  parseWebhook,
  ProviderError,
  verifyCredentials,
  verifyPaypalWebhook,
  type CheckoutRequest,
  type Credentials,
} from "../src/payment-providers";

// PayPal with a fake fetch only: nothing here reaches PayPal.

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
const PP_ORDER = "5O190127TN364715T";
const CAPTURE = "3C679366HH908993F";
const paypal = (testMode = true): Credentials => ({ provider: "paypal", publicKey: "AeA1QIZXiflr1_-r0U2UbWTziOWX1GRQer5tEFLz", secret: "EGnHDxD_qRPdaLdZz8iCr8N7_MzF-YHPTkjs6NKYQ", testMode });
const req = (over: Partial<CheckoutRequest> = {}): CheckoutRequest => ({
  orderId: ORDER,
  amount: 4_900,
  currency: "USD",
  productName: "Yoga course",
  description: null,
  customer: { name: "Kavya Rao", email: "kavya@example.com", phone: "" },
  returnUrl: `https://app.test/pay/return?order=${ORDER}`,
  cancelUrl: "https://app.test/pay/p1",
  ...over,
});

/** PayPal's token endpoint and whatever the test answers for the rest. */
function paypalFetch(rest: (c: Call) => Response | Promise<Response>) {
  return fakeFetch((c) => (c.url.endsWith("/v1/oauth2/token") ? Response.json({ access_token: "A21AA.tok", token_type: "Bearer", expires_in: 32400 }) : rest(c)));
}
const order = (status: string, capture?: { id: string; status: string }) => ({
  id: PP_ORDER,
  status,
  purchase_units: [{ reference_id: ORDER, custom_id: ORDER, ...(capture ? { payments: { captures: [{ ...capture, amount: { value: "49.00", currency_code: "USD" } }] } } : {}) }],
});

beforeEach(() => clearPaypalTokens());

describe("PayPal checkout", () => {
  it("creates an order on the sandbox in test mode (live host otherwise) and sends the buyer to approve it", async () => {
    const { f, calls } = paypalFetch(() => Response.json({ id: PP_ORDER, status: "PAYER_ACTION_REQUIRED", links: [{ rel: "self", href: "x" }, { rel: "payer-action", href: `https://www.sandbox.paypal.com/checkoutnow?token=${PP_ORDER}` }] }, { status: 201 }));
    const r = await createCheckout(paypal(), req(), f);
    expect(r).toEqual({ providerRef: PP_ORDER, url: `https://www.sandbox.paypal.com/checkoutnow?token=${PP_ORDER}` });
    expect(calls[0]!.url).toBe("https://api-m.sandbox.paypal.com/v1/oauth2/token");
    expect(calls[0]!.headers.authorization).toBe(`Basic ${Buffer.from(`${paypal().publicKey}:${paypal().secret}`).toString("base64")}`);
    expect(calls[0]!.body).toBe("grant_type=client_credentials");
    const create = calls[1]!;
    expect(create.url).toBe("https://api-m.sandbox.paypal.com/v2/checkout/orders");
    expect(create.headers.authorization).toBe("Bearer A21AA.tok");
    expect(create.headers["paypal-request-id"]).toBe(ORDER);
    const body = JSON.parse(create.body);
    expect(body.intent).toBe("CAPTURE");
    expect(body.purchase_units[0]).toMatchObject({ custom_id: ORDER, reference_id: ORDER, description: "Yoga course", amount: { currency_code: "USD", value: "49.00" } });
    expect(body.payment_source.paypal.experience_context).toMatchObject({ user_action: "PAY_NOW", shipping_preference: "NO_SHIPPING", return_url: req().returnUrl, cancel_url: req().cancelUrl });

    clearPaypalTokens();
    const live = paypalFetch(() => Response.json({ id: PP_ORDER, links: [{ rel: "approve", href: "https://www.paypal.com/checkoutnow?token=x" }] }));
    await createCheckout(paypal(false), req(), live.f);
    expect(live.calls.map((c) => new URL(c.url).host)).toEqual(["api-m.paypal.com", "api-m.paypal.com"]);
  });

  it("refuses rupees and AED before calling PayPal, and says when PayPal refuses the keys", async () => {
    const { f, calls } = paypalFetch(() => Response.json({}));
    await expect(createCheckout(paypal(), req({ currency: "INR" }), f)).rejects.toThrow(/PayPal takes USD, EUR, GBP, SGD, AUD here, not INR/);
    await expect(createCheckout(paypal(), req({ currency: "AED" }), f)).rejects.toThrow(ProviderError);
    expect(calls).toHaveLength(0);

    const bad = fakeFetch(() => Response.json({ error: "invalid_client", error_description: "Client Authentication failed" }, { status: 401 }));
    await expect(verifyCredentials(paypal(), bad.f)).rejects.toThrow(/PayPal rejected these keys/);
    const ok = paypalFetch(() => Response.json({}));
    await expect(verifyCredentials(paypal(), ok.f)).resolves.toBeUndefined();
  });

  it("reuses the access token until it's nearly expired", async () => {
    const { f, calls } = paypalFetch(() => Response.json(order("CREATED")));
    await checkPaid(paypal(), PP_ORDER, f);
    await checkPaid(paypal(), PP_ORDER, f);
    expect(calls.filter((c) => c.url.endsWith("/v1/oauth2/token"))).toHaveLength(1);
  });

  it("subscriptions stay Razorpay / Stripe only", async () => {
    await expect(createRecurringCheckout(paypal(), {} as never, fakeFetch(() => Response.json({})).f)).rejects.toThrow(/Razorpay or Stripe/);
  });
});

describe("PayPal paid check", () => {
  it("a completed order is paid with its capture id; one not approved yet isn't", async () => {
    const done = paypalFetch(() => Response.json(order("COMPLETED", { id: CAPTURE, status: "COMPLETED" })));
    expect(await checkPaid(paypal(), PP_ORDER, done.f)).toEqual({ paid: true, paymentId: CAPTURE });
    expect(done.calls.filter((c) => c.method === "POST" && c.url.includes("/capture"))).toHaveLength(0);

    const open = paypalFetch(() => Response.json(order("PAYER_ACTION_REQUIRED")));
    expect(await checkPaid(paypal(), PP_ORDER, open.f)).toEqual({ paid: false, paymentId: null });
    // Not a PayPal order id: nothing is asked.
    const none = paypalFetch(() => Response.json({}));
    expect(await checkPaid(paypal(), "not/an-id", none.f)).toEqual({ paid: false, paymentId: null });
    expect(none.calls).toHaveLength(0);
  });

  it("captures an approved order once (idempotent request id); a pending capture isn't paid yet", async () => {
    const { f, calls } = paypalFetch((c) =>
      c.method === "POST" ? Response.json(order("COMPLETED", { id: CAPTURE, status: "COMPLETED" }), { status: 201 }) : Response.json(order("APPROVED")),
    );
    expect(await checkPaid(paypal(), PP_ORDER, f)).toEqual({ paid: true, paymentId: CAPTURE });
    const capture = calls.find((c) => c.method === "POST" && c.url.endsWith(`/v2/checkout/orders/${PP_ORDER}/capture`))!;
    expect(capture.headers["paypal-request-id"]).toBe(`capture-${PP_ORDER}`);

    const pending = paypalFetch((c) => (c.method === "POST" ? Response.json(order("COMPLETED", { id: CAPTURE, status: "PENDING" })) : Response.json(order("APPROVED"))));
    expect(await checkPaid(paypal(), PP_ORDER, pending.f)).toEqual({ paid: false, paymentId: null });
  });

  it("when someone else captured it first (422), reads the order again", async () => {
    let gets = 0;
    const { f } = paypalFetch((c) => {
      if (c.method === "POST") return Response.json({ name: "UNPROCESSABLE_ENTITY", details: [{ issue: "ORDER_ALREADY_CAPTURED" }] }, { status: 422 });
      gets += 1;
      return Response.json(gets === 1 ? order("APPROVED") : order("COMPLETED", { id: CAPTURE, status: "COMPLETED" }));
    });
    expect(await checkPaid(paypal(), PP_ORDER, f)).toEqual({ paid: true, paymentId: CAPTURE });
  });
});

describe("PayPal refunds", () => {
  it("refunds the capture in its currency with our refund id, and reports a failed refund", async () => {
    const { f, calls } = paypalFetch((c) =>
      c.method === "GET" ? Response.json({ id: CAPTURE, status: "COMPLETED", amount: { value: "49.00", currency_code: "EUR" } }) : Response.json({ id: "1JU08902781691411", status: "COMPLETED" }, { status: 201 }),
    );
    expect(await createRefund(paypal(), { paymentId: CAPTURE, amount: 1_250, refundId: REFUND, reason: "Asked for it" }, f)).toEqual({ id: "1JU08902781691411", ok: true });
    const post = calls.find((c) => c.method === "POST" && c.url.endsWith(`/v2/payments/captures/${CAPTURE}/refund`))!;
    expect(post.headers["paypal-request-id"]).toBe(REFUND);
    expect(JSON.parse(post.body)).toEqual({ amount: { value: "12.50", currency_code: "EUR" }, invoice_id: REFUND, note_to_payer: "Asked for it" });

    const failed = paypalFetch((c) => (c.method === "GET" ? Response.json({ amount: { currency_code: "USD" } }) : Response.json({ id: "R2", status: "FAILED" })));
    expect(await createRefund(paypal(), { paymentId: CAPTURE, amount: 100, refundId: REFUND, reason: null }, failed.f)).toEqual({ id: "R2", ok: false });

    const refused = paypalFetch((c) => (c.method === "GET" ? Response.json({ amount: { currency_code: "USD" } }) : Response.json({ details: [{ issue: "REFUND_AMOUNT_EXCEEDED", description: "The refund amount must be less than or equal to the capture amount." }] }, { status: 422 })));
    await expect(createRefund(paypal(), { paymentId: CAPTURE, amount: 99_999, refundId: REFUND, reason: null }, refused.f)).rejects.toThrow(/PayPal: The refund amount must be/);
  });
});

describe("PayPal webhooks", () => {
  const headers = () =>
    new Headers({
      "paypal-auth-algo": "SHA256withRSA",
      "paypal-cert-url": "https://api.sandbox.paypal.com/v1/notifications/certs/CERT-360caa42-fca2a594-1d93a270",
      "paypal-transmission-id": "69cd13f0-d67a-11e5-baa3-778b53f4ae55",
      "paypal-transmission-sig": "lmI95Jx3Y9nhR5SJWlHVIWpg4AgFk7n9bCHSRxbrd8A9zrhdu2rMyFrmz+Zjh3s3boXB07VXCXUZy/UFzUlnGJn0wDugt7FlSvdKeIJenLRemUxYCPVoEZzg9VFNqOa48gMkvF+XTpxBeUx/kWy6B5cp7GkT2+pOowfRK7OaynuxUoKW3JcMWw272VKjLTtTAShncla7tGF+55rxyt2KNZIIqxNMJ48RDZheGU5w1npu9dZHnPgTXB9iomeVRoD8O/jhRpnKsGrDschyNdkeh81BJJMH4Ctc6lnCCquoP/GzCzz33MMsNdid7vL/NIWaCsekQpW26FpWPi/tfj8nLA==",
      "paypal-transmission-time": "2026-12-07T10:00:00Z",
    });
  const raw = JSON.stringify({ id: "WH-1", event_type: "PAYMENT.CAPTURE.COMPLETED", resource: { id: CAPTURE, status: "COMPLETED", supplementary_data: { related_ids: { order_id: PP_ORDER } } } });

  it("asks PayPal to check the signature, sending the event exactly as it came", async () => {
    const { f, calls } = paypalFetch(() => Response.json({ verification_status: "SUCCESS" }));
    expect(await verifyPaypalWebhook(paypal(), "8PT597110X687430LKGECATA", raw, headers(), f)).toBe(true);
    const v = calls.find((c) => c.url.endsWith("/v1/notifications/verify-webhook-signature"))!;
    expect(v.body.endsWith(`"webhook_event":${raw}}`)).toBe(true);
    expect(JSON.parse(v.body)).toMatchObject({ auth_algo: "SHA256withRSA", transmission_id: "69cd13f0-d67a-11e5-baa3-778b53f4ae55", webhook_id: "8PT597110X687430LKGECATA" });

    const no = paypalFetch(() => Response.json({ verification_status: "FAILURE" }));
    expect(await verifyPaypalWebhook(paypal(), "8PT597110X687430LKGECATA", raw, headers(), no.f)).toBe(false);
  });

  it("refuses without PayPal's headers or with a certificate from elsewhere, without asking PayPal", async () => {
    const { f, calls } = paypalFetch(() => Response.json({ verification_status: "SUCCESS" }));
    const h = headers();
    h.delete("paypal-transmission-sig");
    expect(await verifyPaypalWebhook(paypal(), "8PT597110X687430LKGECATA", raw, h, f)).toBe(false);
    const evil = headers();
    evil.set("paypal-cert-url", "https://evil.example/cert.pem");
    expect(await verifyPaypalWebhook(paypal(), "8PT597110X687430LKGECATA", raw, evil, f)).toBe(false);
    expect(await verifyPaypalWebhook(paypal(), "", raw, headers(), f)).toBe(false);
    expect(calls).toHaveLength(0);
    // The signature-only parser never takes PayPal's webhooks.
    expect(() => parseWebhook("paypal", "x", raw, headers())).toThrow(ProviderError);
  });

  it("reads completed captures, approved orders and refunds", () => {
    expect(parsePaypalEvent(raw)).toEqual({ kind: "paid", providerRef: PP_ORDER, paymentId: CAPTURE });
    expect(parsePaypalEvent(JSON.stringify({ event_type: "PAYMENT.CAPTURE.COMPLETED", resource: { id: CAPTURE, status: "PENDING", supplementary_data: { related_ids: { order_id: PP_ORDER } } } }))).toEqual({ kind: "ignored" });
    expect(parsePaypalEvent(JSON.stringify({ event_type: "CHECKOUT.ORDER.APPROVED", resource: order("APPROVED") }))).toEqual({ kind: "approved", providerRef: PP_ORDER, ourOrderId: ORDER });
    expect(parsePaypalEvent(JSON.stringify({ event_type: "CHECKOUT.ORDER.APPROVED", resource: { id: PP_ORDER, purchase_units: [{ custom_id: "someone-else" }] } }))).toEqual({ kind: "approved", providerRef: PP_ORDER, ourOrderId: null });
    const refund = { id: "1JU08902781691411", status: "COMPLETED", invoice_id: REFUND, amount: { value: "12.50", currency_code: "USD" }, links: [{ rel: "up", href: `https://api.paypal.com/v2/payments/captures/${CAPTURE}` }] };
    expect(parsePaypalEvent(JSON.stringify({ event_type: "PAYMENT.CAPTURE.REFUNDED", resource: refund }))).toEqual({ kind: "refund", ok: true, paymentId: CAPTURE, providerRefundId: "1JU08902781691411", amount: 1_250, appRefundId: REFUND });
    expect(parsePaypalEvent(JSON.stringify({ event_type: "PAYMENT.CAPTURE.REFUNDED", resource: { ...refund, status: "PENDING" } }))).toEqual({ kind: "ignored" });
    expect(parsePaypalEvent(JSON.stringify({ event_type: "BILLING.SUBSCRIPTION.CREATED", resource: {} }))).toEqual({ kind: "ignored" });
  });
});
