import { withService, withUser, type UserTx } from "@asr/db";
import { createHmac, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  confirmOrder,
  connectPaymentAccount,
  createAgency,
  createProduct,
  createSubAccount,
  getPublicProduct,
  handlePaymentWebhook,
  listContacts,
  listOrders,
  listPaymentAccounts,
  listProducts,
  parseWebhook,
  startCheckout,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let productId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn); // the server, on a visitor's behalf

/** A fake Razorpay that records calls; payment link "paid" once `paid` is set. */
function fakeRazorpay() {
  const state = { calls: [] as { url: string; init?: RequestInit }[], paid: false };
  const f = (async (url: string, init?: RequestInit) => {
    state.calls.push({ url, init });
    if (url.endsWith("/payment_links") && init?.method === "POST") return Response.json({ id: "plink_ABC123", short_url: "https://rzp.io/i/abc" });
    if (url.includes("/payment_links/plink_ABC123")) return Response.json({ id: "plink_ABC123", status: state.paid ? "paid" : "created", payments: state.paid ? [{ payment_id: "pay_999", status: "captured" }] : null });
    return Response.json({ items: [] });
  }) as unknown as typeof fetch;
  return { state, f };
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("payments", () => {
  it("connects a Razorpay account after checking the keys; secrets are stored encrypted", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    await expect(as(owner, (tx) => connectPaymentAccount(tx, scope, { provider: "razorpay", publicKey: "nope", secret: "x" }))).rejects.toThrow("rzp_test_");
    const reject = async () => {
      const { ProviderError } = await import("../src");
      throw new ProviderError("The payment provider rejected these keys.");
    };
    await expect(as(owner, (tx) => connectPaymentAccount(tx, scope, { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1" }, reject))).rejects.toThrow("rejected");
    await as(owner, (tx) => connectPaymentAccount(tx, scope, { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1", webhookSecret: "whsec_rzp" }, async () => {}));
    expect(await as(owner, (tx) => listPaymentAccounts(tx, subAccountId))).toEqual([expect.objectContaining({ provider: "razorpay", keyHint: "ue_1", testMode: 1 })]);
    const [raw] = await t.admin.execute<{ encrypted_secret: string }>(`select encrypted_secret from payment_accounts` as never);
    expect(raw!.encrypted_secret).toMatch(/^v1\./);
    expect(raw!.encrypted_secret).not.toContain("secret_value_1");
  });

  it("a visitor checks out; the order is paid only once Razorpay confirms it", async () => {
    productId = await as(owner, (tx) =>
      createProduct(tx, { agencyId, subAccountId }, { name: "Whitening session", description: null, price: 4999, currency: "INR", provider: "razorpay", tags: ["whitening"], successMessage: "See you soon!", redirectUrl: null }),
    );
    expect(await visitor((tx) => getPublicProduct(tx, productId))).toMatchObject({ amount: 499900, ready: true, businessName: "Smile Dental" });
    const rzp = fakeRazorpay();
    const { orderId, url } = await visitor((tx) => startCheckout(tx, productId, { name: "Kiran Rao", email: "Kiran@Example.com", phone: "" }, "https://app.test", rzp.f));
    expect(url).toBe("https://rzp.io/i/abc");
    const sent = JSON.parse(String(rzp.state.calls[0]!.init!.body));
    expect(sent).toMatchObject({ amount: 499900, currency: "INR", callback_url: `https://app.test/pay/return?order=${orderId}` });
    expect(String((rzp.state.calls[0]!.init!.headers as Record<string, string>).Authorization)).toBe(`Basic ${Buffer.from("rzp_test_abc123:secret_value_1").toString("base64")}`);

    // Returning without paying (or faking the return URL) doesn't mark it paid.
    expect(await visitor((tx) => confirmOrder(tx, orderId, rzp.f))).toMatchObject({ status: "pending" });
    rzp.state.paid = true;
    expect(await visitor((tx) => confirmOrder(tx, orderId, rzp.f))).toMatchObject({ status: "paid", successMessage: "See you soon!" });
    const [order] = await as(owner, (tx) => listOrders(tx, subAccountId));
    expect(order).toMatchObject({ status: "paid", providerPaymentId: "pay_999", amount: 499900 });
    const { rows } = await as(owner, (tx) => listContacts(tx, subAccountId, { q: "kiran" }));
    expect(rows[0]!.tags.sort()).toEqual(["customer", "whitening"]);
    expect((await as(owner, (tx) => listProducts(tx, subAccountId)))[0]).toMatchObject({ sales: 1, revenue: 499900 });
  });

  it("webhooks are accepted only with a valid signature, and are idempotent", async () => {
    const body = JSON.stringify({ event: "payment_link.paid", payload: { payment_link: { entity: { id: "plink_ABC123" } }, payment: { entity: { id: "pay_999" } } } });
    const sign = (secret: string) => new Headers({ "x-razorpay-signature": createHmac("sha256", secret).update(body).digest("hex") });
    expect(await visitor((tx) => handlePaymentWebhook(tx, "razorpay", subAccountId, body, sign("wrong")))).toBe(false);
    expect(await visitor((tx) => handlePaymentWebhook(tx, "razorpay", subAccountId, body, sign("whsec_rzp")))).toBe(true);
    expect((await as(owner, (tx) => listOrders(tx, subAccountId))).filter((o) => o.status === "paid")).toHaveLength(1);
  });

  it("verifies Stripe signatures, including the timestamp", () => {
    const body = JSON.stringify({ type: "checkout.session.completed", data: { object: { id: "cs_test_1", payment_status: "paid", payment_intent: "pi_1" } } });
    const now = Date.now();
    const ts = Math.floor(now / 1000);
    const sig = createHmac("sha256", "whsec_s").update(`${ts}.${body}`).digest("hex");
    expect(parseWebhook("stripe", "whsec_s", body, new Headers({ "stripe-signature": `t=${ts},v1=${sig}` }), now)).toEqual({ kind: "paid", providerRef: "cs_test_1", paymentId: "pi_1" });
    expect(() => parseWebhook("stripe", "whsec_s", body, new Headers({ "stripe-signature": `t=${ts},v1=${sig}` }), now + 600_000)).toThrow();
    expect(() => parseWebhook("stripe", "other", body, new Headers({ "stripe-signature": `t=${ts},v1=${sig}` }), now)).toThrow();
  });
});
