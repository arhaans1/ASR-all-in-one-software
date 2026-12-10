import { agencies, agencyMembers, clientOnboardings, subAccountMembers, subAccounts, subscriptions, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  connectPaymentAccount,
  createAgency,
  createProduct,
  createSubAccount,
  getSubAccountAccess,
  isPaused,
  issueSubscriptionInvite,
  saasOverview,
  saveClientPlan,
  setClientGraceDays,
  setClientPaused,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
const u: Record<"owner" | "staff" | "member", string> = {} as never;
let agencyId: string;
let internalSub: string;
let otherClient: string;
let starter: string;
let pro: string;
let starterProduct: string;
let proProduct: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => e.cause?.message ?? e.message);
const product = { description: null, price: 2999, currency: "INR" as const, provider: "razorpay" as const, tags: [], successMessage: null, redirectUrl: null };

let n = 0;
/** A buyer's subscription checkout in the agency's own account (as startRecurringCheckout leaves it). */
async function checkout(productId: string, customer: { name: string; email: string }, extra: Partial<typeof subscriptions.$inferInsert> = {}) {
  n++;
  const [s] = await t.admin
    .insert(subscriptions)
    .values({
      id: randomUUID(),
      agencyId,
      subAccountId: internalSub,
      productId,
      productName: "Plan",
      provider: "razorpay",
      providerRef: `sub_saas${n}`,
      providerSubscriptionId: `sub_saas${n}`,
      billing: "subscription",
      amount: 299900,
      currency: "INR",
      interval: "month",
      intervalCount: 1,
      customer,
      ...extra,
    })
    .returning();
  return s!;
}
const charge = (s: { id: string; providerSubscriptionId: string | null }, ref: string) =>
  server((tx) => tx.execute(sql`select * from app.subscription_charged(${internalSub}, 'razorpay', ${s.providerSubscriptionId}, ${s.id}::uuid, ${ref}, ${ref}, 0, null)`));
const status = (s: { id: string; providerSubscriptionId: string | null }, st: string) =>
  server((tx) => tx.execute(sql`select app.subscription_status(${internalSub}, 'razorpay', ${s.providerSubscriptionId}, ${s.id}::uuid, ${st}, null, null)`));
const accountFor = async (subscriptionId: string) => (await t.admin.select().from(subAccounts).where(eq(subAccounts.billingSubscriptionId, subscriptionId)))[0];
const onboardingFor = async (subscriptionId: string) =>
  (await t.admin.select().from(clientOnboardings).where(eq(clientOnboardings.sourceRef, `subscription:${subscriptionId}`)))[0];
const canView = (userId: string, sub: string) => as(userId, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.can(${sub}::uuid, 'contacts.view') as ok`))[0]!.ok);

/** The buyer accepts the invitation the server emailed, and becomes the account's owner. */
async function join(subscriptionId: string, email: string) {
  const invite = await server((tx) => issueSubscriptionInvite(tx, subscriptionId));
  expect(invite).toMatchObject({ email });
  const user = await t.createUser(email);
  await as(user, (tx) => tx.execute(sql`select app.accept_invitation(${invite!.token})`));
  return user;
}

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "staff", "member"] as const) u[k] = await t.createUser(`${k}@saas.example`);
  agencyId = await as(u.owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr-saas" }));
  await t.admin.update(agencies).set({ plan: "unlimited" }).where(eq(agencies.id, agencyId));
  internalSub = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "ASR (own account)" }));
  await t.admin.update(subAccounts).set({ kind: "internal" }).where(eq(subAccounts.id, internalSub));
  otherClient = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Existing clinic" }));
  await t.admin.insert(agencyMembers).values({ agencyId, userId: u.staff, role: "staff" });
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: otherClient, userId: u.member, role: "admin" });
  const scope = { agencyId, subAccountId: internalSub, userId: u.owner };
  await as(u.owner, (tx) => connectPaymentAccount(tx, scope, { provider: "razorpay", publicKey: "rzp_live_abc123", secret: "secret_value_1", webhookSecret: "whsec" }, async () => {}));
  await t.admin.execute(sql`update payment_accounts set test_mode = 0 where sub_account_id = ${internalSub}`);
  starter = await as(u.owner, (tx) => saveClientPlan(tx, agencyId, null, { name: "Starter", price: 2999, interval: "month" }));
  pro = await as(u.owner, (tx) => saveClientPlan(tx, agencyId, null, { name: "Pro", price: 5999, interval: "month" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("SaaS mode", () => {
  it("a subscription (with a free trial) can sell a client plan, and shows on the agency's overview", async () => {
    const recurring = { billing: "subscription" as const, billingInterval: "month" as const, billingIntervalCount: 1 };
    starterProduct = await as(u.owner, (tx) => createProduct(tx, { agencyId, subAccountId: internalSub }, { ...product, name: "Starter monthly", saasPlanId: starter, ...recurring, trialDays: 7 }));
    proProduct = await as(u.owner, (tx) => createProduct(tx, { agencyId, subAccountId: internalSub }, { ...product, price: 5999, name: "Pro monthly", saasPlanId: pro, ...recurring }));
    const o = await as(u.owner, (tx) => saasOverview(tx, agencyId));
    expect(o.workspaces.map((w) => w.id)).toEqual([internalSub]);
    expect(o.products.map((p) => [p.name, p.plan_name, p.trial_days]).sort()).toEqual([["Pro monthly", "Pro", null], ["Starter monthly", "Starter", 7]]);
    expect(o.graceDays).toBe(0); // new agencies pause straight away (recommended)
  });

  it("the first charge creates the account once and invites the owner once; renewals don't create more", async () => {
    const s = await checkout(starterProduct, { name: "Priya Shah", email: "priya@clinic.example" });
    await charge(s, "pay_p1");
    const acct = await accountFor(s.id);
    expect(acct).toMatchObject({ name: "Priya Shah", kind: "client", planId: starter, billingPausedAt: null });
    expect(await onboardingFor(s.id)).toMatchObject({ status: "created", ownerEmail: "priya@clinic.example" });
    await charge(s, "pay_p2");
    await charge(s, "pay_p2");
    expect(await t.admin.select().from(subAccounts).where(eq(subAccounts.name, "Priya Shah"))).toHaveLength(1);

    const priya = await join(s.id, "priya@clinic.example");
    expect(await server((tx) => issueSubscriptionInvite(tx, s.id))).toBeNull();
    expect(await canView(priya, acct!.id)).toBe(true);
  });

  it("a free trial creates the account straight away", async () => {
    const s = await checkout(starterProduct, { name: "Trial Buyer", email: "trial@clinic.example" }, { trialDays: 7 });
    await server((tx) => tx.execute(sql`select app.subscription_trial_started(${internalSub}, 'razorpay', ${s.providerSubscriptionId}, ${s.id}::uuid, ${new Date(Date.now() + 7 * 864e5).toISOString()}::timestamptz)`));
    expect(await accountFor(s.id)).toMatchObject({ name: "Trial Buyer", planId: starter });
  });

  it("by default a failed payment pauses the account straight away; a successful payment clears the pause", async () => {
    expect((await t.admin.select({ g: agencies.clientGraceDays }).from(agencies).where(eq(agencies.id, agencyId)))[0]!.g).toBe(0);
    const s = await checkout(starterProduct, { name: "Asha Rao", email: "asha@clinic.example" });
    await charge(s, "pay_asha1");
    const asha = await join(s.id, "asha@clinic.example");
    const acctId = (await accountFor(s.id))!.id;
    await status(s, "past_due");
    const acct = await accountFor(s.id);
    expect(acct!.billingPauseReason).toBe("payment_failed");
    expect(acct!.billingPausedAt!.getTime()).toBeLessThanOrEqual(Date.now());
    expect(await canView(asha, acctId)).toBe(false);
    expect(await canView(u.owner, acctId)).toBe(true);
    await charge(s, "pay_asha2");
    expect(await accountFor(s.id)).toMatchObject({ billingPausedAt: null, billingPauseReason: null });
    expect(await canView(asha, acctId)).toBe(true);
  });

  it("a failed payment pauses the account after the grace period; a payment brings it back", async () => {
    expect(await errorOf(as(u.member, (tx) => setClientGraceDays(tx, agencyId, 3)))).toMatch(/permission/);
    await as(u.owner, (tx) => setClientGraceDays(tx, agencyId, 3));
    const s = await checkout(starterProduct, { name: "Ravi Kumar", email: "ravi@clinic.example" });
    await charge(s, "pay_r1");
    const ravi = await join(s.id, "ravi@clinic.example");
    const acctId = (await accountFor(s.id))!.id;

    await status(s, "past_due");
    let acct = await accountFor(s.id);
    expect(acct!.billingPauseReason).toBe("payment_failed");
    const days = (acct!.billingPausedAt!.getTime() - Date.now()) / 864e5;
    expect(days).toBeGreaterThan(2.9);
    expect(days).toBeLessThan(3.1);
    // During the grace period everything still works, with a warning.
    expect(await canView(ravi, acctId)).toBe(true);
    const access = await as(ravi, (tx) => getSubAccountAccess(tx, ravi, acctId));
    expect(access!.billing.reason).toBe("payment_failed");
    expect(isPaused(access!.billing)).toBe(false);

    // The grace period runs out: closed to the client's people, open to the agency.
    await t.admin.update(subAccounts).set({ billingPausedAt: new Date(Date.now() - 1000) }).where(eq(subAccounts.id, acctId));
    expect(await canView(ravi, acctId)).toBe(false);
    const closed = await as(ravi, (tx) => getSubAccountAccess(tx, ravi, acctId));
    expect(closed!.permissions).toEqual([]);
    expect(isPaused(closed!.billing)).toBe(true);
    expect(await canView(u.owner, acctId)).toBe(true);
    expect(await canView(u.staff, acctId)).toBe(true);

    // Razorpay's retry goes through.
    await charge(s, "pay_r2");
    acct = await accountFor(s.id);
    expect(acct).toMatchObject({ billingPausedAt: null, billingPauseReason: null });
    expect(await canView(ravi, acctId)).toBe(true);
  });

  it("a cancelled subscription pauses at once; subscribing again brings the same account back without a new invite", async () => {
    const s = await checkout(starterProduct, { name: "Meera", email: "meera@clinic.example" });
    await charge(s, "pay_m1");
    const meera = await join(s.id, "meera@clinic.example");
    const acctId = (await accountFor(s.id))!.id;
    await status(s, "cancelled");
    expect(await accountFor(s.id)).toMatchObject({ billingPauseReason: "cancelled" });
    expect(await canView(meera, acctId)).toBe(false);

    const before = (await t.admin.select().from(subAccounts)).length;
    const again = await checkout(proProduct, { name: "Meera", email: "Meera@Clinic.example" });
    await charge(again, "pay_m2");
    expect((await t.admin.select().from(subAccounts)).length).toBe(before);
    expect(await accountFor(again.id)).toMatchObject({ id: acctId, planId: pro, billingPausedAt: null });
    expect(await server((tx) => issueSubscriptionInvite(tx, again.id))).toBeNull();
    expect(await canView(meera, acctId)).toBe(true);
  });

  it("a plan change to another client-plan product moves the account to that plan", async () => {
    const s = await checkout(starterProduct, { name: "Anil", email: "anil@clinic.example" });
    await charge(s, "pay_a1");
    await t.admin.update(subscriptions).set({ productId: proProduct }).where(eq(subscriptions.id, s.id));
    expect((await accountFor(s.id))!.planId).toBe(pro);
  });

  it("the agency pauses and resumes by hand; a payment doesn't undo a manual pause; client admins can't", async () => {
    expect(await errorOf(as(u.member, (tx) => setClientPaused(tx, otherClient, true)))).toMatch(/permission/);
    await as(u.owner, (tx) => setClientPaused(tx, otherClient, true));
    expect(await canView(u.member, otherClient)).toBe(false);
    expect(await canView(u.owner, otherClient)).toBe(true);
    await as(u.owner, (tx) => setClientPaused(tx, otherClient, false));
    expect(await canView(u.member, otherClient)).toBe(true);
    expect(await errorOf(as(u.owner, (tx) => setClientPaused(tx, internalSub, true)))).toMatch(/only client accounts/i);

    const s = await checkout(starterProduct, { name: "Kiran", email: "kiran@clinic.example" });
    await charge(s, "pay_k1");
    const acctId = (await accountFor(s.id))!.id;
    await as(u.owner, (tx) => setClientPaused(tx, acctId, true));
    await status(s, "past_due");
    await charge(s, "pay_k2");
    expect(await accountFor(s.id)).toMatchObject({ billingPauseReason: "manual" });
  });

  it("client admins can rename their account but not change its plan, kind or billing state", async () => {
    await as(u.member, (tx) => tx.update(subAccounts).set({ name: "Existing clinic (renamed)" }).where(eq(subAccounts.id, otherClient)));
    expect((await t.admin.select().from(subAccounts).where(eq(subAccounts.id, otherClient)))[0]!.name).toBe("Existing clinic (renamed)");
    expect(await errorOf(as(u.member, (tx) => tx.update(subAccounts).set({ planId: null }).where(eq(subAccounts.id, otherClient))))).toMatch(/permission denied/);
    expect(await errorOf(as(u.member, (tx) => tx.update(subAccounts).set({ billingPausedAt: null }).where(eq(subAccounts.id, otherClient))))).toMatch(/permission denied/);
    expect(await errorOf(as(u.member, (tx) => tx.update(subAccounts).set({ kind: "internal" }).where(eq(subAccounts.id, otherClient))))).toMatch(/permission denied/);
  });
});
