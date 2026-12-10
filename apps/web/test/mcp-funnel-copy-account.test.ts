import { describe, expect, it, vi } from "vitest";

// copy_funnel_to_account with the core function replaced: admin of both accounts, copies as the signed-in person and
// returns the copy in the other account with what to set again.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const TARGET = "44444444-2222-4333-8444-555555555555";
const FUNNEL = "22222222-2222-4333-8444-555555555555";
const COPY = "33333333-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    copyFunnelToAccount: async (_tx: unknown, scope: unknown, id: string, target: string) => {
      calls.push(["copy", scope, id, target]);
      return { id: COPY, name: "March class", gaps: ["product"] };
    },
    getFunnel: async (_tx: unknown, sub: string, id: string) =>
      id === COPY && sub === TARGET ? { id, status: "draft", steps: [{ id: "s1", name: "Registration", kind: "page", pageId: "p1", slug: "march-class" }] } : null,
  };
});

const { pageTools } = await import("../src/lib/mcp/tools-pages");

function setup(levels: Record<string, string>) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async (sub: string) => ({ level: levels[sub] ?? "user", scope: { agencyId: "a", subAccountId: sub, userId: "u" } }),
  };
  pageTools(tool, ctx as never);
  return tools.get("copy_funnel_to_account")!;
}

describe("MCP copy_funnel_to_account", () => {
  it("copies into the other account and returns the copy there with its gaps", async () => {
    const out = await setup({ [SUB]: "admin", [TARGET]: "admin" })({ sub_account_id: SUB, funnel_id: FUNNEL, target_sub_account_id: TARGET });
    expect(calls).toEqual([["copy", { agencyId: "a", subAccountId: SUB, userId: "u" }, FUNNEL, TARGET]]);
    expect(out).toMatchObject({
      id: COPY,
      subAccountId: TARGET,
      gaps: ["product"],
      url: `https://crm.example.test/s/${TARGET}/funnels/${COPY}`,
      steps: [{ name: "Registration", slug: "march-class" }],
    });
  });

  it("needs admin in both accounts", async () => {
    calls.length = 0;
    await expect(setup({ [SUB]: "user", [TARGET]: "admin" })({ sub_account_id: SUB, funnel_id: FUNNEL, target_sub_account_id: TARGET })).rejects.toThrow("Only admins");
    await expect(setup({ [SUB]: "admin", [TARGET]: "user" })({ sub_account_id: SUB, funnel_id: FUNNEL, target_sub_account_id: TARGET })).rejects.toThrow("admin of the client account");
    expect(calls).toEqual([]);
  });
});
