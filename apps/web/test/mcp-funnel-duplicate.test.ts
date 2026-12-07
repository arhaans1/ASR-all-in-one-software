import { describe, expect, it, vi } from "vitest";

// duplicate_funnel with the core function replaced: it copies as the signed-in admin and returns the copy's steps and link.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const FUNNEL = "22222222-2222-4333-8444-555555555555";
const COPY = "33333333-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    duplicateFunnel: async (_tx: unknown, scope: unknown, id: string) => {
      calls.push(["duplicate", scope, id]);
      if (id !== FUNNEL) throw new real.UserFacingError("That funnel no longer exists.");
      return { id: COPY, name: "March class (copy)" };
    },
    getFunnel: async (_tx: unknown, _s: string, id: string) =>
      id === COPY ? { id, status: "draft", steps: [{ id: "s1", name: "Registration", kind: "page", pageId: "p1", slug: "march-class-copy" }] } : null,
  };
});

const { pageTools } = await import("../src/lib/mcp/tools-pages");

function setup(level: string) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  pageTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP duplicate_funnel", () => {
  it("copies the funnel and returns the draft copy with its steps and link", async () => {
    const out = await setup("admin")("duplicate_funnel")({ sub_account_id: SUB, funnel_id: FUNNEL });
    expect(calls).toEqual([["duplicate", { agencyId: "a", subAccountId: SUB, userId: "u" }, FUNNEL]]);
    expect(out).toMatchObject({
      id: COPY,
      name: "March class (copy)",
      status: "draft",
      url: `https://crm.example.test/s/${SUB}/funnels/${COPY}`,
      steps: [{ id: "s1", name: "Registration", kind: "page", slug: "march-class-copy" }],
    });
  });

  it("only admins; an unknown funnel is refused", async () => {
    calls.length = 0;
    await expect(setup("user")("duplicate_funnel")({ sub_account_id: SUB, funnel_id: FUNNEL })).rejects.toThrow("Only admins");
    expect(calls).toEqual([]);
    await expect(setup("admin")("duplicate_funnel")({ sub_account_id: SUB, funnel_id: COPY })).rejects.toThrow("no longer exists");
  });
});
