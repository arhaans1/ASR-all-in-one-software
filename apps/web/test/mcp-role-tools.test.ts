import { beforeEach, describe, expect, it, vi } from "vitest";

// Editing and deleting this account's own roles and changing a team member's access, with the core functions replaced:
// built-in and agency roles are refused, only what's passed changes, and people are found by user id.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const OWN = "22222222-2222-4333-8444-555555555555";
const SYS = "33333333-2222-4333-8444-555555555555";
const AGENCY = "44444444-2222-4333-8444-555555555555";
const U2 = "55555555-2222-4333-8444-555555555555";
const MEM = "66666666-2222-4333-8444-555555555555";
const U3 = "77777777-2222-4333-8444-555555555555";
const MEM3 = "88888888-2222-4333-8444-555555555555";
const calls: { name: string; args: unknown[] }[] = [];
const rec =
  (name: string, out?: unknown) =>
  async (...args: unknown[]) => {
    calls.push({ name, args });
    return out;
  };
let ownMembers = 0;
let manage = true;
const role = (id: string, place: string, members = 0) => ({ id, name: `Role ${place}`, level: "sub_account", place, dataScope: "assigned", members, permissions: ["contacts.view"] });
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    listSubAccountRoles: async () => [role(SYS, "system"), role(AGENCY, "agency"), role(OWN, "account", ownMembers)],
    saveRole: rec("saveRole", 2),
    deleteRole: rec("deleteRole"),
    listSubAccountAccess: async () => [
      { membershipId: MEM, userId: U2, name: "Asha", email: null, roleId: SYS, roleName: "User", roleRank: 1, isAgencyRole: false, dataScope: "all", status: "active", overrides: [], canManage: manage },
      { membershipId: MEM3, userId: U3, name: "Ravi", email: null, roleId: OWN, roleName: "Closer", roleRank: 9, isAgencyRole: false, dataScope: "team", status: "active", overrides: [], canManage: false },
    ],
    copyMembershipPermissions: rec("copyMembershipPermissions"),
    setMembership: rec("setMembership"),
    setMembershipOverride: rec("setMembershipOverride"),
  };
});

const { roleTools } = await import("../src/lib/mcp/tools-roles");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", modules: [], features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  roleTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}
const called = (name: string) => calls.filter((c) => c.name === name);

beforeEach(() => {
  calls.length = 0;
  ownMembers = 0;
  manage = true;
});

describe("MCP roles", () => {
  it("edits only this account's own roles and keeps what isn't passed", async () => {
    const out = (await setup()("update_role")({ role_id: OWN, permissions: ["contacts.view", "contacts.edit"] })) as { holders: number };
    expect(called("saveRole")[0]!.args.slice(1)).toEqual([OWN, { name: "Role account", dataScope: "assigned", permissions: ["contacts.view", "contacts.edit"] }]);
    expect(out.holders).toBe(2);
    await setup()("update_role")({ role_id: OWN, data_scope: null });
    expect((called("saveRole")[1]!.args[2] as { dataScope: unknown }).dataScope).toBeNull();
    await expect(setup()("update_role")({ role_id: SYS, name: "X" })).rejects.toThrow(/built in/);
    await expect(setup()("update_role")({ role_id: AGENCY, name: "X" })).rejects.toThrow(/agency's roles/);
    await expect(setup()("update_role")({ role_id: U2, name: "X" })).rejects.toThrow(/No role/);
  });

  it("deletes a role, moving its people to a replacement", async () => {
    ownMembers = 3;
    await expect(setup()("delete_role")({ role_id: OWN })).rejects.toThrow(/3 people hold/);
    await expect(setup()("delete_role")({ role_id: OWN, replacement_role_id: OWN })).rejects.toThrow(/different role/);
    expect(await setup()("delete_role")({ role_id: OWN, replacement_role_id: SYS })).toEqual({ ok: true, moved: 3 });
    expect(called("deleteRole")[0]!.args.slice(1)).toEqual([OWN, SYS]);
  });
});

describe("MCP team member access", () => {
  it("changes only what's passed", async () => {
    await setup()("set_team_member_access")({ user_id: U2, status: "suspended" });
    expect(called("setMembership")[0]!.args.slice(1)).toEqual([MEM, { roleId: SYS, dataScope: "all", status: "suspended" }]);
    await setup()("set_team_member_permission")({ user_id: U2, permission_key: "contacts.delete", effect: "deny" });
    expect(called("setMembershipOverride")[0]!.args.slice(1)).toEqual([MEM, "contacts.delete", "deny"]);
  });

  it("refuses yourself, strangers and people you can't manage", async () => {
    await expect(setup()("set_team_member_access")({ user_id: "u", status: "suspended" })).rejects.toThrow(/your own/);
    await expect(setup()("set_team_member_access")({ user_id: OWN, status: "suspended" })).rejects.toThrow(/isn't on this/);
    manage = false;
    await expect(setup()("set_team_member_permission")({ user_id: U2, permission_key: "contacts.delete", effect: null })).rejects.toThrow(/can't change this person/);
    expect(called("setMembershipOverride")).toHaveLength(0);
  });

  it("copies one team member's permissions to another, only onto someone the person may change", async () => {
    const copy = setup()("copy_team_member_permissions");
    await copy({ sub_account_id: SUB, from_user_id: U3, to_user_id: U2 });
    expect(called("copyMembershipPermissions")[0]!.args.slice(1)).toEqual([MEM3, MEM]);
    await expect(copy({ sub_account_id: SUB, from_user_id: U2, to_user_id: U3 })).rejects.toThrow(/can't change/);
    await expect(copy({ sub_account_id: SUB, from_user_id: U2, to_user_id: U2 })).rejects.toThrow(/two different/);
    await expect(copy({ sub_account_id: SUB, from_user_id: "99999999-2222-4333-8444-555555555555", to_user_id: U2 })).rejects.toThrow(/copy from/);
  });
});
