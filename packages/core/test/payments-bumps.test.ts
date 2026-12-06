import { withService, withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  confirmOrder,
  connectPaymentAccount,
  createAgency,
  createCoupon,
  createProduct,
  createSubAccount,
  createWorkflow,
  describeCoupon,
  getPublicProduct,
  listContacts,
  listCoupons,
  listOrders,
  quoteCheckout,
  saveWorkflow,
  setCouponStatus,
  setOrderBump,
  setWorkflowStatus,
  startCheckout,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
let ticket: string; // ₹19
let workbook: string; // ₹199, the bump
let usd: string;
let foreign: string; // another account's product
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const buyer = { name: "Asha Iyer", email: "asha@buyer.test", phone: "" };

/** A fake Razorpay: every payment link gets its own id; links are paid once `paid` has their id. */
let links = 0;
function fakeRazorpay() {
  const state = { sent: [] as Record<string, unknown>[], paid: new Set<string>(), ids: [] as string[] };
  const f = (async (url: string, init?: RequestInit) => {
    if (url.endsWith("/payment_links") && init?.method === "POST") {
      state.sent.push(JSON.parse(String(init.body)));
      const id = `plink_${++links}`;
      state.ids.push(id);
      return Response.json({ id, short_url: `https://rzp.io/i/${id}` });
    }
    const id = url.match(/payment_links\/(plink_\d+)/)?.[1];
    if (id) return Response.json({ id, status: state.paid.has(id) ? "paid" : "created", payments: state.paid.has(id) ? [{ payment_id: `pay_${id}`, status: "captured" }] : null });
    return Response.json({ items: [] });
  }) as unknown as typeof fetch;
  return { state, f };
}

const product = (name: string, price: number, extra: Partial<{ currency: "INR" | "USD"; tags: string[] }> = {}, sub = subAccountId) =>
  as((tx) =>
    createProduct(tx, { agencyId, subAccountId: sub }, { name, description: null, price, currency: extra.currency ?? "INR", provider: "razorpay", tags: extra.tags ?? [], successMessage: null, redirectUrl: null }),
  );

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Webinar Co" }));
  otherSub = await as((tx) => createSubAccount(tx, { agencyId, name: "Other Co" }));
  await as((tx) =>
    connectPaymentAccount(tx, { agencyId, subAccountId, userId: owner }, { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1" }, async () => {}),
  );
  ticket = await product("Masterclass ticket", 19, { tags: ["ticket"] });
  workbook = await product("Recording and workbook", 199, { tags: ["workbook"] });
  usd = await product("Dollar thing", 10, { currency: "USD" });
  foreign = await product("Not yours", 99, {}, otherSub);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("order bumps", () => {
  it("only another product of the same account, currency and provider can be the bump, and never both ways", async () => {
    await expect(as((tx) => setOrderBump(tx, subAccountId, ticket, { bumpProductId: ticket }))).rejects.toThrow("its own order bump");
    await expect(as((tx) => setOrderBump(tx, subAccountId, ticket, { bumpProductId: usd }))).rejects.toThrow("same currency and payment provider");
    await expect(as((tx) => setOrderBump(tx, subAccountId, ticket, { bumpProductId: foreign }))).rejects.toThrow();
    await as((tx) => setOrderBump(tx, subAccountId, ticket, { bumpProductId: workbook, headline: "  Yes! Add the workbook  ", description: "Rewatch any time." }));
    await expect(as((tx) => setOrderBump(tx, subAccountId, workbook, { bumpProductId: ticket }))).rejects.toThrow("each other");
    expect(await visitor((tx) => getPublicProduct(tx, ticket))).toMatchObject({
      bump: { productId: workbook, name: "Recording and workbook", amount: 19900, headline: "Yes! Add the workbook", description: "Rewatch any time." },
      hasCoupons: false,
    });
    expect((await visitor((tx) => getPublicProduct(tx, workbook)))!.bump).toBeNull();
  });

  it("the bump is added to the price only when ticked", async () => {
    expect(await visitor((tx) => quoteCheckout(tx, ticket, { bump: false }))).toMatchObject({ subtotal: 1900, bumpAmount: 0, discount: 0, amount: 1900, currency: "INR", couponError: null });
    expect(await visitor((tx) => quoteCheckout(tx, ticket, { bump: true }))).toMatchObject({ subtotal: 21800, bumpAmount: 19900, amount: 21800 });
    // A product without a bump ignores the tick.
    expect(await visitor((tx) => quoteCheckout(tx, workbook, { bump: true }))).toMatchObject({ amount: 19900, bumpAmount: 0 });
    expect(await visitor((tx) => quoteCheckout(tx, "00000000-0000-4000-8000-000000000000", {}))).toBeNull();
  });
});

describe("coupons", () => {
  it("are created by people who manage payments, with unique codes", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    await as((tx) => createCoupon(tx, scope, { code: "launch20", kind: "percent", value: 20 }));
    await expect(as((tx) => createCoupon(tx, scope, { code: "LAUNCH20", kind: "fixed", value: 50, currency: "INR" }))).rejects.toThrow("already have a coupon with that code");
    await expect(as((tx) => createCoupon(tx, scope, { code: "x", kind: "percent", value: 10 }))).rejects.toThrow();
    await expect(as((tx) => createCoupon(tx, scope, { code: "TOOBIG", kind: "percent", value: 150 }))).rejects.toThrow();
    await expect(as((tx) => createCoupon(tx, scope, { code: "NOCUR", kind: "fixed", value: 50 }))).rejects.toThrow();
    await as((tx) => createCoupon(tx, scope, { code: "FLAT100", kind: "fixed", value: 100, currency: "INR" }));
    await as((tx) => createCoupon(tx, scope, { code: "WORKBOOKONLY", kind: "percent", value: 10, productIds: [workbook] }));
    await as((tx) => createCoupon(tx, scope, { code: "OLD", kind: "percent", value: 10, expiresAt: new Date(Date.now() - 60_000) }));
    await as((tx) => createCoupon(tx, scope, { code: "ONCE", kind: "percent", value: 50, maxRedemptions: 1 }));
    await as((tx) => createCoupon(tx, scope, { code: "FREE", kind: "percent", value: 100 }));
    const list = await as((tx) => listCoupons(tx, subAccountId));
    expect(list.map((c) => c.code).sort()).toEqual(["FLAT100", "FREE", "LAUNCH20", "OLD", "ONCE", "WORKBOOKONLY"]);
    expect(list.find((c) => c.code === "FLAT100")).toMatchObject({ value: 10000, currency: "INR", redemptions: 0 });
    expect(describeCoupon(list.find((c) => c.code === "LAUNCH20")!)).toBe("20% off");
    expect(describeCoupon(list.find((c) => c.code === "FLAT100")!)).toBe("₹100.00 off");
    expect((await visitor((tx) => getPublicProduct(tx, ticket)))!.hasCoupons).toBe(true);
  });

  it("are priced by the database, with a plain reason when a code doesn't apply", async () => {
    const q = (coupon: string, bump = true, id = ticket) => visitor((tx) => quoteCheckout(tx, id, { bump, coupon }));
    expect(await q("launch20")).toMatchObject({ subtotal: 21800, discount: 4360, amount: 17440, couponCode: "LAUNCH20", couponError: null });
    expect(await q("FLAT100")).toMatchObject({ discount: 10000, amount: 11800 });
    expect(await q("NOPE")).toMatchObject({ discount: 0, amount: 21800, couponCode: null, couponError: "That code isn't valid." });
    expect(await q("OLD")).toMatchObject({ discount: 0, couponError: "That code has expired." });
    // A code for the bump product only takes its share off the bump, once it's ticked.
    expect(await q("WORKBOOKONLY")).toMatchObject({ subtotal: 21800, discount: 1990, amount: 19810, couponError: null });
    expect(await q("WORKBOOKONLY", false)).toMatchObject({ discount: 0, amount: 1900, couponError: "That code is for the add-on: tick it to use the code." });
    expect(await q("WORKBOOKONLY", false, workbook)).toMatchObject({ discount: 1990, amount: 17910 });
    expect(await q("FLAT100", false, usd)).toMatchObject({ couponError: "That code doesn't apply to this product." });
    // ₹100 off a ₹19 ticket takes all of it: the order is free.
    expect(await q("FLAT100", false)).toMatchObject({ discount: 1900, amount: 0, couponError: null });
    expect(await q("FREE")).toMatchObject({ subtotal: 21800, discount: 21800, amount: 0, couponCode: "FREE", couponError: null });
  });

  it("a coupon that takes the whole order off completes it without the provider; less than ₹1 left is refused", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    await as((tx) => createCoupon(tx, scope, { code: "NEARLY", kind: "percent", value: 99, productIds: [ticket] }));
    // 99% of ₹19 leaves 19 paise: too little for a provider to charge.
    expect(await visitor((tx) => quoteCheckout(tx, ticket, { bump: false, coupon: "NEARLY" }))).toMatchObject({ discount: 0, couponError: "That code can't be used on this order." });

    const rzp = fakeRazorpay();
    const { orderId, url } = await visitor((tx) => startCheckout(tx, ticket, { ...buyer, email: "free@buyer.test", bump: true, coupon: "FREE" }, "https://app.test", rzp.f));
    expect(rzp.state.sent).toHaveLength(0); // the provider was never asked
    expect(url).toBe(`https://app.test/pay/return?order=${orderId}`);
    const [row] = await t.admin.execute<{ status: string; amount: number; discount: number; coupon_code: string; provider_payment_id: string; contact_id: string | null }>(
      sql`select status, amount, discount, coupon_code, provider_payment_id, contact_id from orders where id = ${orderId}`,
    );
    expect(row).toMatchObject({ status: "paid", amount: 0, discount: 21800, coupon_code: "FREE", provider_payment_id: "free" });
    expect(row!.contact_id).toBeTruthy();
    // It counts as a use of the coupon, and gets no invoice.
    expect((await as((tx) => listCoupons(tx, subAccountId))).find((c) => c.code === "FREE")).toMatchObject({ redemptions: 1 });
    expect(await t.admin.execute(sql`select 1 from invoices where order_id = ${orderId}`)).toHaveLength(0);
    // The thank-you page sees it paid.
    expect(await visitor((tx) => confirmOrder(tx, orderId, rzp.f))).toMatchObject({ status: "paid", amount: 0 });
    // Only an order made free can be completed this way.
    const paidOne = await visitor((tx) => startCheckout(tx, ticket, { ...buyer, email: "paid@buyer.test" }, "https://app.test", rzp.f));
    const [r] = await t.admin.execute<{ id: string | null }>(sql`select app.complete_free_order(${paidOne.orderId}) as id`);
    expect(r!.id).toBeNull();
    expect((await t.admin.execute<{ status: string }>(sql`select status from orders where id = ${paidOne.orderId}`))[0]!.status).toBe("pending");
    await t.admin.execute(sql`delete from orders where id in (${orderId}, ${paidOne.orderId})`);
  });

  it("a code tied to products discounts only those products' lines; one without products the whole order", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    await as((tx) => createCoupon(tx, scope, { code: "TICKET20", kind: "percent", value: 20, productIds: [ticket] }));
    await as((tx) => createCoupon(tx, scope, { code: "TICKET5", kind: "fixed", value: 5, currency: "INR", productIds: [ticket] }));
    await as((tx) => createCoupon(tx, scope, { code: "TICKET50", kind: "fixed", value: 50, currency: "INR", productIds: [ticket] }));
    await as((tx) => createCoupon(tx, scope, { code: "BOTH10", kind: "percent", value: 10, productIds: [ticket, workbook] }));
    const q = (coupon: string, bump = true) => visitor((tx) => quoteCheckout(tx, ticket, { bump, coupon }));
    // 20% of the ₹19 ticket, not of the ₹218 order.
    expect(await q("TICKET20")).toMatchObject({ subtotal: 21800, discount: 380, amount: 21420 });
    expect(await q("TICKET20", false)).toMatchObject({ discount: 380, amount: 1520 });
    expect(await q("TICKET5")).toMatchObject({ discount: 500, amount: 21300 });
    // A fixed amount is capped at the lines it applies to: ₹50 off a ₹19 ticket takes ₹19.
    expect(await q("TICKET50")).toMatchObject({ discount: 1900, amount: 19900 });
    // Both products listed: the whole order.
    expect(await q("BOTH10")).toMatchObject({ discount: 2180, amount: 19620 });
    // No products: the whole order.
    expect(await q("launch20")).toMatchObject({ discount: 4360, amount: 17440 });
    // The order records the same price.
    const rzp = fakeRazorpay();
    const { orderId } = await visitor((tx) => startCheckout(tx, ticket, { ...buyer, email: "lines@buyer.test", bump: true, coupon: "TICKET20" }, "https://app.test", rzp.f));
    expect(rzp.state.sent[0]).toMatchObject({ amount: 21420 });
    const [row] = await t.admin.execute<{ discount: number; amount: number; tax_lines: { product_id: string; taxable: number }[] }>(
      sql`select discount, amount, tax_lines from orders where id = ${orderId}`,
    );
    expect(row).toMatchObject({ discount: 380, amount: 21420 });
    await t.admin.execute(sql`delete from orders where id = ${orderId}`);
  });

  it("a code for the bump product alone shows the coupon box on the main product", async () => {
    const solo = await product("Solo ticket", 29);
    const extra = await product("Solo extra", 99);
    await as((tx) => setOrderBump(tx, subAccountId, solo, { bumpProductId: extra }));
    expect((await visitor((tx) => getPublicProduct(tx, solo)))!.hasCoupons).toBe(true); // codes without products exist
    await t.admin.execute(sql`update coupons set status = 'archived' where sub_account_id = ${subAccountId} and cardinality(product_ids) = 0`);
    expect((await visitor((tx) => getPublicProduct(tx, solo)))!.hasCoupons).toBe(false);
    await as((tx) => createCoupon(tx, { agencyId, subAccountId, userId: owner }, { code: "EXTRAONLY", kind: "percent", value: 10, productIds: [extra] }));
    expect((await visitor((tx) => getPublicProduct(tx, solo)))!.hasCoupons).toBe(true);
    await t.admin.execute(sql`update coupons set status = 'active' where sub_account_id = ${subAccountId} and cardinality(product_ids) = 0`);
  });

  it("archived codes stop working and can be restored", async () => {
    const [c] = (await as((tx) => listCoupons(tx, subAccountId))).filter((x) => x.code === "FLAT100");
    await as((tx) => setCouponStatus(tx, subAccountId, c!.id, "archived"));
    expect(await visitor((tx) => quoteCheckout(tx, ticket, { bump: true, coupon: "FLAT100" }))).toMatchObject({ couponError: "That code isn't valid." });
    await as((tx) => setCouponStatus(tx, subAccountId, c!.id, "active"));
    await expect(as((tx) => setCouponStatus(tx, otherSub, c!.id, "archived"))).rejects.toThrow("not found");
  });
});

describe("checkout with a bump and a coupon", () => {
  it("charges the server's price, records the breakdown, and on payment tags, notes and starts automations for both products", async () => {
    // A "Payment received" automation for the bump product only.
    const wf = await as((tx) => createWorkflow(tx, { agencyId, subAccountId, userId: owner }, "Workbook buyers"));
    await as((tx) => saveWorkflow(tx, subAccountId, wf, { name: "Workbook buyers", trigger: { type: "order_paid", productId: workbook }, steps: [{ id: "s1", type: "add_tag", tag: "wb-flow" }] }));
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));

    const rzp = fakeRazorpay();
    const { orderId } = await visitor((tx) => startCheckout(tx, ticket, { ...buyer, bump: true, coupon: "launch20" }, "https://app.test", rzp.f));
    expect(rzp.state.sent[0]).toMatchObject({ amount: 17440, currency: "INR" });
    expect(rzp.state.sent[0]!.description).toBe("Masterclass ticket + Recording and workbook");

    let [order] = await as((tx) => listOrders(tx, subAccountId));
    expect(order).toMatchObject({ id: orderId, status: "pending", amount: 17440, subtotal: 21800, discount: 4360, couponCode: "LAUNCH20", bumpProductId: workbook, bumpAmount: 19900, productName: "Masterclass ticket" });

    rzp.state.paid.add(rzp.state.ids[0]!);
    expect(await visitor((tx) => confirmOrder(tx, orderId, rzp.f))).toMatchObject({ status: "paid" });
    [order] = await as((tx) => listOrders(tx, subAccountId));
    const { rows } = await as((tx) => listContacts(tx, subAccountId, { q: "asha" }));
    expect(rows[0]!.tags.sort()).toEqual(["customer", "ticket", "workbook"]);
    const notes = await t.admin.execute<{ body: string }>(sql`select body from contact_notes where contact_id = ${order!.contactId}`);
    expect(notes.map((n) => n.body)).toContainEqual(expect.stringMatching(/^Paid INR 174\.40 for "Masterclass ticket" \+ order bump "Recording and workbook" with coupon LAUNCH20 \(43\.60 off\)/));
    const enrolled = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from workflow_enrollments where workflow_id = ${wf} and contact_id = ${order!.contactId}`);
    expect(enrolled[0]!.n).toBe(1);
    expect((await as((tx) => listCoupons(tx, subAccountId))).find((c) => c.code === "LAUNCH20")).toMatchObject({ redemptions: 1, discounted: 4360 });
  });

  it("refuses a code that doesn't apply, and a price that changed since the quote", async () => {
    const rzp = fakeRazorpay();
    await expect(visitor((tx) => startCheckout(tx, ticket, { ...buyer, coupon: "OLD" }, "https://app.test", rzp.f))).rejects.toThrow("That code has expired.");
    expect(rzp.state.sent).toHaveLength(0);
    // The database re-prices when recording the order.
    await expect(
      visitor((tx) => tx.execute(sql`select app.create_checkout_order(gen_random_uuid(), ${ticket}, 'plink_x', '{"name":"A","email":"a@b.test"}'::jsonb, true, null, 100)`)),
    ).rejects.toMatchObject({ cause: { message: "the price changed, please try again" } });
  });

  it("a code with a use limit counts paid orders only", async () => {
    const rzp = fakeRazorpay();
    const first = await visitor((tx) => startCheckout(tx, ticket, { ...buyer, coupon: "ONCE" }, "https://app.test", rzp.f));
    // Still unpaid: someone else can use it too.
    const second = await visitor((tx) => startCheckout(tx, ticket, { ...buyer, email: "b@buyer.test", coupon: "ONCE" }, "https://app.test", rzp.f));
    expect(rzp.state.sent.map((s) => s.amount)).toEqual([950, 950]);
    rzp.state.paid.add(rzp.state.ids[0]!);
    await visitor((tx) => confirmOrder(tx, first.orderId, rzp.f));
    expect(await visitor((tx) => quoteCheckout(tx, ticket, { coupon: "ONCE" }))).toMatchObject({ couponError: "That code has been used up." });
    await expect(visitor((tx) => startCheckout(tx, ticket, { ...buyer, coupon: "ONCE" }, "https://app.test", rzp.f))).rejects.toThrow("used up");
    // A checkout already started still completes at its price.
    rzp.state.paid.add(rzp.state.ids[1]!);
    expect(await visitor((tx) => confirmOrder(tx, second.orderId, rzp.f))).toMatchObject({ status: "paid" });
  });

  it("an archived bump product drops off the checkout", async () => {
    await t.admin.execute(sql`update products set status = 'archived' where id = ${workbook}`);
    expect((await visitor((tx) => getPublicProduct(tx, ticket)))!.bump).toBeNull();
    expect(await visitor((tx) => quoteCheckout(tx, ticket, { bump: true }))).toMatchObject({ amount: 1900, bumpAmount: 0 });
    await t.admin.execute(sql`update products set status = 'active' where id = ${workbook}`);
  });
});
