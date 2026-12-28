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
    createClientAccount: async (_tx: unknown, scope: Record<string, unknown>, input: Record<string, unknown>) => {
      calls.push(["create", scope, input]);
      const managed = input.management === "managed";
      const funnelType = managed ? ((input.funnelType as string | null) ?? "free_webinar") : null;
      const projectId = managed && input.kind === "client" ? "pppppppp-2222-4333-8444-555555555555" : null;
      return { status: "created", subAccountId: SUB, invitationId: input.ownerEmail ? "inv" : null, token: input.ownerEmail ? "tok123" : null, funnelType, projectId };
    },
    activateAdded: async (p: Record<string, unknown>) => {
      calls.push(["added", { token: p.token, email: p.email, name: p.name, accountName: p.accountName }]);
      return { status: "active", phone: "linked", emailed: true };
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

  it("creates accounts like the New client account dialog: funnel type, project, lock, kind and the owner, on it at once", async () => {
    const t = setup();
    const PROJECT = "pppppppp-2222-4333-8444-555555555555";
    expect(
      await t.run("create_client_account", {
        agency_id: AGENCY, name: "Bakery", timezone: "Asia/Kolkata", management: "managed", kind: "client", funnel_type: "vsl_call",
        onboarding_lock: "locked", owner_email: "Owner@Bakery.test", owner_phone: "+919845012345", owner_name: "Asha",
      }),
    ).toEqual({
      id: SUB,
      url: `https://crm.example.test/s/${SUB}`,
      management: "managed",
      kind: "client",
      funnel_type: "vsl_call",
      project: { id: PROJECT, url: `https://crm.example.test/s/${SUB}/dashboard/project?project=${PROJECT}` },
      owner: { email: "owner@bakery.test", status: "active", emailed: true, whatsappSignIn: "linked", message: "owner@bakery.test was added and can sign in now. We emailed them how." },
    });
    expect(calls).toEqual([
      ["create", { agencyId: AGENCY, userId: "u" }, {
        name: "Bakery", kind: "client", timezone: "Asia/Kolkata", management: "managed", onboardingLock: "locked",
        planId: null, snapshotId: null, ownerEmail: "Owner@Bakery.test", ownerPhone: "+919845012345", ownerName: "Asha", funnelType: "vsl_call",
      }],
      ["added", { token: "tok123", email: "Owner@Bakery.test", name: "Asha", accountName: "Bakery" }],
    ]);
    calls.length = 0;
    // No funnel type given: the core picks the agency's first; no owner: nobody added.
    expect(await t.run("create_client_account", { agency_id: AGENCY, name: "Cafe", timezone: "Asia/Kolkata", management: "managed", kind: "client", onboarding_lock: "open" })).toMatchObject({ funnel_type: "free_webinar", project: { id: PROJECT }, owner: null });
    calls.length = 0;
    expect(await t.run("create_client_account", { agency_id: AGENCY, name: "Solo", timezone: "Asia/Kolkata", management: "self", kind: "client", onboarding_lock: "open", funnel_type: "vsl_call" })).toMatchObject({ management: "self", funnel_type: null, project: null });
    await expect(t.run("create_client_account", { agency_id: OTHER, name: "X", timezone: "Asia/Kolkata", management: "managed", kind: "client", onboarding_lock: "open" })).rejects.toThrow(/not a member/);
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
