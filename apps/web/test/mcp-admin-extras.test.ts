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
});
