import { beforeEach, describe, expect, it, vi } from "vitest";

// Communities (member portals) over MCP, with the core functions replaced (docs/MULTI-PORTAL.md "MCP"): adding is
// idempotent by name, archiving purges the cached addresses, and portal_id is checked against the account's portals
// and scopes the transaction before the branding is saved for it.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const VIP = "22222222-2222-4333-8444-555555555555";
const OTHER = "33333333-2222-4333-8444-555555555555";
const calls: { name: string; args: unknown[] }[] = [];
let portals: { id: string; name: string; status: "active" | "archived" }[] = [];
const purged: string[][] = [];

vi.mock("@/lib/public-cache", () => ({ purgePublicCache: (tags: string[]) => void purged.push(tags) }));
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  const find = (id: string) => portals.find((p) => p.id === id);
  return {
    ...real,
    listMemberPortals: async () => portals.map((p) => ({ ...p, first: p.id === SUB, position: 0, createdAt: new Date(0) })),
    getMemberPortal: async (_tx: unknown, _s: string, id: string) => {
      const p = find(id);
      return p ? { ...p, first: p.id === SUB, position: 0, createdAt: new Date(0) } : null;
    },
    createMemberPortal: async (_tx: unknown, _scope: unknown, name: string) => {
      calls.push({ name: "createMemberPortal", args: [name] });
      portals.push({ id: VIP, name, status: "active" });
      return { id: VIP };
    },
    renameMemberPortal: async (_tx: unknown, _s: string, id: string, name: string) => {
      calls.push({ name: "renameMemberPortal", args: [id, name] });
      find(id)!.name = name;
    },
    setMemberPortalStatus: async (_tx: unknown, _s: string, id: string, status: "active" | "archived") => {
      calls.push({ name: "setMemberPortalStatus", args: [id, status] });
      find(id)!.status = status;
    },
    setPortalScope: async (_tx: unknown, id: string) => void calls.push({ name: "setPortalScope", args: [id] }),
    savePortalSettings: async (_tx: unknown, scope: unknown, input: unknown) => {
      calls.push({ name: "savePortalSettings", args: [scope, input] });
      return {};
    },
    listDomains: async () => [{ id: "d", hostname: "vip.example.com", status: "active", purpose: "portal", portalId: VIP }],
    portalUrl: async (_tx: unknown, id: string, origin: string) => `${origin}/learn/${id}`,
    portalSlug: async (_tx: unknown, id: string) => (id === VIP ? "vip" : null),
  };
});

const { portalTools } = await import("../src/lib/mcp/tools-portals");
const { communityTools } = await import("../src/lib/mcp/tools-community");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", modules: ["community", "courses"], scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  portalTools(tool, ctx as never);
  communityTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}
const called = (name: string) => calls.filter((c) => c.name === name);

beforeEach(() => {
  calls.length = 0;
  purged.length = 0;
  portals = [{ id: SUB, name: "Community", status: "active" }];
});

describe("MCP communities (member portals)", () => {
  it("adds a community once per name and lists it with its address and domain", async () => {
    const first = (await setup()("create_member_portal")({ name: "VIP" })) as { created: boolean; id: string; portalAddress: string; domain: { hostname: string } };
    expect(first).toMatchObject({ created: true, id: VIP, portalAddress: "vip", domain: { hostname: "vip.example.com" } });
    const again = (await setup()("create_member_portal")({ name: " vip " })) as { created: boolean; id: string };
    expect(again).toMatchObject({ created: false, id: VIP });
    expect(called("createMemberPortal")).toHaveLength(1);
    const { portals: listed } = (await setup()("list_member_portals")({})) as { portals: { id: string; first: boolean }[] };
    expect(listed.map((p) => [p.id, p.first])).toEqual([
      [SUB, true],
      [VIP, false],
    ]);
  });

  it("renames without purging, and purges the cached addresses when archiving", async () => {
    portals.push({ id: VIP, name: "VIP", status: "active" });
    await expect(setup()("update_member_portal")({ portal_id: VIP })).rejects.toThrow(/name or status/);
    await setup()("update_member_portal")({ portal_id: VIP, name: "VIP Club" });
    expect(purged).toHaveLength(0);
    const r = (await setup()("update_member_portal")({ portal_id: VIP, status: "archived" })) as { status: string; name: string };
    expect(r).toMatchObject({ status: "archived", name: "VIP Club" });
    expect(purged[0]).toEqual(expect.arrayContaining([`portal-route:${VIP}`, "portal-route:vip"]));
    expect(purged[0]!.some((t) => t.includes("vip.example.com"))).toBe(true);
  });

  it("saves branding for the community passed, after checking it is the account's", async () => {
    portals.push({ id: VIP, name: "VIP", status: "active" });
    await expect(setup()("set_portal_branding")({ portal_id: OTHER, portal_name: "X" })).rejects.toThrow(/No community with that portal_id/);
    expect(called("savePortalSettings")).toHaveLength(0);
    await setup()("set_portal_branding")({ portal_id: VIP, portal_name: "VIP members" });
    expect(called("setPortalScope")[0]!.args).toEqual([VIP]);
    expect(called("savePortalSettings")[0]!.args[0]).toMatchObject({ subAccountId: SUB, portalId: VIP });
    await setup()("set_portal_branding")({ portal_name: "Everyone" });
    expect(called("savePortalSettings")[1]!.args[0]).toMatchObject({ portalId: SUB });
  });
});
