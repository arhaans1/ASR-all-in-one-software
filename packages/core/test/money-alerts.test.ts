import { randomBytes } from "node:crypto";
import { memberships, roles, subAccountMembers, teamNotifications, withService, withUser, type UserTx } from "@asr/db";
import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createDocument, createSubAccount, publishDocument, runTeamAlerts } from "../src";

// Alerts about sales, payments, won deals and tasks (1549; docs/PUSH.md "Sales and payments", "Deals and tasks").
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
let t: TestDb;
let agencyId: string;
let sub: string;
let contact: string;
let n = 0;
const u = {} as Record<"agencyOwner" | "client" | "manager" | "staff", string>;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const one = async (q: SQL) => (await t.admin.execute<{ id: string }>(q))[0]!.id;
async function told() {
  const rows = await t.admin.select().from(teamNotifications).orderBy(asc(teamNotifications.createdAt));
  await t.admin.delete(teamNotifications);
  return { who: rows.map((r) => Object.entries(u).find(([, v]) => v === r.userId)?.[0]).sort(), kinds: [...new Set(rows.map((r) => r.kind))], title: rows[0]?.title, body: rows[0]?.body, link: rows[0]?.link };
}
const order = (over: { amount?: number; currency?: string; seq?: number; sub?: string } = {}) =>
  one(sql`insert into orders (id, agency_id, sub_account_id, product_name, contact_id, amount, currency, provider, provider_ref, status, customer, subscription_id, subscription_seq)
    values (gen_random_uuid(), ${agencyId}, ${sub}, 'Sleep Better Course', ${contact}, ${over.amount ?? 199900}, ${over.currency ?? "INR"}, 'razorpay', ${`ref_${++n}`}, 'pending', '{"name":"Asha Rao","email":"asha@example.com"}', ${over.sub ?? null}, ${over.seq ?? null}) returning id`);
const pay = (id: string) => t.admin.execute(sql`update orders set status = 'paid', paid_at = now() where id = ${id}`);
const subscription = () =>
  one(sql`insert into subscriptions (id, agency_id, sub_account_id, product_name, contact_id, provider, provider_ref, billing, status, amount, currency, interval, interval_count, customer)
    values (gen_random_uuid(), ${agencyId}, ${sub}, 'Membership', ${contact}, 'razorpay', ${`sub_${++n}`}, 'subscription', 'active', 99900, 'INR', 'month', 1, '{"name":"Asha Rao"}') returning id`);

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["agencyOwner", "client", "manager", "staff"] as const) u[k] = await t.createUser(`${k.toLowerCase()}@example.com`);
  agencyId = await as(u.agencyOwner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  sub = await as(u.agencyOwner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values([
    { subAccountId: sub, agencyId, userId: u.client, role: "admin", modules: [] },
    { subAccountId: sub, agencyId, userId: u.manager, role: "admin", modules: [] },
    { subAccountId: sub, agencyId, userId: u.staff, role: "user", modules: ["contacts", "opportunities"] },
  ]);
  const [owner] = await t.admin.select({ id: roles.id }).from(roles).where(and(eq(roles.key, "sub_owner"), eq(roles.isSystem, true)));
  await t.admin.update(memberships).set({ roleId: owner!.id }).where(and(eq(memberships.userId, u.client), eq(memberships.subAccountId, sub)));
  contact = (await as(u.agencyOwner, (tx) => createContact(tx, { agencyId, subAccountId: sub, userId: u.agencyOwner }, { firstName: "Asha", lastName: "Rao", phone: "+919800001234" }))).id;
});
afterAll(() => t?.cleanup());
beforeEach(() => t.admin.delete(teamNotifications));

it("money reads like the app shows it", async () => {
  const text = async (amount: number, currency: string) => (await t.admin.execute<{ m: string }>(sql`select app.money_text(${amount}, ${currency}) as m`))[0]!.m;
  expect(await text(199900, "INR")).toBe("₹1,999");
  expect(await text(1234567850, "INR")).toBe("₹1,23,45,678.50");
  expect(await text(50000, "INR")).toBe("₹500");
  expect(await text(4905, "usd")).toBe("$49.05");
  expect(await text(150000, "AED")).toBe("AED 1,500");
});

describe("sales and payments", () => {
  it("a sale: the account's owner and who can see Payments, not the agency or other staff; once", async () => {
    const id = await order();
    expect((await told()).who).toEqual([]);
    await pay(id);
    expect(await told()).toEqual({ who: ["client", "manager"], kinds: ["sale"], title: "New sale: ₹1,999", body: "Sleep Better Course · Asha Rao", link: `/s/${sub}/payments/transactions/${id}` });
    await pay(id);
    expect((await told()).who).toEqual([]);
  });

  it("the agency's person hears too once they're on the account", async () => {
    await t.admin.insert(subAccountMembers).values({ subAccountId: sub, agencyId, userId: u.agencyOwner, role: "admin", modules: [] });
    await pay(await order());
    expect((await told()).who).toEqual(["agencyOwner", "client", "manager"]);
    await t.admin.delete(subAccountMembers).where(eq(subAccountMembers.userId, u.agencyOwner));
    await t.admin.delete(memberships).where(and(eq(memberships.userId, u.agencyOwner), eq(memberships.subAccountId, sub)));
  });

  it("a subscription's first payment is a sale, the next ones payments", async () => {
    const s = await subscription();
    await pay(await order({ sub: s, seq: 1, amount: 99900 }));
    expect((await told()).kinds).toEqual(["sale"]);
    await pay(await order({ sub: s, seq: 2, amount: 99900 }));
    expect(await told()).toMatchObject({ kinds: ["payment_received"], title: "Payment received: ₹999", body: "Sleep Better Course · Asha Rao · Payment 2" });
  });

  it("a failed renewal, with the reason", async () => {
    const s = await subscription();
    await t.admin.execute(sql`insert into subscription_payment_failures (agency_id, sub_account_id, subscription_id, contact_id, provider, provider_ref, amount, currency, reason, failed_at)
      values (${agencyId}, ${sub}, ${s}, ${contact}, 'razorpay', ${`f_${++n}`}, 99900, 'INR', 'Card expired', now())`);
    expect(await told()).toMatchObject({ who: ["client", "manager"], kinds: ["payment_failed"], title: "Payment failed: ₹999", body: "Membership · Asha Rao. Card expired", link: `/s/${sub}/contacts/${contact}?tab=overview` });
  });

  it("a refund once it went through, not to whoever asked for it", async () => {
    const id = await order();
    await pay(id);
    await told();
    const r = await one(sql`insert into refunds (agency_id, sub_account_id, order_id, amount, currency, source, status, requested_by, revoke_access) values (${agencyId}, ${sub}, ${id}, 50000, 'INR', 'app', 'processing', ${u.manager}, false) returning id`);
    expect((await told()).who).toEqual([]);
    await t.admin.execute(sql`update refunds set status = 'succeeded' where id = ${r}`);
    expect(await told()).toMatchObject({ who: ["client"], kinds: ["payment_refunded"], title: "Refunded: ₹500", body: "Sleep Better Course · Asha Rao" });
  });

  it("an invoice payment written down by hand", async () => {
    const doc = await as(u.client, (tx) => createDocument(tx, { agencyId, subAccountId: sub, userId: u.client }, { kind: "invoice", gstMode: "non_gst", title: "Website work", contactId: contact, lines: [{ name: "Website", qty: 1, unitPrice: 500_000, rate: 0 }] }));
    await as(u.client, (tx) => publishDocument(tx, sub, doc, "https://crm.example.test"));
    await t.admin.execute(sql`insert into billing_document_payments (agency_id, sub_account_id, document_id, amount, method, paid_at, created_by) values (${agencyId}, ${sub}, ${doc}, 200000, 'upi', now(), ${u.client})`);
    expect(await told()).toMatchObject({ who: ["manager"], kinds: ["payment_received"], title: "Payment received: ₹2,000", body: "Website work · Asha Rao", link: `/s/${sub}/payments/documents/${doc}` });
  });
});

describe("deals and tasks", () => {
  it("won by status or by moving to a Won stage, once; the deal's owner and the account's owner", async () => {
    const pipeline = await one(sql`insert into pipelines (agency_id, sub_account_id, name) values (${agencyId}, ${sub}, 'Sales') returning id`);
    const stage = (name: string, pos: number) => one(sql`insert into pipeline_stages (agency_id, sub_account_id, pipeline_id, name, position) values (${agencyId}, ${sub}, ${pipeline}, ${name}, ${pos}) returning id`);
    const [fresh, won] = [await stage("New", 0), await stage("Closed Won", 1)];
    const deal = () => one(sql`insert into opportunities (agency_id, sub_account_id, pipeline_id, stage_id, contact_id, title, value, currency, owner_user_id) values (${agencyId}, ${sub}, ${pipeline}, ${fresh}, ${contact}, 'Braces', 50000, 'INR', ${u.staff}) returning id`);
    const a = await deal();
    await t.admin.execute(sql`update opportunities set stage_id = ${won} where id = ${a}`);
    expect(await told()).toEqual({ who: ["client", "staff"], kinds: ["deal_won"], title: "Deal won: Braces", body: "₹50,000 · Asha Rao", link: `/s/${sub}/opportunities?deal=${a}` });
    await t.admin.execute(sql`update opportunities set status = 'won' where id = ${a}`);
    expect((await told()).who).toEqual([]);
    const b = await deal();
    await as(u.staff, (tx) => tx.execute(sql`update opportunities set status = 'won' where id = ${b}`));
    expect((await told()).who).toEqual(["client"]);
    const c = await deal();
    await t.admin.execute(sql`update opportunities set status = 'lost' where id = ${c}`);
    expect((await told()).who).toEqual([]);
  });

  it("a task given to someone, then when it's due: that person only, once per due time", async () => {
    const tick = () => runTeamAlerts((fn) => withService(t.admin, fn), { send: async () => undefined, origin: null });
    const id = await one(sql`insert into contact_tasks (agency_id, sub_account_id, contact_id, title, body, due_at, assigned_user_id) values (${agencyId}, ${sub}, ${contact}, 'Call back', '', now() + interval '2 days', ${u.staff}) returning id`);
    const link = `/s/${sub}/contacts/${contact}?tab=overview&task=${id}`;
    expect(await told()).toMatchObject({ who: ["staff"], kinds: ["task_assigned"], title: "New task: Call back", body: expect.stringMatching(/^Asha Rao · Due \w{3} \d/), link });
    await tick();
    expect((await told()).who).toEqual([]);
    await t.admin.execute(sql`update contact_tasks set due_at = now() - interval '2 minutes' where id = ${id}`);
    await tick();
    await tick();
    expect(await told()).toEqual({ who: ["staff"], kinds: ["task_due"], title: "Task due: Call back", body: "Asha Rao", link });
    await t.admin.execute(sql`update contact_tasks set status = 'done' where id = ${id}`);
    await tick();
    expect((await told()).who).toEqual([]);
    await as(u.staff, (tx) => tx.execute(sql`insert into contact_tasks (agency_id, sub_account_id, contact_id, title, body, assigned_user_id, created_by) values (${agencyId}, ${sub}, ${contact}, 'Mine', '', ${u.staff}, ${u.staff})`));
    expect((await told()).who).toEqual([]);
  });

  it("project tasks: one alert for a project filled in at once", async () => {
    const project = await one(sql`insert into projects (agency_id, sub_account_id, name) values (${agencyId}, ${sub}, 'Launch') returning id`);
    const phase = await one(sql`insert into project_phases (agency_id, sub_account_id, project_id, name, position) values (${agencyId}, ${sub}, ${project}, 'Start', 0) returning id`);
    for (const name of ["Kick-off call", "Brand kit"])
      await t.admin.execute(sql`insert into project_tasks (agency_id, sub_account_id, project_id, phase_id, name, position, owner, assignee_id) values (${agencyId}, ${sub}, ${project}, ${phase}, ${name}, 0, 'team', ${u.agencyOwner})`);
    expect(await told()).toEqual({ who: ["agencyOwner"], kinds: ["task_assigned"], title: "New task: Kick-off call", body: "Launch", link: `/s/${sub}/projects/${project}` });
  });

  it("contacts being merged, or a merge undone, tell nobody", async () => {
    const other = await one(sql`insert into contacts (agency_id, sub_account_id, first_name) values (${agencyId}, ${sub}, 'Asha again') returning id`);
    const id = await one(sql`insert into contact_tasks (agency_id, sub_account_id, contact_id, title, body, due_at, assigned_user_id) values (${agencyId}, ${sub}, ${other}, 'Send fees', '', now() - interval '1 minute', ${u.staff}) returning id`);
    const tick = () => runTeamAlerts((fn) => withService(t.admin, fn), { send: async () => undefined, origin: null });
    await told();
    await tick();
    // Keep the alert this time: it's what stops a second one.
    expect(await t.admin.execute(sql`select 1 from team_notifications where kind = 'task_due'`)).toHaveLength(1);
    await t.admin.execute(sql`update contact_tasks set contact_id = ${contact} where id = ${id}`);
    await tick();
    expect(await t.admin.execute(sql`select 1 from team_notifications`)).toHaveLength(1);
    await told();
    // An undo puts removed rows back.
    await t.admin.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.merging', 'on', true)`);
      await tx.execute(sql`insert into contact_tasks (agency_id, sub_account_id, contact_id, title, body, assigned_user_id) values (${agencyId}, ${sub}, ${contact}, 'Back again', '', ${u.staff})`);
    });
    expect((await told()).who).toEqual([]);
  });
});
