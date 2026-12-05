import { withService, withUser, type UserTx } from "@asr/db";
import { createHmac, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  confirmOrder,
  confirmRazorpaySubscriptionCallback,
  confirmSubscription,
  connectPaymentAccount,
  createAgency,
  createCourse,
  createProduct,
  createSubAccount,
  createWorkflow,
  getPublicProduct,
  handlePaymentWebhook,
  listOrders,
  listSubscriptions,
  parseWebhook,
  priceLabel,
  processPlanChange,
  processRefund,
  processSubscriptionCancel,
  requestPlanChange,
  requestRefund,
  requestSubscriptionCancel,
  saveWorkflow,
  setOrderBump,
  setWorkflowStatus,
  startCheckout,
  studentCancelSubscription,
  studentChangePlan,
  studentSubscriptions,
  subscriptionPlanOptions,
  updateProduct,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let courseId: string;
let membership: string; // Razorpay, ₹999 a month until cancelled
let instalments: string; // Stripe, 3 × ₹5,000 monthly
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const base = { description: null, tags: ["member"], successMessage: "Welcome in!", redirectUrl: null };

type Call = { url: string; method: string; body: string };
let seq = 0;
/** A fake Razorpay and Stripe in one: plans, subscriptions, checkout sessions, cancellations and refunds. */
function fakeProviders() {
  const calls: Call[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: String(init?.body ?? "") });
    if (url.endsWith("/v1/plans")) return Response.json({ id: `plan_${++seq}` });
    if (url.endsWith("razorpay.com/v1/subscriptions")) {
      const id = `sub_r${++seq}`;
      return Response.json({ id, short_url: `https://rzp.io/i/${id}`, status: "created" });
    }
    if (url.endsWith("/cancel")) return Response.json({ status: "cancelled" });
    if (url.match(/payments\/pay_\w+\/refund$/)) return Response.json({ id: `rfnd_${++seq}`, status: "processed" });
    if (url.endsWith("/v1/checkout/sessions") && method === "POST") {
      const id = `cs_test_${++seq}`;
      return Response.json({ id, url: `https://checkout.stripe.com/c/${id}` });
    }
    const cs = url.match(/checkout\/sessions\/(cs_test_\w+)\?expand/)?.[1];
    if (cs) {
      return Response.json({
        id: cs,
        status: "complete",
        payment_status: "paid",
        subscription: "sub_s1",
        invoice: { id: "in_1", status: "paid", amount_paid: 500000, payment_intent: "pi_1", lines: { data: [{ period: { end: 1_800_000_000 } }] } },
      });
    }
    if (url.includes("stripe.com/v1/subscriptions/")) return Response.json({ id: "sub_s1", status: "active", cancel_at_period_end: true });
    return Response.json({});
  }) as unknown as typeof fetch;
  return { calls, f };
}

const signRzp = (body: string) => new Headers({ "x-razorpay-signature": createHmac("sha256", "whsec_rzp").update(body).digest("hex") });
const signStripe = (body: string) => {
  const ts = Math.floor(Date.now() / 1000);
  return new Headers({ "stripe-signature": `t=${ts},v1=${createHmac("sha256", "whsec_s").update(`${ts}.${body}`).digest("hex")}` });
};
const rzpEvent = (event: string, sub: { id: string; ourId: string; currentEnd?: number }, payment?: { id: string; amount: number }) =>
  JSON.stringify({
    event,
    payload: {
      subscription: { entity: { id: sub.id, notes: { subscription_id: sub.ourId }, current_end: sub.currentEnd ?? 1_800_000_000 } },
      ...(payment ? { payment: { entity: payment } } : {}),
    },
  });
const webhook = (provider: "razorpay" | "stripe", body: string, f: typeof fetch) =>
  service((tx) => handlePaymentWebhook(tx, provider, subAccountId, body, provider === "razorpay" ? signRzp(body) : signStripe(body), undefined, f));

const subscription = async (id: string) => (await as((tx) => listSubscriptions(tx, subAccountId, { includePending: true }))).find((s) => s.id === id)!;
const ordersOf = async (subscriptionId: string) => (await as((tx) => listOrders(tx, subAccountId))).filter((o) => o.subscriptionId === subscriptionId).sort((a, b) => a.subscriptionSeq! - b.subscriptionSeq!);
const notes = async (contactId: string) => (await t.admin.execute<{ body: string }>(sql`select body from contact_notes where contact_id = ${contactId} order by created_at`)).map((n) => n.body);
const enrolled = async (workflowId: string, contactId: string) =>
  (await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from workflow_enrollments where workflow_id = ${workflowId} and contact_id = ${contactId}`))[0]!.n;
const courseStatus = async (contactId: string) => (await t.admin.execute<{ status: string }>(sql`select status from course_enrollments where contact_id = ${contactId} and course_id = ${courseId}`))[0]?.status;
/** The course's discussion group follows the course. */
const groupStatus = async (contactId: string) =>
  (await t.admin.execute<{ status: string }>(sql`select m.status from community_members m join communities c on c.id = m.community_id where m.contact_id = ${contactId} and c.course_id = ${courseId}`))[0]?.status;

async function workflowOn(type: string, productId: string) {
  const wf = await as((tx) => createWorkflow(tx, scope(), type));
  await as((tx) => saveWorkflow(tx, subAccountId, wf, { name: type, trigger: { type, productId } as never, steps: [{ id: "s1", type: "add_tag", tag: type }] }));
  await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
  return wf;
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Fitness Co" }));
  await as((tx) => connectPaymentAccount(tx, scope(), { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1", webhookSecret: "whsec_rzp" }, async () => {}));
  await as((tx) => connectPaymentAccount(tx, scope(), { provider: "stripe", secret: "sk_test_abcdefghij", webhookSecret: "whsec_s" }, async () => {}));
  courseId = await as((tx) => createCourse(tx, scope(), "Strength club"));
  membership = await as((tx) =>
    createProduct(tx, { agencyId, subAccountId }, { ...base, name: "Membership", price: 999, currency: "INR", provider: "razorpay", courseId, billing: "subscription", billingInterval: "month", billingIntervalCount: 1 }),
  );
  instalments = await as((tx) =>
    createProduct(tx, { agencyId, subAccountId }, {
      ...base,
      name: "Coaching programme",
      price: 5000,
      currency: "INR",
      provider: "stripe",
      courseId,
      billing: "instalments",
      billingInterval: "month",
      billingIntervalCount: 1,
      instalmentCount: 3,
    }),
  );
});

afterAll(async () => {
  await t?.cleanup();
});

describe("recurring products", () => {
  it("validates the billing settings and keeps order bumps one-time", async () => {
    await expect(as((tx) => createProduct(tx, { agencyId, subAccountId }, { ...base, name: "X", price: 10, currency: "INR", provider: "razorpay", billing: "subscription" }))).rejects.toThrow(
      "Pick how often to charge",
    );
    await expect(
      as((tx) => createProduct(tx, { agencyId, subAccountId }, { ...base, name: "X", price: 10, currency: "INR", provider: "razorpay", billing: "instalments", billingInterval: "month" })),
    ).rejects.toThrow("How many instalments?");
    const oneTime = await as((tx) => createProduct(tx, { agencyId, subAccountId }, { ...base, name: "Workbook", price: 199, currency: "INR", provider: "razorpay" }));
    await expect(as((tx) => setOrderBump(tx, subAccountId, membership, { bumpProductId: oneTime }))).rejects.toThrow("Subscriptions and instalments can't have an order bump.");
    await expect(as((tx) => setOrderBump(tx, subAccountId, oneTime, { bumpProductId: membership }))).rejects.toThrow("The order bump must be a one-time price.");

    expect(priceLabel(99900, "INR", { billing: "subscription", interval: "month", intervalCount: 1, instalmentCount: null })).toBe("₹999.00 / month");
    expect(priceLabel(99900, "INR", { billing: "subscription", interval: "week", intervalCount: 2, instalmentCount: null })).toBe("₹999.00 every 2 weeks");
    expect(priceLabel(500000, "INR", { billing: "instalments", interval: "month", intervalCount: 1, instalmentCount: 3 })).toBe("3 payments of ₹5,000.00 every month");

    const p = await service((tx) => getPublicProduct(tx, membership));
    expect(p).toMatchObject({ ready: true, bump: null, hasCoupons: false, billing: { billing: "subscription", interval: "month", intervalCount: 1 } });
  });

  it("Razorpay subscription: plan, checkout, charges by webhook, failed payment, cancel at period end, access removed", async () => {
    const paidWf = await workflowOn("order_paid", membership);
    const renewedWf = await workflowOn("subscription_renewed", membership);
    const failedWf = await workflowOn("subscription_payment_failed", membership);
    const endedWf = await workflowOn("subscription_ended", membership);

    const p = fakeProviders();
    const { orderId: subId, url } = await service((tx) => startCheckout(tx, membership, { name: "Asha Rao", email: "asha@buyer.test", phone: "" }, "https://app.test", p.f));
    expect(url).toMatch(/^https:\/\/rzp\.io\/i\/sub_r/);
    const plan = JSON.parse(p.calls.find((c) => c.url.endsWith("/v1/plans"))!.body);
    expect(plan).toMatchObject({ period: "monthly", interval: 1, item: { name: "Membership", amount: 99900, currency: "INR" } });
    const created = JSON.parse(p.calls.find((c) => c.url.endsWith("/v1/subscriptions"))!.body);
    expect(created).toMatchObject({ plan_id: expect.stringMatching(/^plan_/), total_count: 120, notes: { subscription_id: subId } });
    const rzpSub = url.split("/").pop()!;
    expect(await subscription(subId)).toMatchObject({ status: "pending", providerSubscriptionId: rzpSub, amount: 99900, totalCount: null });

    // The plan is reused for the next buyer, and made again when the price changes.
    const p2 = fakeProviders();
    await service((tx) => startCheckout(tx, membership, { name: "Ben", email: "ben@buyer.test", phone: "" }, "https://app.test", p2.f));
    expect(p2.calls.filter((c) => c.url.endsWith("/v1/plans"))).toHaveLength(0);

    // First charge.
    const sub = { id: rzpSub, ourId: subId };
    await webhook("razorpay", rzpEvent("subscription.activated", sub), p.f);
    await webhook("razorpay", rzpEvent("subscription.charged", sub, { id: "pay_m1", amount: 99900 }), p.f);
    await webhook("razorpay", rzpEvent("subscription.charged", sub, { id: "pay_m1", amount: 99900 }), p.f); // replayed
    let s = await subscription(subId);
    expect(s).toMatchObject({ status: "active", paidCount: 1 });
    expect(s.currentPeriodEnd?.getTime()).toBe(1_800_000_000_000);
    const contactId = s.contactId!;
    expect(contactId).toBeTruthy();
    expect(await courseStatus(contactId)).toBe("active");
    expect(await enrolled(paidWf, contactId)).toBe(1);
    expect(await enrolled(renewedWf, contactId)).toBe(0);

    // A failed renewal, then Razorpay's retry goes through.
    await webhook("razorpay", rzpEvent("subscription.pending", sub), p.f);
    expect(await subscription(subId)).toMatchObject({ status: "past_due" });
    expect(await enrolled(failedWf, contactId)).toBe(1);
    await webhook("razorpay", rzpEvent("subscription.charged", sub, { id: "pay_m2", amount: 99900 }), p.f);
    expect(await subscription(subId)).toMatchObject({ status: "active", paidCount: 2 });
    expect(await enrolled(renewedWf, contactId)).toBe(1);
    const orders = await ordersOf(subId);
    expect(orders.map((o) => [o.subscriptionSeq, o.status, o.providerPaymentId, o.amount])).toEqual([
      [1, "paid", "pay_m1", 99900],
      [2, "paid", "pay_m2", 99900],
    ]);
    expect(await notes(contactId)).toContainEqual('Paid INR 999.00 for "Membership" (payment 2) (Razorpay pay_m2)');

    // A renewal can be refunded like any order.
    const refundId = await as((tx) => requestRefund(tx, scope(), orders[1]!.id, {}));
    const pr = fakeProviders();
    expect(await processRefund(service, refundId, pr.f)).toMatchObject({ status: "succeeded" });
    expect(pr.calls[0]!.url).toContain("/payments/pay_m2/refund");

    // Cancel at the end of the paid period.
    expect(await as((tx) => requestSubscriptionCancel(tx, subId, true))).toBe("requested");
    await expect(as((tx) => requestSubscriptionCancel(tx, subId, true))).rejects.toThrow("A cancellation is already on its way.");
    const pc = fakeProviders();
    expect(await processSubscriptionCancel(service, subId, pc.f)).toEqual({ status: "period_end", error: null });
    expect(pc.calls[0]).toMatchObject({ url: `https://api.razorpay.com/v1/subscriptions/${rzpSub}/cancel`, method: "POST" });
    expect(JSON.parse(pc.calls[0]!.body)).toEqual({ cancel_at_cycle_end: 1 });
    expect(await subscription(subId)).toMatchObject({ status: "active", cancelAtPeriodEnd: true });
    expect(await courseStatus(contactId)).toBe("active");
    expect(await groupStatus(contactId)).toBe("active");

    // Razorpay ends it at the cycle end.
    await webhook("razorpay", rzpEvent("subscription.cancelled", sub), p.f);
    s = await subscription(subId);
    expect(s).toMatchObject({ status: "cancelled", cancelAtPeriodEnd: false });
    expect(s.endedAt).toBeTruthy();
    expect(await courseStatus(contactId)).toBe("revoked");
    expect(await groupStatus(contactId)).toBe("removed");
    expect(await enrolled(endedWf, contactId)).toBe(1);
    expect(await notes(contactId)).toContainEqual('Subscription for "Membership" ended after 2 payments. Course and community access removed');
    await expect(as((tx) => requestSubscriptionCancel(tx, subId, false))).rejects.toThrow("This subscription has already ended.");

    // A new price means a new Razorpay plan.
    await as((tx) => updateProduct(tx, subAccountId, membership, { ...base, name: "Membership", price: 1299, currency: "INR", provider: "razorpay", courseId }));
    const p3 = fakeProviders();
    await service((tx) => startCheckout(tx, membership, { name: "Cara", email: "cara@buyer.test", phone: "" }, "https://app.test", p3.f));
    expect(JSON.parse(p3.calls.find((c) => c.url.endsWith("/v1/plans"))!.body)).toMatchObject({ item: { amount: 129900 } });
  });

  it("Stripe instalments: checkout, first charge on return, the rest by webhook, then Stripe is told to stop", async () => {
    const endedWf = await workflowOn("subscription_ended", instalments);
    const p = fakeProviders();
    const { orderId: subId, url } = await service((tx) => startCheckout(tx, instalments, { name: "Dev Patel", email: "dev@buyer.test", phone: "" }, "https://app.test", p.f));
    expect(url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    const session = new URLSearchParams(p.calls[0]!.body);
    expect(Object.fromEntries(session)).toMatchObject({
      mode: "subscription",
      success_url: `https://app.test/pay/return?subscription=${subId}`,
      "subscription_data[metadata][subscription_id]": subId,
      "line_items[0][price_data][unit_amount]": "500000",
      "line_items[0][price_data][recurring][interval]": "month",
      "line_items[0][price_data][recurring][interval_count]": "1",
    });

    // The buyer comes back: Stripe confirms the first charge.
    const back = await service((tx) => confirmSubscription(tx, subId, p.f));
    expect(back).toMatchObject({ status: "active", price: "3 payments of ₹5,000.00 every month", successMessage: "Welcome in!" });
    expect(await subscription(subId)).toMatchObject({ status: "active", paidCount: 1, providerSubscriptionId: "sub_s1", totalCount: 3 });

    const invoice = (id: string) =>
      JSON.stringify({
        type: "invoice.paid",
        data: {
          object: {
            object: "invoice",
            id,
            status: "paid",
            amount_paid: 500000,
            payment_intent: `pi_${id}`,
            parent: { subscription_details: { subscription: "sub_s1", metadata: { subscription_id: subId } } },
            lines: { data: [{ period: { end: 1_810_000_000 } }] },
          },
        },
      });
    await webhook("stripe", invoice("in_1"), p.f); // the first charge again: already recorded
    await webhook("stripe", invoice("in_2"), p.f);
    expect(await subscription(subId)).toMatchObject({ status: "active", paidCount: 2 });
    expect(p.calls.some((c) => c.url.includes("/v1/subscriptions/"))).toBe(false);

    await webhook("stripe", invoice("in_3"), p.f);
    const s = await subscription(subId);
    expect(s).toMatchObject({ status: "completed", paidCount: 3, cancelAtPeriodEnd: true });
    const stop = p.calls.find((c) => c.url === "https://api.stripe.com/v1/subscriptions/sub_s1")!;
    expect(stop).toMatchObject({ method: "POST", body: "cancel_at_period_end=true" });
    expect((await ordersOf(subId)).map((o) => [o.subscriptionSeq, o.providerRef, o.providerPaymentId])).toEqual([
      [1, "in_1", "pi_1"],
      [2, "in_2", "pi_in_2"],
      [3, "in_3", "pi_in_3"],
    ]);
    expect(await notes(s.contactId!)).toContainEqual('All 3 instalments of "Coaching programme" paid');
    expect(await enrolled(endedWf, s.contactId!)).toBe(1);

    // Stripe deletes it at the period end: still completed, and paid-in-full keeps the access.
    await webhook("stripe", JSON.stringify({ type: "customer.subscription.deleted", data: { object: { object: "subscription", id: "sub_s1", status: "canceled", metadata: { subscription_id: subId } } } }), p.f);
    expect(await subscription(subId)).toMatchObject({ status: "completed" });
    expect(await courseStatus(s.contactId!)).toBe("active");
    expect(await enrolled(endedWf, s.contactId!)).toBe(1);
  });

  it("parses Stripe subscription events and Razorpay halts", () => {
    const body = JSON.stringify({ type: "customer.subscription.updated", data: { object: { object: "subscription", id: "sub_9", status: "past_due", cancel_at_period_end: false, items: { data: [{ current_period_end: 1_800_000_000 }] }, metadata: {} } } });
    expect(parseWebhook("stripe", "whsec_s", body, signStripe(body))).toEqual({
      kind: "subscription_status",
      providerSubscriptionId: "sub_9",
      ourId: null,
      status: "past_due",
      periodEnd: new Date(1_800_000_000_000),
      cancelAtPeriodEnd: false,
    });
    const halted = rzpEvent("subscription.halted", { id: "sub_h", ourId: "not-a-uuid" });
    expect(parseWebhook("razorpay", "whsec_rzp", halted, signRzp(halted))).toMatchObject({ kind: "subscription_status", status: "cancelled", ourId: null });
    const done = JSON.stringify({ type: "checkout.session.completed", data: { object: { id: "cs_1", mode: "subscription", payment_status: "paid" } } });
    expect(parseWebhook("stripe", "whsec_s", done, signStripe(done))).toEqual({ kind: "ignored" });
  });

  it("a recurring product can't be sold until the webhook secret is saved", async () => {
    const other = await as((tx) => createSubAccount(tx, { agencyId, name: "No webhooks" }));
    await as((tx) => connectPaymentAccount(tx, { agencyId, subAccountId: other, userId: owner }, { provider: "razorpay", publicKey: "rzp_test_zzz999", secret: "secret_value_2" }, async () => {}));
    const product = await as((tx) =>
      createProduct(tx, { agencyId, subAccountId: other }, { ...base, name: "Club", price: 500, currency: "INR", provider: "razorpay", billing: "subscription", billingInterval: "week", billingIntervalCount: 1 }),
    );
    expect(await service((tx) => getPublicProduct(tx, product))).toMatchObject({ ready: false });
    const p = fakeProviders();
    await expect(service((tx) => startCheckout(tx, product, { name: "Eve", email: "eve@buyer.test", phone: "" }, "https://app.test", p.f))).rejects.toThrow("This product can't be bought right now.");
    expect(p.calls).toHaveLength(0);
  });

  it("an unfinished Stripe checkout is cancelled without calling Stripe", async () => {
    const p = fakeProviders();
    const { orderId: subId } = await service((tx) => startCheckout(tx, instalments, { name: "Fay", email: "fay@buyer.test", phone: "" }, "https://app.test", p.f));
    expect(await as((tx) => requestSubscriptionCancel(tx, subId, true))).toBe("cancelled");
    expect(await subscription(subId)).toMatchObject({ status: "cancelled" });
    expect(await processSubscriptionCancel(service, subId, p.f)).toEqual({ status: "skipped", error: null });
    expect(p.calls).toHaveLength(1); // only the checkout session
  });
});

describe("Razorpay thank-you redirect", () => {
  const sign = (payload: string, secret = "secret_value_1") => createHmac("sha256", secret).update(payload).digest("hex");
  const thanks = "https://fitness.example/thanks";

  it("subscription: Checkout posts a signed result; the charge is recorded and the buyer goes to the thank-you URL", async () => {
    const product = await as((tx) =>
      createProduct(tx, { agencyId, subAccountId }, { ...base, redirectUrl: thanks, name: "VIP club", price: 1999, currency: "INR", provider: "razorpay", billing: "subscription", billingInterval: "month", billingIntervalCount: 1 }),
    );
    const p = fakeProviders();
    let paymentStatus = "captured";
    const f = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/v1/payments/pay_V1test01")) return Response.json({ id: "pay_V1test01", status: paymentStatus, amount: 199900 });
      return p.f(url, init);
    }) as unknown as typeof fetch;
    const started = await service((tx) => startCheckout(tx, product, { name: "Vik", email: "vik@buyer.test", phone: "9876543210" }, "https://app.test", f));
    const subId = started.orderId;
    const rzpSub = started.url.split("/").pop()!;
    expect("razorpay" in started && started.razorpay).toMatchObject({
      key: "rzp_test_abc123",
      subscription_id: rzpSub,
      callback_url: `https://app.test/api/pay/razorpay/callback/${subId}`,
      redirect: true,
      name: "Fitness Co",
      prefill: { name: "Vik", email: "vik@buyer.test", contact: "+919876543210" },
    });

    // Not yet paid: no thank-you redirect.
    expect(await service((tx) => confirmSubscription(tx, subId, f))).toMatchObject({ status: "pending", redirectUrl: null });

    const form = { paymentId: "pay_V1test01", subscriptionId: rzpSub, signature: sign(`pay_V1test01|${rzpSub}`) };
    // Tampered signature, someone else's subscription id, or the wrong key: nothing recorded.
    expect(await service((tx) => confirmRazorpaySubscriptionCallback(tx, subId, { ...form, signature: sign(`pay_V1test01|${rzpSub}`, "nope") }, f))).toBe(false);
    expect(await service((tx) => confirmRazorpaySubscriptionCallback(tx, subId, { ...form, subscriptionId: "sub_other", signature: sign("pay_V1test01|sub_other") }, f))).toBe(false);
    expect(await service((tx) => confirmRazorpaySubscriptionCallback(tx, "not-a-uuid", form, f))).toBe(false);
    expect(await subscription(subId)).toMatchObject({ status: "pending", paidCount: 0 });

    // Signed but not captured yet: verified, nothing recorded (the webhook will).
    paymentStatus = "authorized";
    expect(await service((tx) => confirmRazorpaySubscriptionCallback(tx, subId, form, f))).toBe(true);
    expect(await subscription(subId)).toMatchObject({ status: "pending", paidCount: 0 });

    paymentStatus = "captured";
    expect(await service((tx) => confirmRazorpaySubscriptionCallback(tx, subId, form, f))).toBe(true);
    expect(await subscription(subId)).toMatchObject({ status: "active", paidCount: 1 });
    expect(await service((tx) => confirmSubscription(tx, subId, f))).toMatchObject({ status: "active", redirectUrl: thanks });

    // The webhook for the same payment changes nothing.
    await webhook("razorpay", rzpEvent("subscription.charged", { id: rzpSub, ourId: subId }, { id: "pay_V1test01", amount: 199900 }), f);
    expect(await subscription(subId)).toMatchObject({ status: "active", paidCount: 1 });
    expect(await ordersOf(subId)).toHaveLength(1);
  });

  it("one-time payment link: the signed callback marks the order paid and redirects; a forged one doesn't", async () => {
    const product = await as((tx) => createProduct(tx, { agencyId, subAccountId }, { ...base, redirectUrl: thanks, name: "Diet plan", price: 499, currency: "INR", provider: "razorpay" }));
    const calls: string[] = [];
    const f = (async (url: string) => {
      calls.push(url);
      if (url.endsWith("/v1/payment_links")) return Response.json({ id: "plink_T1", short_url: "https://rzp.io/i/plink" });
      if (url.endsWith("/v1/payment_links/plink_T1")) return Response.json({ id: "plink_T1", status: "created", payments: [] });
      return Response.json({});
    }) as unknown as typeof fetch;
    const { orderId } = await service((tx) => startCheckout(tx, product, { name: "Dia", email: "dia@buyer.test", phone: "" }, "https://app.test", f));
    const ref = orderId.replace(/-/g, "").slice(0, 40);
    const query = (status: string, secret?: string, linkId = "plink_T1") => ({
      order: orderId,
      razorpay_payment_id: "pay_L1",
      razorpay_payment_link_id: linkId,
      razorpay_payment_link_reference_id: ref,
      razorpay_payment_link_status: status,
      razorpay_signature: sign(`${linkId}|${ref}|${status}|pay_L1`, secret),
    });

    // Forged (wrong key) or for another link: falls back to asking Razorpay, which says unpaid.
    expect(await service((tx) => confirmOrder(tx, orderId, f, undefined, query("paid", "forged")))).toMatchObject({ status: "pending", redirectUrl: null });
    expect(await service((tx) => confirmOrder(tx, orderId, f, undefined, query("paid", undefined, "plink_X")))).toMatchObject({ status: "pending", redirectUrl: null });
    expect(calls.filter((u) => u.endsWith("/payment_links/plink_T1"))).toHaveLength(2);

    // Valid signature: paid without another API call, and the buyer goes to the thank-you URL.
    const before = calls.length;
    expect(await service((tx) => confirmOrder(tx, orderId, f, undefined, query("paid")))).toMatchObject({ status: "paid", redirectUrl: thanks });
    expect(calls.length).toBe(before);
    const order = (await as((tx) => listOrders(tx, subAccountId))).find((o) => o.id === orderId)!;
    expect(order).toMatchObject({ status: "paid", providerPaymentId: "pay_L1" });
  });
  it("member portal: the buyer sees their plans and cancels their own subscription at the end of the paid period", async () => {
    const p = fakeProviders();
    const { orderId: subId, url } = await service((tx) => startCheckout(tx, membership, { name: "Devika Portal", email: "devika.portal@buyer.test", phone: "" }, "https://app.test", p.f));
    const sub = { id: url.split("/").pop()!, ourId: subId };
    await webhook("razorpay", rzpEvent("subscription.charged", sub, { id: "pay_dev1", amount: 129900 }), p.f);
    const contactId = (await subscription(subId)).contactId!;
    const mine = await service((tx) => studentSubscriptions(tx, subAccountId, contactId));
    expect(mine.find((m) => m.id === subId)).toMatchObject({ id: subId, product_name: "Membership", status: "active", billing: "subscription", ending: false, paid_count: 1 });

    // Someone else (another contact) can't touch it.
    const [other] = await t.admin.execute<{ id: string }>(sql`select id from contacts where sub_account_id = ${subAccountId} and id <> ${contactId} limit 1`);
    await expect(service((tx) => studentCancelSubscription(tx, subAccountId, other!.id, subId))).rejects.toThrow("Subscription not found.");
    expect(await service((tx) => studentSubscriptions(tx, subAccountId, other!.id))).not.toContainEqual(expect.objectContaining({ id: subId }));

    expect(await service((tx) => studentCancelSubscription(tx, subAccountId, contactId, subId))).toBe("requested");
    const pc = fakeProviders();
    expect(await processSubscriptionCancel(service, subId, pc.f)).toEqual({ status: "period_end", error: null });
    expect(JSON.parse(pc.calls[0]!.body)).toEqual({ cancel_at_cycle_end: 1 });
    expect(await subscription(subId)).toMatchObject({ status: "active", cancelAtPeriodEnd: true, cancelRequestedBy: null });
    expect(await courseStatus(contactId)).toBe("active");
    expect((await service((tx) => studentSubscriptions(tx, subAccountId, contactId))).find((m) => m.id === subId)).toMatchObject({ ending: true });
    expect(await service((tx) => studentCancelSubscription(tx, subAccountId, contactId, subId))).toBe("already");
    expect(await notes(contactId)).toContainEqual('The buyer cancelled their subscription to "Membership" from the member portal');

    // Instalment plans are a commitment: the buyer can't stop them here.
    const [inst] = await t.admin.execute<{ id: string; contact_id: string }>(sql`select id, contact_id from subscriptions where billing = 'instalments' and contact_id is not null limit 1`);
    if (inst) await expect(service((tx) => studentCancelSubscription(tx, subAccountId, inst.contact_id, inst.id))).rejects.toThrow("Instalment plans can't be cancelled here");
  });
});

describe("free trials", () => {
  const inDays = (d: number) => Math.floor(Date.now() / 1000) + d * 86_400;
  /** Razorpay with a trial: the Checkout payment is only a refunded check; the subscription waits until start_at. */
  function razorpayTrial(startAt: number) {
    const p = fakeProviders();
    let cancelAtCycleEndFails = false;
    const f = (async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url.match(/\/v1\/payments\/pay_T\w+$/)) return Response.json({ id: url.split("/").pop(), status: "refunded", amount: 500 });
      if (method === "GET" && url.match(/razorpay\.com\/v1\/subscriptions\/sub_r\w+$/)) return Response.json({ id: url.split("/").pop(), status: "authenticated", start_at: startAt, paid_count: 0 });
      if (url.endsWith("/cancel") && cancelAtCycleEndFails && String(init?.body).includes('"cancel_at_cycle_end":1')) {
        p.calls.push({ url, method, body: String(init?.body) });
        return Response.json({ error: { description: "Subscription cannot be cancelled at cycle end in authenticated state" } }, { status: 400 });
      }
      return p.f(url, init);
    }) as unknown as typeof fetch;
    return { ...p, f, failCycleEnd: () => (cancelAtCycleEndFails = true) };
  }
  const sign = (payload: string) => createHmac("sha256", "secret_value_1").update(payload).digest("hex");

  it("only subscriptions can have a trial", async () => {
    await expect(
      as((tx) =>
        createProduct(tx, { agencyId, subAccountId }, { ...base, name: "Bad", price: 100, currency: "INR", provider: "razorpay", billing: "instalments", billingInterval: "month", billingIntervalCount: 1, instalmentCount: 3, trialDays: 7 }),
      ),
    ).rejects.toThrow("Free trials are for subscriptions only");
  });

  it("Razorpay: Checkout sets up the mandate, the trial gives access straight away, the first charge comes when it ends; one trial per buyer", async () => {
    const product = await as((tx) =>
      createProduct(tx, { agencyId, subAccountId }, { ...base, name: "Trial club", price: 499, currency: "INR", provider: "razorpay", courseId, billing: "subscription", billingInterval: "month", billingIntervalCount: 1, trialDays: 7 }),
    );
    const trialWf = await workflowOn("subscription_trial_started", product);
    const paidWf = await workflowOn("order_paid", product);
    expect(await service((tx) => getPublicProduct(tx, product))).toMatchObject({ trialDays: 7 });

    const startAt = inDays(7);
    const p = razorpayTrial(startAt);
    const started = await service((tx) => startCheckout(tx, product, { name: "Tara Trial", email: "tara@buyer.test", phone: "" }, "https://app.test", p.f));
    const created = JSON.parse(p.calls.find((c) => c.url.endsWith("/v1/subscriptions"))!.body);
    expect(created.start_at).toBeGreaterThan(inDays(7) - 60);
    expect(created.start_at).toBeLessThan(inDays(7) + 60);
    const subId = started.orderId;
    const rzpSub = started.url.split("/").pop()!;
    expect(await subscription(subId)).toMatchObject({ status: "pending", trialDays: 7, trialEndsAt: null });

    // The signed Checkout result: the payment was refunded (only a check), the subscription is authenticated.
    const form = { paymentId: "pay_T1check", subscriptionId: rzpSub, signature: sign(`pay_T1check|${rzpSub}`) };
    expect(await service((tx) => confirmRazorpaySubscriptionCallback(tx, subId, form, p.f))).toBe(true);
    let s = await subscription(subId);
    expect(s).toMatchObject({ status: "active", paidCount: 0 });
    expect(s.trialEndsAt?.getTime()).toBe(startAt * 1000);
    expect(s.currentPeriodEnd?.getTime()).toBe(startAt * 1000);
    const contactId = s.contactId!;
    expect(await courseStatus(contactId)).toBe("active");
    expect(await enrolled(trialWf, contactId)).toBe(1);
    expect(await enrolled(paidWf, contactId)).toBe(0);
    expect(await ordersOf(subId)).toHaveLength(0);
    expect((await notes(contactId)).some((n) => n.startsWith('Started a 7-day free trial of "Trial club"'))).toBe(true);
    const [tagged] = await t.admin.execute<{ tags: string[] }>(sql`select tags from contacts where id = ${contactId}`);
    expect(tagged!.tags).toContain("trial");
    const back = await service((tx) => confirmSubscription(tx, subId, p.f));
    expect(back).toMatchObject({ status: "active" });
    expect(back?.trialEndsAt?.getTime()).toBe(startAt * 1000);
    expect((await service((tx) => studentSubscriptions(tx, subAccountId, contactId))).find((m) => m.id === subId)?.trial_ends_at).toBeTruthy();

    // The webhook for the same step changes nothing.
    const auth = JSON.stringify({ event: "subscription.authenticated", payload: { subscription: { entity: { id: rzpSub, notes: { subscription_id: subId }, start_at: startAt } } } });
    await webhook("razorpay", auth, p.f);
    expect(await enrolled(trialWf, contactId)).toBe(1);

    // The trial ends: Razorpay makes the first charge.
    await webhook("razorpay", rzpEvent("subscription.charged", { id: rzpSub, ourId: subId }, { id: "pay_T1first", amount: 49900 }), p.f);
    s = await subscription(subId);
    expect(s).toMatchObject({ status: "active", paidCount: 1 });
    expect(await enrolled(paidWf, contactId)).toBe(1);
    expect((await service((tx) => studentSubscriptions(tx, subAccountId, contactId))).find((m) => m.id === subId)?.trial_ends_at).toBeNull();

    // The same buyer doesn't get a second trial.
    const p2 = razorpayTrial(startAt);
    await service((tx) => startCheckout(tx, product, { name: "Tara Trial", email: "TARA@buyer.test", phone: "" }, "https://app.test", p2.f));
    expect(JSON.parse(p2.calls.find((c) => c.url.endsWith("/v1/subscriptions"))!.body).start_at).toBeUndefined();
  });

  it("a trial that ends without a payment takes the access away; cancelling in a Razorpay trial cancels straight away", async () => {
    const product = await as((tx) =>
      createProduct(tx, { agencyId, subAccountId }, {
        ...base,
        name: "Keep-access club",
        price: 299,
        currency: "INR",
        provider: "razorpay",
        courseId,
        billing: "subscription",
        billingInterval: "month",
        billingIntervalCount: 1,
        trialDays: 3,
        endRevokesAccess: false,
      }),
    );
    const startAt = inDays(3);
    // Started by the webhook alone (the buyer closed the tab before the callback).
    const p = razorpayTrial(startAt);
    const a = await service((tx) => startCheckout(tx, product, { name: "Uma", email: "uma.trial@buyer.test", phone: "" }, "https://app.test", p.f));
    const subA = { id: a.url.split("/").pop()!, ourId: a.orderId };
    await webhook("razorpay", JSON.stringify({ event: "subscription.authenticated", payload: { subscription: { entity: { id: subA.id, notes: { subscription_id: subA.ourId }, start_at: startAt } } } }), p.f);
    const contactA = (await subscription(a.orderId)).contactId!;
    expect(await courseStatus(contactA)).toBe("active");
    await webhook("razorpay", rzpEvent("subscription.halted", subA), p.f);
    expect(await subscription(a.orderId)).toMatchObject({ status: "cancelled" });
    expect(await courseStatus(contactA)).toBe("revoked");

    // The buyer cancels in the trial; Razorpay refuses "at cycle end", so it's cancelled now.
    const b = await service((tx) => startCheckout(tx, product, { name: "Vani", email: "vani.trial@buyer.test", phone: "" }, "https://app.test", p.f));
    const rzpB = b.url.split("/").pop()!;
    await service((tx) => confirmRazorpaySubscriptionCallback(tx, b.orderId, { paymentId: "pay_T2check", subscriptionId: rzpB, signature: sign(`pay_T2check|${rzpB}`) }, p.f));
    const contactB = (await subscription(b.orderId)).contactId!;
    expect(await service((tx) => studentCancelSubscription(tx, subAccountId, contactB, b.orderId))).toBe("requested");
    p.failCycleEnd();
    p.calls.length = 0;
    expect((await processSubscriptionCancel(service, b.orderId, p.f)).error).toBeNull();
    expect(p.calls.map((c) => JSON.parse(c.body))).toEqual([{ cancel_at_cycle_end: 1 }, { cancel_at_cycle_end: 0 }]);
  });

  it("Stripe: trial_period_days at checkout; the return and the webhooks start the trial, a $0 invoice is ignored", async () => {
    const product = await as((tx) =>
      createProduct(tx, { agencyId, subAccountId }, { ...base, name: "Stripe trial", price: 20, currency: "USD", provider: "stripe", courseId, billing: "subscription", billingInterval: "month", billingIntervalCount: 1, trialDays: 14 }),
    );
    const trialEnd = inDays(14);
    const p = fakeProviders();
    const f = (async (url: string, init?: RequestInit) => {
      const cs = url.match(/checkout\/sessions\/(cs_test_\w+)\?expand/)?.[1];
      if (cs) {
        return Response.json({
          id: cs,
          status: "complete",
          payment_status: "no_payment_required",
          subscription: { id: "sub_trial1", status: "trialing", trial_end: trialEnd },
          invoice: { id: "in_0", status: "paid", amount_paid: 0, lines: { data: [{ period: { end: trialEnd } }] } },
        });
      }
      return p.f(url, init);
    }) as unknown as typeof fetch;
    const { orderId: subId } = await service((tx) => startCheckout(tx, product, { name: "Wes", email: "wes.trial@buyer.test", phone: "" }, "https://app.test", f));
    expect(new URLSearchParams(p.calls.find((c) => c.url.endsWith("/v1/checkout/sessions"))!.body).get("subscription_data[trial_period_days]")).toBe("14");

    const created = JSON.stringify({ type: "customer.subscription.created", data: { object: { object: "subscription", id: "sub_trial1", status: "trialing", trial_end: trialEnd, metadata: { subscription_id: subId } } } });
    expect(parseWebhook("stripe", "whsec_s", created, signStripe(created))).toEqual({ kind: "subscription_trial", providerSubscriptionId: "sub_trial1", ourId: subId, trialEnd: new Date(trialEnd * 1000) });

    expect(await service((tx) => confirmSubscription(tx, subId, f))).toMatchObject({ status: "active" });
    const s = await subscription(subId);
    expect(s).toMatchObject({ status: "active", paidCount: 0, providerSubscriptionId: "sub_trial1" });
    expect(s.trialEndsAt?.getTime()).toBe(trialEnd * 1000);
    expect(await courseStatus(s.contactId!)).toBe("active");

    await webhook("stripe", created, f);
    const zero = JSON.stringify({ type: "invoice.paid", data: { object: { object: "invoice", id: "in_0", status: "paid", amount_paid: 0, subscription: "sub_trial1", subscription_details: { metadata: { subscription_id: subId } } } } });
    await webhook("stripe", zero, f);
    expect(await subscription(subId)).toMatchObject({ status: "active", paidCount: 0 });
    expect(await ordersOf(subId)).toHaveLength(0);
  });
});

describe("plan changes", () => {
  it("Razorpay: the buyer upgrades now (access follows the plan); the team downgrades from the next renewal; UPI can't change", async () => {
    const proCourse = await as((tx) => createCourse(tx, scope(), "Pro lessons"));
    const plan = (name: string, price: number, course: string) =>
      as((tx) =>
        createProduct(tx, { agencyId, subAccountId }, { ...base, name, price, currency: "INR", provider: "razorpay", courseId: course, billing: "subscription", billingInterval: "month", billingIntervalCount: 1, planGroup: "Club" }),
      );
    const basic = await plan("Club Basic", 499, courseId);
    const pro = await plan("Club Pro", 999, proCourse);
    const changedWf = await workflowOn("subscription_plan_changed", pro);

    const p = fakeProviders();
    const calls: Call[] = [];
    let patchError: string | null = null;
    const f = (async (url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        calls.push({ url, method: "PATCH", body: String(init.body) });
        return patchError ? Response.json({ error: { description: patchError } }, { status: 400 }) : Response.json({ id: url.split("/").pop(), status: "active" });
      }
      return p.f(url, init);
    }) as unknown as typeof fetch;
    const { orderId: subId, url } = await service((tx) => startCheckout(tx, basic, { name: "Pia Plan", email: "pia.plan@buyer.test", phone: "" }, "https://app.test", f));
    const rzp = { id: url.split("/").pop()!, ourId: subId };
    await webhook("razorpay", rzpEvent("subscription.charged", rzp, { id: "pay_P1", amount: 49900 }), f);
    const contactId = (await subscription(subId)).contactId!;
    const proStatus = async () => (await t.admin.execute<{ status: string }>(sql`select status from course_enrollments where contact_id = ${contactId} and course_id = ${proCourse}`))[0]?.status;

    const mine = (await service((tx) => studentSubscriptions(tx, subAccountId, contactId))).find((m) => m.id === subId)!;
    expect(mine.plans).toEqual([expect.objectContaining({ product_id: pro, name: "Club Pro", amount: 99900, mode: "now" })]);

    // Upgrade, by the buyer: Razorpay switches now.
    expect(await service((tx) => studentChangePlan(tx, subAccountId, contactId, subId, pro))).toBe("now");
    await expect(service((tx) => studentChangePlan(tx, subAccountId, contactId, subId, pro))).rejects.toThrow("A plan change is already on its way.");
    expect(await processPlanChange(service, subId, f)).toEqual({ status: "changed", error: null });
    expect(calls.at(-1)!.url).toBe(`https://api.razorpay.com/v1/subscriptions/${rzp.id}`);
    expect(JSON.parse(calls.at(-1)!.body)).toMatchObject({ plan_id: expect.stringMatching(/^plan_/), schedule_change_at: "now" });
    let s = await subscription(subId);
    expect(s).toMatchObject({ productId: pro, productName: "Club Pro", amount: 99900, changeProductId: null });
    expect(await courseStatus(contactId)).toBe("revoked");
    expect(await proStatus()).toBe("active");
    expect(await enrolled(changedWf, contactId)).toBe(1);
    expect(await notes(contactId)).toContainEqual('Switched from "Club Basic" to "Club Pro"');
    expect(await processPlanChange(service, subId, f)).toEqual({ status: "skipped", error: null });

    // Downgrade, by the team: from the next renewal.
    expect(await as((tx) => subscriptionPlanOptions(tx, subId))).toEqual([expect.objectContaining({ product_id: basic, mode: "cycle_end" })]);
    expect(await as((tx) => requestPlanChange(tx, subId, basic))).toBe("cycle_end");
    expect(await processPlanChange(service, subId, f)).toEqual({ status: "scheduled", error: null });
    expect(JSON.parse(calls.at(-1)!.body)).toMatchObject({ schedule_change_at: "cycle_end" });
    s = await subscription(subId);
    expect(s).toMatchObject({ productId: pro, changeProductId: basic });
    expect(s.changeConfirmedAt).toBeTruthy();
    expect((await service((tx) => studentSubscriptions(tx, subAccountId, contactId))).find((m) => m.id === subId)).toMatchObject({ switching_to: "Club Basic", plans: [] });
    // The renewal at the new price: the switch happens first, so the order is for the new plan.
    await webhook("razorpay", rzpEvent("subscription.charged", rzp, { id: "pay_P2", amount: 49900 }), f);
    s = await subscription(subId);
    expect(s).toMatchObject({ productId: basic, amount: 49900, changeProductId: null, paidCount: 2 });
    expect((await ordersOf(subId)).at(-1)).toMatchObject({ productId: basic, amount: 49900 });
    expect(await courseStatus(contactId)).toBe("active");
    expect(await proStatus()).toBe("revoked");

    // Razorpay refuses (UPI): nothing changes, and the error says what to do.
    patchError = "Subscription with UPI payment method cannot be updated";
    await as((tx) => requestPlanChange(tx, subId, pro));
    const failed = await processPlanChange(service, subId, f);
    expect(failed.status).toBe("failed");
    expect(failed.error).toContain("cancel this one and subscribe to the new plan instead");
    expect(await subscription(subId)).toMatchObject({ productId: basic, changeProductId: null, lastError: expect.stringContaining("UPI") });

    // Not across groups, not for instalments.
    await expect(as((tx) => requestPlanChange(tx, subId, membership))).rejects.toThrow("This subscription can't switch to that plan.");
    const [inst] = await t.admin.execute<{ id: string }>(sql`select id from subscriptions where billing = 'instalments' and status = 'active' limit 1`);
    if (inst) await expect(as((tx) => requestPlanChange(tx, inst.id, basic))).rejects.toThrow("Instalment plans can't change plan.");
  });

  it("Stripe: an upgrade is invoiced now with prorations, a downgrade changes the price with none", async () => {
    const plan = (name: string, price: number) =>
      as((tx) =>
        createProduct(tx, { agencyId, subAccountId }, { ...base, name, price, currency: "USD", provider: "stripe", billing: "subscription", billingInterval: "month", billingIntervalCount: 1, planGroup: "Seats" }),
      );
    const small = await plan("Seats S", 10);
    const large = await plan("Seats L", 30);
    const p = fakeProviders();
    const calls: Call[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const cs = url.match(/checkout\/sessions\/(cs_test_\w+)\?expand/)?.[1];
      if (cs) {
        return Response.json({
          id: cs, status: "complete", payment_status: "paid", subscription: "sub_seats",
          invoice: { id: "in_seats1", status: "paid", amount_paid: 1000, lines: { data: [{ period: { end: 1_800_000_000 } }] } },
        });
      }
      if (url.includes("stripe.com/v1/subscriptions/sub_seats") || url.endsWith("/v1/prices")) {
        calls.push({ url, method, body: String(init?.body ?? "") });
        if (url.endsWith("/v1/prices")) return Response.json({ id: `price_${++seq}` });
        return Response.json({ id: "sub_seats", status: "active", items: { data: [{ id: "si_1" }] } });
      }
      return p.f(url, init);
    }) as unknown as typeof fetch;
    const { orderId: subId } = await service((tx) => startCheckout(tx, small, { name: "Sam Seats", email: "sam.seats@buyer.test", phone: "" }, "https://app.test", f));
    await service((tx) => confirmSubscription(tx, subId, f));
    expect(await subscription(subId)).toMatchObject({ status: "active", providerSubscriptionId: "sub_seats" });

    await as((tx) => requestPlanChange(tx, subId, large));
    expect(await processPlanChange(service, subId, f)).toEqual({ status: "changed", error: null });
    const price = new URLSearchParams(calls.find((c) => c.url.endsWith("/v1/prices"))!.body);
    expect(Object.fromEntries(price)).toMatchObject({ currency: "usd", unit_amount: "3000", "recurring[interval]": "month", "product_data[name]": "Seats L" });
    const update = new URLSearchParams(calls.filter((c) => c.method === "POST" && c.url.endsWith("/subscriptions/sub_seats")).at(-1)!.body);
    expect(Object.fromEntries(update)).toMatchObject({ "items[0][id]": "si_1", "items[0][price]": expect.stringMatching(/^price_/), proration_behavior: "always_invoice" });
    expect(await subscription(subId)).toMatchObject({ productId: large, amount: 3000 });

    await as((tx) => requestPlanChange(tx, subId, small));
    expect(await processPlanChange(service, subId, f)).toEqual({ status: "scheduled", error: null });
    expect(new URLSearchParams(calls.filter((c) => c.method === "POST" && c.url.endsWith("/subscriptions/sub_seats")).at(-1)!.body).get("proration_behavior")).toBe("none");
    expect(await subscription(subId)).toMatchObject({ productId: large, changeProductId: small });
  });
});
