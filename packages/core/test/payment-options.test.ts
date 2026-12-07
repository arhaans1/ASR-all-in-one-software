import { withService, withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { checkoutPaymentOptions, connectPaymentAccount, createAgency, createProduct, createSubAccount, getProduct, setPaymentOptions, setProductStatus } from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
let full: string; // ₹9,999 one-time
let plan: string; // 3 × ₹3,499 instalments
let monthly: string; // ₹999 / month subscription with a 7-day trial
let usd: string; // $99 one-time
let elsewhere: string; // a product of another client account
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Coach Co" }));
  otherSub = await as((tx) => createSubAccount(tx, { agencyId, name: "Other Co" }));
  await as((tx) => connectPaymentAccount(tx, { agencyId, subAccountId, userId: owner }, { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1" }, async () => {}));
  const base = { description: null, currency: "INR" as const, provider: "razorpay" as const, tags: [], successMessage: null, redirectUrl: null };
  const scope = { agencyId, subAccountId };
  full = await as((tx) => createProduct(tx, scope, { ...base, name: "Mastery programme", price: 9999 }));
  plan = await as((tx) => createProduct(tx, scope, { ...base, name: "Mastery (3 payments)", price: 3499, billing: "instalments", billingInterval: "month", billingIntervalCount: 1, instalmentCount: 3 }));
  monthly = await as((tx) => createProduct(tx, scope, { ...base, name: "Mastery monthly", price: 999, billing: "subscription", billingInterval: "month", billingIntervalCount: 1, trialDays: 7 }));
  usd = await as((tx) => createProduct(tx, scope, { ...base, name: "Mastery (USD)", price: 99, currency: "USD" }));
  elsewhere = await as((tx) => createProduct(tx, { agencyId, subAccountId: otherSub }, { ...base, name: "Other", price: 100 }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("payment options", () => {
  it("saves choices, checks them, and shows them on the main product's checkout and its options' checkouts", async () => {
    await as((tx) => setPaymentOptions(tx, subAccountId, full, { label: "Pay in full", options: [{ productId: plan, label: "3 monthly payments" }, { productId: monthly }] }));
    expect((await as((tx) => getProduct(tx, subAccountId, full)))!.paymentOptions).toEqual({ label: "Pay in full", options: [{ productId: plan, label: "3 monthly payments" }, { productId: monthly, label: "" }] });

    const onMain = await visitor((tx) => checkoutPaymentOptions(tx, full, full));
    expect(onMain.map((c) => [c.label, c.current])).toEqual([["Pay in full", true], ["3 monthly payments", false], ["Mastery monthly", false]]);
    expect(onMain[1]!.price).toMatch(/3,499/);
    expect(onMain[2]!.price).toMatch(/^7-day free trial, then /);

    // Switching to a choice (?from=<main>) keeps the same list, with that one picked.
    expect((await visitor((tx) => checkoutPaymentOptions(tx, full, plan))).map((c) => c.current)).toEqual([false, true, false]);
    // A product that isn't among them, or the option's own page without ?from, shows no choices.
    expect(await visitor((tx) => checkoutPaymentOptions(tx, full, usd))).toEqual([]);
    expect(await visitor((tx) => checkoutPaymentOptions(tx, plan, plan))).toEqual([]);
    expect(await visitor((tx) => checkoutPaymentOptions(tx, "not-a-uuid", plan))).toEqual([]);
  });

  it("refuses itself, repeats, other currencies, archived products and other accounts' products", async () => {
    const set = (options: { productId: string; label?: string }[]) => as((tx) => setPaymentOptions(tx, subAccountId, full, { label: "", options }));
    await expect(set([{ productId: full }])).rejects.toThrow(/already the first choice/);
    await expect(set([{ productId: plan }, { productId: plan }])).rejects.toThrow(/only once/);
    await expect(set([{ productId: usd }])).rejects.toThrow(/same currency/);
    await expect(set([{ productId: elsewhere }])).rejects.toThrow(/isn't in this client account/);
    await expect(set([{ productId: plan }, { productId: monthly }, { productId: plan }, { productId: monthly }])).rejects.toThrow();
    await expect(set([{ productId: plan, label: "x".repeat(41) }])).rejects.toThrow(/40 characters/);
  });

  it("drops a choice that gets archived, and shows nothing once only one is left; empty options remove them", async () => {
    await as((tx) => setPaymentOptions(tx, subAccountId, full, { label: "", options: [{ productId: plan }, { productId: monthly }] }));
    await as((tx) => setProductStatus(tx, subAccountId, monthly, "archived"));
    expect((await visitor((tx) => checkoutPaymentOptions(tx, full, full))).map((c) => c.label)).toEqual(["Mastery programme", "Mastery (3 payments)"]);
    await expect(as((tx) => setPaymentOptions(tx, subAccountId, full, { label: "", options: [{ productId: monthly }] }))).rejects.toThrow(/archived/);
    await as((tx) => setProductStatus(tx, subAccountId, plan, "archived"));
    expect(await visitor((tx) => checkoutPaymentOptions(tx, full, full))).toEqual([]);

    await as((tx) => setProductStatus(tx, subAccountId, plan, "active"));
    expect(await as((tx) => setPaymentOptions(tx, subAccountId, full, { label: "Pay in full", options: [] }))).toBeNull();
    expect((await as((tx) => getProduct(tx, subAccountId, full)))!.paymentOptions).toBeNull();
    expect(await as((tx) => setPaymentOptions(tx, subAccountId, full, null))).toBeNull();
  });
});
