import { orders, products, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { agencyReport, clientReport, createAgency, createContact, createSubAccount, reportDays } from "../src";

let t: TestDb;
let owner: string;
let staff: string;
let agencyId: string;
let subA: string;
let subB: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subA = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic A" }));
  subB = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic B" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId: subA, agencyId, userId: staff, role: "user", modules: ["contacts", "reporting"] });
  const scope = { agencyId, subAccountId: subA, userId: owner };
  const c1 = await as(owner, (tx) => createContact(tx, scope, { firstName: "A", email: "a@example.com" }));
  await as(owner, (tx) => createContact(tx, scope, { firstName: "B", email: "b@example.com" }));
  await as(owner, (tx) => createContact(tx, { ...scope, subAccountId: subB }, { firstName: "C" }));
  const [p] = await t.admin.insert(products).values({ agencyId, subAccountId: subA, name: "Session", amount: 499900 }).returning();
  await t.admin.insert(orders).values({ id: "6f1d1b8e-4444-4c4c-9a9a-000000000004", agencyId, subAccountId: subA, productId: p!.id, productName: "Session", contactId: c1.id, amount: 499900, currency: "INR", provider: "razorpay", providerRef: "r1", status: "paid", paidAt: new Date() });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("reports", () => {
  it("summarises a client account over the chosen range, under the viewer's permissions", async () => {
    expect(reportDays("7")).toBe(7);
    expect(reportDays("365")).toBe(30);
    const r = await as(owner, (tx) => clientReport(tx, subA, 7));
    expect(r.kpis).toMatchObject({ newContacts: 2, ordersPaid: 1, revenue: { amount: 499900, currency: "INR" } });
    expect(r.leadsByDay).toHaveLength(7);
    expect(r.leadsByDay.at(-1)!.value).toBe(2);
    expect(r.revenueByDay.at(-1)!.value).toBe(499900);
    expect(r.sources).toEqual([{ source: "Added by the team", count: 2 }]);
    expect(r.pipeline!.stages.length).toBeGreaterThan(0);
    // A user without the Payments module sees contacts but no revenue.
    const s = await as(staff, (tx) => clientReport(tx, subA, 30));
    expect(s.kpis).toMatchObject({ newContacts: 2, ordersPaid: 0, revenue: null });
  });

  it("counts calendar days in the account's own time zone, the tiles matching the daily chart", async () => {
    const tz = "America/Los_Angeles";
    const laAgency = await as(owner, (tx) => createAgency(tx, { name: "ASR US", slug: "asr-us" }));
    const subC = await as(owner, (tx) => createSubAccount(tx, { agencyId: laAgency, name: "Clinic LA" }));
    await t.admin.execute(sql`update sub_accounts set timezone = ${tz} where id = ${subC}`);
    const scope = { agencyId: laAgency, subAccountId: subC, userId: owner };
    const at = async (name: string, when: ReturnType<typeof sql>) => {
      const c = await as(owner, (tx) => createContact(tx, scope, { firstName: name }));
      await t.admin.execute(sql`update contacts set created_at = ${when} where id = ${c.id}`);
    };
    const firstDay = sql`((now() at time zone ${tz})::date - 6)::timestamp at time zone ${tz}`;
    await at("Just inside", sql`${firstDay} + interval '1 minute'`);
    await at("Just before", sql`${firstDay} - interval '1 minute'`);
    await at("Today", sql`now()`);
    const r = await as(owner, (tx) => clientReport(tx, subC, 7));
    const [{ today }] = (await t.admin.execute(sql`select to_char((now() at time zone ${tz})::date, 'YYYY-MM-DD') as today`)) as unknown as [{ today: string }];
    expect(r.leadsByDay.at(-1)!.day).toBe(today);
    expect(r.leadsByDay[0]!.value).toBe(1);
    expect(r.kpis.newContacts).toBe(2);
    expect(r.leadsByDay.reduce((sum, d) => sum + d.value, 0)).toBe(r.kpis.newContacts);
    expect(r.previous.newContacts).toBe(1);
  });

  it("compares client accounts for the agency (only those the viewer can see)", async () => {
    const rows = await as(owner, (tx) => agencyReport(tx, agencyId, 30));
    expect(rows.map((r) => [r.name, r.newContacts, r.ordersPaid, r.revenue])).toEqual([["Clinic A", 2, 1, 499900], ["Clinic B", 1, 0, 0]]);
    expect((await as(staff, (tx) => agencyReport(tx, agencyId, 30))).map((r) => r.name)).toEqual(["Clinic A"]);
  });
});
