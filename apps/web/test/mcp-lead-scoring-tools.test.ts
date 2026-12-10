import { beforeEach, describe, expect, it, vi } from "vitest";

// The lead scoring rule tools, with the core database functions replaced: who may change rules, that only rules (never
// ordinary automations) can be changed or deleted, and what gets saved.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const RULE = "22222222-2222-4333-8444-555555555555";
const WF = "44444444-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    listScoreRules: async () => ({
      rules: [{ id: RULE, name: "Gets a tag: vip (+20)", status: "paused", event: "tag_added", ref: "vip", points: 20 }],
      other: [{ id: WF, name: "Edited by hand" }],
    }),
    saveScoreRule: async (_tx: unknown, scope: { subAccountId: string }, id: string | null, input: unknown) => (calls.push(["save", scope.subAccountId, id, input]), id ?? RULE),
    setScoreRuleOn: async (_tx: unknown, sub: string, id: string, on: boolean) => void calls.push(["on", sub, id, on]),
    deleteScoreRule: async (_tx: unknown, sub: string, id: string) => void calls.push(["delete", sub, id]),
  };
});

const { emailTools } = await import("../src/lib/mcp/tools-email");

function setup(level = "admin", modules: string[] = ["automations"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, modules, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  emailTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP lead scoring rule tools", () => {
  beforeEach(() => void (calls.length = 0));

  it("lists rules with on / off, the events and the page link", async () => {
    const out = (await setup()("list_lead_scoring_rules")({})) as { rules: { on: boolean }[]; other: unknown[]; events: Record<string, unknown>; url: string };
    expect(out.rules[0]).toMatchObject({ id: RULE, on: false, points: 20 });
    expect(out.other).toHaveLength(1);
    expect(out.events.form_submitted).toBeTruthy();
    expect(out.url).toBe(`https://crm.example.test/s/${SUB}/automations/lead-scoring`);
  });

  it("adds a rule and changes one", async () => {
    expect(await setup()("save_lead_scoring_rule")({ event: "form_submitted", points: 10 })).toMatchObject({ id: RULE, on: true });
    expect(calls[0]).toEqual(["save", SUB, null, { event: "form_submitted", ref: "", refLabel: "", points: 10 }]);
    await setup()("save_lead_scoring_rule")({ rule_id: RULE, event: "tag_added", ref: "vip", points: -5 });
    expect(calls[1]).toEqual(["save", SUB, RULE, { event: "tag_added", ref: "vip", refLabel: "", points: -5 }]);
  });

  it("turns a rule on or off and deletes it", async () => {
    await setup()("set_lead_scoring_rule_status")({ rule_id: RULE, on: true });
    await setup()("delete_lead_scoring_rule")({ rule_id: RULE });
    expect(calls).toEqual([["on", SUB, RULE, true], ["delete", SUB, RULE]]);
  });

  it("never touches an ordinary automation", async () => {
    await expect(setup()("delete_lead_scoring_rule")({ rule_id: WF })).rejects.toThrow(/No lead scoring rule with that id/);
    await expect(setup()("set_lead_scoring_rule_status")({ rule_id: WF, on: false })).rejects.toThrow(/No lead scoring rule/);
    await expect(setup()("save_lead_scoring_rule")({ rule_id: WF, event: "email_opened", points: 1 })).rejects.toThrow(/No lead scoring rule/);
    expect(calls).toEqual([]);
  });

  it("needs an admin with Automations to change rules", async () => {
    await expect(setup("user")("save_lead_scoring_rule")({ event: "email_opened", points: 1 })).rejects.toThrow(/Only admins with Automations/);
    await expect(setup("admin", [])("delete_lead_scoring_rule")({ rule_id: RULE })).rejects.toThrow(/Only admins with Automations/);
    expect(calls).toEqual([]);
  });
});
