import { withService, withUser, type UserTx } from "@asr/db";
import { createHmac, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  connectPaymentAccount,
  createAgency,
  createProduct,
  createSubAccount,
  handlePaymentWebhook,
  listSubscriptions,
  parseWebhook,
  pauseRecurring,
  planSummary,
  processSubscriptionPause,
  requestPlanChange,
  requestSubscriptionCancel,
  requestSubscriptionPause,
  startCheckout,
  studentSubscriptions,
  type PlanRow,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let stranger: string;
let agencyId: string;
let subAccountId: string;
let membership: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, who = owner) => withUser(t.admin, { sub: who }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const base = { description: null, tags: [], successMessage: "Welcome in!", redirectUrl: null };

type Call = { url: string; method: string; body: string };
let n = 0;
/** A fake Razorpay: plans, subscriptions, pause and resume (or a refusal). */
function fakeRazorpay(refuse?: string) {
  const calls: Call[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET", body: String(init?.body ?? "") });
    if (url.endsWith("/v1/plans")) return Response.json({ id: `plan_${++n}` });
    if (url.endsWith("razorpay.com/v1/subscriptions")) return Response.json({ id: `sub_p${++n}`, short_url: `https://rzp.io/i/sub_p${n}`, status: "created" });
    if (url.endsWith("/pause") || url.endsWith("/resume")) {
      return refuse ? Response.json({ error: { description: refuse } }, { status: 400 }) : Response.json({ status: url.endsWith("/pause") ? "paused" : "active" });
    }
    return Response.json({});
  }) as unknown as typeof fetch;
  return { calls, f };
}
const signRzp = (body: string) => new Headers({ "x-razorpay-signature": createHmac("sha256", "whsec_rzp").update(body).digest("hex") });
const rzpEvent = (event: string, sub: { id: string; ourId: string }, payment?: { id: string; amount: number }) =>
  JSON.stringify({
    event,
    payload: { subscription: { entity: { id: sub.id, notes: { subscription_id: sub.ourId }, current_end: 1_800_000_000 } }, ...(payment ? { payment: { entity: payment } } : {}) },
  });
const webhook = (body: string, f: typeof fetch) => service((tx) => handlePaymentWebhook(tx, "razorpay", subAccountId, body, signRzp(body), undefined, f));
const subscription = async (id: string) => (await as((tx) => listSubscriptions(tx, subAccountId, { includePending: true }))).find((s) => s.id === id)!;
const notes = async (contactId: string) => (await t.admin.execute<{ body: string }>(sql`select body from contact_notes where contact_id = ${contactId} order by created_at`)).map((r) => r.body);

/** A Razorpay subscription with its first charge paid. */
async function activeSubscription(email: string) {
  const p = fakeRazorpay();
  const { orderId, url } = await service((tx) => startCheckout(tx, membership, { name: "Asha Rao", email, phone: "" }, "https://app.test", p.f));
  const sub = { id: url.split("/").pop()!, ourId: orderId };
  await webhook(rzpEvent("subscription.activated", sub), p.f);
  await webhook(rzpEvent("subscription.charged", sub, { id: `pay_${orderId.slice(0, 8)}`, amount: 99900 }), p.f);
  return sub;
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  stranger = await t.createUser("stranger@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Fitness Co" }));
  const scope = { agencyId, subAccountId, userId: owner };
  await as((tx) => connectPaymentAccount(tx, scope, { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1", webhookSecret: "whsec_rzp" }, async () => {}));
  membership = await as((tx) =>
    createProduct(tx, { agencyId, subAccountId }, { ...base, name: "Membership", price: 999, currency: "INR", provider: "razorpay", billing: "subscription", billingInterval: "month", billingIntervalCount: 1 }),
  );
});

afterAll(async () => {
  await t?.cleanup();
});

describe("pausing subscriptions", () => {
  it("pauses and resumes at Razorpay, notes it, shows it to the buyer and blocks plan changes while paused", async () => {
    const sub = await activeSubscription("asha@buyer.test");
    const id = sub.ourId;
    // Only people with payments.manage.
    await expect(as((tx) => requestSubscriptionPause(tx, id, true), stranger)).rejects.toThrow("You don't have permission to pause subscriptions.");
    await expect(as((tx) => requestSubscriptionPause(tx, id, false))).rejects.toThrow("This subscription isn't paused.");

    await as((tx) => requestSubscriptionPause(tx, id, true));
    await expect(as((tx) => requestSubscriptionPause(tx, id, true))).rejects.toThrow("A pause or resume is already on its way.");
    const p = fakeRazorpay();
    expect(await processSubscriptionPause(service, id, p.f)).toEqual({ status: "paused", error: null });
    expect(p.calls).toHaveLength(1);
    expect(p.calls[0]).toMatchObject({ url: `https://api.razorpay.com/v1/subscriptions/${sub.id}/pause`, method: "POST" });
    expect(JSON.parse(p.calls[0]!.body)).toEqual({ pause_at: "now" });
    // Claimed once: running it again sends nothing.
    expect(await processSubscriptionPause(service, id, p.f)).toEqual({ status: "skipped", error: null });

    const s = await subscription(id);
    expect(s).toMatchObject({ status: "active", pauseAction: null, lastError: null });
    expect(s.pausedAt).toBeInstanceOf(Date);
    expect(await notes(s.contactId!)).toContainEqual('Subscription for "Membership" paused: no charges until it\'s resumed');
    const [mine] = await service((tx) => studentSubscriptions(tx, subAccountId, s.contactId!));
    expect(mine!.paused_at).toBeTruthy();
    await expect(as((tx) => requestSubscriptionPause(tx, id, true))).rejects.toThrow("This subscription is already paused.");
    await expect(as((tx) => requestPlanChange(tx, id, membership))).rejects.toThrow("This subscription is paused: resume it first.");

    await as((tx) => requestSubscriptionPause(tx, id, false));
    const r = fakeRazorpay();
    expect(await processSubscriptionPause(service, id, r.f)).toEqual({ status: "resumed", error: null });
    expect(r.calls[0]!.url).toBe(`https://api.razorpay.com/v1/subscriptions/${sub.id}/resume`);
    expect(JSON.parse(r.calls[0]!.body)).toEqual({ resume_at: "now" });
    expect((await subscription(id)).pausedAt).toBeNull();
    expect(await notes(s.contactId!)).toContainEqual('Subscription for "Membership" resumed');
  });

  it("keeps it unpaused with the provider's reason when the provider refuses", async () => {
    const sub = await activeSubscription("ben@buyer.test");
    await as((tx) => requestSubscriptionPause(tx, sub.ourId, true));
    const p = fakeRazorpay("Pause is not supported for UPI AutoPay subscriptions");
    expect(await processSubscriptionPause(service, sub.ourId, p.f)).toEqual({ status: "failed", error: "Razorpay: Pause is not supported for UPI AutoPay subscriptions" });
    const s = await subscription(sub.ourId);
    expect(s).toMatchObject({ pausedAt: null, pauseAction: null, lastError: "Razorpay: Pause is not supported for UPI AutoPay subscriptions" });
    // It can be asked again, and a subscription being cancelled can't be paused.
    await as((tx) => requestSubscriptionCancel(tx, sub.ourId, true));
    await expect(as((tx) => requestSubscriptionPause(tx, sub.ourId, true))).rejects.toThrow("This subscription is being cancelled.");
  });

  it("follows pauses and resumes done at the provider (webhooks)", async () => {
    const sub = await activeSubscription("cy@buyer.test");
    const p = fakeRazorpay();
    await webhook(rzpEvent("subscription.paused", sub), p.f);
    let s = await subscription(sub.ourId);
    expect(s.status).toBe("active");
    expect(s.pausedAt).toBeInstanceOf(Date);
    await webhook(rzpEvent("subscription.paused", sub), p.f); // replayed: no second note
    expect((await notes(s.contactId!)).filter((b) => b.includes("paused at Razorpay"))).toHaveLength(1);
    await webhook(rzpEvent("subscription.resumed", sub), p.f);
    s = await subscription(sub.ourId);
    expect(s.pausedAt).toBeNull();
    expect(await notes(s.contactId!)).toContainEqual('Subscription for "Membership" resumed at Razorpay');

    // Stripe: pause_collection on the subscription says it's paused; null again once resumed.
    const ts = Math.floor(Date.now() / 1000);
    const stripe = (pause: unknown) => {
      const body = JSON.stringify({ type: "customer.subscription.updated", data: { object: { object: "subscription", id: "sub_x", status: "active", pause_collection: pause, metadata: {} } } });
      return parseWebhook("stripe", "whsec_s", body, new Headers({ "stripe-signature": `t=${ts},v1=${createHmac("sha256", "whsec_s").update(`${ts}.${body}`).digest("hex")}` }));
    };
    expect(stripe({ behavior: "void" })).toMatchObject({ kind: "subscription_status", status: "active", paused: true });
    expect(stripe(null)).toMatchObject({ kind: "subscription_status", status: "active", paused: false });
  });

  it("sends Stripe pause_collection, and leaves paused plans out of MRR and renewals", async () => {
    const calls: Call[] = [];
    const f = (async (url: string, init?: RequestInit) => (calls.push({ url, method: init?.method ?? "GET", body: String(init?.body ?? "") }), Response.json({ id: "sub_x" }))) as unknown as typeof fetch;
    const creds = { provider: "stripe" as const, publicKey: null, secret: "sk_test_abc" };
    await pauseRecurring(creds, "sub_x", true, f);
    await pauseRecurring(creds, "sub_x", false, f);
    expect(calls.map((c) => [c.url, c.method, decodeURIComponent(c.body)])).toEqual([
      ["https://api.stripe.com/v1/subscriptions/sub_x", "POST", "pause_collection[behavior]=void"],
      ["https://api.stripe.com/v1/subscriptions/sub_x", "POST", "pause_collection="],
    ]);

    const now = new Date("2026-12-07T00:00:00Z");
    const plan = (id: string, pausedAt: Date | null): PlanRow => ({
      id, status: "active", amount: 100000, interval: "month", intervalCount: 1, totalCount: null, paidCount: 2, trialEndsAt: null,
      currentPeriodEnd: new Date("2026-12-20T00:00:00Z"), cancelAtPeriodEnd: false, pausedAt, endedAt: null, productName: "Membership", contactId: null, buyer: id, email: null,
    });
    const sum = planSummary([plan("live", null), plan("held", new Date("2026-12-01T00:00:00Z"))], { from: new Date("2026-11-01T00:00:00Z"), to: now }, now);
    expect(sum).toMatchObject({ mrr: 100000, activeSubscriptions: 1, stopped: { paused: 1, pausedMrr: 100000 } });
    expect(sum.renewals.map((r) => r.buyer)).toEqual(["live"]);
    expect(sum.stopped.rows.map((r) => [r.buyer, r.why])).toEqual([["held", "Paused"]]);
  });
});
