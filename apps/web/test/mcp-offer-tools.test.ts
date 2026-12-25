import { beforeEach, describe, expect, it, vi } from "vitest";

// Order bump, upsell / downsell on create_product / update_product, and the coupon tools, with the core functions
// replaced: only what's passed changes, the upsell and downsell are saved together, the database's checks come back
// as messages, and coupons are idempotent by code.
vi.mock("server-only", () => ({}));
const calls: unknown[][] = [];
const MAIN = "11111111-1111-4111-8111-111111111111";
const BUMP = "22222222-2222-4222-8222-222222222222";
const UP = "66666666-2222-4222-8222-222222222222";
const DOWN = "77777777-2222-4222-8222-222222222222";
const SUB = "33333333-2222-4333-8444-555555555555";
type P = Record<string, unknown> & { id: string; name: string };
let product: P;
let coupons: Record<string, unknown>[] = [];
let bumpError: Error | null = null;
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    connectedGateways: async () => [{ provider: "razorpay" }],
    listProducts: async () => [{ id: product.id, name: product.name }],
    getProduct: async () => product,
    updateProduct: async () => void calls.push(["update"]),
    createProduct: async () => "p-new",
    setOrderBump: async (_tx: unknown, _s: string, id: string, input: Record<string, unknown>) => {
      if (bumpError) throw bumpError;
      calls.push(["bump", id, input]);
      product = { ...product, bumpProductId: input.bumpProductId, bumpHeadline: input.headline, bumpDescription: input.description };
    },
    setProductOffers: async (_tx: unknown, _s: string, id: string, input: Record<string, unknown>) => {
      calls.push(["offers", id, input]);
      product = { ...product, upsellProductId: input.upsellProductId, upsellHeadline: input.upsellHeadline, upsellDescription: input.upsellDescription, downsellProductId: input.downsellProductId, downsellHeadline: input.downsellHeadline, downsellDescription: input.downsellDescription };
    },
    listCoupons: async () => coupons,
    createCoupon: async (_tx: unknown, _scope: unknown, input: Record<string, unknown>) => {
      calls.push(["coupon", input]);
      coupons.push({ id: "c-new", code: (input.code as string).toUpperCase(), kind: input.kind, value: input.kind === "percent" ? input.value : (input.value as number) * 100, currency: input.currency, productIds: input.productIds, maxRedemptions: input.maxRedemptions, startsAt: input.startsAt, expiresAt: input.expiresAt, oncePerCustomer: input.oncePerCustomer, status: "active", redemptions: 0 });
      return "c-new";
    },
    updateCoupon: async (_tx: unknown, _s: string, id: string, input: Record<string, unknown>) => {
      calls.push(["couponEdit", id, input]);
      coupons = coupons.map((c) => (c.id === id ? { ...c, ...input, code: (input.code as string).toUpperCase(), value: input.kind === "percent" ? input.value : (input.value as number) * 100 } : c));
    },
    setCouponStatus: async (_tx: unknown, _s: string, id: string, status: string) => {
      calls.push(["couponStatus", id, status]);
      coupons = coupons.map((c) => (c.id === id ? { ...c, status } : c));
    },
  };
});

const { productTools } = await import("../src/lib/mcp/tools-products");

function setup(level: string, modules = ["payments"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, modules, features: {}, permissions: level === "user" ? [] : ["payments.manage", "settings.edit"], subAccount: { timezone: "Asia/Kolkata" }, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  productTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP funnel offers and coupons", () => {
  beforeEach(() => {
    calls.length = 0;
    coupons = [];
    bumpError = null;
    product = { id: MAIN, name: "Entry course", amount: 69900, currency: "INR", provider: "razorpay", billing: "one_time", status: "active", tags: [], upsellProductId: UP, upsellHeadline: "Go deeper", upsellDescription: null, downsellProductId: DOWN, downsellHeadline: "Just the workbook", downsellDescription: null };
  });

  it("sets an order bump and returns it with the checkout link; the upsell and downsell stay as they were", async () => {
    const out = (await setup("admin")("update_product")({ product_id: MAIN, order_bump: { product_id: BUMP, headline: "Yes, add the workbook for ₹199" } })) as Record<string, unknown>;
    expect(calls).toEqual([["update"], ["bump", MAIN, { bumpProductId: BUMP, headline: "Yes, add the workbook for ₹199", description: null }]]);
    expect(out).toMatchObject({ orderBump: { productId: BUMP, headline: "Yes, add the workbook for ₹199" }, upsell: { productId: UP }, downsell: { productId: DOWN }, checkoutUrl: `https://crm.example.test/pay/${MAIN}` });
  });

  it("changing only the upsell keeps the stored downsell; removing the upsell removes the downsell too", async () => {
    await setup("admin")("update_product")({ product_id: MAIN, upsell: { product_id: BUMP, headline: "The full programme" } });
    expect(calls[1]).toEqual(["offers", MAIN, { upsellProductId: BUMP, upsellHeadline: "The full programme", upsellDescription: null, downsellProductId: DOWN, downsellHeadline: "Just the workbook", downsellDescription: null }]);
    calls.length = 0;
    const out = (await setup("admin")("update_product")({ product_id: MAIN, upsell: null })) as Record<string, unknown>;
    expect(calls[1]).toEqual(["offers", MAIN, { upsellProductId: null, upsellHeadline: null, upsellDescription: null, downsellProductId: null, downsellHeadline: null, downsellDescription: null }]);
    expect(out).toMatchObject({ upsell: null, downsell: null });
  });

  it("the database's own checks come back as a message", async () => {
    bumpError = Object.assign(new Error("query failed"), { cause: { code: "22023", message: "the order bump must use the same currency and payment provider" } });
    await expect(setup("admin")("update_product")({ product_id: MAIN, order_bump: { product_id: BUMP } })).rejects.toThrow("The order bump must use the same currency and payment provider.");
  });

  it("only people who manage payments set offers", async () => {
    await expect(setup("user")("update_product")({ product_id: MAIN, order_bump: null })).rejects.toThrow("You need permission to manage payments to add or change products.");
  });

  it("creates a coupon once (idempotent by code), with the last day ending in the account's time zone, and archives it", async () => {
    const run = setup("user");
    const out = (await run("create_coupon")({ code: "launch20", kind: "percent", value: 20, product_ids: [MAIN], max_redemptions: 50, expires_on: "2026-12-31" })) as Record<string, unknown>;
    expect(calls[0]).toEqual(["coupon", { code: "launch20", kind: "percent", value: 20, currency: null, productIds: [MAIN], maxRedemptions: 50, expiresAt: new Date("2026-12-31T18:29:59.999Z"), startsAt: null, oncePerCustomer: false }]);
    expect(out).toMatchObject({ created: true, id: "c-new", code: "LAUNCH20", discount: "20% off", status: "active" });
    expect(await run("create_coupon")({ code: "LAUNCH20", kind: "fixed", value: 100 })).toMatchObject({ created: false, id: "c-new", kind: "percent" });
    expect(calls).toHaveLength(1);
    expect(await run("update_coupon")({ coupon_id: "c-new", status: "archived" })).toMatchObject({ id: "c-new", status: "archived" });
    expect(await run("list_coupons")({})).toMatchObject({ coupons: [{ code: "LAUNCH20", status: "archived" }], url: `https://crm.example.test/s/${SUB}/payments` });
  });

  it("update_coupon edits only what's passed: start day, once per customer, a cleared limit", async () => {
    const run = setup("user");
    await run("create_coupon")({ code: "early", kind: "percent", value: 15, max_redemptions: 20, expires_on: "2026-12-31" });
    calls.length = 0;
    const out = await run("update_coupon")({ coupon_id: "c-new", starts_on: "2026-12-20", once_per_customer: true, max_redemptions: null });
    expect(calls).toEqual([
      ["couponEdit", "c-new", {
        code: "EARLY", kind: "percent", value: 15, currency: null, productIds: [], maxRedemptions: null,
        expiresAt: new Date("2026-12-31T18:29:59.999Z"), startsAt: new Date("2026-12-19T18:30:00.000Z"), oncePerCustomer: true,
      }],
    ]);
    expect(out).toMatchObject({ code: "EARLY", oncePerCustomer: true, maxRedemptions: null, status: "active" });
    // Status alone doesn't rewrite the coupon.
    calls.length = 0;
    await run("update_coupon")({ coupon_id: "c-new", status: "archived" });
    expect(calls).toEqual([["couponStatus", "c-new", "archived"]]);
  });

  it("a fixed coupon is in rupees and defaults to INR; without Payments, no coupons", async () => {
    const out = (await setup("admin")("create_coupon")({ code: "FLAT200", kind: "fixed", value: 200 })) as Record<string, unknown>;
    expect(calls[0]).toMatchObject(["coupon", { kind: "fixed", value: 200, currency: "INR" }]);
    expect(out).toMatchObject({ value: 200, currency: "INR" });
    await expect(setup("admin", ["contacts"])("list_coupons")({})).rejects.toThrow("Payments isn't turned on for you");
  });
});
