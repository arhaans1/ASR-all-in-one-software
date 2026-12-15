import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  confirmOrder,
  connectPaymentAccount,
  createAgency,
  createCoupon,
  createProduct,
  createSubAccount,
  getPublicProduct,
  listCoupons,
  quoteCheckout,
  startCheckout,
  updateCoupon,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

// docs/PAYMENTS.md "Coupons": a start date, once per customer, and editing a coupon.
let t: TestDb;
let owner: string;
let stranger: string;
let agencyId: string;
let subAccountId: string;
let course: string; // ₹1,000
let ebook: string; // ₹200
let once: string; // WELCOME: 10% once per customer
let later: string; // SOON: 20%, starts tomorrow
const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const ORIGIN = "https://crm.example.com";
const day = 24 * 60 * 60 * 1000;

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
const buy = async (email: string, coupon: string) => {
  const { orderId } = await visitor((tx) => startCheckout(tx, course, { name: "Asha Iyer", email, phone: "+919811112222", coupon }, ORIGIN, rzp));
  paid.add(`plink_${links}`);
  await visitor((tx) => confirmOrder(tx, orderId, rzp));
  return orderId;
};
const couponOf = async (id: string) => (await as((tx) => listCoupons(tx, subAccountId))).find((c) => c.id === id)!;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  stranger = await t.createUser("stranger@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Coupon Co" }));
  await as((tx) => connectPaymentAccount(tx, { agencyId, subAccountId, userId: owner }, { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1" }, async () => {}));
  const base = { description: null, currency: "INR" as const, provider: "razorpay" as const, tags: [], successMessage: null, redirectUrl: null };
  const scope = { agencyId, subAccountId, userId: owner };
  course = await as((tx) => createProduct(tx, scope, { ...base, name: "Course", price: 1000 }));
  ebook = await as((tx) => createProduct(tx, scope, { ...base, name: "Ebook", price: 200 }));
  once = await as((tx) => createCoupon(tx, scope, { code: "welcome", kind: "percent", value: 10, oncePerCustomer: true }));
  later = await as((tx) => createCoupon(tx, scope, { code: "SOON", kind: "percent", value: 20, startsAt: new Date(Date.now() + day) }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("coupon start date", () => {
  it("isn't active before it starts, and the coupon box ignores it", async () => {
    expect(await visitor((tx) => quoteCheckout(tx, ebook, { coupon: "SOON" }))).toMatchObject({ discount: 0, couponError: "That code isn't active yet." });
    // WELCOME still makes the box show; with only SOON it wouldn't.
    expect((await visitor((tx) => getPublicProduct(tx, ebook)))!.hasCoupons).toBe(true);
    await as((tx) => updateCoupon(tx, subAccountId, once, { code: "WELCOME", kind: "percent", value: 10, oncePerCustomer: true, productIds: [course] }));
    expect((await visitor((tx) => getPublicProduct(tx, ebook)))!.hasCoupons).toBe(false);
  });

  it("works once it has started", async () => {
    await t.admin.execute(sql`update coupons set starts_at = now() - interval '1 minute' where id = ${later}`);
    expect(await visitor((tx) => quoteCheckout(tx, ebook, { coupon: "soon" }))).toMatchObject({ discount: 4000, amount: 16000, couponError: null });
    expect((await visitor((tx) => getPublicProduct(tx, ebook)))!.hasCoupons).toBe(true);
  });

  it("refuses a start on or after the last day", async () => {
    const now = Date.now();
    await expect(
      as((tx) => updateCoupon(tx, subAccountId, later, { code: "SOON", kind: "percent", value: 20, startsAt: new Date(now + 2 * day), expiresAt: new Date(now + day) })),
    ).rejects.toThrow(/before the last day/);
  });
});

describe("once per customer", () => {
  it("takes one paid order per email, in any case; others can still use it", async () => {
    const first = await buy("asha@buyer.test", "WELCOME");
    const [o] = await t.admin.execute<{ discount: number; status: string }>(sql`select discount, status from orders where id = ${first}`);
    expect(o).toMatchObject({ discount: 10000, status: "paid" });
    const before = links;
    await expect(visitor((tx) => startCheckout(tx, course, { name: "Asha", email: "ASHA@buyer.test", phone: "+919811112222", coupon: "WELCOME" }, ORIGIN, rzp))).rejects.toThrow(
      "You've already used that code.",
    );
    // Refused before a payment link was made.
    expect(links).toBe(before);
    // Without the code, or another buyer with it, is fine.
    await expect(visitor((tx) => startCheckout(tx, course, { name: "Asha", email: "asha@buyer.test", phone: "+919811112222" }, ORIGIN, rzp))).resolves.toBeTruthy();
    await buy("ravi@buyer.test", "WELCOME");
    expect((await couponOf(once)).redemptions).toBe(2);
  });

  it("the order step refuses it too", async () => {
    await expect(
      visitor((tx) => tx.execute(sql`select app.create_checkout_order(gen_random_uuid(), ${course}, 'plink_x', ${JSON.stringify({ name: "A", email: "asha@buyer.test" })}::jsonb, false, 'WELCOME', 90000, 1)`)),
    ).rejects.toThrow();
  });

  it("turning it off lets the buyer use it again", async () => {
    await as((tx) => updateCoupon(tx, subAccountId, once, { code: "WELCOME", kind: "percent", value: 10, productIds: [course], oncePerCustomer: false }));
    await expect(visitor((tx) => startCheckout(tx, course, { name: "Asha", email: "asha@buyer.test", phone: "+919811112222", coupon: "WELCOME" }, ORIGIN, rzp))).resolves.toBeTruthy();
  });
});

describe("editing a coupon", () => {
  it("changes code, discount, products and limits; paid orders keep their discount", async () => {
    await as((tx) =>
      updateCoupon(tx, subAccountId, once, { code: "welcome-200", kind: "fixed", value: 200, currency: "INR", productIds: [], maxRedemptions: 10, expiresAt: new Date(Date.now() + 7 * day) }),
    );
    expect(await couponOf(once)).toMatchObject({ code: "WELCOME-200", kind: "fixed", value: 20000, currency: "INR", productIds: [], maxRedemptions: 10, oncePerCustomer: false, redemptions: 2 });
    expect(await visitor((tx) => quoteCheckout(tx, ebook, { coupon: "WELCOME-200" }))).toMatchObject({ discount: 20000, amount: 0 });
    expect(await visitor((tx) => quoteCheckout(tx, course, { coupon: "WELCOME" }))).toMatchObject({ couponError: "That code isn't valid." });
    const [o] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from orders where coupon_id = ${once} and discount = 10000 and status = 'paid'`);
    expect(o!.n).toBe(2);
  });

  it("refuses a code another coupon has, a product from elsewhere, and people outside the account", async () => {
    await expect(as((tx) => updateCoupon(tx, subAccountId, once, { code: "soon", kind: "percent", value: 5 }))).rejects.toThrow("You already have a coupon with that code.");
    await expect(as((tx) => updateCoupon(tx, subAccountId, once, { code: "OK10", kind: "percent", value: 10, productIds: [randomUuid()] }))).rejects.toThrow(/aren't in this account/);
    await expect(as((tx) => updateCoupon(tx, subAccountId, once, { code: "HIJACK", kind: "percent", value: 90 }), stranger)).rejects.toThrow();
    expect((await couponOf(once)).code).toBe("WELCOME-200");
  });
});

function randomUuid() {
  return "00000000-0000-4000-8000-" + randomBytes(6).toString("hex");
}
