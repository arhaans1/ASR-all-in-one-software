import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withUser, type UserTx } from "../src/client";
import { billingDocuments, contacts, opportunities, orders, pipelines, pipelineStages, subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/** Lifecycle stage (migration 1251, docs/CONTACTS.md "Lifecycle stage"): set from payments and deals, never by hand. */
let t: TestDb;
const u = {} as Record<"owner" | "contactsOnly" | "outsider", string>;
let agencyId: string;
let subId: string;
let pipelineId: string;
let stageId: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const monthsAgo = (m: number) => new Date(Date.now() - m * 30.5 * 86_400_000);

async function contact(name: string): Promise<string> {
  const [row] = await t.admin.insert(contacts).values({ agencyId, subAccountId: subId, firstName: name }).returning({ id: contacts.id });
  return row!.id;
}
async function order(contactId: string, values: Partial<typeof orders.$inferInsert> = {}) {
  await t.admin.insert(orders).values({
    id: randomUUID(), agencyId, subAccountId: subId, contactId, productName: "Consult", amount: 249900, currency: "INR",
    provider: "razorpay", providerRef: `ref_${Math.random()}`, status: "paid", paidAt: new Date(), ...values,
  });
}
async function deal(contactId: string, values: Partial<typeof opportunities.$inferInsert> = {}) {
  await t.admin.insert(opportunities).values({ agencyId, subAccountId: subId, pipelineId, stageId, contactId, title: "Braces", value: "5000", ...values });
}
const stage = (userId: string, contactId: string) =>
  as(userId, async (tx) => (await tx.execute<{ s: string | null }>(sql`select app.contact_stage(${subId}, ${contactId}) as s`))[0]!.s);
const details = (userId: string, contactId: string) =>
  as(userId, async (tx) => (await tx.execute<{ stage: string; basis: string | null; amount: string | null; currency: string | null; label: string | null }>(sql`select * from app.contact_lifecycle(${contactId})`))[0]);

beforeAll(async () => {
  t = await createTestDb();
  u.owner = await t.createUser("owner@example.com");
  u.contactsOnly = await t.createUser("contacts@example.com");
  u.outsider = await t.createUser("outsider@example.com");
  agencyId = await as(u.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'agency') as id`))[0]!.id);
  await as(u.outsider, (tx) => tx.execute(sql`select app.create_agency('Other', 'other') as id`));
  subId = await as(u.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name: "Client" }).returning())[0]!.id);
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: subId, userId: u.contactsOnly, role: "user", modules: ["contacts"] });
  const [p] = await t.admin.insert(pipelines).values({ agencyId, subAccountId: subId, name: "Sales" }).returning();
  pipelineId = p!.id;
  const [s] = await t.admin.insert(pipelineStages).values({ agencyId, subAccountId: subId, pipelineId, name: "New" }).returning();
  stageId = s!.id;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("contact lifecycle stage", () => {
  it("is lead with nothing, prospect with an open deal", async () => {
    const c = await contact("Lead");
    expect(await stage(u.owner, c)).toBe("lead");
    await deal(c);
    expect(await stage(u.owner, c)).toBe("prospect");
    expect((await details(u.owner, c))?.basis).toBe("deal_open");
  });

  it("is customer after a payment in the last 12 months, past customer after an older one", async () => {
    const c = await contact("Buyer");
    await deal(c);
    await order(c, { paidAt: monthsAgo(14) });
    expect(await stage(u.owner, c)).toBe("past_customer");
    await order(c, { paidAt: monthsAgo(2) });
    expect(await stage(u.owner, c)).toBe("customer");
    const d = await details(u.owner, c);
    expect(d).toMatchObject({ stage: "customer", basis: "payment", currency: "INR" });
    expect(Number(d!.amount)).toBe(249900);
  });

  it("doesn't count refunded, free or pending orders", async () => {
    const c = await contact("Refunded");
    await order(c, { status: "refunded", refundedAmount: 249900 });
    await order(c, { amount: 0 });
    await order(c, { status: "pending", paidAt: null });
    expect(await stage(u.owner, c)).toBe("lead");
  });

  it("counts a won deal and a payment on an invoice", async () => {
    const won = await contact("Won");
    await deal(won, { status: "won" });
    await t.admin.execute(sql`update public.opportunities set won_at = now() - interval '20 days' where contact_id = ${won}`);
    expect(await stage(u.owner, won)).toBe("customer");
    expect((await details(u.owner, won))?.label).toBe("Braces");

    const inv = await contact("Invoice");
    const [doc] = await t.admin
      .insert(billingDocuments)
      .values({ agencyId, subAccountId: subId, kind: "invoice", number: "INV-1", contactId: inv, status: "sent", total: 100000 })
      .returning();
    expect(await stage(u.owner, inv)).toBe("lead");
    await t.admin.execute(sql`update public.billing_documents set status = 'paid', paid_at = now() where id = ${doc!.id}`);
    expect(await stage(u.owner, inv)).toBe("customer");
    await t.admin.execute(sql`update public.billing_documents set status = 'void' where id = ${doc!.id}`);
    expect(await stage(u.owner, inv)).toBe("lead");
  });

  it("hides amounts and deal names from people without that module, and everything from outsiders", async () => {
    const c = await contact("Private");
    await order(c);
    expect(await stage(u.contactsOnly, c)).toBe("customer");
    const d = await details(u.contactsOnly, c);
    expect(d).toMatchObject({ stage: "customer", basis: "payment", amount: null, currency: null, label: null });

    expect(await stage(u.outsider, c)).toBeNull();
    expect(await details(u.outsider, c)).toBeUndefined();
    // Not callable directly: it has no guard.
    await expect(as(u.owner, (tx) => tx.execute(sql`select * from app.lifecycle_of(${subId}, ${c})`))).rejects.toThrow();
  });

  it("filters the contacts list by stage", async () => {
    const rows = await as(u.owner, (tx) =>
      tx.execute<{ first_name: string }>(sql`select first_name from public.contacts where sub_account_id = ${subId} and app.contact_stage(sub_account_id, id) = 'past_customer'`),
    );
    expect(rows.map((r) => r.first_name)).toEqual([]);
    const customers = await as(u.owner, (tx) =>
      tx.execute<{ first_name: string }>(sql`select first_name from public.contacts where sub_account_id = ${subId} and app.contact_stage(sub_account_id, id) = 'customer' order by first_name`),
    );
    expect(customers.map((r) => r.first_name)).toEqual(["Buyer", "Private", "Won"]);
  });
});
