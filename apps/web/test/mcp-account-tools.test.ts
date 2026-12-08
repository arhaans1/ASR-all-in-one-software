import { describe, expect, it, vi, beforeEach } from "vitest";

// Editing, deleting (archiving) and restoring client accounts over MCP, with the core functions replaced
// (the permission checks themselves run in the database and are covered in packages/db/test/rls.test.ts).
vi.mock("server-only", () => ({}));
const AGENCY = "aaaaaaaa-2222-4333-8444-555555555555";
const SUB = "11111111-2222-4333-8444-555555555555";
const OTHER = "99999999-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
let sub = { id: SUB, name: "Acme", kind: "client", timezone: "Asia/Kolkata", management: "managed" };

vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getAgencyAccess: async (_tx: unknown, _u: string, agencyId: string) => (agencyId === AGENCY ? { agency: { id: AGENCY, name: "Agency" }, role: "owner" } : null),
    listSubAccounts: async () => [sub],
    updateSubAccount: async (_tx: unknown, id: string, input: { name: string; timezone: string; kind?: string; management?: string }) => {
      calls.push(["update", id, input]);
      sub = { ...sub, name: input.name, timezone: input.timezone, kind: input.kind ?? sub.kind, management: input.management ?? sub.management };
    },
    createSubAccount: async (_tx: unknown, input: Record<string, unknown>) => {
      calls.push(["create", input]);
      return SUB;
    },
    setFunnelTypeIfAllowed: async (_tx: unknown, _id: string, type?: string) => {
      calls.push(["funnel", type]);
      return type ?? null;
    },
    archiveSubAccount: async (_tx: unknown, id: string, confirm: string) => {
      calls.push(["archive", id, confirm]);
      if (confirm !== sub.name) throw new real.UserFacingError("Type the account's name exactly to confirm.");
    },
    listArchivedSubAccounts: async () => [{ id: SUB, name: "Acme", kind: "client", deletedAt: new Date("2026-12-01"), purgeAt: new Date("2026-12-31") }],
    restoreSubAccount: async (_tx: unknown, agencyId: string, id: string) => void calls.push(["restore", agencyId, id]),
  };
});

const { workspaceTools } = await import("../src/lib/mcp/tools-workspace");

function setup(fixedSubAccountId?: string) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = { userId: "u", origin: "https://crm.example.test", fixedSubAccountId, as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}) };
  workspaceTools(tool, ctx as never);
  return { has: (n: string) => tools.has(n), run: (n: string, a: Record<string, unknown>) => tools.get(n)!(a) };
}

describe("MCP client account tools", () => {
  beforeEach(() => {
    calls.length = 0;
    sub = { id: SUB, name: "Acme", kind: "client", timezone: "Asia/Kolkata", management: "managed" };
  });

  it("are agency scope only", () => {
    const old = setup(SUB);
    for (const n of ["update_client_account", "delete_client_account", "restore_client_account", "list_deleted_client_accounts"]) expect(old.has(n)).toBe(false);
    expect(setup().has("delete_client_account")).toBe(true);
  });

  it("edits only the fields given and keeps the rest", async () => {
    const t = setup();
    expect(await t.run("update_client_account", { agency_id: AGENCY, sub_account_id: SUB, timezone: "Europe/London" })).toEqual({ id: SUB, name: "Acme", timezone: "Europe/London", kind: "client", management: "managed" });
    expect(calls).toEqual([["update", SUB, { name: "Acme", timezone: "Europe/London", kind: undefined, management: undefined }]]);
    await expect(t.run("update_client_account", { agency_id: AGENCY, sub_account_id: OTHER, name: "X" })).rejects.toThrow(/isn't in this agency/);
    await expect(t.run("update_client_account", { agency_id: OTHER, sub_account_id: SUB, name: "X" })).rejects.toThrow(/not a member/);
  });

  it("changes who manages an account", async () => {
    const t = setup();
    expect(await t.run("update_client_account", { agency_id: AGENCY, sub_account_id: SUB, management: "self" })).toMatchObject({ id: SUB, management: "self" });
    expect(calls).toEqual([["update", SUB, { name: "Acme", timezone: "Asia/Kolkata", kind: undefined, management: "self" }]]);
  });

  it("creates managed accounts with a funnel type and self-managed ones without", async () => {
    const t = setup();
    expect(await t.run("create_client_account", { agency_id: AGENCY, name: "Bakery", timezone: "Asia/Kolkata", management: "managed", funnel_type: "vsl_call" })).toEqual({ id: SUB, url: `https://crm.example.test/s/${SUB}`, management: "managed", funnel_type: "vsl_call" });
    expect(calls).toEqual([["create", { agencyId: AGENCY, name: "Bakery", timezone: "Asia/Kolkata", management: "managed" }], ["funnel", "vsl_call"]]);
    calls.length = 0;
    expect(await t.run("create_client_account", { agency_id: AGENCY, name: "Solo", timezone: "Asia/Kolkata", management: "self", funnel_type: "vsl_call" })).toMatchObject({ management: "self", funnel_type: null });
    expect(calls).toEqual([["create", { agencyId: AGENCY, name: "Solo", timezone: "Asia/Kolkata", management: "self" }]]);
  });

  it("deletes by archiving with the typed name, and restores", async () => {
    const t = setup();
    await expect(t.run("delete_client_account", { agency_id: AGENCY, sub_account_id: SUB, confirm_name: "acme" })).rejects.toThrow(/exactly/);
    expect(await t.run("delete_client_account", { agency_id: AGENCY, sub_account_id: SUB, confirm_name: "Acme" })).toEqual({ archived: true, id: SUB, restorableUntil: new Date("2026-12-31") });
    expect(await t.run("list_deleted_client_accounts", { agency_id: AGENCY })).toHaveLength(1);
    expect(await t.run("restore_client_account", { agency_id: AGENCY, sub_account_id: SUB })).toEqual({ restored: true, id: SUB, url: `https://crm.example.test/s/${SUB}` });
    expect(calls.at(-1)).toEqual(["restore", AGENCY, SUB]);
  });
});
