import { beforeEach, describe, expect, it, vi } from "vitest";

// The payment option tools, with the core functions replaced: checks access, what is saved, and the preview links.
vi.mock("server-only", () => ({}));
const calls: unknown[] = [];
let saved: unknown = null;
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getProduct: async (_tx: unknown, _s: string, id: string) => (id === "p1" ? { id: "p1", paymentOptions: saved } : null),
    setPaymentOptions: async (_tx: unknown, _s: string, id: string, raw: unknown) => (calls.push([id, raw]), (saved = raw), raw),
    checkoutPaymentOptions: async (_tx: unknown, main: string) =>
      saved
        ? [
            { productId: main, label: "Pay in full", price: "₹9,999", current: true },
            { productId: "p2", label: "3 monthly payments", price: "₹3,499 a month, 3 payments", current: false },
          ]
        : [],
  };
});

const { paymentOptionTools } = await import("../src/lib/mcp/tools-payment-options");
const SUB = "11111111-2222-4333-8444-555555555555";

function setup(level = "admin", modules = ["payments"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    audience: async () => ({ links: "https://crm.example.test", pages: null, app: "https://crm.example.test", own: false }),
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, modules, features: {}, permissions: level === "user" ? [] : ["payments.manage", "settings.edit"], scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  paymentOptionTools(tool, ctx as never);
  return (name: string, args: Record<string, unknown>) => tools.get(name)!({ sub_account_id: SUB, ...args });
}

describe("MCP payment options", () => {
  beforeEach(() => {
    calls.length = 0;
    saved = null;
  });

  it("saves choices (admins) and returns them as buyers see them, with links that keep the list", async () => {
    const out = (await setup()("set_payment_options", { product_id: "p1", label: "Pay in full", options: [{ product_id: "p2", label: "3 monthly payments" }] })) as { choices: { checkoutUrl: string }[] };
    expect(calls).toEqual([["p1", { label: "Pay in full", options: [{ productId: "p2", label: "3 monthly payments" }] }]]);
    expect(out.choices.map((c) => c.checkoutUrl)).toEqual(["https://crm.example.test/pay/p1", "https://crm.example.test/pay/p2?from=p1"]);

    const got = (await setup("user")("get_payment_options", { product_id: "p1" })) as { saved: unknown; choices: unknown[] };
    expect(got.saved).toEqual({ label: "Pay in full", options: [{ productId: "p2", label: "3 monthly payments" }] });
    expect(got.choices).toHaveLength(2);
  });

  it("removes them with an empty list, and refuses non-admins, a missing module and unknown products", async () => {
    expect(await setup()("set_payment_options", { product_id: "p1", options: [] })).toMatchObject({ saved: null, choices: [] });
    expect(calls).toEqual([["p1", null]]);
    await expect(setup("user")("set_payment_options", { product_id: "p1", options: [] })).rejects.toThrow("You need permission to manage payments");
    await expect(setup("admin", [])("get_payment_options", { product_id: "p1" })).rejects.toThrow(/isn't turned on/);
    await expect(setup()("get_payment_options", { product_id: "nope" })).rejects.toThrow(/No product/);
  });
});
