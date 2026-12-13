import { beforeEach, describe, expect, it, vi } from "vitest";

// create_pipeline, stages and deletes, with the core functions replaced by an in-memory pipeline:
// admin-only and module checks, idempotent creates, position handling and the reply.
vi.mock("server-only", () => ({}));
type Stage = { id: string; name: string; position: number };
let pipes: { id: string; name: string; stages: Stage[]; allowDuplicateDeals?: boolean }[] = [];
const calls: unknown[] = [];
const P1 = "11111111-1111-4111-8111-111111111111";
const S = (n: number) => `22222222-2222-4222-8222-00000000000${n}`;
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  const find = (id: string) => pipes.find((p) => p.id === id)!;
  const order = (p: { stages: Stage[] }) => [...p.stages].sort((a, b) => a.position - b.position);
  return {
    ...real,
    listPipelineSummaries: async () => pipes.map((p) => ({ id: p.id, name: p.name, allowDuplicateDeals: p.allowDuplicateDeals ?? false, openDeals: 0, stageCount: p.stages.length })),
    listStages: async (_tx: unknown, _s: string, id: string) => order(find(id)),
    createPipeline: async (_tx: unknown, _scope: unknown, input: { name: string; stages?: string[] }) => {
      calls.push(["create", input]);
      pipes.push({ id: "new-p", name: input.name, stages: (input.stages ?? ["New"]).map((name, position) => ({ id: `new-s${position}`, name, position })) });
      return "new-p";
    },
    renamePipeline: async (_tx: unknown, _s: string, id: string, name: string) => void (calls.push(["rename", id, name]), (find(id).name = name)),
    deletePipeline: async (_tx: unknown, _s: string, id: string) => void calls.push(["delete", id]),
    setPipelineAllowDuplicates: async (_tx: unknown, _s: string, id: string, allow: boolean) =>
      void (calls.push(["duplicates", id, allow]), (find(id).allowDuplicateDeals = allow)),
    addStage: async (_tx: unknown, _scope: unknown, id: string, name: string) => {
      calls.push(["add", id, name]);
      const p = find(id);
      p.stages.push({ id: S(9), name, position: p.stages.length });
      return S(9);
    },
    renameStage: async (_tx: unknown, _s: string, id: string, name: string) => void calls.push(["rename_stage", id, name]),
    reorderStages: async (_tx: unknown, _s: string, id: string, ids: string[]) => {
      calls.push(["reorder", ids]);
      for (const st of find(id).stages) st.position = ids.indexOf(st.id);
    },
    listLostReasons: async (_tx: unknown, _s: string, limit: number) => (calls.push(["lost", limit]), ["Budget", "No reply"]),
    deleteStage: async (_tx: unknown, _s: string, id: string, to: string | null) => void calls.push(["delete_stage", id, to]),
  };
});

const { pipelineTools } = await import("../src/lib/mcp/tools-pipelines");
const SUB = "33333333-2222-4333-8444-555555555555";

function setup(level: string, modules = ["opportunities"], features: Record<string, string> = {}) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, modules, features, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  pipelineTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP pipeline tools", () => {
  beforeEach(() => {
    calls.length = 0;
    pipes = [{ id: P1, name: "Sales", stages: [{ id: S(1), name: "New", position: 0 }, { id: S(2), name: "Call booked", position: 1 }, { id: S(3), name: "Won", position: 2 }] }];
  });

  it("creates a pipeline with its stages and returns ids and the board link", async () => {
    const out = (await setup("admin")("create_pipeline")({ sub_account_id: SUB, name: "CAM funnel", stages: ["Lead", "Bought ₹699", "Booked call"] })) as Record<string, unknown>;
    expect(calls).toEqual([["create", { name: "CAM funnel", stages: ["Lead", "Bought ₹699", "Booked call"] }]]);
    expect(out).toMatchObject({ created: true, id: "new-p", name: "CAM funnel", url: `https://crm.example.test/s/${SUB}/opportunities?pipeline=new-p` });
    expect((out.stages as Stage[]).map((s) => s.name)).toEqual(["Lead", "Bought ₹699", "Booked call"]);
  });

  it("returns the existing pipeline when the name is taken (any case) instead of making a second", async () => {
    const out = await setup("admin")("create_pipeline")({ name: " sales ", stages: ["X"] });
    expect(calls).toEqual([]);
    expect(out).toMatchObject({ created: false, id: P1, name: "Sales" });
  });

  it("adds a stage at a position, and reuses a stage with the same name", async () => {
    const add = setup("admin")("add_pipeline_stage");
    const out = (await add({ pipeline_id: P1, name: "Paid", position: 2 })) as { created: boolean; stageId: string; pipeline: { stages: Stage[] } };
    expect(out.created).toBe(true);
    expect(out.pipeline.stages.map((s) => s.name)).toEqual(["New", "Paid", "Call booked", "Won"]);
    calls.length = 0;
    const again = (await add({ pipeline_id: P1, name: "paid" })) as { created: boolean; stageId: string };
    expect(again).toMatchObject({ created: false, stageId: S(9) });
    expect(calls).toEqual([]);
  });

  it("a position past the end puts the stage last", async () => {
    const out = (await setup("admin")("add_pipeline_stage")({ pipeline_id: P1, name: "Won", position: 99 })) as { pipeline: { stages: Stage[] } };
    expect(out.pipeline.stages.map((s) => s.name)).toEqual(["New", "Call booked", "Won"]);
  });

  it("reorders only with every stage once", async () => {
    const reorder = setup("admin")("reorder_pipeline_stages");
    await expect(reorder({ pipeline_id: P1, stage_ids: [S(3), S(1)] })).rejects.toThrow("Pass every stage of this pipeline exactly once (it has 3");
    const out = (await reorder({ pipeline_id: P1, stage_ids: [S(3), S(1), S(2)] })) as { stages: Stage[] };
    expect(out.stages.map((s) => s.name)).toEqual(["Won", "New", "Call booked"]);
  });

  it("renames and deletes stages and pipelines, finding the stage's pipeline", async () => {
    const t = setup("owner");
    expect(await t("rename_pipeline_stage")({ stage_id: S(2), name: "Strategy call" })).toMatchObject({ stageId: S(2), pipeline: { id: P1 } });
    expect(await t("delete_pipeline_stage")({ stage_id: S(2), move_deals_to_stage_id: S(1) })).toMatchObject({ ok: true, deletedStageId: S(2) });
    expect(await t("rename_pipeline")({ pipeline_id: P1, name: "Sales 2" })).toMatchObject({ name: "Sales 2" });
    expect(await t("delete_pipeline")({ pipeline_id: P1 })).toEqual({ ok: true, deletedPipelineId: P1 });
    expect(calls).toEqual([["rename_stage", S(2), "Strategy call"], ["delete_stage", S(2), S(1)], ["rename", P1, "Sales 2"], ["delete", P1]]);
    await expect(t("delete_pipeline_stage")({ stage_id: "44444444-4444-4444-8444-444444444444" })).rejects.toThrow("That stage doesn't exist");
  });

  it("turns Allow duplicate deals on and off (off by default), also when creating a pipeline", async () => {
    const t = setup("admin");
    expect(await t("set_pipeline_duplicate_deals")({ pipeline_id: P1, allow: true })).toMatchObject({ id: P1, allowDuplicateDeals: true });
    expect(await t("set_pipeline_duplicate_deals")({ pipeline_id: P1, allow: false })).toMatchObject({ id: P1, allowDuplicateDeals: false });
    await t("create_pipeline")({ name: "Renewals", allow_duplicate_deals: true });
    expect(calls).toEqual([["duplicates", P1, true], ["duplicates", P1, false], ["create", { name: "Renewals", stages: undefined, allowDuplicateDeals: true }]]);
    await expect(setup("user")("set_pipeline_duplicate_deals")({ pipeline_id: P1, allow: true })).rejects.toThrow("Only admins can change pipelines.");
  });

  it("is admin-only and needs Opportunities, like the app", async () => {
    await expect(setup("user")("create_pipeline")({ name: "X" })).rejects.toThrow("Only admins can change pipelines.");
    await expect(setup("admin", ["contacts"])("add_pipeline_stage")({ pipeline_id: P1, name: "X" })).rejects.toThrow("Opportunities isn't turned on for you");
    await expect(setup("admin", ["opportunities"], { opportunities: "locked" })("rename_pipeline")({ pipeline_id: P1, name: "X" })).rejects.toThrow("isn't included in this client account's plan");
    expect(calls).toEqual([]);
  });

  it("lists lost reasons for anyone with Opportunities, not only admins", async () => {
    expect(await setup("user")("list_lost_reasons")({ limit: 5 })).toEqual({ reasons: ["Budget", "No reply"] });
    expect(calls).toEqual([["lost", 5]]);
    await expect(setup("user", ["contacts"])("list_lost_reasons")({ limit: 5 })).rejects.toThrow("Opportunities isn't turned on for you");
  });
});
