import { describe, expect, it, vi } from "vitest";

// The pipeline report tool, with the core report replaced: the Reporting module check, conversion per stage, the page
// link and an unknown pipeline refused.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const PIPE = "22222222-2222-4333-8444-555555555555";
const OTHER = "33333333-2222-4333-8444-555555555555";
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    pipelineReport: async (_tx: unknown, _sub: string, dates: { fromDay: string; toDay: string; days: number }, pipelineId?: string | null) => ({
      days: dates.days,
      dates: [dates.fromDay, dates.toDay],
      pipelines: [{ id: PIPE, name: "Sales" }],
      pipelineId: PIPE,
      stages: [
        { stageId: "s1", name: "New", openDeals: 2, openValue: 1000, reached: 3, reachedValue: 3000, movedOn: 2, avgDays: 1.5 },
        { stageId: "s2", name: "Won", openDeals: 0, openValue: 0, reached: 0, reachedValue: 0, movedOn: 0, avgDays: null },
      ],
      won: { deals: 1, value: 999 },
      asked: pipelineId,
    }),
  };
});

const { moreTools } = await import("../src/lib/mcp/tools-more");

function setup(modules: string[] = ["reporting"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "user", modules, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  moreTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP pipeline report", () => {
  it("returns each stage's conversion and the report link", async () => {
    const out = (await setup()("get_pipeline_report")({ days: 90 })) as { stages: { conversion: number | null }[]; url: string; won: unknown };
    expect(out.stages.map((s) => s.conversion)).toEqual([0.667, null]);
    expect(out.won).toEqual({ deals: 1, value: 999 });
    expect(out.url).toBe(`https://crm.example.test/s/${SUB}/reporting/pipeline?range=90d&pipeline=${PIPE}`);
  });

  it("takes a preset or a first and a last day instead of days, like the app's date picker", async () => {
    const run = (args: Record<string, unknown>) => setup()("get_pipeline_report")(args) as Promise<{ url: string; dates: string[]; days: number }>;
    const custom = await run({ days: 30, from: "2026-01-05", to: "2026-01-11" });
    expect(custom).toMatchObject({ dates: ["2026-01-05", "2026-01-11"], days: 7 });
    expect(custom.url).toContain("range=custom&from=2026-01-05&to=2026-01-11");
    expect(await run({ days: 30, range: "yesterday" })).toMatchObject({ days: 1 });
    await expect(run({ from: "2026-01-05" })).rejects.toThrow(/both from and to/);
    await expect(run({ from: "2026-01-11", to: "2026-01-05" })).rejects.toThrow(/from is after to/);
  });

  it("refuses an unknown pipeline and needs Reporting", async () => {
    await expect(setup()("get_pipeline_report")({ pipeline_id: OTHER, days: 30 })).rejects.toThrow(/No pipeline/);
    await expect(setup(["contacts"])("get_pipeline_report")({ days: 30 })).rejects.toThrow(/isn't turned on/);
  });
});
