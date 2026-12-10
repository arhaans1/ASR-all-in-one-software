import { agencies, agencySubscriptions, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  billingConfig,
  billingPauseEmail,
  createAgency,
  createSubAccount,
  getAgencyBillingPause,
  getSubAccountAccess,
  handleBillingWebhook,
  isProviderPayLink,
  parseBillingWebhook,
  type PlatformEmail,
} from "../src";

// ASR's billing of agencies: a failed renewal pauses the agency's client accounts until it's paid
// (docs/PAYMENTS.md "Agency billing"). Webhooks are signed here with test secrets; emails go to a fake sender.

let t: TestDb;
const u = {} as Record<"owner" | "owner2" | "client" | "stripeOwner", string>;
const ids = {} as Record<"agency" | "sub" | "stripeAgency" | "stripeSub", string>;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

const rzpCfg = billingConfig({
  PLATFORM_RAZORPAY_KEY_ID: "rzp_test_platform",
  PLATFORM_RAZORPAY_KEY_SECRET: "platform_secret",
  PLATFORM_RAZORPAY_WEBHOOK_SECRET: "platform_wh",
  PLATFORM_RAZORPAY_PLAN_STARTER: "plan_starter",
  PLATFORM_RAZORPAY_PLAN_PRO: "plan_pro",
})!;
const stripeCfg = billingConfig({ PLATFORM_STRIPE_SECRET_KEY: "sk_test_x", PLATFORM_STRIPE_WEBHOOK_SECRET: "s_wh", PLATFORM_STRIPE_PRICE_STARTER: "price_s", PLATFORM_STRIPE_PRICE_PRO: "price_p" })!;

const rzp = (event: string, sub: Record<string, unknown> = {}, payment?: Record<string, unknown>) => {
  const body = JSON.stringify({
    event,
    payload: {
      subscription: { entity: { id: "sub_P1", current_end: 1_900_000_000, notes: { agency_id: ids.agency, plan: "starter" }, ...sub } },
      ...(payment ? { payment: { entity: payment } } : {}),
    },
  });
  return { body, headers: new Headers({ "x-razorpay-signature": createHmac("sha256", "platform_wh").update(body).digest("hex") }) };
};
const stripe = (type: string, object: Record<string, unknown>) => {
  const body = JSON.stringify({ type, data: { object } });
  const ts = Math.floor(Date.now() / 1000);
  return { body, headers: new Headers({ "stripe-signature": `t=${ts},v1=${createHmac("sha256", "s_wh").update(`${ts}.${body}`).digest("hex")}` }) };
};

/** A fake platform sender: records each email and returns an id (null = Resend not set up, nothing sent). */
function outbox(result: "sent" | "off" | "throws" = "sent") {
  const sent: PlatformEmail[] = [];
  const send = async (m: PlatformEmail) => {
    if (result === "throws") throw new Error("Resend: down");
    if (result === "off") return null;
    sent.push(m);
    return `email_${sent.length}`;
  };
  return { sent, send };
}
const deliverRzp = (e: { body: string; headers: Headers }, send = outbox().send) => server((tx) => handleBillingWebhook(tx, "razorpay", e.body, e.headers, rzpCfg, send));
const deliverStripe = (e: { body: string; headers: Headers }, send = outbox().send) => server((tx) => handleBillingWebhook(tx, "stripe", e.body, e.headers, stripeCfg, send));
const agencyRow = async (id: string) => (await t.admin.select().from(agencies).where(eq(agencies.id, id)))[0]!;
const subRow = async (id: string) => (await t.admin.select().from(agencySubscriptions).where(eq(agencySubscriptions.agencyId, id)))[0]!;
const canView = (who: string, sub: string) => as(who, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.can(${sub}::uuid, 'contacts.view') as ok`))[0]!.ok);
const canPay = (who: string, agency: string) => as(who, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.can_agency(${agency}::uuid, 'billing.manage') as ok`))[0]!.ok);

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "owner2", "client", "stripeOwner"] as const) u[k] = await t.createUser(`${k}@example.com`);
  ids.agency = await as(u.owner, (tx) => createAgency(tx, { name: "Pause Media", slug: "pause-media" }));
  ids.sub = await as(u.owner, (tx) => createSubAccount(tx, { agencyId: ids.agency, name: "Clinic" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId: ids.sub, agencyId: ids.agency, userId: u.client, role: "admin" });
  await t.admin.execute(sql`insert into agency_members (agency_id, user_id, role) values (${ids.agency}, ${u.owner2}, 'owner')`);
  ids.stripeAgency = await as(u.stripeOwner, (tx) => createAgency(tx, { name: "Stripe Studio", slug: "stripe-studio" }));
  ids.stripeSub = await as(u.stripeOwner, (tx) => createSubAccount(tx, { agencyId: ids.stripeAgency, name: "Shop" }));
  await t.admin.update(agencies).set({ plan: "free" });
  process.env.APP_URL = "https://app.test";
});

afterAll(async () => {
  await t?.cleanup();
});

describe("agency billing pause", () => {
  it("parses the pay link from Razorpay's pending event and Stripe's failed invoice, providers' https pages only", () => {
    const now = Date.now();
    const pending = rzp("subscription.pending", { short_url: "https://rzp.io/i/pay1" });
    expect(parseBillingWebhook("razorpay", "platform_wh", pending.body, pending.headers, now)).toMatchObject({ status: "past_due", payUrl: "https://rzp.io/i/pay1" });
    const evil = rzp("subscription.pending", { short_url: "https://rzp.io.evil.example/x" });
    expect(parseBillingWebhook("razorpay", "platform_wh", evil.body, evil.headers, now)).toMatchObject({ status: "past_due", payUrl: null });
    const charged = rzp("subscription.charged", { short_url: "https://rzp.io/i/pay1" });
    expect(parseBillingWebhook("razorpay", "platform_wh", charged.body, charged.headers, now)).toMatchObject({ status: "active", payUrl: null });

    const failed = stripe("invoice.payment_failed", { id: "in_9", subscription: "sub_S1", billing_reason: "subscription_cycle", hosted_invoice_url: "https://invoice.stripe.com/i/acct_1/test_x" });
    expect(parseBillingWebhook("stripe", "s_wh", failed.body, failed.headers, now)).toMatchObject({ subscriptionId: "sub_S1", status: "past_due", payUrl: "https://invoice.stripe.com/i/acct_1/test_x" });
    const newShape = stripe("invoice.payment_failed", { id: "in_10", parent: { subscription_details: { subscription: "sub_S1" } }, hosted_invoice_url: "http://invoice.stripe.com/x" });
    expect(parseBillingWebhook("stripe", "s_wh", newShape.body, newShape.headers, now)).toMatchObject({ subscriptionId: "sub_S1", status: "past_due", payUrl: null });
    // The first invoice of a new subscription is Checkout's to handle.
    const first = stripe("invoice.payment_failed", { id: "in_11", subscription: "sub_S1", billing_reason: "subscription_create" });
    expect(parseBillingWebhook("stripe", "s_wh", first.body, first.headers, now)).toBeNull();

    expect(isProviderPayLink("https://invoice.stripe.com/i/x")).toBe(true);
    expect(isProviderPayLink("https://api.razorpay.com/v1/x")).toBe(true);
    expect(isProviderPayLink("https://stripe.com.evil.example/x")).toBe(false);
    expect(isProviderPayLink("javascript:alert(1)")).toBe(false);
    expect(isProviderPayLink(`https://rzp.io/${"x".repeat(2000)}`)).toBe(false);
  });

  it("a subscription that never went live isn't paused", async () => {
    // Checkout started (pending row), then a failure: nothing to pause yet.
    await t.admin.insert(agencySubscriptions).values({ agencyId: ids.agency, provider: "razorpay", plan: "starter", providerSubscriptionId: "sub_P1", status: "pending" });
    const mail = outbox();
    await deliverRzp(rzp("subscription.pending", { short_url: "https://rzp.io/i/pay1" }), mail.send);
    expect((await agencyRow(ids.agency)).billingPausedAt).toBeNull();
    expect(mail.sent).toEqual([]);
  });

  it("Razorpay: a failed renewal pauses every client account, emails each owner the pay link once; the charge lifts it", async () => {
    await deliverRzp(rzp("subscription.activated"));
    expect(await agencyRow(ids.agency)).toMatchObject({ plan: "starter", billingPausedAt: null });
    expect(await canView(u.client, ids.sub)).toBe(true);

    const mail = outbox();
    expect(await deliverRzp(rzp("subscription.pending", { short_url: "https://rzp.io/i/pay1" }), mail.send)).toBe(true);
    const a = await agencyRow(ids.agency);
    expect(a.billingPausedAt).not.toBeNull();
    expect(a.billingPauseEmailedAt).not.toBeNull();
    expect(a.plan).toBe("starter"); // the plan stays; only access pauses
    expect((await subRow(ids.agency)).payUrl).toBe("https://rzp.io/i/pay1");
    expect(mail.sent.map((m) => m.to).sort()).toEqual(["owner2@example.com", "owner@example.com"]);
    expect(mail.sent[0]!.text).toContain("Pay now: https://rzp.io/i/pay1");
    expect(mail.sent[0]!.text).toContain(`https://app.test/agency/${ids.agency}/usage`);
    expect(mail.sent[0]!.subject).toContain("Pause Media");

    // Closed to everyone's memberships, the agency owner included; agency pages stay open so they can pay.
    expect(await canView(u.client, ids.sub)).toBe(false);
    expect(await canView(u.owner, ids.sub)).toBe(false);
    expect(await canPay(u.owner, ids.agency)).toBe(true);
    const access = await as(u.owner, (tx) => getSubAccountAccess(tx, u.owner, ids.sub));
    expect(access!.permissions).toEqual([]);
    expect(access!.agencyBilling).toMatchObject({ paused: true });
    // The owner reads the pause and pay link; the client's people never see the link.
    expect(await as(u.owner, (tx) => getAgencyBillingPause(tx, ids.agency))).toMatchObject({ payUrl: "https://rzp.io/i/pay1" });
    expect((await as(u.client, (tx) => getAgencyBillingPause(tx, ids.agency)))?.payUrl ?? null).toBeNull();
    // Another agency is untouched.
    expect(await canView(u.stripeOwner, ids.stripeSub)).toBe(true);

    // Razorpay retries and fails again: still paused, no second email.
    const again = outbox();
    await deliverRzp(rzp("subscription.pending", { short_url: "https://rzp.io/i/pay1" }), again.send);
    expect(again.sent).toEqual([]);

    // The retry goes through.
    await deliverRzp(rzp("subscription.charged", {}, { id: "pay_ok1", amount: 353882, currency: "INR", status: "captured" }));
    expect(await agencyRow(ids.agency)).toMatchObject({ billingPausedAt: null, billingPauseEmailedAt: null, plan: "starter" });
    expect((await subRow(ids.agency)).payUrl).toBeNull();
    expect(await canView(u.client, ids.sub)).toBe(true);
    expect(await canView(u.owner, ids.sub)).toBe(true);
  });

  it("a failed email is tried again on the next failure event; Resend off sends nothing and isn't marked", async () => {
    await deliverRzp(rzp("subscription.pending", { short_url: "https://rzp.io/i/pay2" }), outbox("throws").send);
    expect(await agencyRow(ids.agency)).toMatchObject({ billingPauseEmailedAt: null });
    expect((await agencyRow(ids.agency)).billingPausedAt).not.toBeNull();
    await deliverRzp(rzp("subscription.pending", { short_url: "https://rzp.io/i/pay2" }), outbox("off").send);
    expect(await agencyRow(ids.agency)).toMatchObject({ billingPauseEmailedAt: null });
    const mail = outbox();
    await deliverRzp(rzp("subscription.pending", { short_url: "https://rzp.io/i/pay2" }), mail.send);
    expect(mail.sent).toHaveLength(2);
    expect((await agencyRow(ids.agency)).billingPauseEmailedAt).not.toBeNull();
  });

  it("cancellation (Razorpay halts after the retries) drops to Free and lifts the pause", async () => {
    await deliverRzp(rzp("subscription.halted"));
    expect(await agencyRow(ids.agency)).toMatchObject({ plan: "free", billingPausedAt: null, billingPauseEmailedAt: null });
    expect((await subRow(ids.agency)).payUrl).toBeNull();
    expect(await canView(u.client, ids.sub)).toBe(true);
  });

  it("Stripe: invoice.payment_failed pauses with the hosted invoice link; status active lifts it", async () => {
    await deliverStripe(stripe("checkout.session.completed", { mode: "subscription", subscription: "sub_S1", client_reference_id: ids.stripeAgency, metadata: { agency_id: ids.stripeAgency, plan: "pro" } }));
    expect(await agencyRow(ids.stripeAgency)).toMatchObject({ plan: "pro", billingPausedAt: null });

    const mail = outbox();
    await deliverStripe(stripe("invoice.payment_failed", { id: "in_9", subscription: "sub_S1", billing_reason: "subscription_cycle", hosted_invoice_url: "https://invoice.stripe.com/i/acct_1/test_x" }), mail.send);
    expect((await agencyRow(ids.stripeAgency)).billingPausedAt).not.toBeNull();
    expect((await subRow(ids.stripeAgency)).payUrl).toBe("https://invoice.stripe.com/i/acct_1/test_x");
    expect(mail.sent.map((m) => m.to)).toEqual(["stripeOwner@example.com"]);
    expect(await canView(u.stripeOwner, ids.stripeSub)).toBe(false);

    // Stripe's subscription.updated (past_due) arrives too: same pause, no second email, link kept.
    const again = outbox();
    await deliverStripe(stripe("customer.subscription.updated", { id: "sub_S1", status: "past_due", metadata: {} }), again.send);
    expect(again.sent).toEqual([]);
    expect((await subRow(ids.stripeAgency)).payUrl).toBe("https://invoice.stripe.com/i/acct_1/test_x");

    await deliverStripe(stripe("customer.subscription.updated", { id: "sub_S1", status: "active", metadata: {} }));
    expect(await agencyRow(ids.stripeAgency)).toMatchObject({ plan: "pro", billingPausedAt: null });
    expect(await canView(u.stripeOwner, ids.stripeSub)).toBe(true);
  });

  it("the pause functions are only for the server", async () => {
    const denied = (q: ReturnType<typeof sql>) => as(u.owner, (tx) => tx.execute(q)).then(() => "ok", (e: unknown) => String((e as { cause?: unknown }).cause ?? e));
    expect(await denied(sql`select * from app.agency_billing_pause('razorpay', 'sub_P1', 'active', null)`)).toMatch(/permission denied/);
    expect(await denied(sql`select app.agency_billing_pause_emailed(${ids.agency}::uuid)`)).toMatch(/permission denied/);
    // Owners can't clear their own pause or write the link.
    expect(await denied(sql`update public.agencies set billing_paused_at = null where id = ${ids.agency}`)).toMatch(/permission denied/);
    expect(await denied(sql`update public.agency_subscriptions set pay_url = null where agency_id = ${ids.agency}`)).toMatch(/permission denied/);
  });

  it("the email falls back to Plan & usage when there's no provider link", () => {
    const m = billingPauseEmail({ to: "a@b.example", agencyName: "X", payUrl: null, usageUrl: "https://app.test/agency/1/usage" });
    expect(m.text).toContain("Pay now: https://app.test/agency/1/usage");
  });
});
