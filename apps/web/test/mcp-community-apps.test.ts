import { beforeEach, describe, expect, it, vi } from "vitest";

// Mini app tools with the core functions replaced: creating uses the starter only when asked, updates pass only
// what's given (tiers only when sent), publishing and state/event reads need an app of the account.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const APP = "22222222-2222-4333-8444-555555555555";
const TIER = "33333333-2222-4333-8444-555555555555";
const calls: { name: string; args: unknown[] }[] = [];
let present = true;
const app = () =>
  present
    ? {
        id: APP,
        portalId: SUB,
        name: "Habits",
        slug: "habits",
        description: null,
        icon: null,
        status: "draft",
        version: 1,
        allowedEvents: ["habit.done"],
        placements: ["community"],
        html: "<p>x</p>",
        css: "",
        js: "",
        tiers: [],
        tierIds: [],
        updatedAt: new Date(0),
      }
    : null;
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getCommunityApp: async () => app(),
    saveCommunityApp: async (_tx: unknown, scope: unknown, input: unknown) => {
      calls.push({ name: "saveCommunityApp", args: [scope, input] });
      return APP;
    },
    setCommunityAppTiers: async (_tx: unknown, _s: unknown, id: string, tiers: string[]) => {
      calls.push({ name: "setCommunityAppTiers", args: [id, tiers] });
      return tiers.map((t) => ({ id: t, name: "Gold", rank: 1 }));
    },
    setCommunityAppStatus: async (_tx: unknown, _s: unknown, id: string, status: string) => void calls.push({ name: "setCommunityAppStatus", args: [id, status] }),
    deleteCommunityApp: async (_tx: unknown, sub: string, id: string) => void calls.push({ name: "deleteCommunityApp", args: [sub, id] }),
    listCommunityApps: async () => [{ ...app()!, members: 3, events: 7 }],
    listCommunityAppState: async (_tx: unknown, _s: string, id: string, opts: unknown) => {
      calls.push({ name: "listCommunityAppState", args: [id, opts] });
      return [{ contactId: "c", member: "Priya", key: "k", value: 1, updatedAt: new Date(0) }];
    },
    listCommunityAppEvents: async (_tx: unknown, _s: string, id: string, opts: unknown) => {
      calls.push({ name: "listCommunityAppEvents", args: [id, opts] });
      return { totals: [], events: [] };
    },
  };
});
vi.mock("../src/lib/mcp/tools-portals", () => ({ portalArg: {}, usePortal: async (_tx: unknown, sub: string, portalId?: string) => portalId ?? sub }));

const { communityAppTools } = await import("../src/lib/mcp/tools-community-apps");

function setup(modules = ["community"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", modules, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  communityAppTools(tool, ctx as never);
  return { run: (name: string) => tools.get(name)!, names: [...tools.keys()] };
}
const called = (name: string) => calls.filter((c) => c.name === name);

beforeEach(() => {
  calls.length = 0;
  present = true;
});

describe("MCP mini app tools", () => {
  it("covers creating, listing, changing, publishing, tiers, deleting, state and events", () => {
    expect(setup().names.sort()).toEqual(
      [
        "create_community_app",
        "delete_community_app",
        "get_community_app",
        "list_community_app_events",
        "list_community_app_state",
        "list_community_apps",
        "publish_community_app",
        "set_community_app_status",
        "set_community_app_tiers",
        "update_community_app",
      ].sort(),
    );
  });

  it("creates a draft, with the starter only when asked, and sets tiers when given", async () => {
    const { run } = setup();
    const r = (await run("create_community_app")({ name: "Habits", allowed_events: ["habit.done"], tier_ids: [TIER] })) as { app: { id: string; code_size: unknown }; adminUrl: string };
    expect(called("saveCommunityApp")[0]!.args[1]).toMatchObject({ name: "Habits", status: "draft", allowedEvents: ["habit.done"], html: undefined, js: undefined });
    expect((called("saveCommunityApp")[0]!.args[0] as { portalId: string }).portalId).toBe(SUB);
    expect(called("setCommunityAppTiers")[0]!.args).toEqual([APP, [TIER]]);
    expect(r.app.id).toBe(APP);
    expect(r.app).not.toHaveProperty("html");
    expect(r.adminUrl).toBe(`https://crm.example.test/s/${SUB}/learning/engagement?tab=apps&app=${APP}`);

    await run("create_community_app")({ name: "Check in", use_starter: true });
    expect(called("saveCommunityApp")[1]!.args[1]).toMatchObject({ allowedEvents: ["checkin"] });
    expect((called("saveCommunityApp")[1]!.args[1] as { js: string }).js).toContain("app.checkin");
    expect(called("setCommunityAppTiers")).toHaveLength(1);
  });

  it("updates only what's passed and keeps the name", async () => {
    const { run } = setup();
    await run("update_community_app")({ app_id: APP, js: "asrApp.ready(()=>{})" });
    expect(called("saveCommunityApp")[0]!.args[1]).toMatchObject({ id: APP, name: "Habits", js: "asrApp.ready(()=>{})", html: undefined, placements: undefined, status: undefined });
    expect(called("setCommunityAppTiers")).toHaveLength(0);
    await run("update_community_app")({ app_id: APP, tier_ids: [] });
    expect(called("setCommunityAppTiers")[0]!.args).toEqual([APP, []]);
  });

  it("publishes, archives and deletes an app of the account, and refuses one that isn't there", async () => {
    const { run } = setup();
    await run("publish_community_app")({ app_id: APP });
    await run("set_community_app_status")({ app_id: APP, status: "archived" });
    expect(called("setCommunityAppStatus").map((c) => c.args)).toEqual([[APP, "published"], [APP, "archived"]]);
    await run("delete_community_app")({ app_id: APP });
    expect(called("deleteCommunityApp")[0]!.args).toEqual([SUB, APP]);
    present = false;
    await expect(run("publish_community_app")({ app_id: APP })).rejects.toThrow(/No mini app/);
    await expect(run("list_community_app_state")({ app_id: APP })).rejects.toThrow(/No mini app/);
    expect(called("setCommunityAppStatus")).toHaveLength(2);
  });

  it("reads state and events with their filters; needs Community", async () => {
    const { run } = setup();
    await run("list_community_app_state")({ app_id: APP, contact_id: TIER, limit: 5 });
    expect(called("listCommunityAppState")[0]!.args).toEqual([APP, { contactId: TIER, limit: 5 }]);
    await run("list_community_app_events")({ app_id: APP, event_key: "checkin", from: "2026-12-01" });
    expect(called("listCommunityAppEvents")[0]!.args).toEqual([APP, { contactId: undefined, eventKey: "checkin", from: "2026-12-01", to: undefined, limit: undefined }]);
    const list = (await run("list_community_apps")({})) as { apps: { members: number; portal_path: string }[] };
    expect(list.apps[0]).toMatchObject({ members: 3, portal_path: "/apps/habits" });
    await expect(setup([]).run("list_community_apps")({})).rejects.toThrow();
  });
});
