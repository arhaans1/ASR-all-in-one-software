import { beforeEach, describe, expect, it, vi } from "vitest";

// list_goals / create_goal / update_goal / delete_goal with the core functions replaced: module and admin checks,
// idempotent create by name, filters mapped to core's shape, and replies with progress and the Reporting link.
vi.mock("server-only", () => ({}));
const G1 = "11111111-1111-4111-8111-111111111111";
const PRODUCT = "22222222-2222-4222-8222-222222222222";
const SUB = "33333333-2222-4333-8444-555555555555";
type Row = { id: string; subAccountId: string; name: string; metric: string; target: number; currency: string; period: string; startsOn: string | null; endsOn: string | null; filter: Record<string, string>; status: string };
let rows: Row[] = [];
const calls: unknown[][] = [];
const progress = { value: 0, percent: 0, from: "2026-12-01", to: "2026-12-31", elapsed: 0.2, state: "behind" as const };
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    listGoalRows: async () => rows,
    listGoals: async (_tx: unknown, _s: string, opts: { archived?: boolean }) => (calls.push(["list", opts]), rows.map((g) => real.goalView(g as never, progress))),
    getGoal: async (_tx: unknown, _s: string, id: string) => rows.find((g) => g.id === id) ?? null,
    goalProgress: async () => progress,
    createGoal: async (_tx: unknown, _scope: unknown, input: Record<string, unknown>) => {
      calls.push(["create", input]);
      rows.push({ id: "new-goal", subAccountId: SUB, name: input.name as string, metric: input.metric as string, target: 50000000, currency: "INR", period: "month", startsOn: null, endsOn: null, filter: {}, status: "active" });
      return "new-goal";
    },
    updateGoal: async (_tx: unknown, _s: string, id: string, input: unknown) => void calls.push(["update", id, input]),
    setGoalStatus: async (_tx: unknown, _s: string, id: string, status: string) => void calls.push(["status", id, status]),
    deleteGoal: async (_tx: unknown, _s: string, id: string) => void calls.push(["delete", id]),
  };
});

const { goalTools } = await import("../src/lib/mcp/tools-goals");

function setup(level: string, modules = ["reporting"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, modules, features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  goalTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP goal tools", () => {
  beforeEach(() => {
    calls.length = 0;
    rows = [];
  });

  it("creates a revenue goal for one product and returns it with progress in rupees and the Reporting link", async () => {
    const out = (await setup("admin")("create_goal")({ sub_account_id: SUB, name: "December revenue", metric: "revenue", target: 500000, period: "month", product_id: PRODUCT })) as Record<string, unknown>;
    expect(calls[0]).toEqual(["create", { name: "December revenue", metric: "revenue", target: 500000, period: "month", filter: { productId: PRODUCT } }]);
    expect(out).toMatchObject({ created: true, id: "new-goal", name: "December revenue", metric: "revenue", money: true, target: 500000, currency: "INR", url: `https://crm.example.test/s/${SUB}/reporting` });
    expect(out.progress).toMatchObject({ from: "2026-12-01", to: "2026-12-31", state: "behind" });
  });

  it("updates a goal with the same name instead of adding a second (idempotent), and archives on request", async () => {
    rows = [{ id: G1, subAccountId: SUB, name: "Calls booked", metric: "appointments_booked", target: 40, currency: "INR", period: "week", startsOn: null, endsOn: null, filter: {}, status: "active" }];
    const out = (await setup("admin")("create_goal")({ name: "calls booked", target: 50, status: "archived" })) as Record<string, unknown>;
    expect(calls).toEqual([["update", G1, { name: "calls booked", target: 50 }], ["status", G1, "archived"]]);
    expect(out).toMatchObject({ created: false, id: G1 });
  });

  it("update_goal changes only what's passed; a filter given as null counts everything again", async () => {
    rows = [{ id: G1, subAccountId: SUB, name: "Sales", metric: "orders_paid", target: 10, currency: "INR", period: "month", startsOn: null, endsOn: null, filter: { productId: PRODUCT }, status: "active" }];
    await setup("admin")("update_goal")({ goal_id: G1, period: "custom", starts_on: "2026-12-01", ends_on: "2026-12-15", product_id: null });
    expect(calls).toEqual([["update", G1, { period: "custom", startsOn: "2026-12-01", endsOn: "2026-12-15", filter: {} }]]);
    await expect(setup("admin")("update_goal")({ goal_id: "44444444-4444-4444-8444-444444444444", target: 1 })).rejects.toThrow("No goal with that id");
  });

  it("create_goal needs a metric and a target for a new goal", async () => {
    await expect(setup("admin")("create_goal")({ name: "Vague" })).rejects.toThrow("Give the goal a metric and a target.");
    expect(calls).toEqual([]);
  });

  it("anyone with Reporting lists goals; only admins change them; without Reporting, nothing", async () => {
    rows = [{ id: G1, subAccountId: SUB, name: "Leads", metric: "new_contacts", target: 100, currency: "INR", period: "month", startsOn: null, endsOn: null, filter: {}, status: "active" }];
    const listed = (await setup("user")("list_goals")({ include_archived: true })) as { goals: { id: string; target: number }[]; url: string };
    expect(listed.goals).toEqual([expect.objectContaining({ id: G1, target: 100 })]);
    expect(calls[0]).toEqual(["list", { archived: true }]);
    await expect(setup("user")("create_goal")({ name: "X", metric: "new_contacts", target: 1 })).rejects.toThrow("Only admins can change goals.");
    await expect(setup("user")("delete_goal")({ goal_id: G1 })).rejects.toThrow("Only admins can change goals.");
    await expect(setup("user", ["contacts"])("list_goals")({})).rejects.toThrow("Reporting isn't turned on for you");
    expect(await setup("admin")("delete_goal")({ goal_id: G1 })).toEqual({ deleted: true, id: G1 });
  });
});
