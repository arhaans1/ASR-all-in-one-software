import { agencies, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  billingConfig,
  cancelAgencySubscription,
  changeAgencyPlan,
  confirmAgencyRazorpayCallback,
  isRazorpayLink,
  createAgency,
  createSubAccount,
  getAgencySubscription,
  handleBillingWebhook,
  parseBillingWebhook,
  planPriceLabels,
  planTrialDays,
  saveAgencyBillingProfile,
  startAgencySubscription,
} from "../src";

let t: TestDb;
let owner: string;
let staff: string;
let agencyId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

const rzpEnv = {
  PLATFORM_RAZORPAY_KEY_ID: "rzp_test_platform",
  PLATFORM_RAZORPAY_KEY_SECRET: "platform_secret",
  PLATFORM_RAZORPAY_WEBHOOK_SECRET: "platform_wh",
  PLATFORM_RAZORPAY_PLAN_STARTER: "plan_starter",
  PLATFORM_RAZORPAY_PLAN_PRO: "plan_pro",
};
const cfg = billingConfig(rzpEnv)!;

function fakeRzp() {
  const calls: { url: string; body: unknown }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url.endsWith("/subscriptions")) return Response.json({ id: "sub_R1", short_url: "https://rzp.io/i/sub" });
    return Response.json({ id: "sub_R1", status: "active" });
  }) as unknown as typeof fetch;
  return { calls, f };
}

const rzpEvent = (event: string, extra: Record<string, unknown> = {}) => {
  const body = JSON.stringify({ event, payload: { subscription: { entity: { id: "sub_R1", current_end: 1_900_000_000, notes: { agency_id: agencyId, plan: "starter" }, ...extra } } } });
  return { body, headers: new Headers({ "x-razorpay-signature": createHmac("sha256", "platform_wh").update(body).digest("hex") }) };
};
const plan = async () => (await t.admin.select({ plan: agencies.plan }).from(agencies).where(eq(agencies.id, agencyId)))[0]!.plan;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("client@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  await t.admin.update(agencies).set({ plan: "free" }).where(eq(agencies.id, agencyId));
  const sub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId: sub, agencyId, userId: staff, role: "admin" });
  await as(owner, (tx) => saveAgencyBillingProfile(tx, agencyId, { legalName: "ASR Agency", gstin: null, stateCode: "27", address: null }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("agency billing", () => {
  it("is off until configured", async () => {
    expect(billingConfig({})).toBeNull();
    expect(billingConfig({ ...rzpEnv, PLATFORM_RAZORPAY_PLAN_PRO: "" })).toBeNull();
    await expect(as(owner, (tx) => startAgencySubscription(tx, agencyId, "starter", "https://app.test", fetch, null))).rejects.toThrow("isn't switched on");
    expect(planPriceLabels({ PLATFORM_PLAN_PRICES: '{"starter":"₹2,999 / month"}' })).toEqual({ starter: "₹2,999 / month" });
    expect(planPriceLabels({ PLATFORM_PLAN_PRICES: "nonsense" })).toEqual({});
  });

  it("owner subscribes via Razorpay; the plan changes only on a signed webhook; cancel drops to Free", async () => {
    const rzp = fakeRzp();
    await expect(as(staff, (tx) => startAgencySubscription(tx, agencyId, "starter", "https://app.test", rzp.f, cfg))).rejects.toThrow("agency owners");
    const url = await as(owner, (tx) => startAgencySubscription(tx, agencyId, "starter", "https://app.test", rzp.f, cfg));
    // Our page opens Razorpay Checkout (with the hosted link as its fallback).
    expect(url).toBe(`https://app.test/agency/${agencyId}/usage/razorpay?plan=starter&link=${encodeURIComponent("https://rzp.io/i/sub")}`);
    expect(rzp.calls.at(-1)!.body).toMatchObject({ plan_id: "plan_starter", notes: { agency_id: agencyId, plan: "starter" } });
    expect(await as(owner, (tx) => getAgencySubscription(tx, agencyId))).toMatchObject({ status: "pending", plan: "starter" });
    expect(await plan()).toBe("free");

    const bad = rzpEvent("subscription.activated");
    expect(await server((tx) => handleBillingWebhook(tx, "razorpay", bad.body, new Headers({ "x-razorpay-signature": "nope" }), cfg))).toBe(false);
    expect(await plan()).toBe("free");
    const ok = rzpEvent("subscription.activated");
    expect(await server((tx) => handleBillingWebhook(tx, "razorpay", ok.body, ok.headers, cfg))).toBe(true);
    expect(await plan()).toBe("starter");
    expect(await as(owner, (tx) => getAgencySubscription(tx, agencyId))).toMatchObject({ status: "active", currentPeriodEnd: new Date(1_900_000_000_000) });
    await expect(as(owner, (tx) => startAgencySubscription(tx, agencyId, "pro", "https://app.test", rzp.f, cfg))).rejects.toThrow("Cancel it first");

    await as(owner, (tx) => cancelAgencySubscription(tx, agencyId, rzp.f, cfg));
    expect(rzp.calls.at(-1)).toMatchObject({ url: "https://api.razorpay.com/v1/subscriptions/sub_R1/cancel", body: { cancel_at_cycle_end: 1 } });
    expect(await plan()).toBe("starter"); // until the period ends
    const cancelled = rzpEvent("subscription.cancelled");
    await server((tx) => handleBillingWebhook(tx, "razorpay", cancelled.body, cancelled.headers, cfg));
    expect(await plan()).toBe("free");
  });

  it("Razorpay Checkout callback: switches the plan on only with a valid signature and a captured payment", async () => {
    let paymentStatus = "authorized";
    const f = (async (url: string) => {
      if (url.endsWith("/subscriptions")) return Response.json({ id: "sub_R2", short_url: "https://evil.example/x" });
      if (url.includes("/payments/pay_A1test01")) return Response.json({ id: "pay_A1test01", status: paymentStatus, amount: 999900 });
      return Response.json({});
    }) as unknown as typeof fetch;
    const url = await as(owner, (tx) => startAgencySubscription(tx, agencyId, "pro", "https://app.test", f, cfg));
    expect(url).toBe(`https://app.test/agency/${agencyId}/usage/razorpay?plan=pro`); // not a Razorpay link: no fallback
    expect(isRazorpayLink("https://rzp.io/i/abc")).toBe(true);
    expect(isRazorpayLink("https://rzp.io.evil.example/i/abc")).toBe(false);
    expect(await plan()).toBe("free");

    const sign = (payload: string, secret = "platform_secret") => createHmac("sha256", secret).update(payload).digest("hex");
    const form = { paymentId: "pay_A1test01", subscriptionId: "sub_R2", signature: sign("pay_A1test01|sub_R2") };
    expect(await server((tx) => confirmAgencyRazorpayCallback(tx, { ...form, signature: sign("pay_A1test01|sub_R2", "wrong") }, f, cfg))).toBeNull();
    expect(await server((tx) => confirmAgencyRazorpayCallback(tx, { ...form, subscriptionId: "sub_R1" }, f, cfg))).toBeNull();
    expect(await server((tx) => confirmAgencyRazorpayCallback(tx, form, f, cfg))).toBeNull(); // not captured yet
    expect(await plan()).toBe("free");
    paymentStatus = "captured";
    expect(await server((tx) => confirmAgencyRazorpayCallback(tx, form, f, cfg))).toBe(agencyId);
    expect(await plan()).toBe("pro");
    expect(await as(owner, (tx) => getAgencySubscription(tx, agencyId))).toMatchObject({ status: "active", plan: "pro", providerSubscriptionId: "sub_R2" });
    expect(await server((tx) => confirmAgencyRazorpayCallback(tx, form, f, billingConfig({}) ))).toBeNull(); // billing off
  });

  it("free trial: Razorpay starts later, the plan is on straight away, one trial per agency", async () => {
    expect(planTrialDays({ PLATFORM_PLAN_TRIALS: '{"starter":14,"pro":0}' })).toEqual({});
    expect(planTrialDays({ PLATFORM_PLAN_TRIALS: '{"starter":14}' })).toEqual({ starter: 14 });
    const trialOwner = await t.createUser("trial-owner@example.com");
    const trialAgency = await as(trialOwner, (tx) => createAgency(tx, { name: "Trial Agency", slug: "trial-agency" }));
    await t.admin.update(agencies).set({ plan: "free" }).where(eq(agencies.id, trialAgency));
    await as(trialOwner, (tx) => saveAgencyBillingProfile(tx, trialAgency, { legalName: "Trial Agency", gstin: null, stateCode: "29", address: null }));
    const planOf = async () => (await t.admin.select({ plan: agencies.plan }).from(agencies).where(eq(agencies.id, trialAgency)))[0]!.plan;
    const startAt = Math.floor(Date.now() / 1000) + 14 * 86_400;
    const calls: { url: string; body: Record<string, unknown> | null }[] = [];
    let n = 0;
    const f = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (url.endsWith("/subscriptions")) return Response.json({ id: `sub_T${++n}`, short_url: "https://rzp.io/i/t" });
      if (url.includes("/payments/pay_T")) return Response.json({ id: "pay_T1", status: "refunded", amount: 500 });
      if (url.match(/\/subscriptions\/sub_T\d+$/)) return Response.json({ id: "sub_T1", status: "authenticated", start_at: startAt, paid_count: 0 });
      return Response.json({});
    }) as unknown as typeof fetch;
    const before = process.env.PLATFORM_PLAN_TRIALS;
    process.env.PLATFORM_PLAN_TRIALS = '{"starter":14}';
    try {
      await as(trialOwner, (tx) => startAgencySubscription(tx, trialAgency, "starter", "https://app.test", f, cfg));
      const start = calls.at(-1)!.body!.start_at as number;
      expect(Math.abs(start - startAt)).toBeLessThan(60);
      expect((await as(trialOwner, (tx) => getAgencySubscription(tx, trialAgency)))?.trialEndsAt).toBeTruthy();

      const sign = createHmac("sha256", "platform_secret").update("pay_T1|sub_T1").digest("hex");
      expect(await server((tx) => confirmAgencyRazorpayCallback(tx, { paymentId: "pay_T1", subscriptionId: "sub_T1", signature: sign }, f, cfg))).toBe(trialAgency);
      expect(await planOf()).toBe("starter");
      const sub = await as(trialOwner, (tx) => getAgencySubscription(tx, trialAgency));
      expect(sub).toMatchObject({ status: "active", currentPeriodEnd: new Date(startAt * 1000) });
      expect(sub?.firstActiveAt).toBeTruthy();

      // The webhook says the same.
      const body = JSON.stringify({ event: "subscription.authenticated", payload: { subscription: { entity: { id: "sub_T1", start_at: startAt, notes: { agency_id: trialAgency, plan: "starter" } } } } });
      expect(parseBillingWebhook("razorpay", "platform_wh", body, new Headers({ "x-razorpay-signature": createHmac("sha256", "platform_wh").update(body).digest("hex") }))).toMatchObject({
        subscriptionId: "sub_T1",
        status: "active",
        periodEnd: new Date(startAt * 1000),
      });

      // The trial ends without a payment: back to Free, and no second trial.
      const halted = JSON.stringify({ event: "subscription.halted", payload: { subscription: { entity: { id: "sub_T1", notes: { agency_id: trialAgency, plan: "starter" } } } } });
      await server((tx) => handleBillingWebhook(tx, "razorpay", halted, new Headers({ "x-razorpay-signature": createHmac("sha256", "platform_wh").update(halted).digest("hex") }), cfg));
      expect(await planOf()).toBe("free");
      await as(trialOwner, (tx) => startAgencySubscription(tx, trialAgency, "starter", "https://app.test", f, cfg));
      expect(calls.at(-1)!.body!.start_at).toBeUndefined();
      expect((await as(trialOwner, (tx) => getAgencySubscription(tx, trialAgency)))?.trialEndsAt).toBeNull();
    } finally {
      if (before === undefined) delete process.env.PLATFORM_PLAN_TRIALS;
      else process.env.PLATFORM_PLAN_TRIALS = before;
    }
  });

  it("switching plans: Pro now, Starter at the next renewal (applied with its charge), and undoing a scheduled switch", async () => {
    const o = await t.createUser("switch-owner@example.com");
    const ag = await as(o, (tx) => createAgency(tx, { name: "Switch Agency", slug: "switch-agency" }));
    await t.admin.update(agencies).set({ plan: "free" }).where(eq(agencies.id, ag));
    await t.admin.execute(sql`insert into agency_subscriptions (agency_id, provider, plan, provider_subscription_id, status) values (${ag}, 'razorpay', 'starter', 'sub_SW1', 'active')`);
    await t.admin.update(agencies).set({ plan: "starter" }).where(eq(agencies.id, ag));
    const planOf = async () => (await t.admin.select({ plan: agencies.plan }).from(agencies).where(eq(agencies.id, ag)))[0]!.plan;
    const calls: { url: string; method: string; body: Record<string, unknown> | null }[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
      return Response.json({ id: "sub_SW1", status: "active" });
    }) as unknown as typeof fetch;
    const change = (who: string, plan: "starter" | "pro") => as(who, (tx) => changeAgencyPlan(tx, server, ag, plan, f, cfg));

    await expect(change(owner, "pro")).rejects.toThrow("Only agency owners");
    expect(await change(o, "pro")).toBe("now");
    expect(calls.at(-1)).toMatchObject({ url: "https://api.razorpay.com/v1/subscriptions/sub_SW1", method: "PATCH", body: { plan_id: "plan_pro", schedule_change_at: "now" } });
    expect(await planOf()).toBe("pro");
    await expect(change(o, "pro")).rejects.toThrow("already on this plan");

    expect(await change(o, "starter")).toBe("next_renewal");
    expect(calls.at(-1)!.body).toMatchObject({ plan_id: "plan_starter", schedule_change_at: "cycle_end" });
    expect(await planOf()).toBe("pro");
    expect(await as(o, (tx) => getAgencySubscription(tx, ag))).toMatchObject({ plan: "pro", pendingPlan: "starter" });

    // Changed my mind: stay on Pro.
    expect(await change(o, "pro")).toBe("next_renewal");
    expect(calls.at(-1)).toMatchObject({ url: "https://api.razorpay.com/v1/subscriptions/sub_SW1/cancel_scheduled_changes", method: "POST" });
    expect(await as(o, (tx) => getAgencySubscription(tx, ag))).toMatchObject({ plan: "pro", pendingPlan: null });

    // Downgrade again; the renewal charge applies it.
    await change(o, "starter");
    const body = JSON.stringify({
      event: "subscription.charged",
      payload: {
        subscription: { entity: { id: "sub_SW1", current_end: 1_900_000_000, notes: { agency_id: ag, plan: "pro" } } },
        payment: { entity: { id: "pay_SW2", amount: 299900, currency: "INR", status: "captured" } },
      },
    });
    await server((tx) => handleBillingWebhook(tx, "razorpay", body, new Headers({ "x-razorpay-signature": createHmac("sha256", "platform_wh").update(body).digest("hex") }), cfg));
    expect(await planOf()).toBe("starter");
    expect(await as(o, (tx) => getAgencySubscription(tx, ag))).toMatchObject({ plan: "starter", pendingPlan: null, status: "active" });
  });

  it("maps Stripe events", () => {
    const now = Date.now();
    const sign = (body: string) => {
      const ts = Math.floor(now / 1000);
      return new Headers({ "stripe-signature": `t=${ts},v1=${createHmac("sha256", "s_wh").update(`${ts}.${body}`).digest("hex")}` });
    };
    const done = JSON.stringify({ type: "checkout.session.completed", data: { object: { mode: "subscription", subscription: "sub_S", client_reference_id: agencyId, metadata: { agency_id: agencyId, plan: "pro" } } } });
    expect(parseBillingWebhook("stripe", "s_wh", done, sign(done), now)).toMatchObject({ subscriptionId: "sub_S", status: "active", agencyId, plan: "pro" });
    const pastDue = JSON.stringify({ type: "customer.subscription.updated", data: { object: { id: "sub_S", status: "past_due", items: { data: [{ current_period_end: 1_900_000_000 }] } } } });
    expect(parseBillingWebhook("stripe", "s_wh", pastDue, sign(pastDue), now)).toMatchObject({ status: "past_due", periodEnd: new Date(1_900_000_000_000) });
    const deleted = JSON.stringify({ type: "customer.subscription.deleted", data: { object: { id: "sub_S", status: "canceled" } } });
    expect(parseBillingWebhook("stripe", "s_wh", deleted, sign(deleted), now)).toMatchObject({ status: "cancelled" });
    const payment = JSON.stringify({ type: "checkout.session.completed", data: { object: { mode: "payment", id: "cs_1" } } });
    expect(parseBillingWebhook("stripe", "s_wh", payment, sign(payment), now)).toBeNull();
    // invoice.paid only brings a charge (for ASR's GST invoice), old and new API shapes.
    const paid = JSON.stringify({ type: "invoice.paid", data: { object: { id: "in_1", subscription: "sub_S", amount_paid: 354000, currency: "inr" } } });
    expect(parseBillingWebhook("stripe", "s_wh", paid, sign(paid), now)).toMatchObject({ subscriptionId: "sub_S", status: null, charge: { paymentId: "in_1", amount: 354000, currency: "INR" } });
    const paid2 = JSON.stringify({ type: "invoice.paid", data: { object: { id: "in_2", parent: { subscription_details: { subscription: "sub_S" } }, amount_paid: 1000, currency: "usd" } } });
    expect(parseBillingWebhook("stripe", "s_wh", paid2, sign(paid2), now)).toMatchObject({ subscriptionId: "sub_S", charge: { paymentId: "in_2", currency: "USD" } });
    const zero = JSON.stringify({ type: "invoice.paid", data: { object: { id: "in_3", subscription: "sub_S", amount_paid: 0, currency: "inr" } } });
    expect(parseBillingWebhook("stripe", "s_wh", zero, sign(zero), now)).toBeNull();
  });
});
