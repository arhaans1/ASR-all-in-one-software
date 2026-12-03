import { withService, withUser, type UserTx } from "@asr/db";
import { createHmac, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  confirmOrder,
  connectPaymentAccount,
  createAgency,
  createCommunity,
  createCourse,
  createProduct,
  createSubAccount,
  createWorkflow,
  createRefund,
  handlePaymentWebhook,
  listOrders,
  listProducts,
  listRefunds,
  parseWebhook,
  processRefund,
  requestRefund,
  saveWorkflow,
  setWorkflowStatus,
  startCheckout,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let productId: string;
let courseId: string;
let communityId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

let links = 0;
/** A fake Razorpay: checkouts, payment status and refunds. */
function fakeRazorpay(opts: { refund?: "ok" | "failed" | "error" | "down" } = {}) {
  const state = { refunds: [] as { url: string; body: Record<string, unknown> }[], paid: new Set<string>(), ids: [] as string[] };
  const f = (async (url: string, init?: RequestInit) => {
    if (url.endsWith("/payment_links") && init?.method === "POST") {
      const id = `plink_r${++links}`;
      state.ids.push(id);
      return Response.json({ id, short_url: `https://rzp.io/i/${id}` });
    }
    const link = url.match(/payment_links\/(plink_\w+)/)?.[1];
    if (link) return Response.json({ id: link, status: state.paid.has(link) ? "paid" : "created", payments: state.paid.has(link) ? [{ payment_id: `pay_${link}`, status: "captured" }] : null });
    const pay = url.match(/payments\/(pay_\w+)\/refund$/)?.[1];
    if (pay && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      state.refunds.push({ url, body });
      if (opts.refund === "down") throw new TypeError("fetch failed");
      if (opts.refund === "error") return Response.json({ error: { description: "The amount is more than what can be refunded" } }, { status: 400 });
      return Response.json({ id: `rfnd_${state.refunds.length}_${pay}`, status: opts.refund === "failed" ? "failed" : "processed", amount: body.amount });
    }
    return Response.json({ items: [] });
  }) as unknown as typeof fetch;
  return { state, f };
}

/** A paid order for `email`; returns its id and payment id. */
async function paidOrder(email: string) {
  const rzp = fakeRazorpay();
  const { orderId } = await service((tx) => startCheckout(tx, productId, { name: "Ravi Kumar", email, phone: "" }, "https://app.test", rzp.f));
  rzp.state.paid.add(rzp.state.ids[0]!);
  await service((tx) => confirmOrder(tx, orderId, rzp.f));
  return { orderId, paymentId: `pay_${rzp.state.ids[0]}` };
}

const order = async (id: string) => (await as((tx) => listOrders(tx, subAccountId))).find((o) => o.id === id)!;
const notes = async (contactId: string) => (await t.admin.execute<{ body: string }>(sql`select body from contact_notes where contact_id = ${contactId} order by created_at`)).map((n) => n.body);
const signRzp = (body: string) => new Headers({ "x-razorpay-signature": createHmac("sha256", "whsec_rzp").update(body).digest("hex") });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Course Co" }));
  await as((tx) =>
    connectPaymentAccount(tx, scope(), { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1", webhookSecret: "whsec_rzp" }, async () => {}),
  );
  courseId = await as((tx) => createCourse(tx, scope(), "Yoga basics"));
  communityId = await as((tx) => createCommunity(tx, scope(), "Yoga circle"));
  productId = await as((tx) =>
    createProduct(tx, { agencyId, subAccountId }, { name: "Yoga course", description: null, price: 2000, currency: "INR", provider: "razorpay", tags: ["yoga"], successMessage: null, redirectUrl: null, courseId, communityId }),
  );
});

afterAll(async () => {
  await t?.cleanup();
});

describe("refunds from the app", () => {
  it("a partial refund, then the rest: amounts, status, notes, access and automations", async () => {
    const wf = await as((tx) => createWorkflow(tx, scope(), "Refunded"));
    await as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "Refunded", trigger: { type: "order_refunded", productId }, steps: [{ id: "s1", type: "add_tag", tag: "refunded" }] }));
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));

    const { orderId, paymentId } = await paidOrder("ravi@buyer.test");
    const { contactId } = await order(orderId);
    const access = async () => ({
      course: (await t.admin.execute<{ status: string }>(sql`select status from course_enrollments where contact_id = ${contactId}`))[0]?.status,
      community: (await t.admin.execute<{ status: string }>(sql`select status from community_members where contact_id = ${contactId} and community_id = ${communityId}`))[0]?.status,
      // The course's own group follows the course.
      group: (await t.admin.execute<{ status: string }>(sql`select m.status from community_members m join communities c on c.id = m.community_id where m.contact_id = ${contactId} and c.course_id = ${courseId}`))[0]?.status,
    });
    expect(await access()).toEqual({ course: "active", community: "active", group: "active" });

    // ₹500 back as goodwill.
    const rzp = fakeRazorpay();
    const first = await as((tx) => requestRefund(tx, scope(), orderId, { amount: 500, reason: "Missed the first week", revokeAccess: true }));
    expect(await processRefund(service, first, rzp.f)).toEqual({ status: "succeeded", error: null });
    expect(rzp.state.refunds[0]!.url).toContain(`/payments/${paymentId}/refund`);
    expect(rzp.state.refunds[0]!.body).toMatchObject({ amount: 50000, notes: { refund_id: first, reason: "Missed the first week" } });
    expect(await order(orderId)).toMatchObject({ status: "paid", refundedAmount: 50000 });
    expect(await access()).toEqual({ course: "active", community: "active", group: "active" }); // partial: access stays
    expect((await as((tx) => listProducts(tx, subAccountId)))[0]).toMatchObject({ revenue: 150000 });

    // Sending the same request again does nothing.
    expect(await processRefund(service, first, rzp.f)).toMatchObject({ status: "processing" });
    expect(rzp.state.refunds).toHaveLength(1);

    await expect(as((tx) => requestRefund(tx, scope(), orderId, { amount: 1600 }))).rejects.toThrow("You can refund at most INR 1500.00.");

    // The rest (no amount = everything left), taking access away.
    const second = await as((tx) => requestRefund(tx, scope(), orderId, { revokeAccess: true }));
    expect(await processRefund(service, second, rzp.f)).toMatchObject({ status: "succeeded" });
    expect(rzp.state.refunds[1]!.body).toMatchObject({ amount: 150000 });
    expect(await order(orderId)).toMatchObject({ status: "refunded", refundedAmount: 200000 });
    expect(await access()).toEqual({ course: "revoked", community: "removed", group: "removed" });
    const n = await notes(contactId!);
    expect(n).toContainEqual('Refunded INR 500.00 of "Yoga course": Missed the first week [rfnd_1_' + paymentId + "]");
    expect(n).toContainEqual(expect.stringMatching(/^Refunded INR 1500\.00 of "Yoga course" \(refunded in full\)\. Course and community access removed \[rfnd_2_/));
    const enrolled = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from workflow_enrollments where workflow_id = ${wf} and contact_id = ${contactId}`);
    expect(enrolled[0]!.n).toBe(1);
    expect((await as((tx) => listRefunds(tx, subAccountId, { orderId }))).map((r) => r.status)).toEqual(["succeeded", "succeeded"]);

    await expect(as((tx) => requestRefund(tx, scope(), orderId, {}))).rejects.toThrow("Nothing is left to refund");
  });

  it("keeps access unless asked, and only one refund of an order at a time", async () => {
    const { orderId } = await paidOrder("meera@buyer.test");
    const { contactId } = await order(orderId);
    const id = await as((tx) => requestRefund(tx, scope(), orderId, {}));
    await expect(as((tx) => requestRefund(tx, scope(), orderId, { amount: 1 }))).rejects.toThrow("already on its way");
    await processRefund(service, id, fakeRazorpay().f);
    const course = await t.admin.execute<{ status: string }>(sql`select status from course_enrollments where contact_id = ${contactId}`);
    expect(course[0]!.status).toBe("active");
  });

  it("a refusal from the provider is shown and nothing is counted; an unreachable provider can be corrected by its webhook", async () => {
    const { orderId, paymentId } = await paidOrder("sam@buyer.test");
    const refused = await as((tx) => requestRefund(tx, scope(), orderId, { amount: 100 }));
    expect(await processRefund(service, refused, fakeRazorpay({ refund: "error" }).f)).toEqual({ status: "failed", error: "Razorpay: The amount is more than what can be refunded" });
    expect(await order(orderId)).toMatchObject({ refundedAmount: 0, status: "paid" });

    const lost = await as((tx) => requestRefund(tx, scope(), orderId, { amount: 100 }));
    expect(await processRefund(service, lost, fakeRazorpay({ refund: "down" }).f)).toMatchObject({ status: "failed", error: expect.stringContaining("Check your Razorpay dashboard") });
    // It did go through: Razorpay's webhook carries our id in the notes.
    const body = JSON.stringify({ event: "refund.processed", payload: { refund: { entity: { id: "rfnd_late", payment_id: paymentId, amount: 10000, notes: { refund_id: lost } } } } });
    expect(await service((tx) => handlePaymentWebhook(tx, "razorpay", subAccountId, body, signRzp(body)))).toBe(true);
    expect(await order(orderId)).toMatchObject({ refundedAmount: 10000 });
    expect((await as((tx) => listRefunds(tx, subAccountId, { orderId }))).find((r) => r.id === lost)).toMatchObject({ status: "succeeded", providerRefundId: "rfnd_late", error: null });
    // Webhook retries don't count it twice.
    await service((tx) => handlePaymentWebhook(tx, "razorpay", subAccountId, body, signRzp(body)));
    expect(await order(orderId)).toMatchObject({ refundedAmount: 10000 });
  });

  it("refunds made in the Razorpay dashboard are recorded from the webhook; a later failure is taken back off", async () => {
    const { orderId, paymentId } = await paidOrder("lee@buyer.test");
    const processed = JSON.stringify({ event: "refund.processed", payload: { refund: { entity: { id: "rfnd_dash", payment_id: paymentId, amount: 200000, notes: [] } } } });
    await service((tx) => handlePaymentWebhook(tx, "razorpay", subAccountId, processed, signRzp(processed)));
    expect(await order(orderId)).toMatchObject({ status: "refunded", refundedAmount: 200000 });
    const [r] = await as((tx) => listRefunds(tx, subAccountId, { orderId }));
    expect(r).toMatchObject({ source: "provider", status: "succeeded", amount: 200000, providerRefundId: "rfnd_dash", revokeAccess: false });
    expect(await notes((await order(orderId)).contactId!)).toContainEqual('Refunded INR 2000.00 of "Yoga course" (refunded in full) (in the Razorpay dashboard) [rfnd_dash]');

    const failed = JSON.stringify({ event: "refund.failed", payload: { refund: { entity: { id: "rfnd_dash", payment_id: paymentId, amount: 200000, notes: [] } } } });
    await service((tx) => handlePaymentWebhook(tx, "razorpay", subAccountId, failed, signRzp(failed)));
    expect(await order(orderId)).toMatchObject({ status: "paid", refundedAmount: 0 });

    // A bad signature is ignored; an unknown payment records nothing.
    expect(await service((tx) => handlePaymentWebhook(tx, "razorpay", subAccountId, processed, new Headers({ "x-razorpay-signature": "nope" })))).toBe(false);
    const stranger = JSON.stringify({ event: "refund.processed", payload: { refund: { entity: { id: "rfnd_x", payment_id: "pay_unknown", amount: 100, notes: [] } } } });
    await service((tx) => handlePaymentWebhook(tx, "razorpay", subAccountId, stranger, signRzp(stranger)));
    expect(await t.admin.execute(sql`select 1 from refunds where provider_refund_id = 'rfnd_x'`)).toHaveLength(0);
  });

  it("only paid orders can be refunded, and a missing payment id is looked up first", async () => {
    const rzp = fakeRazorpay();
    const { orderId } = await service((tx) => startCheckout(tx, productId, { name: "Unpaid", email: "unpaid@buyer.test", phone: "" }, "https://app.test", rzp.f));
    await expect(as((tx) => requestRefund(tx, scope(), orderId, {}))).rejects.toThrow("Only paid orders can be refunded.");

    // Paid by a webhook that didn't carry the payment id.
    const ref = rzp.state.ids[0]!;
    await service((tx) => tx.execute(sql`select app.mark_order_paid(${subAccountId}, 'razorpay', ${ref}, null)`));
    rzp.state.paid.add(ref);
    const id = await as((tx) => requestRefund(tx, scope(), orderId, { amount: 100 }));
    expect(await processRefund(service, id, rzp.f)).toMatchObject({ status: "succeeded" });
    expect(rzp.state.refunds[0]!.url).toContain(`/payments/pay_${ref}/refund`);
    expect(await order(orderId)).toMatchObject({ providerPaymentId: `pay_${ref}` });
  });
});

describe("Stripe refunds", () => {
  it("sends the payment intent, amount, our id and an idempotency key", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Response.json({ id: "re_1", status: "pending" });
    }) as unknown as typeof fetch;
    const id = "6f1d1b8e-1111-4c4c-9a9a-000000000009";
    expect(await createRefund({ provider: "stripe", publicKey: null, secret: "sk_test_x" }, { paymentId: "pi_123", amount: 2500, refundId: id, reason: "Duplicate" }, f)).toEqual({ id: "re_1", ok: true });
    const sent = new URLSearchParams(String(calls[0]!.init.body));
    expect(calls[0]!.url).toBe("https://api.stripe.com/v1/refunds");
    expect(Object.fromEntries(sent)).toMatchObject({ payment_intent: "pi_123", amount: "2500", "metadata[refund_id]": id, "metadata[reason]": "Duplicate" });
    expect((calls[0]!.init.headers as Record<string, string>)["Idempotency-Key"]).toBe(`refund-${id}`);
  });

  it("reads refund webhooks: succeeded and failed count, pending waits", () => {
    const id = "6f1d1b8e-1111-4c4c-9a9a-000000000009";
    const event = (type: string, status: string) => {
      const body = JSON.stringify({ type, data: { object: { object: "refund", id: "re_1", amount: 2500, payment_intent: "pi_123", status, metadata: { refund_id: id } } } });
      const ts = Math.floor(Date.now() / 1000);
      const sig = createHmac("sha256", "whsec_s").update(`${ts}.${body}`).digest("hex");
      return parseWebhook("stripe", "whsec_s", body, new Headers({ "stripe-signature": `t=${ts},v1=${sig}` }));
    };
    expect(event("refund.updated", "succeeded")).toEqual({ kind: "refund", ok: true, paymentId: "pi_123", providerRefundId: "re_1", amount: 2500, appRefundId: id });
    expect(event("refund.failed", "failed")).toMatchObject({ kind: "refund", ok: false });
    expect(event("charge.refund.updated", "canceled")).toMatchObject({ kind: "refund", ok: false });
    expect(event("refund.created", "pending")).toEqual({ kind: "ignored" });
  });
});
