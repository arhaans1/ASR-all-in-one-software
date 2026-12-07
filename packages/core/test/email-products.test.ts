import { products, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, listProductsForEmail } from "../src";

let t: TestDb;
let owner: string;
let inboxUser: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  inboxUser = await t.createUser("inbox@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR Media", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other" }));
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId: inboxUser, role: "user", modules: ["conversations"] });
  await t.admin.insert(products).values([
    { agencyId, subAccountId, name: "Whitening kit", description: "At home, in a week.", amount: 199900 },
    { agencyId, subAccountId, name: "Care plan", amount: 49900, billing: "subscription", billingInterval: "month", billingIntervalCount: 1 },
    { agencyId, subAccountId, name: "Old offer", amount: 100, status: "archived" },
    { agencyId, subAccountId: otherSub, name: "Theirs", amount: 100 },
  ]);
});
afterAll(async () => {
  await t?.cleanup();
});

describe("products for the email designer's Product block", () => {
  it("lists the account's active products with the price as at checkout and the checkout path; RLS hides them from people without Payments", async () => {
    const list = await as(owner, (tx) => listProductsForEmail(tx, subAccountId));
    expect(list.map((p) => [p.name, p.price, p.description])).toEqual([
      ["Care plan", "₹499.00 / month", ""],
      ["Whitening kit", "₹1,999.00", "At home, in a week."],
    ]);
    expect(list[1]!.path).toBe(`/pay/${list[1]!.id}`);
    expect(await as(inboxUser, (tx) => listProductsForEmail(tx, subAccountId))).toEqual([]);
  });
});
