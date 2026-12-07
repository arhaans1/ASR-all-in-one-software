import { withService, withUser, type UserTx } from "@asr/db";
import { randomBytes, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  confirmOrder,
  connectPaymentAccount,
  createAgency,
  createProduct,
  createSubAccount,
  getPublicProduct,
  listProducts,
  setOrderBump,
  setProductStock,
  startCheckout,
  updateProduct,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let seats: string; // ₹999 cohort, 2 seats
let workbook: string; // ₹199 order bump, 1 copy
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const buyer = (email: string) => ({ name: "Asha Iyer", email, phone: "" });

let links = 0;
const paid = new Set<string>();
const rzp = (async (url: string, init?: RequestInit) => {
  if (url.endsWith("/payment_links") && init?.method === "POST") {
    const id = `plink_${++links}`;
    return Response.json({ id, short_url: `https://rzp.io/i/${id}` });
  }
  const id = url.match(/payment_links\/(plink_\d+)/)?.[1];
  if (id) return Response.json({ id, status: paid.has(id) ? "paid" : "created", payments: paid.has(id) ? [{ payment_id: `pay_${id}`, status: "captured" }] : null });
  return Response.json({ items: [] });
}) as unknown as typeof fetch;

/** Starts a checkout and pays it at the (fake) provider. */
async function buy(productId: string, email: string, bump = false) {
  const { orderId } = await visitor((tx) => startCheckout(tx, productId, { ...buyer(email), bump }, "https://app.test", rzp));
  paid.add(`plink_${links}`);
  expect(await visitor((tx) => confirmOrder(tx, orderId, rzp))).toMatchObject({ status: "paid" });
  return orderId;
}
const stockOf = async (id: string) => (await visitor((tx) => getPublicProduct(tx, id)))!.stock;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Cohort Co" }));
  await as((tx) => connectPaymentAccount(tx, { agencyId, subAccountId, userId: owner }, { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1" }, async () => {}));
  const base = { description: null, currency: "INR" as const, provider: "razorpay" as const, tags: [], successMessage: null, redirectUrl: null };
  seats = await as((tx) => createProduct(tx, { agencyId, subAccountId }, { ...base, name: "Cohort seat", price: 999, stockLimit: 2, showStockLeft: true }));
  workbook = await as((tx) => createProduct(tx, { agencyId, subAccountId }, { ...base, name: "Workbook", price: 199 }));
  await as((tx) => setProductStock(tx, subAccountId, workbook, { stockLimit: "1", showStockLeft: false }));
  await as((tx) => setOrderBump(tx, subAccountId, seats, { bumpProductId: workbook }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("limited stock", () => {
  it("counts paid orders (bumps included), then shows Sold out and refuses checkouts; a refund frees a place", async () => {
    expect(await stockOf(seats)).toEqual({ limit: 2, left: 2, soldOut: false, showLeft: true });
    expect((await visitor((tx) => getPublicProduct(tx, seats)))!.bump?.productId).toBe(workbook);

    // A started, unpaid checkout holds nothing.
    await visitor((tx) => startCheckout(tx, seats, buyer("browsing@buyer.test"), "https://app.test", rzp));
    expect((await stockOf(seats))!.left).toBe(2);

    const first = await buy(seats, "one@buyer.test", true);
    expect((await stockOf(seats))!.left).toBe(1);
    expect(await stockOf(workbook)).toEqual({ limit: 1, left: 0, soldOut: true, showLeft: false });
    // The sold-out add-on isn't offered any more, and can't be forced in.
    expect((await visitor((tx) => getPublicProduct(tx, seats)))!.bump).toBeNull();
    await expect(visitor((tx) => startCheckout(tx, seats, { ...buyer("two@buyer.test"), bump: true }, "https://app.test", rzp))).rejects.toThrow("Sorry, the add-on is sold out");
    await expect(visitor((tx) => startCheckout(tx, workbook, buyer("two@buyer.test"), "https://app.test", rzp))).rejects.toThrow("Sorry, this is sold out.");

    await buy(seats, "two@buyer.test");
    expect(await stockOf(seats)).toEqual({ limit: 2, left: 0, soldOut: true, showLeft: true });
    await expect(visitor((tx) => startCheckout(tx, seats, buyer("three@buyer.test"), "https://app.test", rzp))).rejects.toThrow("Sorry, this is sold out.");
    // The database refuses it too.
    await expect(
      visitor((tx) => tx.execute(sql`select app.create_checkout_order(${randomUUID()}, ${seats}, 'x', '{"name":"x","email":"x@y.z"}'::jsonb, false, null, 99900)`)),
    ).rejects.toMatchObject({ cause: { message: "sorry, this is sold out" } });

    // The team sees it on Payments.
    const rows = await as((tx) => listProducts(tx, subAccountId));
    expect(rows.find((r) => r.id === seats)).toMatchObject({ stockLimit: 2, showStockLeft: true, stockSold: 2 });
    expect(rows.find((r) => r.id === workbook)).toMatchObject({ stockLimit: 1, stockSold: 1 });

    // A refunded order frees its place (and the bump's).
    await t.admin.execute(sql`update orders set status = 'refunded', refunded_amount = amount where id = ${first}`);
    expect((await stockOf(seats))!.left).toBe(1);
    expect((await stockOf(workbook))!.left).toBe(1);

    // Raising the limit opens it again; clearing it removes the limit.
    await as((tx) => setProductStock(tx, subAccountId, seats, { stockLimit: "", showStockLeft: true }));
    expect(await stockOf(seats)).toBeNull();
    const [row] = await t.admin.execute<{ show_stock_left: boolean }>(sql`select show_stock_left from products where id = ${seats}`);
    expect(row!.show_stock_left).toBe(false);
    await expect(as((tx) => setProductStock(tx, subAccountId, seats, { stockLimit: "0", showStockLeft: false }))).rejects.toThrow("At least 1");
    await expect(as((tx) => setProductStock(tx, subAccountId, seats, { stockLimit: "2.5", showStockLeft: false }))).rejects.toThrow("Use a whole number");
  });

  it("skips a sold-out upsell, and counts subscriptions that were charged or started a trial", async () => {
    const parent = await buy(seats, "upsell@buyer.test");
    await t.admin.execute(sql`update products set upsell_product_id = ${workbook} where id = ${seats}`);
    const offer = () => visitor((tx) => tx.execute<{ o: unknown }>(sql`select app.get_offer(${parent}, 'upsell') as o`));
    expect((await offer())[0]!.o).not.toBeNull();
    await as((tx) => setProductStock(tx, subAccountId, workbook, { stockLimit: "1", showStockLeft: false }));
    await buy(workbook, "last@buyer.test");
    expect((await offer())[0]!.o).toBeNull();

    const plan = await as((tx) =>
      createProduct(tx, { agencyId, subAccountId }, { name: "Mastermind", description: null, price: 2999, currency: "INR", provider: "razorpay", tags: [], successMessage: null, redirectUrl: null, billing: "subscription", billingInterval: "month", stockLimit: 1 }),
    );
    const sub = (status: string, paidCount: number, trial: boolean) =>
      t.admin.execute(sql`insert into subscriptions (id, agency_id, sub_account_id, product_id, product_name, provider, provider_ref, billing, status, amount, currency, interval, interval_count, paid_count, trial_ends_at)
        values (${randomUUID()}, ${agencyId}, ${subAccountId}, ${plan}, 'Mastermind', 'razorpay', ${randomUUID()}, 'subscription', ${status}, 299900, 'INR', 'month', 1, ${paidCount}, ${trial ? sql`now() + interval '7 days'` : null})`);
    await sub("pending", 0, false); // never paid: doesn't count
    expect((await stockOf(plan))!.left).toBe(1);
    await sub("active", 0, true); // free trial started
    expect((await stockOf(plan))!.soldOut).toBe(true);
    await expect(
      visitor((tx) => tx.execute(sql`select app.create_subscription_checkout(${randomUUID()}, ${plan}, 'ref', 'sub_x', '{"name":"x","email":"x@y.z"}'::jsonb, 299900)`)),
    ).rejects.toMatchObject({ cause: { message: "sorry, this is sold out" } });

    // Editing the product elsewhere keeps the limit.
    await as((tx) => updateProduct(tx, subAccountId, plan, { name: "Mastermind 2", description: null, price: 2999, currency: "INR", provider: "razorpay", tags: [], successMessage: null, redirectUrl: null }));
    expect((await stockOf(plan))!.limit).toBe(1);
  });

  it("are read by the server only", async () => {
    for (const q of [sql`select * from app.product_stock(${seats})`, sql`select app.product_sold(${seats})`, sql`select app.product_left(${seats})`]) {
      await expect(as((tx) => tx.execute(q))).rejects.toMatchObject({ cause: { code: "42501" } });
    }
  });
});
