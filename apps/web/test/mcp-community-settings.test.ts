import { beforeEach, describe, expect, it, vi } from "vitest";

// Community member settings, closing polls and deleting groups, with the core functions replaced: only what's passed
// changes, member chat is for the main community, and a delete RLS ignored is reported.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const MAIN = "22222222-2222-4333-8444-555555555555";
const GROUP = "33333333-2222-4333-8444-555555555555";
const POST = "44444444-2222-4333-8444-555555555555";
const calls: { name: string; args: unknown[] }[] = [];
const rec =
  (name: string) =>
  async (...args: unknown[]) =>
    void calls.push({ name, args });
let present = new Set([MAIN, GROUP]);
let deletable = true;
const CH1 = "55555555-2222-4333-8444-555555555551";
const CH2 = "55555555-2222-4333-8444-555555555552";
let channels = new Set([CH1, CH2]);
let channelDeletable = true;
const community = (id: string) =>
  present.has(id)
    ? { id, kind: id === MAIN ? "general" : "group", postApproval: false, joinMode: "request", joinQuestions: ["Why join?"], memberChat: false, channels: [...channels].map((c) => ({ id: c, name: c === CH1 ? "General" : "Wins", teamOnly: false })) }
    : null;
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getCommunity: async (_tx: unknown, _s: string, id: string) => community(id),
    setPostApproval: rec("setPostApproval"),
    setJoinSettings: rec("setJoinSettings"),
    setMemberChat: rec("setMemberChat"),
    setPollClosed: rec("setPollClosed"),
    deleteChannel: async (_tx: unknown, _s: string, id: string) => {
      calls.push({ name: "deleteChannel", args: [id] });
      if (channelDeletable) channels.delete(id);
    },
    deleteCommunity: async (_tx: unknown, _s: string, id: string) => {
      calls.push({ name: "deleteCommunity", args: [id] });
      if (deletable) present.delete(id);
    },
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
const called = (name: string) => calls.filter((c) => c.name === name);

beforeEach(() => {
  calls.length = 0;
  present = new Set([MAIN, GROUP]);
  deletable = true;
});

describe("MCP community settings", () => {
  it("changes only what's passed, keeping the join questions", async () => {
    await setup()("set_community_settings")({ community_id: GROUP, post_approval: true });
    expect(called("setPostApproval")[0]!.args.slice(1)).toEqual([SUB, GROUP, true]);
    expect(called("setJoinSettings")).toHaveLength(0);
    await setup()("set_community_settings")({ community_id: GROUP, join_mode: "open" });
    expect(called("setJoinSettings")[0]!.args.slice(1)).toEqual([SUB, GROUP, { mode: "open", questions: "Why join?" }]);
    await setup()("set_community_settings")({ community_id: GROUP, join_questions: ["A?", "B?"] });
    expect(called("setJoinSettings")[1]!.args[3]).toEqual({ mode: "request", questions: "A?\nB?" });
  });

  it("turns member chat on only for the main community", async () => {
    await expect(setup()("set_community_settings")({ community_id: GROUP, member_chat: true })).rejects.toThrow(/main community/);
    await setup()("set_community_settings")({ community_id: MAIN, member_chat: true });
    expect(called("setMemberChat")[0]!.args.slice(1)).toEqual([SUB, true]);
    await expect(setup()("set_community_settings")({ community_id: POST, post_approval: true })).rejects.toThrow(/No community/);
  });

  it("closes and reopens polls", async () => {
    await setup()("close_community_poll")({ post_id: POST, closed: false });
    expect(called("setPollClosed")[0]!.args.slice(1)).toEqual([SUB, POST, false]);
  });

  it("deletes a group and says so when it wasn't allowed", async () => {
    expect(await setup()("delete_community")({ community_id: GROUP })).toEqual({ ok: true });
    present.add(GROUP);
    deletable = false;
    await expect(setup()("delete_community")({ community_id: GROUP })).rejects.toThrow(/Only admins/);
  });

  it("deletes a channel of the community, keeps the last one, and reports a refused delete", async () => {
    channels = new Set([CH1, CH2]);
    channelDeletable = false;
    await expect(setup()("delete_community_channel")({ community_id: MAIN, channel_id: CH2 })).rejects.toThrow(/Only admins/);
    channelDeletable = true;
    expect(await setup()("delete_community_channel")({ community_id: MAIN, channel_id: CH2 })).toEqual({ ok: true, deleted: "Wins" });
    await expect(setup()("delete_community_channel")({ community_id: MAIN, channel_id: CH1 })).rejects.toThrow(/at least one channel/);
    await expect(setup()("delete_community_channel")({ community_id: MAIN, channel_id: POST })).rejects.toThrow(/No channel/);
  });
});
