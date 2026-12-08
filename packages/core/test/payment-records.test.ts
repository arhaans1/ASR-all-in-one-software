import { orders, refunds, subscriptions, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, getOrderInAccount, getRefundInAccount, getSubscriptionInAccount } from "../src";

let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let subA: string;
let subB: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  await t.admin.execute(sql`update agencies set plan = 'starter' where id = ${agencyId}`);
  subA = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  subB = await as((tx) => createSubAccount(tx, { agencyId, name: "Other" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("payment record lookups", () => {
  it("find a record only in its own account, and nothing for outsiders or bad ids", async () => {
    const [o] = await t.admin.insert(orders).values({ id: randomUUID(), agencyId, subAccountId: subA, productName: "Course", amount: 69900, currency: "INR", provider: "razorpay", providerRef: "ord_1", status: "paid" } as never).returning({ id: orders.id });
    const [s] = await t.admin.insert(subscriptions).values({ id: randomUUID(), agencyId, subAccountId: subA, productName: "Club", provider: "razorpay", providerRef: "sub_1", billing: "subscription", status: "active", amount: 99900, currency: "INR", interval: "month", intervalCount: 1 } as never).returning({ id: subscriptions.id });
    const [r] = await t.admin.insert(refunds).values({ id: randomUUID(), agencyId, subAccountId: subA, orderId: o!.id, amount: 1000, currency: "INR", status: "succeeded" } as never).returning({ id: refunds.id });

    expect((await as((tx) => getOrderInAccount(tx, subA, o!.id)))?.id).toBe(o!.id);
    expect((await as((tx) => getSubscriptionInAccount(tx, subA, s!.id)))?.id).toBe(s!.id);
    expect((await as((tx) => getRefundInAccount(tx, subA, r!.id)))?.id).toBe(r!.id);

    expect(await as((tx) => getOrderInAccount(tx, subB, o!.id))).toBeNull();
    expect(await as((tx) => getSubscriptionInAccount(tx, subB, s!.id))).toBeNull();
    expect(await as((tx) => getRefundInAccount(tx, subB, r!.id))).toBeNull();
    expect(await as((tx) => getSubscriptionInAccount(tx, subA, s!.id), outsider)).toBeNull();
    expect(await as((tx) => getOrderInAccount(tx, subA, "not-a-uuid"))).toBeNull();
  });
});
