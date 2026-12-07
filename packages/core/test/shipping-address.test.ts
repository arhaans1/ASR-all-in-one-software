import { orders, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  acceptOffer,
  confirmOrder,
  connectPaymentAccount,
  createAgency,
  createProduct,
  createSubAccount,
  formatAddress,
  getProduct,
  getPublicProduct,
  offerToken,
  setCollectAddress,
  setProductOffers,
  shippingAddressInput,
  startCheckout,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let kit: string; // ₹1,499 starter kit, asks for an address, upsell refill
let refill: string; // ₹499, asks for an address
let ebook: string; // ₹199, digital
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const buyer = { name: "Asha Iyer", email: "asha@buyer.test", phone: "+919876543210" };
const home = { line1: "12 MG Road", line2: "Near Metro", city: "Bengaluru", state: "Karnataka", postalCode: "560038", country: "in" };
const ORIGIN = "https://crm.example.com";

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
const orderOf = async (id: string) => (await t.admin.select().from(orders).where(eq(orders.id, id)))[0]!;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Co" }));
  await as((tx) => connectPaymentAccount(tx, { agencyId, subAccountId, userId: owner }, { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1" }, async () => {}));
  const base = { description: null, currency: "INR" as const, provider: "razorpay" as const, tags: [], successMessage: null, redirectUrl: null };
  const scope = { agencyId, subAccountId };
  kit = await as((tx) => createProduct(tx, scope, { ...base, name: "Whitening kit", price: 1499, collectAddress: true }));
  refill = await as((tx) => createProduct(tx, scope, { ...base, name: "Refill pack", price: 499 }));
  ebook = await as((tx) => createProduct(tx, scope, { ...base, name: "Smile guide", price: 199 }));
  await as((tx) => setCollectAddress(tx, subAccountId, refill, true));
  await as((tx) => setProductOffers(tx, subAccountId, kit, { upsellProductId: refill, downsellProductId: null }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("shipping address at checkout", () => {
  it("checks the address: required fields, a 6-digit PIN for India, country codes in capitals", () => {
    expect(shippingAddressInput.parse(home)).toEqual({ ...home, country: "IN" });
    expect(shippingAddressInput.parse({ ...home, line2: " " })).not.toHaveProperty("line2");
    expect(() => shippingAddressInput.parse({ ...home, postalCode: "5600" })).toThrow(/6-digit PIN/);
    expect(shippingAddressInput.parse({ ...home, postalCode: "SW1A 1AA", country: "GB" }).postalCode).toBe("SW1A 1AA");
    expect(() => shippingAddressInput.parse({ ...home, city: "" })).toThrow(/city/);
    expect(formatAddress(shippingAddressInput.parse(home))).toBe("12 MG Road, Near Metro, Bengaluru, Karnataka 560038, IN");
  });

  it("asks only for products that collect it, keeps it on the order and passes it to an upsell that asks too", async () => {
    expect((await visitor((tx) => getPublicProduct(tx, kit)))!.collectAddress).toBe(true);
    expect((await visitor((tx) => getPublicProduct(tx, ebook)))!.collectAddress).toBe(false);
    expect((await as((tx) => getProduct(tx, subAccountId, refill)))!.collectAddress).toBe(true);

    // Missing: refused before a payment link is made.
    const before = links;
    await expect(visitor((tx) => startCheckout(tx, kit, buyer, ORIGIN, rzp))).rejects.toThrow(/shipping address/);
    expect(links).toBe(before);

    const { orderId } = await visitor((tx) => startCheckout(tx, kit, { ...buyer, address: home }, ORIGIN, rzp));
    expect((await orderOf(orderId)).shippingAddress).toEqual({ ...home, country: "IN" });
    paid.add(`plink_${links}`);
    expect(await visitor((tx) => confirmOrder(tx, orderId, rzp))).toMatchObject({ status: "paid" });

    // A paid order's address can't be changed afterwards.
    const [changed] = await visitor((tx) => tx.execute<{ ok: boolean }>(sql`select app.save_checkout_address('order', ${orderId}, '{"line1":"x"}'::jsonb) as ok`));
    expect(changed!.ok).toBe(false);

    // The upsell order ships to the same address.
    await visitor((tx) => acceptOffer(tx, offerToken(orderId, "upsell"), ORIGIN, rzp));
    const [offer] = await t.admin.select().from(orders).where(eq(orders.parentOrderId, orderId));
    expect(offer!.shippingAddress).toEqual({ ...home, country: "IN" });

    // A digital product ignores an address sent anyway.
    const digital = await visitor((tx) => startCheckout(tx, ebook, { ...buyer, address: home }, ORIGIN, rzp));
    expect((await orderOf(digital.orderId)).shippingAddress).toBeNull();
  });

  it("can be turned off again", async () => {
    await as((tx) => setCollectAddress(tx, subAccountId, kit, false));
    expect((await visitor((tx) => getPublicProduct(tx, kit)))!.collectAddress).toBe(false);
    const { orderId } = await visitor((tx) => startCheckout(tx, kit, buyer, ORIGIN, rzp));
    expect((await orderOf(orderId)).shippingAddress).toBeNull();
  });
});
