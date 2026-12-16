import { beforeEach, describe, expect, it, vi } from "vitest";

// Agency team roles and removal, custom field order and deleting community posts, with the core functions replaced:
// owners only, people of this team only, keys resolved to ids, and the post's image removed only after the delete.
vi.mock("server-only", () => ({}));
const AG = "11111111-2222-4333-8444-555555555555";
const STAFF_AG = "22222222-2222-4333-8444-555555555555";
const SUB = "33333333-2222-4333-8444-555555555555";
const U1 = "44444444-2222-4333-8444-555555555551";
const U2 = "44444444-2222-4333-8444-555555555552";
const POST = "55555555-2222-4333-8444-555555555555";
const calls: { name: string; args: unknown[] }[] = [];
let team: { userId: string; role: string; name: string; email: string }[] = [];
let fields: { id: string; key: string; position: number }[] = [];
let posts = new Set<string>();
let canDelete = true;
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getAgencyAccess: async (_tx: unknown, _u: string, id: string) => (id === AG ? { role: "owner" } : id === STAFF_AG ? { role: "staff" } : null),
    listAgencyTeam: async () => team,
    setAgencyMemberRole: async (_tx: unknown, a: string, u: string, role: string) => {
      calls.push({ name: "setAgencyMemberRole", args: [a, u, role] });
      team = team.map((m) => (m.userId === u ? { ...m, role } : m));
    },
    setAgencyMemberAgencyRole: async (_tx: unknown, a: string, u: string, roleId: string) => void calls.push({ name: "setAgencyMemberAgencyRole", args: [a, u, roleId] }),
    removeAgencyMember: async (_tx: unknown, a: string, u: string) => void calls.push({ name: "removeAgencyMember", args: [a, u] }),
    listCustomFields: async () => fields,
    reorderCustomFields: async (_tx: unknown, s: string, ids: string[]) => {
      calls.push({ name: "reorderCustomFields", args: [s, ids] });
      fields = fields.map((f) => ({ ...f, position: ids.includes(f.id) ? ids.indexOf(f.id) : f.position }));
    },
    getPost: async (_tx: unknown, _s: string, id: string) => (posts.has(id) ? { id } : null),
    deletePost: async (_tx: unknown, _s: string, id: string) => {
      calls.push({ name: "deletePost", args: [id] });
      if (canDelete) posts.delete(id);
      return canDelete ? "https://x.supabase.co/storage/v1/object/public/media/acc/community/a.webp" : null;
    },
    listAuditLog: async (_tx: unknown, scope: unknown, opts: unknown) => {
      calls.push({ name: "listAuditLog", args: [scope, opts] });
      return [
        { id: "e1", at: new Date("2026-12-01T10:00:00Z"), actorName: "Asha", impersonatorName: null, action: "update", entityType: "contacts", entityId: "c1", subAccountId: SUB, subAccountName: "Smile", label: "Ravi", changed: ["Phone"], summary: "updated contact" },
        { id: "e2", at: new Date("2026-12-01T09:00:00Z"), actorName: "Ravi", impersonatorName: "Owner", action: "insert", entityType: "workflows", entityId: "w1", subAccountId: SUB, subAccountName: "Smile", label: null, changed: [], summary: "added automation" },
      ];
    },
    getAgencyUsage: async () => ({ plan: "starter", counts: { subAccounts: 2, contacts: 900, seats: 4, pendingInvites: 1 }, metered: { whatsapp: 12 }, periodStart: new Date("2026-12-01T00:00:00Z") }),
    emailUsageByAccount: async () => [{ subAccountId: SUB, name: "Smile", sent: 40 }, { subAccountId: "x", name: "Other", sent: 2 }],
    removeCommunityImage: async (url: unknown, s: string) => void calls.push({ name: "removeCommunityImage", args: [url, s] }),
  };
});

const { adminExtraTools } = await import("../src/lib/mcp/tools-admin-extras");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: U1,
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", modules: ["community", "contacts"], features: {}, scope: { agencyId: AG, subAccountId: SUB, userId: U1 } }),
  };
  adminExtraTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}
const called = (name: string) => calls.filter((c) => c.name === name);

beforeEach(() => {
  calls.length = 0;
  team = [
    { userId: U1, role: "owner", name: "Asha", email: "a@example.test" },
    { userId: U2, role: "staff", name: "Ravi", email: "r@example.test" },
  ];
  fields = [
    { id: "f1", key: "budget", position: 0 },
    { id: "f2", key: "city", position: 1 },
  ];
  posts = new Set([POST]);
  canDelete = true;
});

describe("MCP admin extras", () => {
  it("changes a team member's role, owners only", async () => {
    expect(await setup()("set_agency_member_role")({ agency_id: AG, user_id: U2, role: "owner" })).toMatchObject({ userId: U2, role: "owner" });
    expect(called("setAgencyMemberRole")[0]!.args).toEqual([AG, U2, "owner"]);
    await expect(setup()("set_agency_member_role")({ agency_id: STAFF_AG, user_id: U2, role: "owner" })).rejects.toThrow(/Only agency owners/);
    await expect(setup()("set_agency_member_role")({ agency_id: AG, user_id: SUB, role: "staff" })).rejects.toThrow(/isn't on this agency's team/);
    // A custom agency role (the agency sections it opens, with every client account).
    const ROLE = "33333333-3333-4333-8333-333333333333";
    await setup()("set_agency_member_role")({ agency_id: AG, user_id: U2, role_id: ROLE });
    expect(called("setAgencyMemberAgencyRole")[0]!.args).toEqual([AG, U2, ROLE]);
    await expect(setup()("set_agency_member_role")({ agency_id: AG, user_id: U2, role: "staff", role_id: ROLE })).rejects.toThrow(/not both/);
    await expect(setup()("set_agency_member_role")({ agency_id: AG, user_id: U2 })).rejects.toThrow(/not both/);
  });

  it("removes someone else from the team", async () => {
    expect(await setup()("remove_agency_member")({ agency_id: AG, user_id: U2 })).toEqual({ ok: true, removed: { userId: U2, name: "Ravi", email: "r@example.test" } });
    expect(called("removeAgencyMember")[0]!.args).toEqual([AG, U2]);
    await expect(setup()("remove_agency_member")({ agency_id: AG, user_id: U1 })).rejects.toThrow(/yourself/);
  });

  it("orders custom fields by key", async () => {
    expect(await setup()("reorder_custom_fields")({ object: "contact", field_keys: ["city", "budget"] })).toEqual(["city", "budget"]);
    expect(called("reorderCustomFields")[0]!.args).toEqual([SUB, ["f2", "f1"]]);
    await expect(setup()("reorder_custom_fields")({ object: "contact", field_keys: ["nope"] })).rejects.toThrow(/No contact field/);
  });

  it("deletes a post and then its image; nothing removed when RLS kept the post", async () => {
    expect(await setup()("delete_community_post")({ post_id: POST })).toEqual({ ok: true });
    expect(called("removeCommunityImage")[0]!.args[1]).toBe(SUB);
    await expect(setup()("delete_community_post")({ post_id: POST })).rejects.toThrow(/No post/);
    posts.add(POST);
    canDelete = false;
    await expect(setup()("delete_community_post")({ post_id: POST })).rejects.toThrow(/can't delete this post/);
    expect(called("removeCommunityImage")).toHaveLength(1);
  });

  it("reads the activity log of an agency, an account or a contact, with the next page's cursor", async () => {
    const out = (await setup()("get_activity_log")({ agency_id: AG, limit: 2 })) as { entries: Record<string, unknown>[]; nextBefore: string | null };
    expect(called("listAuditLog")[0]!.args[0]).toEqual({ agencyId: AG });
    expect(out.nextBefore).toBe("e2");
    expect(out.entries[0]).toMatchObject({ who: "Asha", summary: "updated contact", item: "Ravi", changed: ["Phone"] });
    expect(out.entries[1]).toMatchObject({ asSomeoneElse: { realPerson: "Owner" } });
    await setup()("get_activity_log")({ contact_id: POST, action: "update", limit: 50 });
    expect(called("listAuditLog")[1]!.args).toEqual([{ agencyId: AG, contactId: POST }, { limit: 50, before: undefined, actorUserId: undefined, action: "update", entityType: undefined }]);
    expect(((await setup()("get_activity_log")({ limit: 50 })) as { nextBefore: unknown }).nextBefore).toBeNull();
    expect(called("listAuditLog")[2]!.args[0]).toEqual({ agencyId: AG, subAccountId: SUB });
    await expect(setup()("get_activity_log")({ agency_id: SUB, limit: 50 })).rejects.toThrow(/not a member/);
  });

  it("shows the plan's usage with built-in emails summed across accounts", async () => {
    expect(await setup()("get_agency_usage")({ agency_id: AG })).toMatchObject({
      plan: "Starter",
      seats: { used: 5, pendingInvites: 1, limit: 15 },
      contacts: { used: 900, limit: 25000 },
      emails: { used: 42, limit: 25000 },
      whatsapp: { used: 12, limit: 2000 },
      aiRequests: { used: 0, limit: 2000 },
    });
  });
});
