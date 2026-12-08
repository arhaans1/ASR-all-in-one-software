import { beforeEach, describe, expect, it, vi } from "vitest";

// add_funnel_step (page types and starts), duplicate_funnel_step and remove_funnel_step, with the core functions
// replaced: checks admin-only access, what's passed to core and the reply.
vi.mock("server-only", () => ({}));
const calls: unknown[] = [];
let refs: { kind: string; id: string; name: string }[] = [];
let steps: { id: string; key: string; name: string; kind: string; pageId: string | null; slug: string | null; url: string | null }[] = [];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    addFunnelStep: async (_tx: unknown, _scope: unknown, _f: string, input: unknown) => (calls.push(["add", input]), { id: "new", pageId: "p-new" }),
    duplicateFunnelStep: async (_tx: unknown, _scope: unknown, _f: string, id: string) => (calls.push(["duplicate", id]), { id: "copy" }),
    removeFunnelStep: async (_tx: unknown, _s: string, _f: string, id: string, opts: unknown) => (calls.push(["remove", id, opts]), { removed: id, pageKept: "p1" }),
    funnelStepReferences: async (_tx: unknown, _s: string, _f: string, id: string) => (calls.push(["refs", id]), refs),
    moveFunnelStep: async (_tx: unknown, _s: string, _f: string, id: string, to: number) => (calls.push(["move", id, to]), []),
    publishFunnelStepPage: async (_tx: unknown, _s: string, _f: string, id: string) => void calls.push(["publish", id]),
    instantiateFunnelTemplate: async (_tx: unknown, _scope: unknown, input: { type: string; name: string }) => (calls.push(["create", input.type]), { id: "f-new", name: input.name }),
    getFunnel: async () => ({ id: "f", name: "Launch", status: "draft", steps, checklist: [] }),
    listDomains: async () => [],
  };
});

const { pageTools } = await import("../src/lib/mcp/tools-pages");
const SUB = "11111111-2222-4333-8444-555555555555";
const FUNNEL = "22222222-2222-4333-8444-555555555555";
const STEP = "33333333-2222-4333-8444-555555555555";
const PAGE = "44444444-2222-4333-8444-555555555555";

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

describe("MCP funnel builder tools", () => {
  beforeEach(() => {
    calls.length = 0;
    steps = [{ id: STEP, key: "optin_1a2b3c4d", name: "Opt-in", kind: "page", pageId: "p1", slug: "launch", url: null }];
  });

  it("create_funnel_from_template takes the new types, and a blank funnel says how to add steps", async () => {
    const t = setup("admin");
    const out = (await t("create_funnel_from_template")({ sub_account_id: SUB, type: "blank", name: "Launch" })) as { next: string };
    expect(out.next).toMatch(/add_funnel_step/);
    await t("create_funnel_from_template")({ sub_account_id: SUB, type: "lead_gen", name: "Guide" });
    expect(calls).toEqual([
      ["create", "blank"],
      ["create", "lead_gen"],
    ]);
    const types = (await t("list_funnel_types")({})) as { type: string; ready: boolean }[];
    expect(types.filter((x) => x.type === "lead_gen" || x.type === "blank").map((x) => x.ready)).toEqual([true, true]);
  });

  it("add_funnel_step: a typed page from a starter layout, named after its type, and the page type in the reply", async () => {
    const out = (await setup("admin")("add_funnel_step")({ sub_account_id: SUB, funnel_id: FUNNEL, page_type: "thank_you", start: "layout", publish: true })) as { steps: { pageType: string | null }[] };
    expect(calls).toEqual([
      ["add", { kind: "page", name: "Thank-you page", pageType: "thank_you", start: "layout", copyPageId: null, afterStepId: STEP }],
      ["publish", "new"],
    ]);
    expect(out.steps[0]!.pageType).toBe("optin");
  });

  it("add_funnel_step: a copy of a page at position 1, and a link step", async () => {
    const add = setup("admin")("add_funnel_step");
    await add({ sub_account_id: SUB, funnel_id: FUNNEL, name: "Sales", page_type: "sales", start: "copy", copy_page_id: PAGE, position: 1 });
    await add({ sub_account_id: SUB, funnel_id: FUNNEL, name: "Group", url: "https://chat.whatsapp.com/x" });
    expect(calls).toEqual([
      ["add", { kind: "page", name: "Sales", pageType: "sales", start: "copy", copyPageId: PAGE, afterStepId: null }],
      ["move", "new", 0],
      ["add", { kind: "link", name: "Group", url: "https://chat.whatsapp.com/x", afterStepId: STEP }],
    ]);
  });

  it("add_funnel_step: a blank funnel's first step goes first", async () => {
    steps = [];
    await setup("admin")("add_funnel_step")({ sub_account_id: SUB, funnel_id: FUNNEL, page_type: "optin", start: "layout" });
    expect(calls).toEqual([["add", { kind: "page", name: "Opt-in page", pageType: "optin", start: "layout", copyPageId: null, afterStepId: null }]]);
  });

  it("add_funnel_step refuses mixed or incomplete options", async () => {
    const add = setup("admin")("add_funnel_step");
    await expect(add({ sub_account_id: SUB, funnel_id: FUNNEL, name: "X", start: "copy" })).rejects.toThrow(/copy_page_id/);
    await expect(add({ sub_account_id: SUB, funnel_id: FUNNEL, name: "X", copy_page_id: PAGE })).rejects.toThrow(/start: copy/);
    await expect(add({ sub_account_id: SUB, funnel_id: FUNNEL, name: "X", url: "https://x.test", page_type: "sales" })).rejects.toThrow(/not links/);
    await expect(add({ sub_account_id: SUB, funnel_id: FUNNEL })).rejects.toThrow(/Pass page_id/);
    expect(calls).toEqual([]);
  });

  it("duplicate_funnel_step and remove_funnel_step (references first, then force)", async () => {
    const t = setup("admin");
    await t("duplicate_funnel_step")({ sub_account_id: SUB, funnel_id: FUNNEL, step_id: STEP });
    refs = [{ kind: "form", id: "f1", name: "Opt-in" }];
    expect(await t("remove_funnel_step")({ sub_account_id: SUB, funnel_id: FUNNEL, step_id: STEP })).toMatchObject({ removed: false, references: refs });
    expect(await t("remove_funnel_step")({ sub_account_id: SUB, funnel_id: FUNNEL, step_id: STEP, force: true })).toMatchObject({ removed: true });
    refs = [];
    expect(calls).toEqual([
      ["duplicate", STEP],
      ["refs", STEP],
      ["refs", STEP],
      ["remove", STEP, { force: true }],
    ]);
  });

  it("only admins can add, duplicate or remove steps", async () => {
    const t = setup("user");
    await expect(t("add_funnel_step")({ sub_account_id: SUB, funnel_id: FUNNEL, name: "X" })).rejects.toThrow(/Only admins/);
    await expect(t("duplicate_funnel_step")({ sub_account_id: SUB, funnel_id: FUNNEL, step_id: STEP })).rejects.toThrow(/Only admins/);
    await expect(t("remove_funnel_step")({ sub_account_id: SUB, funnel_id: FUNNEL, step_id: STEP })).rejects.toThrow(/Only admins/);
    expect(calls).toEqual([]);
  });
});
