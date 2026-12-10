import { beforeEach, describe, expect, it, vi } from "vitest";

// Agency templates (snapshots) through the connector, with the core functions replaced: agency membership first,
// templates of this agency only, and share links built from the token.
vi.mock("server-only", () => ({}));
const AG = "11111111-2222-4333-8444-555555555555";
const OTHER = "22222222-2222-4333-8444-555555555555";
const T1 = "33333333-2222-4333-8444-555555555555";
const T2 = "44444444-2222-4333-8444-555555555555";
const SUB = "55555555-2222-4333-8444-555555555555";
const TOKEN = "a".repeat(64);
const calls: { name: string; args: unknown[] }[] = [];
const row = (id: string, token: string | null = null) => ({
  id, name: id === T1 ? "Dental starter" : "Imported", description: null, source_name: "Smile", source_live: true, counts: { forms: 2 },
  created_at: "2026-12-01", plans: 0, version: 1, refreshed_at: null, accounts: 3, share_token: token, shared_at: null, imported_from: null,
});
let templates = [row(T1)];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  const rec = (name: string, out?: unknown) => async (...args: unknown[]) => (calls.push({ name, args: args.slice(1) }), out);
  return {
    ...real,
    getAgencyAccess: async (_tx: unknown, _u: string, id: string) => (id === AG ? { role: "owner" } : null),
    listSnapshots: async () => templates,
    captureSnapshot: async (_tx: unknown, a: string, input: unknown) => {
      calls.push({ name: "captureSnapshot", args: [a, input] });
      templates = [...templates, row(T2)];
      return T2;
    },
    loadSnapshot: rec("loadSnapshot", { forms: 2 }),
    refreshSnapshot: rec("refreshSnapshot", 2),
    snapshotAccounts: async () => [{ sub_account_id: SUB, name: "Smile", version: 1, copied_at: "2026-12-02" }],
    pushSnapshot: rec("pushSnapshot", [{ sub_account_id: SUB, name: "Smile", updated: 1 }]),
    shareSnapshot: async (_tx: unknown, id: string, on: boolean) => (calls.push({ name: "shareSnapshot", args: [id, on] }), on ? TOKEN : null),
    importSharedSnapshot: async (_tx: unknown, token: string, a: string) => {
      calls.push({ name: "importSharedSnapshot", args: [token, a] });
      templates = [...templates, row(T2)];
      return T2;
    },
    deleteSnapshot: rec("deleteSnapshot"),
  };
});

const { templateTools } = await import("../src/lib/mcp/tools-templates");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = { userId: "u", origin: "https://crm.example.test", as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}), account: async () => ({}) };
  templateTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}
const called = (name: string) => calls.filter((c) => c.name === name);

beforeEach(() => {
  calls.length = 0;
  templates = [row(T1, TOKEN)];
});

describe("MCP templates", () => {
  it("lists the agency's templates with their share links, members only", async () => {
    const out = (await setup()("list_templates")({ agency_id: AG })) as { templates: { shareLink: string; accountsWithCopies: number }[] };
    expect(out.templates[0]).toMatchObject({ shareLink: `https://crm.example.test/templates/shared/${TOKEN}`, accountsWithCopies: 3 });
    await expect(setup()("list_templates")({ agency_id: OTHER })).rejects.toThrow(/not a member/);
  });

  it("creates one from an account and returns it", async () => {
    const out = await setup()("create_template")({ agency_id: AG, source_sub_account_id: SUB, name: "Imported", categories: ["forms", "pages"] });
    expect(called("captureSnapshot")[0]!.args).toEqual([AG, { name: "Imported", description: undefined, sourceSubAccountId: SUB, categories: ["forms", "pages"] }]);
    expect(out).toMatchObject({ id: T2, shareLink: null });
  });

  it("loads, refreshes, pushes and lists accounts only for this agency's templates", async () => {
    expect(await setup()("load_template")({ agency_id: AG, template_id: T1, sub_account_id: SUB })).toEqual({ copied: { forms: 2 } });
    expect(called("loadSnapshot")[0]!.args).toEqual([T1, SUB]);
    expect(await setup()("refresh_template")({ agency_id: AG, template_id: T1 })).toEqual({ version: 2 });
    expect(await setup()("push_template")({ agency_id: AG, template_id: T1, sub_account_ids: [SUB] })).toMatchObject({ results: [{ updated: 1 }] });
    expect(called("pushSnapshot")[0]!.args).toEqual([T1, { subAccountIds: [SUB] }]);
    expect(await setup()("list_template_accounts")({ agency_id: AG, template_id: T1 })).toEqual([{ subAccountId: SUB, name: "Smile", version: 1, copiedAt: "2026-12-02" }]);
    await expect(setup()("load_template")({ agency_id: AG, template_id: T2, sub_account_id: SUB })).rejects.toThrow(/No template/);
  });

  it("shares, imports from a pasted link and deletes", async () => {
    expect(await setup()("share_template")({ agency_id: AG, template_id: T1, on: false })).toEqual({ shareLink: null });
    await setup()("import_shared_template")({ agency_id: AG, link: `https://other.test/templates/shared/${TOKEN.toUpperCase()}` });
    expect(called("importSharedSnapshot")[0]!.args).toEqual([TOKEN, AG]);
    expect(await setup()("delete_template")({ agency_id: AG, template_id: T1 })).toEqual({ ok: true, name: "Dental starter" });
    expect(called("deleteSnapshot")[0]!.args).toEqual([T1]);
  });
});
