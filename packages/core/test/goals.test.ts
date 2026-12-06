import { goals, opportunities, orders, pipelineStages, pipelines, products, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createGoal, createSubAccount, deleteGoal, getGoal, listGoals, setGoalStatus, updateGoal } from "../src";

let t: TestDb;
let owner: string;
let staff: string;
let agencyId: string;
let sub: string;
let otherSub: string;
let productId: string;
let contactId: string;
let pipelineId: string;
let stageId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = () => ({ agencyId, subAccountId: sub, userId: owner });
const order = (amount: number, paidAt: Date | ReturnType<typeof sql>, extra: Partial<typeof orders.$inferInsert> = {}) =>
  t.admin.insert(orders).values({
    id: randomUUID(), agencyId, subAccountId: sub, productId, productName: "Course", contactId, amount, currency: "INR", provider: "razorpay",
    providerRef: `r${Math.random()}`, status: "paid", paidAt: paidAt as Date, ...extra,
  });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  sub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Coach" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId: sub, agencyId, userId: staff, role: "user", modules: ["reporting", "contacts"] });
  contactId = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Asha", email: "asha@example.com" }))).id;
  const [p] = await t.admin.insert(products).values({ agencyId, subAccountId: sub, name: "Course", amount: 69900 }).returning();
  productId = p!.id;
  const [pipe] = await t.admin.insert(pipelines).values({ agencyId, subAccountId: sub, name: "Calls" }).returning();
  pipelineId = pipe!.id;
  const [st] = await t.admin.insert(pipelineStages).values({ agencyId, subAccountId: sub, pipelineId, name: "New", position: 0 }).returning();
  stageId = st!.id;
});
afterAll(async () => {
  await t?.cleanup();
});

describe("goals", () => {
  it("revenue this month: paid orders in the account's month, less refunds, in rupees", async () => {
    const id = await as(owner, (tx) => createGoal(tx, scope(), { name: "Revenue", metric: "revenue", target: 10000, period: "month" }));
    await order(69900, new Date());
    await order(69900, new Date(), { refundedAmount: 19900 });
    await order(500000, sql`now() - interval '3 months'`); // an earlier month
    await order(70000, new Date(), { currency: "USD" }); // another currency
    const [g] = await as(owner, (tx) => listGoals(tx, sub));
    expect(g).toMatchObject({ id, name: "Revenue", metric: "revenue", money: true, target: 10000, currency: "INR", period: "month" });
    expect(g!.progress.value).toBe(1199);
    expect(g!.progress.percent).toBe(12);
    const [{ first }] = (await t.admin.execute(sql`select to_char(date_trunc('month', now() at time zone 'Asia/Kolkata'), 'YYYY-MM-DD') as first`)) as unknown as [{ first: string }];
    expect(g!.progress.from).toBe(first);
    expect(["on_track", "behind"]).toContain(g!.progress.state);
  });

  it("counts sales of one product, and marks a goal done when reached", async () => {
    await as(owner, (tx) => createGoal(tx, scope(), { name: "Course sales", metric: "orders_paid", target: 3, period: "week", filter: { productId } }));
    const g = (await as(owner, (tx) => listGoals(tx, sub))).find((x) => x.name === "Course sales")!;
    expect(g.progress.value).toBe(3); // sales in any currency
    expect(g.progress.state).toBe("done");
    expect(g.filter).toEqual({ productId });
  });

  it("deals won counts by the time each deal was won; reopening clears it", async () => {
    const [o] = await t.admin.insert(opportunities).values({ agencyId, subAccountId: sub, pipelineId, stageId, contactId, title: "Call", value: "25000" }).returning();
    expect(o!.wonAt).toBeNull();
    await t.admin.update(opportunities).set({ status: "won" }).where(eq(opportunities.id, o!.id));
    const [won] = await t.admin.select().from(opportunities).where(eq(opportunities.id, o!.id));
    expect(won!.wonAt).toBeInstanceOf(Date);
    // Editing a won deal keeps its time; it can't be set by hand.
    await t.admin.update(opportunities).set({ title: "Call (paid)", wonAt: new Date("2020-01-01") }).where(eq(opportunities.id, o!.id));
    expect((await t.admin.select().from(opportunities).where(eq(opportunities.id, o!.id)))[0]!.wonAt).toEqual(won!.wonAt);

    await as(owner, (tx) => createGoal(tx, scope(), { name: "Deals", metric: "deals_won", target: 4, period: "quarter", filter: { pipelineId } }));
    await as(owner, (tx) => createGoal(tx, scope(), { name: "Deal value", metric: "deal_value_won", target: 100000, period: "year" }));
    let list = await as(owner, (tx) => listGoals(tx, sub));
    expect(list.find((x) => x.name === "Deals")!.progress.value).toBe(1);
    expect(list.find((x) => x.name === "Deal value")!.progress.value).toBe(25000);

    await t.admin.update(opportunities).set({ status: "open" }).where(eq(opportunities.id, o!.id));
    expect((await t.admin.select().from(opportunities).where(eq(opportunities.id, o!.id)))[0]!.wonAt).toBeNull();
    list = await as(owner, (tx) => listGoals(tx, sub));
    expect(list.find((x) => x.name === "Deals")!.progress.value).toBe(0);
  });

  it("custom dates: counts only inside them, and says when the period has ended", async () => {
    const id = await as(owner, (tx) => createGoal(tx, scope(), { name: "Launch leads", metric: "new_contacts", target: 50, period: "custom", startsOn: "2020-01-01", endsOn: "2020-01-31" }));
    const g = (await as(owner, (tx) => listGoals(tx, sub))).find((x) => x.id === id)!;
    expect(g.progress).toMatchObject({ value: 0, from: "2020-01-01", to: "2020-01-31", state: "ended" });
    await as(owner, (tx) => updateGoal(tx, sub, id, { period: "month" }));
    const after = (await as(owner, (tx) => getGoal(tx, sub, id)))!;
    expect(after).toMatchObject({ period: "month", startsOn: null, endsOn: null, target: 50 });
    expect((await as(owner, (tx) => listGoals(tx, sub))).find((x) => x.id === id)!.progress.value).toBe(1);
  });

  it("checks what's given: dates, whole numbers, filters that fit the metric, unique names", async () => {
    const bad = async (input: Parameters<typeof createGoal>[2]) => as(owner, (tx) => createGoal(tx, scope(), input)).then(() => "ok", (e: Error) => e.message);
    expect(await bad({ name: "X", metric: "new_contacts", target: 10, period: "custom" })).toMatch(/start and an end date/);
    expect(await bad({ name: "X", metric: "new_contacts", target: 10.5 })).toMatch(/whole number/);
    expect(await bad({ name: "X", metric: "new_contacts", target: 10, filter: { productId } })).toMatch(/can't be narrowed/);
    expect(await bad({ name: "Revenue", metric: "new_contacts", target: 10 })).toMatch(/already a goal with that name/);
    expect(await bad({ name: "X", metric: "new_contacts", target: 0 })).toMatch(/more than 0/);
    const id = (await as(owner, (tx) => listGoals(tx, sub))).find((g) => g.name === "Revenue")!.id;
    expect(await as(owner, (tx) => updateGoal(tx, sub, id, { metric: "new_contacts" })).then(() => "ok", (e: Error) => e.message)).toMatch(/new target too/);
  });

  it("team members with Reporting see goals but can't change them; other accounts see nothing", async () => {
    expect((await as(staff, (tx) => listGoals(tx, sub))).length).toBeGreaterThan(0);
    const id = (await as(owner, (tx) => listGoals(tx, sub)))[0]!.id;
    await expect(as(staff, (tx) => createGoal(tx, { ...scope(), userId: staff }, { name: "Mine", metric: "new_contacts", target: 5 }))).rejects.toThrow("Only admins can change goals.");
    await expect(as(staff, (tx) => updateGoal(tx, sub, id, { target: 1 }))).rejects.toThrow();
    await expect(as(staff, (tx) => deleteGoal(tx, sub, id))).rejects.toThrow();
    expect(await as(owner, (tx) => listGoals(tx, otherSub))).toEqual([]);
    // Archived goals leave the list unless asked for.
    await as(owner, (tx) => setGoalStatus(tx, sub, id, "archived"));
    expect((await as(owner, (tx) => listGoals(tx, sub))).some((g) => g.id === id)).toBe(false);
    expect((await as(owner, (tx) => listGoals(tx, sub, { archived: true }))).find((g) => g.id === id)!.status).toBe("archived");
    await as(owner, (tx) => deleteGoal(tx, sub, id));
    expect(await t.admin.select().from(goals).where(eq(goals.id, id))).toEqual([]);
  });
});
