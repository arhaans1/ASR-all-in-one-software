import { orders, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  confirmOrder,
  connectPaymentAccount,
  createCoupon,
  createProduct,
  createAgency,
  createSubAccount,
  getProduct,
  getPublicProduct,
  productStock,
  quoteCheckout,
  setProductQuantity,
  setProductStock,
  startCheckout,
  updateProduct,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let jar: string; // ₹250 honey jar, up to 5 per order, 8 in stock
let course: string; // ₹999, always 1
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const buyer = { name: "Ravi Menon", email: "ravi@buyer.test", phone: "+919811112222" };
const ORIGIN = "https://crm.example.com";

let links = 0;
const amounts: number[] = [];
const titles: string[] = [];
const paid = new Set<string>();
const rzp = (async (url: string, init?: RequestInit) => {
  if (url.endsWith("/payment_links") && init?.method === "POST") {
    const body = JSON.parse(String(init.body)) as { amount: number; description?: string };
    amounts.push(body.amount);
    titles.push(body.description ?? "");
    const id = `plink_${++links}`;
    return Response.json({ id, short_url: `https://rzp.io/i/${id}` });
  }
  const id = url.match(/payment_links\/(plink_\d+)/)?.[1];
  if (id) return Response.json({ id, status: paid.has(id) ? "paid" : "created", payments: paid.has(id) ? [{ payment_id: `pay_${id}`, status: "captured" }] : null });
  return Response.json({ items: [] });
}) as unknown as typeof fetch;
const orderOf = async (id: string) => (await t.admin.select().from(orders).where(eq(orders.id, id)))[0]!;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Hill Honey" }));
  await as((tx) => connectPaymentAccount(tx, { agencyId, subAccountId, userId: owner }, { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1" }, async () => {}));
  const base = { description: null, currency: "INR" as const, provider: "razorpay" as const, tags: [], successMessage: null, redirectUrl: null };
  const scope = { agencyId, subAccountId };
  jar = await as((tx) => createProduct(tx, scope, { ...base, name: "Honey jar", price: 250, quantityMax: 5 }));
  course = await as((tx) => createProduct(tx, scope, { ...base, name: "Beekeeping course", price: 999 }));
  await as((tx) => setProductStock(tx, subAccountId, jar, { stockLimit: 8, showStockLeft: true }));
  await as((tx) => createCoupon(tx, { ...scope, userId: owner }, { code: "BEE10", kind: "percent", value: 10 }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("quantity at checkout", () => {
  it("shows the most a buyer can choose; products without it stay at 1", async () => {
    expect((await visitor((tx) => getPublicProduct(tx, jar)))!.quantityMax).toBe(5);
    expect((await visitor((tx) => getPublicProduct(tx, course)))!.quantityMax).toBeNull();
    expect((await as((tx) => getProduct(tx, subAccountId, jar)))!.quantityMax).toBe(5);
  });

  it("prices price × quantity with the coupon on the whole line; above the limit it's priced at the limit", async () => {
    expect(await visitor((tx) => quoteCheckout(tx, jar, { quantity: 3 }))).toMatchObject({ subtotal: 75000, amount: 75000, quantity: 3 });
    expect(await visitor((tx) => quoteCheckout(tx, jar, { quantity: 3, coupon: "bee10" }))).toMatchObject({ subtotal: 75000, discount: 7500, amount: 67500 });
    expect(await visitor((tx) => quoteCheckout(tx, jar, { quantity: 50 }))).toMatchObject({ amount: 125000, quantity: 5 });
    expect(await visitor((tx) => quoteCheckout(tx, course, { quantity: 2 }))).toMatchObject({ amount: 99900, quantity: 1 });
  });

  it("charges for the quantity, keeps it on the order and counts it against the stock", async () => {
    const { orderId } = await visitor((tx) => startCheckout(tx, jar, { ...buyer, quantity: 3, coupon: "BEE10" }, ORIGIN, rzp));
    expect(amounts.at(-1)).toBe(67500);
    const o = await orderOf(orderId);
    expect(o).toMatchObject({ quantity: 3, amount: 67500, subtotal: 75000, discount: 7500 });
    expect((o.taxLines as { name: string }[])[0]!.name).toBe("Honey jar × 3");
    paid.add(`plink_${links}`);
    expect(await visitor((tx) => confirmOrder(tx, orderId, rzp))).toMatchObject({ status: "paid" });
    expect(await visitor((tx) => productStock(tx, jar))).toMatchObject({ left: 5 });

    // More than the product allows, or than is left: refused before a payment link is made.
    const before = links;
    await expect(visitor((tx) => startCheckout(tx, jar, { ...buyer, quantity: 6 }, ORIGIN, rzp))).rejects.toThrow(/quantity isn't available/);
    await expect(visitor((tx) => startCheckout(tx, course, { ...buyer, quantity: 2 }, ORIGIN, rzp))).rejects.toThrow(/quantity isn't available/);
    await as((tx) => setProductStock(tx, subAccountId, jar, { stockLimit: 5, showStockLeft: true }));
    await expect(visitor((tx) => startCheckout(tx, jar, { ...buyer, quantity: 3 }, ORIGIN, rzp))).rejects.toThrow(/only 2 left/);
    expect(links).toBe(before);
    // Within what's left: fine.
    const two = await visitor((tx) => startCheckout(tx, jar, { ...buyer, quantity: 2 }, ORIGIN, rzp));
    expect((await orderOf(two.orderId)).quantity).toBe(2);
  });

  it("is for one-time products only; admins can change or remove it", async () => {
    await as((tx) => setProductQuantity(tx, subAccountId, jar, "10"));
    expect((await as((tx) => getProduct(tx, subAccountId, jar)))!.quantityMax).toBe(10);
    await as((tx) => setProductQuantity(tx, subAccountId, jar, ""));
    expect((await visitor((tx) => getPublicProduct(tx, jar)))!.quantityMax).toBeNull();
    await expect(as((tx) => setProductQuantity(tx, subAccountId, jar, 1))).rejects.toThrow(/At least 2/);

    const base = { description: null, currency: "INR" as const, provider: "razorpay" as const, tags: [], successMessage: null, redirectUrl: null };
    const plan = await as((tx) => createProduct(tx, { agencyId, subAccountId }, { ...base, name: "Honey club", price: 499, billing: "subscription", billingInterval: "month" }));
    await expect(as((tx) => setProductQuantity(tx, subAccountId, plan, 3))).rejects.toThrow(/one-time products only/);
    // Turning a product into a subscription clears it.
    await as((tx) => setProductQuantity(tx, subAccountId, course, 4));
    await as((tx) => updateProduct(tx, subAccountId, course, { ...base, name: "Beekeeping course", price: 999, billing: "subscription", billingInterval: "month" }));
    expect((await as((tx) => getProduct(tx, subAccountId, course)))!.quantityMax).toBeNull();
  });
});
