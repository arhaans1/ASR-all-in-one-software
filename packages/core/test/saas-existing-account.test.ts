import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  confirmOrder,
  connectPaymentAccount,
  createAgency,
  createSubAccount,
  issueCheckoutInvite,
  issueSubscriptionInvite,
  loadPlanCheckoutTarget,
  planForToken,
  planPaymentLink,
  PLAN_LINK_DAYS,
  saasPlanOptions,
  saasPlanPaymentLink,
  startCheckout,
  verifyPlanForToken,
} from "../src";

/**
 * Paying for an existing client account (docs/HIERARCHY.md "Paying for an existing account"): a signed ?for= link ties a
 * client plan checkout to one existing client account, and paying it moves that account to the plan instead of creating
 * a new one.
 */

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let acmeOwner: string;
let stranger: string;
let agencyId: string;
let hq: string; // the agency's own workspace, which sells the plans
let acme: string;
let beta: string;
let gamma: string;
let delta: string;
let epsilon: string;
let foreignClient: string;
let starter: string;
let growth: string;
let growthOnce: string; // ₹7,000 one-time, sells Growth
let growthMonthly: string; // ₹7,000 / month, sells Growth
let ebook: string; // not a client plan
const ORIGIN = "https://app.example.com";
const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const buyer = { name: "Ravi Acme", email: "ravi@acme.test", phone: "+919876543210" };

let n = 0;
/** Fake Razorpay: payment links (paid when their id is in `paid`), plans and subscriptions. */
function fakeRazorpay() {
  const paid = new Set<string>();
  const calls: string[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url}`);
    if (url.endsWith("/payment_links") && method === "POST") {
      const id = `plink_s${++n}`;
      return Response.json({ id, short_url: `https://rzp.io/i/${id}` });
    }
    const link = url.match(/payment_links\/(plink_\w+)/)?.[1];
    if (link) return Response.json({ id: link, status: paid.has(link) ? "paid" : "created", payments: paid.has(link) ? [{ payment_id: `pay_${link}`, status: "captured" }] : null });
    if (url.endsWith("/v1/plans") && method === "POST") return Response.json({ id: `plan_s${++n}` });
    if (url.endsWith("/v1/subscriptions") && method === "POST") {
      const id = `sub_s${++n}`;
      return Response.json({ id, short_url: `https://rzp.io/s/${id}` });
    }
    return Response.json({});
  }) as unknown as typeof fetch;
  return { f, paid, calls };
}

const count = async (q: ReturnType<typeof sql>) => (await t.admin.execute<{ n: number }>(q))[0]!.n;
const clientCount = () => count(sql`select count(*)::int n from sub_accounts where agency_id = ${agencyId} and kind = 'client'`);
const invitationCount = () => count(sql`select count(*)::int n from invitations where agency_id = ${agencyId}`);
const account = async (id: string) =>
  (await t.admin.execute<{ plan_id: string | null; billing_subscription_id: string | null; billing_paused_at: string | null; billing_pause_reason: string | null }>(
    sql`select plan_id, billing_subscription_id, billing_paused_at, billing_pause_reason from sub_accounts where id = ${id}`,
  ))[0]!;
const onboardingsOf = (ref: string) =>
  t.admin.execute<{ status: string; sub_account_id: string | null; invitation_id: string | null; note: string | null }>(
    sql`select status, sub_account_id, invitation_id, note from client_onboardings where agency_id = ${agencyId} and source_ref = ${ref}`,
  );

/** A one-time checkout started from the link and paid (the provider says so when the buyer returns). */
async function payOnce(productId: string, planFor?: string, who = buyer) {
  const p = fakeRazorpay();
  const { orderId } = await visitor((tx) => startCheckout(tx, productId, { ...who, planFor }, ORIGIN, p.f));
  const [o] = await t.admin.execute<{ provider_ref: string }>(sql`select provider_ref from orders where id = ${orderId}`);
  p.paid.add(o!.provider_ref);
  expect((await visitor((tx) => confirmOrder(tx, orderId, p.f)))!.status).toBe("paid");
  return orderId;
}

/** A subscription checkout started from the link (pending until the first charge). */
async function startSubscription(planFor?: string) {
  const p = fakeRazorpay();
  const { orderId } = await visitor((tx) => startCheckout(tx, growthMonthly, { ...buyer, planFor }, ORIGIN, p.f));
  return orderId;
}
const setSub = (id: string, status: string, paid: number) => t.admin.execute(sql`update subscriptions set status = ${status}, paid_count = ${paid} where id = ${id}`);

async function addMember(userId: string, subAccountId: string, roleKey: string) {
  await t.admin.execute(sql`
    insert into memberships (user_id, agency_id, sub_account_id, role_id)
    values (${userId}, ${agencyId}, ${subAccountId}, (select id from roles where key = ${roleKey}))`);
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@agency.test");
  acmeOwner = await t.createUser("ravi@acme.test");
  stranger = await t.createUser("stranger@example.com");
  await t.admin.execute(sql`update profiles set full_name = 'Ravi Acme' where id = ${acmeOwner}`);
  agencyId = await as((tx) => createAgency(tx, { name: "Growth Agency", slug: "growth-agency" }));
  hq = await as((tx) => createSubAccount(tx, { agencyId, name: "Agency HQ" }));
  acme = await as((tx) => createSubAccount(tx, { agencyId, name: "Acme Dental" }));
  beta = await as((tx) => createSubAccount(tx, { agencyId, name: "Beta Clinic" }));
  gamma = await as((tx) => createSubAccount(tx, { agencyId, name: "Gamma Gym" }));
  delta = await as((tx) => createSubAccount(tx, { agencyId, name: "Delta Diner" }));
  epsilon = await as((tx) => createSubAccount(tx, { agencyId, name: "Epsilon Eats" }));
  const otherAgency = await as((tx) => createAgency(tx, { name: "Other Agency", slug: "other-agency" }), stranger);
  foreignClient = await as((tx) => createSubAccount(tx, { agencyId: otherAgency, name: "Foreign Co" }), stranger);
  await t.admin.execute(sql`update sub_accounts set kind = 'internal' where id = ${hq}`);
  await t.admin.execute(sql`update agencies set client_grace_days = 3 where id = ${agencyId}`);
  await addMember(acmeOwner, acme, "sub_owner");

  [starter, growth] = (
    await t.admin.execute<{ id: string }>(sql`insert into plans (level, agency_id, name, price) values ('sub_account', ${agencyId}, 'Starter', 300000), ('sub_account', ${agencyId}, 'Growth', 700000) returning id`)
  ).map((r) => r.id) as [string, string];
  // Acme was made by hand on Starter.
  await t.admin.execute(sql`update sub_accounts set plan_id = ${starter} where id = ${acme}`);

  // The agency's own workspace takes live Razorpay payments (test-mode payments never create or change accounts).
  await as((tx) => connectPaymentAccount(tx, { agencyId, subAccountId: hq, userId: owner }, { provider: "razorpay", publicKey: "rzp_live_abc123", secret: "secret_value_1" }, async () => {}));
  await t.admin.execute(sql`update payment_accounts set test_mode = 0, encrypted_webhook_secret = 'sealed' where sub_account_id = ${hq}`);
  [growthOnce, growthMonthly, ebook] = (
    await t.admin.execute<{ id: string }>(sql`
      insert into products (agency_id, sub_account_id, name, amount, provider, billing, billing_interval, billing_interval_count, saas_plan_id) values
        (${agencyId}, ${hq}, 'Growth (one year)', 700000, 'razorpay', 'one_time', null, null, ${growth}),
        (${agencyId}, ${hq}, 'Growth monthly', 700000, 'razorpay', 'subscription', 'month', 1, ${growth}),
        (${agencyId}, ${hq}, 'Agency ebook', 49900, 'razorpay', 'one_time', null, null, null)
      returning id`)
  ).map((r) => r.id) as [string, string, string];
});

afterAll(async () => {
  await t?.cleanup();
});

describe("the signed ?for= token", () => {
  it("names the account for this product only, and only until it expires", () => {
    const now = Date.now();
    const token = planForToken(growthOnce, acme, now);
    expect(verifyPlanForToken(token, growthOnce, now)).toBe(acme);
    expect(verifyPlanForToken(token, growthMonthly, now)).toBeNull();
    expect(verifyPlanForToken(token, growthOnce, now + (PLAN_LINK_DAYS + 1) * 86_400_000)).toBeNull();
    // Another account's id under the same signature, or a changed signature.
    const [, exp, sig] = token.split(".");
    expect(verifyPlanForToken(`${beta}.${exp}.${sig}`, growthOnce, now)).toBeNull();
    expect(verifyPlanForToken(`${acme}.${exp}.${sig!.slice(0, -1)}${sig!.endsWith("A") ? "B" : "A"}`, growthOnce, now)).toBeNull();
    expect(verifyPlanForToken("nonsense", growthOnce, now)).toBeNull();
    expect(verifyPlanForToken(undefined, growthOnce, now)).toBeNull();
    expect(planPaymentLink(`${ORIGIN}/`, growthOnce, acme, now)).toBe(`${ORIGIN}/pay/${growthOnce}?for=${encodeURIComponent(token)}`);
  });
});

describe("the checkout page", () => {
  it("shows the account it's for and its owner, so the form is filled in", async () => {
    const target = await visitor((tx) => loadPlanCheckoutTarget(tx, growthOnce, planForToken(growthOnce, acme)));
    expect(target).toEqual({
      subAccountId: acme,
      accountName: "Acme Dental",
      planName: "Growth",
      currentPlanName: "Starter",
      ownerName: "Ravi Acme",
      ownerEmail: "ravi@acme.test",
      problem: null,
    });
  });

  it("refuses tampered tokens, the agency's own workspace, another agency's account and products that sell no plan", async () => {
    const invalid = async (product: string, token: unknown) => {
      const r = await visitor((tx) => loadPlanCheckoutTarget(tx, product, token));
      expect(r && "invalid" in r ? r.invalid : r).toMatch(/isn't valid/);
    };
    await invalid(growthOnce, planForToken(growthMonthly, acme));
    await invalid(growthOnce, planForToken(growthOnce, hq));
    await invalid(growthOnce, planForToken(growthOnce, foreignClient));
    await invalid(ebook, planForToken(ebook, acme));
    expect(await visitor((tx) => loadPlanCheckoutTarget(tx, growthOnce, undefined))).toBeNull();
  });

  it("starting the payment checks the token before the provider is asked", async () => {
    for (const bad of [planForToken(growthOnce, hq), planForToken(growthOnce, foreignClient), planForToken(growthMonthly, acme), "x.y.z"]) {
      const p = fakeRazorpay();
      await expect(visitor((tx) => startCheckout(tx, growthOnce, { ...buyer, planFor: bad }, ORIGIN, p.f))).rejects.toThrow(/isn't valid/);
      expect(p.calls).toEqual([]);
    }
  });

  it("the database refuses to tie a checkout to the agency's own workspace or another agency's account", async () => {
    const p = fakeRazorpay();
    const { orderId } = await visitor((tx) => startCheckout(tx, growthOnce, buyer, ORIGIN, p.f));
    for (const target of [hq, foreignClient]) {
      const err = await visitor((tx) => tx.execute(sql`select app.set_checkout_target(${orderId}::uuid, null, ${target}::uuid)`)).catch((e: { cause?: { code?: string } }) => e.cause?.code);
      expect(err).toBe("22023");
    }
    // Not callable by signed-in people or visitors.
    const err = await as((tx) => tx.execute(sql`select app.set_checkout_target(${orderId}::uuid, null, ${acme}::uuid)`)).catch((e: { cause?: { code?: string } }) => e.cause?.code);
    expect(err).toBe("42501");
  });
});

describe("a one-time payment for an existing account", () => {
  it("moves the account to the plan: no new account and no invitation", async () => {
    await t.admin.execute(sql`update sub_accounts set billing_paused_at = now(), billing_pause_reason = 'cancelled' where id = ${acme}`);
    const [clients, invites] = [await clientCount(), await invitationCount()];
    const orderId = await payOnce(growthOnce, planForToken(growthOnce, acme));
    const [o] = await t.admin.execute<{ target_sub_account_id: string }>(sql`select target_sub_account_id from orders where id = ${orderId}`);
    expect(o!.target_sub_account_id).toBe(acme);
    expect(await account(acme)).toMatchObject({ plan_id: growth, billing_subscription_id: null, billing_paused_at: null, billing_pause_reason: null });
    expect(await clientCount()).toBe(clients);
    expect(await visitor((tx) => issueCheckoutInvite(tx, orderId))).toBeNull();
    expect(await invitationCount()).toBe(invites);
    expect(await onboardingsOf(orderId)).toEqual([expect.objectContaining({ status: "attached", sub_account_id: acme, invitation_id: null })]);
    // A webhook retry or a second confirmation changes nothing.
    await visitor((tx) => confirmOrder(tx, orderId, fakeRazorpay().f));
    await t.admin.execute(sql`select app.saas_attach_plan(${agencyId}::uuid, ${acme}::uuid, ${starter}::uuid, null, ${orderId}, null, null)`);
    expect((await onboardingsOf(orderId)).length).toBe(1);
    expect((await account(acme)).plan_id).toBe(growth);
  });

  it("leaves a pause the agency made by hand alone", async () => {
    await t.admin.execute(sql`update sub_accounts set billing_paused_at = now(), billing_pause_reason = 'manual' where id = ${beta}`);
    await payOnce(growthOnce, planForToken(growthOnce, beta));
    expect(await account(beta)).toMatchObject({ plan_id: growth, billing_pause_reason: "manual" });
    expect((await account(beta)).billing_paused_at).not.toBeNull();
  });

  it("without ?for= a payment still creates a new client account with an owner invitation", async () => {
    const clients = await clientCount();
    const newBuyer = { name: "Meera Iyer", email: "meera@new-clinic.test", phone: "+919845012377" };
    const orderId = await payOnce(growthOnce, undefined, newBuyer);
    expect(await clientCount()).toBe(clients + 1);
    const [row] = await onboardingsOf(orderId);
    expect(row).toMatchObject({ status: "created" });
    expect(row!.sub_account_id).not.toBeNull();
    expect((await account(row!.sub_account_id!)).plan_id).toBe(growth);
    expect(await visitor((tx) => issueCheckoutInvite(tx, orderId))).toMatchObject({ email: newBuyer.email });
  });
});

describe("a subscription for an existing account", () => {
  let sub: string;

  it("goes live on the account: it becomes the account's billing subscription, with no new account and no invitation", async () => {
    const [clients, invites] = [await clientCount(), await invitationCount()];
    sub = await startSubscription(planForToken(growthMonthly, gamma));
    const [s] = await t.admin.execute<{ target_sub_account_id: string; status: string }>(sql`select target_sub_account_id, status from subscriptions where id = ${sub}`);
    expect(s).toEqual({ target_sub_account_id: gamma, status: "pending" });
    // Not before it's paid.
    expect((await account(gamma)).plan_id).toBeNull();
    await setSub(sub, "active", 1);
    expect(await account(gamma)).toMatchObject({ plan_id: growth, billing_subscription_id: sub, billing_paused_at: null });
    expect(await clientCount()).toBe(clients);
    expect(await visitor((tx) => issueSubscriptionInvite(tx, sub))).toBeNull();
    expect(await invitationCount()).toBe(invites);
    expect(await onboardingsOf(`subscription:${sub}`)).toEqual([expect.objectContaining({ status: "attached", sub_account_id: gamma })]);
  });

  it("follows the subscription: a failed payment pauses after the grace period, a payment brings it back, cancelling pauses it", async () => {
    await setSub(sub, "past_due", 1);
    let a = await account(gamma);
    expect(a.billing_pause_reason).toBe("payment_failed");
    expect(new Date(a.billing_paused_at!).getTime()).toBeGreaterThan(Date.now());
    await setSub(sub, "active", 2);
    expect(await account(gamma)).toMatchObject({ billing_paused_at: null, billing_pause_reason: null, billing_subscription_id: sub });
    await setSub(sub, "cancelled", 2);
    a = await account(gamma);
    expect(a.billing_pause_reason).toBe("cancelled");
    expect(new Date(a.billing_paused_at!).getTime()).toBeLessThanOrEqual(Date.now());
  });

  it("a plan change on the subscription moves the account too", async () => {
    const s2 = await startSubscription(planForToken(growthMonthly, delta));
    await setSub(s2, "active", 1);
    const [starterMonthly] = await t.admin.execute<{ id: string }>(sql`
      insert into products (agency_id, sub_account_id, name, amount, provider, billing, billing_interval, billing_interval_count, saas_plan_id)
      values (${agencyId}, ${hq}, 'Starter monthly', 300000, 'razorpay', 'subscription', 'month', 1, ${starter}) returning id`);
    await t.admin.execute(sql`update subscriptions set product_id = ${starterMonthly!.id} where id = ${s2}`);
    expect((await account(delta)).plan_id).toBe(starter);
  });

  it("an account with a live plan subscription can't start a second one or pay once on top", async () => {
    // Delta's subscription (above) is active.
    for (const product of [growthMonthly, growthOnce]) {
      const p = fakeRazorpay();
      await expect(visitor((tx) => startCheckout(tx, product, { ...buyer, planFor: planForToken(product, delta) }, ORIGIN, p.f))).rejects.toThrow(/already has a plan subscription/);
      expect(p.calls).toEqual([]);
    }
    const target = await visitor((tx) => loadPlanCheckoutTarget(tx, growthMonthly, planForToken(growthMonthly, delta)));
    expect(target && "problem" in target ? target.problem : null).toMatch(/already has a plan subscription/);
    await expect(as((tx) => saasPlanPaymentLink(tx, delta, growthMonthly, ORIGIN))).rejects.toThrow(/already has a plan subscription/);
  });

  it("two checkouts started for the same account: the second to go live needs the agency's attention instead of billing twice", async () => {
    const first = await startSubscription(planForToken(growthMonthly, epsilon));
    const second = await startSubscription(planForToken(growthMonthly, epsilon));
    await setSub(first, "active", 1);
    await setSub(second, "active", 1);
    expect((await account(epsilon)).billing_subscription_id).toBe(first);
    expect(await onboardingsOf(`subscription:${second}`)).toEqual([expect.objectContaining({ status: "failed", sub_account_id: epsilon })]);
    expect((await onboardingsOf(`subscription:${second}`))[0]!.note).toMatch(/already has a plan subscription/);
  });
});

describe("plan options and payment links for signed-in people", () => {
  it("the agency and the account's owner see the plans on sale; others can't", async () => {
    const o = await as((tx) => saasPlanOptions(tx, acme));
    expect(o).toMatchObject({ kind: "client", planName: "Growth", subscription: null });
    expect(o.products.map((p) => p.name).sort()).toEqual(["Growth (one year)", "Growth monthly", "Starter monthly"]);
    expect((await as((tx) => saasPlanOptions(tx, acme), acmeOwner)).products.length).toBe(3);
    await expect(as((tx) => saasPlanOptions(tx, acme), stranger)).rejects.toThrow(/permission/);
    expect((await as((tx) => saasPlanOptions(tx, hq))).products).toEqual([]);
  });

  it("signs a link only for a plan product on sale, for a client account", async () => {
    const url = await as((tx) => saasPlanPaymentLink(tx, acme, growthMonthly, ORIGIN), acmeOwner);
    const token = new URL(url).searchParams.get("for");
    expect(new URL(url).pathname).toBe(`/pay/${growthMonthly}`);
    expect(verifyPlanForToken(token, growthMonthly)).toBe(acme);
    await expect(as((tx) => saasPlanPaymentLink(tx, acme, ebook, ORIGIN))).rejects.toThrow(/client plans/);
    await expect(as((tx) => saasPlanPaymentLink(tx, hq, growthMonthly, ORIGIN))).rejects.toThrow(/Only client accounts/);
    await expect(as((tx) => saasPlanPaymentLink(tx, acme, growthMonthly, ORIGIN), stranger)).rejects.toThrow(/permission/);
  });

  it("an owner locked out of a cancelled account can still see its plans to pay", async () => {
    // Gamma's subscription was cancelled above, so it's paused for its own people.
    const gammaOwner = await t.createUser("owner@gamma.test");
    await addMember(gammaOwner, gamma, "sub_owner");
    const o = await as((tx) => saasPlanOptions(tx, gamma), gammaOwner);
    expect(o.pauseReason).toBe("cancelled");
    expect(o.subscription).toBeNull();
    expect(o.products.length).toBeGreaterThan(0);
    // Paying again brings it back on the same account.
    const s = await startSubscription(planForToken(growthMonthly, gamma));
    await setSub(s, "active", 1);
    expect(await account(gamma)).toMatchObject({ billing_subscription_id: s, billing_paused_at: null, billing_pause_reason: null });
  });
});
