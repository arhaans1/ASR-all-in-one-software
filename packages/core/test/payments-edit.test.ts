import { withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  connectPaymentAccount,
  createAgency,
  createProduct,
  createSubAccount,
  getProduct,
  setOrderBump,
  setPaymentOptions,
  setProductStock,
  updateProductDetails,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

// docs/PAYMENTS.md "Editing a product".
let t: TestDb;
let owner: string;
let stranger: string;
let agencyId: string;
let subAccountId: string;
let call: string; // ₹999 one-time, 5 seats, GST
let workbook: string; // ₹199, the call's order bump
let membership: string; // ₹499 a month
let deposit: string; // ₹299, a payment option of the membership
const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);
const base = { description: null, currency: "INR" as const, provider: "razorpay" as const, tags: [], successMessage: null, redirectUrl: null };
const details = { ...base, name: "Strategy call", price: 1499 };

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  stranger = await t.createUser("stranger@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Calls Co" }));
  await as((tx) => connectPaymentAccount(tx, { agencyId, subAccountId, userId: owner }, { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1" }, async () => {}));
  call = await as((tx) => createProduct(tx, { agencyId, subAccountId }, { ...base, name: "Starter call", price: 999, gstApplicable: true, gstInclusive: false }));
  await as((tx) => setProductStock(tx, subAccountId, call, { stockLimit: "5", showStockLeft: true }));
  workbook = await as((tx) => createProduct(tx, { agencyId, subAccountId }, { ...base, name: "Workbook", price: 199 }));
  await as((tx) => setOrderBump(tx, subAccountId, call, { bumpProductId: workbook }));
  membership = await as((tx) =>
    createProduct(tx, { agencyId, subAccountId }, { ...base, name: "Membership", price: 499, billing: "subscription", billingInterval: "month", billingIntervalCount: 1, trialDays: 7 }),
  );
  deposit = await as((tx) => createProduct(tx, { agencyId, subAccountId }, { ...base, name: "Deposit", price: 299 }));
  await as((tx) => setPaymentOptions(tx, subAccountId, membership, { label: "Monthly", options: [{ productId: deposit, label: "Deposit" }] }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("updateProductDetails", () => {
  it("changes name, description, price, tags and after-paying, and keeps everything else", async () => {
    await as((tx) =>
      updateProductDetails(tx, subAccountId, call, {
        ...details,
        description: "A 45-minute call.",
        tags: ["vip"],
        successMessage: "See you on the call!",
        redirectUrl: null,
      }),
    );
    const p = await as((tx) => getProduct(tx, subAccountId, call));
    expect(p).toMatchObject({
      name: "Strategy call",
      description: "A 45-minute call.",
      amount: 149900,
      tags: ["vip"],
      successMessage: "See you on the call!",
      // Untouched: billing, GST, stock and the order bump.
      billing: "one_time",
      gstApplicable: true,
      gstInclusive: false,
      stockLimit: 5,
      showStockLeft: true,
      bumpProductId: workbook,
    });
  });

  it("refuses a bad redirect and a price under 1", async () => {
    await expect(as((tx) => updateProductDetails(tx, subAccountId, call, { ...details, redirectUrl: "javascript:alert(1)" }))).rejects.toThrow(/https:\/\//);
    await expect(as((tx) => updateProductDetails(tx, subAccountId, call, { ...details, price: 0 }))).rejects.toThrow(/at least 1/);
  });

  it("keeps GST products in INR", async () => {
    await expect(as((tx) => updateProductDetails(tx, subAccountId, call, { ...details, currency: "USD", provider: "stripe" }))).rejects.toThrow(/INR/);
  });

  it("keeps subscriptions on Razorpay or Stripe, and a new price clears the cached Razorpay plan", async () => {
    await expect(as((tx) => updateProductDetails(tx, subAccountId, membership, { ...base, name: "Membership", price: 499, provider: "payu" }))).rejects.toThrow(/one-time payments only/);
    await t.admin.execute(sql`update products set razorpay_plan_id = 'plan_x', razorpay_plan_key = 'k' where id = ${membership}`);
    const id = membership;
    await as((tx) => updateProductDetails(tx, subAccountId, id, { ...base, name: "Membership", price: 599 }));
    const p = await as((tx) => getProduct(tx, subAccountId, id));
    expect(p).toMatchObject({ amount: 59900, billing: "subscription", billingInterval: "month", trialDays: 7, razorpayPlanId: null });
  });

  it("linked offers keep their currency and gateway", async () => {
    // The workbook is the call's order bump.
    await expect(as((tx) => updateProductDetails(tx, subAccountId, workbook, { ...base, name: "Workbook", price: 199, provider: "stripe" }))).rejects.toThrow(/"Strategy call" offers this product/);
    // The call has an order bump.
    await expect(as((tx) => updateProductDetails(tx, subAccountId, call, { ...details, provider: "stripe" }))).rejects.toThrow(/Remove them first/);
    // The deposit is a payment option of the membership.
    await expect(as((tx) => updateProductDetails(tx, subAccountId, deposit, { ...base, name: "Deposit", price: 299, currency: "USD", provider: "stripe" }))).rejects.toThrow(/"Membership" offers this product/);
    // Renaming or repricing a linked product is fine.
    await as((tx) => updateProductDetails(tx, subAccountId, workbook, { ...base, name: "Call workbook", price: 249 }));
    expect((await as((tx) => getProduct(tx, subAccountId, workbook)))?.amount).toBe(24900);
  });

  it("someone outside the account can't see or change it", async () => {
    await expect(as((tx) => updateProductDetails(tx, subAccountId, call, { ...details, name: "Hijacked" }), stranger)).rejects.toThrow(/No product/);
    expect((await as((tx) => getProduct(tx, subAccountId, call)))?.name).toBe("Strategy call");
  });
});
