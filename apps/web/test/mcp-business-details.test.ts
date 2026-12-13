import { beforeEach, describe, expect, it, vi } from "vitest";

// The business phone and address over MCP (Settings → Account; {{location.phone}} / {{location.address}}), with the
// core functions replaced (app.set_sub_account_business checks settings.edit in the database; packages/db/test/rls.test.ts).
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
let business: { phone: string | null; address: string | null } = { phone: null, address: null };
const saved: unknown[] = [];

vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getAccountBusiness: async () => business,
    setAccountBusiness: async (_tx: unknown, id: string, input: { phone: string; address: string }) => {
      saved.push([id, input]);
      business = { phone: input.phone || null, address: input.address || null };
      return business;
    },
  };
});

const { workspaceTools } = await import("../src/lib/mcp/tools-workspace");

function setup(fixedSubAccountId?: string) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const account = async () => ({
    subAccount: { id: SUB, name: "Acme", timezone: "Asia/Kolkata", management: "managed" },
    agency: { name: "Agency" },
    level: "sub_account_admin",
    modules: [],
    agencyBilling: { paused: false },
  });
  const ctx = { userId: "u", origin: "https://crm.example.test", fixedSubAccountId, account, as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}) };
  workspaceTools(tool, ctx as never);
  return { has: (n: string) => tools.has(n), run: (n: string, a: Record<string, unknown>) => tools.get(n)!(a) };
}

describe("MCP business phone and address", () => {
  beforeEach(() => {
    business = { phone: "+91 98765 43210", address: "12 MG Road, Bengaluru" };
    saved.length = 0;
  });

  it("get_workspace returns them", async () => {
    expect(await setup().run("get_workspace", { sub_account_id: SUB })).toMatchObject({ id: SUB, businessPhone: "+91 98765 43210", businessAddress: "12 MG Road, Bengaluru" });
  });

  it("update_business_details changes only the fields given, and works with single-account keys", async () => {
    const t = setup(SUB);
    expect(t.has("update_business_details")).toBe(true);
    expect(await t.run("update_business_details", { sub_account_id: SUB, business_phone: "+91 90000 00000" })).toEqual({ id: SUB, businessPhone: "+91 90000 00000", businessAddress: "12 MG Road, Bengaluru" });
    expect(saved).toEqual([[SUB, { phone: "+91 90000 00000", address: "12 MG Road, Bengaluru" }]]);
  });

  it("an empty string clears one", async () => {
    expect(await setup().run("update_business_details", { sub_account_id: SUB, business_address: "" })).toEqual({ id: SUB, businessPhone: "+91 98765 43210", businessAddress: null });
  });
});
