import { beforeEach, describe, expect, it, vi } from "vitest";

// create_product / update_product / set_product_access with the core functions replaced: the full product form is
// sent from what's stored plus the changes, the connected gateway is the default, idempotent create, admin-only.
vi.mock("server-only", () => ({}));
const calls: unknown[][] = [];
type P = Record<string, unknown> & { id: string; name: string };
let products: P[] = [];
let accounts: { provider: string }[] = [];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  const toRow = (id: string, input: Record<string, unknown>): P => ({
    id, name: input.name as string, description: input.description, amount: Math.round((input.price as number) * 100), currency: input.currency, provider: input.provider, tags: input.tags,
    successMessage: input.successMessage, redirectUrl: input.redirectUrl, courseId: input.courseId, communityId: input.communityId, status: "active",
    billing: input.billing, billingInterval: input.billingInterval ?? null, billingIntervalCount: input.billingIntervalCount ?? null, instalmentCount: input.instalmentCount ?? null,
    trialDays: input.trialDays ?? null, planGroup: input.planGroup ?? null, gstApplicable: input.gstApplicable ?? false, gstInclusive: input.gstInclusive ?? false,
    quantityMax: input.quantityMax ?? null, failedUrl: input.failedUrl ?? null,
  });
  return {
    ...real,
    connectedGateways: async () => accounts,
    listProducts: async () => products.map((p) => ({ id: p.id, name: p.name })),
    getProduct: async (_tx: unknown, _s: string, id: string) => products.find((p) => p.id === id) ?? null,
    createProduct: async (_tx: unknown, _scope: unknown, input: Record<string, unknown>) => {
      // The database's own check on client plans (app.check_product_saas_plan) answers with 22023.
      if (input.saasPlanId === "66666666-4444-4444-8444-000000000bad") throw Object.assign(new Error("Failed query"), { cause: { code: "22023", message: "only the agency's own account can sell client plans" } });
      return calls.push(["create", input]), products.push(toRow("p-new", input)), "p-new";
    },
    updateProduct: async (_tx: unknown, _s: string, id: string, input: Record<string, unknown>) => {
      calls.push(["update", id, input]);
      products = products.map((p) => (p.id === id ? { ...toRow(id, input), status: p.status } : p));
    },
    setProductStatus: async (_tx: unknown, _s: string, id: string, status: string) => void calls.push(["status", id, status]),
    deleteProduct: async (_tx: unknown, _s: string, id: string) => (calls.push(["delete", id]), { id, name: "Test ₹9" }),
    setProductAccess: async (_tx: unknown, _s: string, id: string, input: unknown) => void calls.push(["access", id, input]),
  };
});

const { productTools } = await import("../src/lib/mcp/tools-products");
const SUB = "33333333-2222-4333-8444-555555555555";
const COURSE = "44444444-4444-4444-8444-444444444444";
const GROUP = "55555555-4444-4444-8444-444444444444";

function setup(level: string, modules = ["payments"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: level === "closer" ? "user" : level, modules, features: {}, permissions: level === "user" ? [] : level === "closer" ? ["payments.manage"] : ["payments.manage", "settings.edit"], scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  productTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP product tools", () => {
  beforeEach(() => {
    calls.length = 0;
    products = [];
    accounts = [{ provider: "stripe" }, { provider: "razorpay" }];
  });

  it("creates a one-time INR product on the connected Razorpay with course access and returns its checkout link", async () => {
    const out = await setup("admin")("create_product")({ sub_account_id: SUB, name: "Calm Kids course", price: 699, course_id: COURSE, redirect_url: "https://go.example.test/thanks", gst_applicable: true, gst_inclusive: true });
    expect(calls).toEqual([["create", {
      name: "Calm Kids course", description: null, price: 699, currency: "INR", provider: "razorpay", tags: [], successMessage: null, redirectUrl: "https://go.example.test/thanks",
      courseId: COURSE, communityId: null, billing: "one_time", gstApplicable: true, gstInclusive: true,
    }]]);
    expect(out).toMatchObject({ created: true, id: "p-new", price: 699, currency: "INR", checkoutUrl: "https://crm.example.test/pay/p-new", adminUrl: `https://crm.example.test/s/${SUB}/payments` });
  });

  it("lets buyers choose a quantity when quantity_max is passed", async () => {
    const out = await setup("admin")("create_product")({ name: "Honey jar", price: 250, quantity_max: 5 });
    expect(calls[0]![1]).toMatchObject({ quantityMax: 5 });
    expect(out).toMatchObject({ quantityMax: 5 });
  });

  it("creates a monthly subscription with a trial and a plan group", async () => {
    await setup("admin")("create_product")({ name: "Inner Circle monthly", price: 1999, billing: "subscription", interval: "month", trial_days: 7, plan_group: "inner-circle", community_id: GROUP, end_revokes_access: true });
    expect(calls[0]![1]).toMatchObject({ billing: "subscription", billingInterval: "month", billingIntervalCount: 1, trialDays: 7, planGroup: "inner-circle", endRevokesAccess: true, communityId: GROUP, instalmentCount: null });
  });

  it("updates the product with the same name instead of making a second, keeping what isn't passed", async () => {
    const create = setup("admin")("create_product");
    await create({ name: "Bundle", price: 2999, course_id: COURSE, tags: ["buyer"] });
    calls.length = 0;
    const out = await create({ name: "bundle", price: 3999, status: "archived" });
    expect(calls).toEqual([
      ["update", "p-new", expect.objectContaining({ name: "bundle", price: 3999, courseId: COURSE, tags: ["buyer"], provider: "razorpay", billing: "one_time" })],
      ["status", "p-new", "archived"],
    ]);
    expect(out).toMatchObject({ created: false, id: "p-new", price: 3999 });
  });

  it("sets where buyers go when the payment fails (failed_url): kept when not passed, null for the built-in page", async () => {
    const create = setup("admin")("create_product");
    const out = await create({ name: "Failing", price: 99, failed_url: "https://lp.example.test/payment-failed" });
    expect(calls.at(-1)).toEqual(["create", expect.objectContaining({ failedUrl: "https://lp.example.test/payment-failed" })]);
    expect(out).toMatchObject({ failedUrl: "https://lp.example.test/payment-failed" });
    // Not passed: left out, so the stored page stays (payments.ts only writes failedUrl when it's given).
    await create({ name: "Failing", price: 199 });
    expect(Object.keys(calls.at(-1)![2] as object)).not.toContain("failedUrl");
    await create({ name: "Failing", failed_url: null });
    expect(calls.at(-1)).toEqual(["update", "p-new", expect.objectContaining({ failedUrl: null })]);
  });

  it("needs a price for a new product; set_product_access passes nulls and leaves out what isn't given", async () => {
    await expect(setup("admin")("create_product")({ name: "No price" })).rejects.toThrow("Give the product a price.");
    await setup("admin")("create_product")({ name: "Course", price: 699 });
    calls.length = 0;
    await setup("admin")("set_product_access")({ product_id: "p-new", community_id: null });
    expect(calls).toEqual([["access", "p-new", { courseId: undefined, communityId: null }]]);
    await expect(setup("admin")("update_product")({ product_id: COURSE, price: 5 })).rejects.toThrow("No product with that id");
  });

  it("sells a client plan with saas_plan_id (null makes it a normal product); the database's refusal is the tool's error", async () => {
    const PLAN = "66666666-4444-4444-8444-666666666666";
    const create = setup("admin")("create_product");
    await create({ name: "Agency starter", price: 4999, billing: "subscription", interval: "month", saas_plan_id: PLAN });
    expect(calls[0]![1]).toMatchObject({ saasPlanId: PLAN });
    calls.length = 0;
    await setup("admin")("update_product")({ product_id: "p-new", saas_plan_id: null });
    expect(calls[0]![2]).toMatchObject({ saasPlanId: null });
    calls.length = 0;
    await setup("admin")("update_product")({ product_id: "p-new", price: 5999 });
    expect(calls[0]![2]).not.toHaveProperty("saasPlanId");
    await expect(create({ name: "Other", price: 10, saas_plan_id: "66666666-4444-4444-8444-000000000bad" })).rejects.toThrow("Only the agency's own account can sell client plans.");
  });

  it("delete_product deletes as an admin and returns what went", async () => {
    const id = "77777777-4444-4444-8444-444444444444";
    expect(await setup("admin")("delete_product")({ product_id: id })).toEqual({ deleted: true, id, name: "Test ₹9" });
    expect(calls).toEqual([["delete", id]]);
    await expect(setup("closer")("delete_product")({ product_id: id })).rejects.toThrow(/Only admins/);
  });

  it("defaults to Razorpay when nothing is connected; admin-only with Payments", async () => {
    accounts = [];
    await setup("owner")("create_product")({ name: "X", price: 10 });
    expect(calls[0]![1]).toMatchObject({ provider: "razorpay" });
    calls.length = 0;
    await expect(setup("user")("create_product")({ name: "X", price: 10 })).rejects.toThrow("You need permission to manage payments to add or change products.");
    await expect(setup("admin", ["contacts"])("set_product_access")({ product_id: "p-new" })).rejects.toThrow("isn't turned on for you");
    expect(calls).toEqual([]);
  });
});
