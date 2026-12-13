import { beforeEach, describe, expect, it, vi } from "vitest";

// Invite links over MCP, with the core functions replaced: links come back with their full portal url, only what's
// passed changes, and an unknown community is refused before anything is made.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const GROUP = "33333333-2222-4333-8444-555555555555";
const INVITE = "44444444-2222-4333-8444-555555555555";
const TOKEN = "0123456789abcdef0123456789abcdef";
const calls: { name: string; args: unknown[] }[] = [];
const link = { id: INVITE, communityId: GROUP, token: TOKEN, label: "Webinar", expiresAt: null, maxUses: 50, uses: 3, disabledAt: null, createdAt: new Date("2026-12-01T00:00:00Z"), state: "ok" };
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getCommunity: async (_tx: unknown, _s: string, id: string) => (id === GROUP ? { id, kind: "group" } : null),
    portalUrl: async () => "https://crm.example.test/learn/demo",
    listInvites: async () => [link],
    recentInviteJoins: async () => ({ [INVITE]: ["Asha Rao"] }),
    createInvite: async (...args: unknown[]) => (calls.push({ name: "createInvite", args }), link),
    updateInvite: async (...args: unknown[]) => void calls.push({ name: "updateInvite", args }),
    deleteInvite: async (...args: unknown[]) => void calls.push({ name: "deleteInvite", args }),
  };
});

const { communityTools } = await import("../src/lib/mcp/tools-community");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", modules: ["community"], scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  communityTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

beforeEach(() => {
  calls.length = 0;
});

describe("MCP invite links", () => {
  it("lists links with their portal url", async () => {
    const out = (await setup()("list_invite_links")({ community_id: GROUP })) as { links: { url: string; uses: number; maxUses: number }[] };
    expect(out.links[0]).toMatchObject({ url: `https://crm.example.test/learn/demo/invite/${TOKEN}`, uses: 3, maxUses: 50, state: "ok", latest: ["Asha Rao"] });
  });

  it("makes a link with its limits, and refuses an unknown community", async () => {
    const out = (await setup()("create_invite_link")({ community_id: GROUP, label: "Webinar", expires_on: "2026-12-31", max_uses: 50 })) as { url: string };
    expect(out.url).toContain(`/invite/${TOKEN}`);
    expect(calls[0]!.args.slice(1)).toEqual([SUB, GROUP, { label: "Webinar", expiresOn: "2026-12-31", maxUses: 50 }]);
    await expect(setup()("create_invite_link")({ community_id: INVITE })).rejects.toThrow(/No community/);
    expect(calls).toHaveLength(1);
  });

  it("changes only what's passed; null max_uses clears the limit", async () => {
    await setup()("update_invite_link")({ invite_id: INVITE, off: true });
    expect(calls[0]!.args.slice(1)).toEqual([SUB, INVITE, { off: true }]);
    await setup()("update_invite_link")({ invite_id: INVITE, max_uses: null, expires_on: "" });
    expect(calls[1]!.args[3]).toEqual({ maxUses: "", expiresOn: "" });
    await setup()("delete_invite_link")({ invite_id: INVITE });
    expect(calls[2]).toEqual({ name: "deleteInvite", args: [{}, SUB, INVITE] });
  });
});
