import { beforeEach, describe, expect, it, vi } from "vitest";

// The Client Hub MCP tools with the core functions replaced (who may read and post is covered by the app.comm_*
// functions' tests in packages/db/test/comm-hub.test.ts).
vi.mock("server-only", () => ({}));
const AGENCY = "aaaaaaaa-0000-4000-8000-000000000001";
const OTHER_AGENCY = "aaaaaaaa-0000-4000-8000-000000000002";
const CONV = "cccccccc-0000-4000-8000-000000000001";
const GENERAL = "11111111-0000-4000-8000-000000000001";
const ADS = "11111111-0000-4000-8000-000000000002";
const PRIYA = "99999999-0000-4000-8000-000000000001";
const ME = "99999999-0000-4000-8000-0000000000ff";
const calls: unknown[][] = [];
let convAgency = AGENCY;

const conv = () => ({
  id: CONV, kind: "client", agencyId: convAgency, subAccountId: "55555555-0000-4000-8000-000000000001", name: "Acme", timeZone: "Asia/Kolkata", archived: false, otherUserId: null, muted: false,
  canManageTopics: true, canPost: true, isOperator: true,
  topics: [
    { id: GENERAL, name: "General", isDefault: true, archived: false, position: 0, unread: 2, lastAt: null },
    { id: ADS, name: "Ads", isDefault: false, archived: false, position: 1, unread: 0, lastAt: null },
  ],
  people: [
    { id: PRIYA, name: "Priya Shah", side: "client", current: true, manager: false, label: null, online: false },
    { id: ME, name: "Me", side: "agency", current: true, manager: false, label: null, online: true },
  ],
});

vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    ensureCommClientConversation: async () => CONV,
    getCommConversation: async (_tx: unknown, id: string) => (id === CONV ? conv() : null),
    listCommMessages: async (_tx: unknown, topic: string, opts: unknown) => (calls.push(["list", topic, opts]), { messages: [], more: false }),
    postCommMessage: async (_tx: unknown, input: unknown) => (calls.push(["post", input]), "m1"),
    sendCommMessagePush: async (run: unknown, id: string) => (calls.push(["push", typeof run, id]), { notifications: 1, sent: 1 }),
    moveCommMessage: async (_tx: unknown, id: string, to: string) => (calls.push(["move", id, to]), "s1"),
    createCommTopic: async (_tx: unknown, c: string, name: string) => (calls.push(["topic", c, name]), "t9"),
    createCommGroup: async (_tx: unknown, a: string, name: string, members: string[]) => (calls.push(["group", a, name, members]), "g1"),
  };
});

const { commHubTools } = await import("../src/lib/mcp/tools-comm-hub");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = { userId: ME, origin: "https://crm.example.test", as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}), service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}) };
  commHubTools(tool, ctx as never);
  return { names: [...tools.keys()], run: (n: string, a: Record<string, unknown> = {}) => tools.get(n)!(a) };
}

describe("MCP Client Hub tools", () => {
  beforeEach(() => {
    calls.length = 0;
    convAgency = AGENCY;
  });

  it("has the Phase A tool set", () => {
    expect(setup().names.sort()).toEqual([
      "comm_hub_create_group", "comm_hub_create_topic", "comm_hub_list_conversations", "comm_hub_list_groups",
      "comm_hub_list_topics", "comm_hub_move_message", "comm_hub_post_message", "comm_hub_read_messages",
    ]);
  });

  it("posts in General by default, with mentions found by name, links to the chat, and pushes it at once", async () => {
    const r = await setup().run("comm_hub_post_message", { agency_id: AGENCY, sub_account_id: "55555555-0000-4000-8000-000000000001", message: "Hi @Priya Shah" });
    // The push is sent right after the post went through (as the server), not left for the every-minute tick.
    expect(calls).toEqual([
      ["post", { topicId: GENERAL, body: "Hi @Priya Shah", parentId: null, alsoInTopic: false, mentions: [PRIYA] }],
      ["push", "function", "m1"],
    ]);
    expect(r).toMatchObject({ id: "m1", topic: "General" });
    expect((r as { url: string }).url).toContain(`/agency/${AGENCY}/chat?c=55555555-0000-4000-8000-000000000001`);
  });

  it("refuses another agency's conversation and unknown topics", async () => {
    const t = setup();
    await expect(t.run("comm_hub_read_messages", { agency_id: OTHER_AGENCY, conversation_id: CONV })).rejects.toThrow(/Conversation not found/);
    await expect(t.run("comm_hub_move_message", { agency_id: AGENCY, conversation_id: CONV, message_id: PRIYA, to_topic_id: PRIYA })).rejects.toThrow(/Topic not found/);
    await expect(t.run("comm_hub_list_topics", { agency_id: AGENCY })).rejects.toThrow(/conversation_id/);
    expect(calls).toEqual([]);
  });

  it("reads as an operator, moves, adds topics and groups (with the caller in the group)", async () => {
    const t = setup();
    await t.run("comm_hub_read_messages", { agency_id: AGENCY, conversation_id: CONV, topic_id: ADS, limit: 10 });
    await t.run("comm_hub_move_message", { agency_id: AGENCY, conversation_id: CONV, message_id: PRIYA, to_topic_id: ADS });
    await t.run("comm_hub_create_topic", { agency_id: AGENCY, conversation_id: CONV, name: "Website" });
    await t.run("comm_hub_create_group", { agency_id: AGENCY, name: "Design", member_user_ids: [PRIYA] });
    expect(calls).toEqual([
      ["list", ADS, { isOperator: true, before: null, limit: 10 }],
      ["move", PRIYA, ADS],
      ["topic", CONV, "Website"],
      ["group", AGENCY, "Design", [ME, PRIYA]],
    ]);
  });
});
