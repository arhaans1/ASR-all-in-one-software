import { beforeEach, describe, expect, it, vi } from "vitest";

// The Client Hub MCP tools with the core functions replaced (who may read and post is covered by the app.comm_*
// functions' tests in packages/db/test/comm-hub.test.ts).
vi.mock("server-only", () => ({}));
const AGENCY = "aaaaaaaa-0000-4000-8000-000000000001";
const OTHER_AGENCY = "aaaaaaaa-0000-4000-8000-000000000002";
const CONV = "cccccccc-0000-4000-8000-000000000001";
const GENERAL = "11111111-0000-4000-8000-000000000001";
const ADS = "11111111-0000-4000-8000-000000000002";
const SELF_MANAGED = "55555555-0000-4000-8000-000000000003";
const PRIYA = "99999999-0000-4000-8000-000000000001";
const ME = "99999999-0000-4000-8000-0000000000ff";
const HOOK_ID = "77777777-0000-4000-8000-000000000001";
const SECRET = "ab".repeat(32);
const hook = {
  id: HOOK_ID, scope: "personal", name: "Grok Bot", url: "https://hooks.example.com/in", secretLast4: "abab", enabled: true, clientFilterMode: "all", includedSubAccountIds: [], excludedSubAccountIds: [PRIYA],
  chatTypes: ["client"], skipOwnMessages: true, lastDeliveredAt: null, lastStatusCode: 500, lastError: "HTTP 500", createdAt: "2026-12-23T00:00:00.000Z",
};
const recorded = {
  id: "88888888-0000-4000-8000-000000000001", subAccountId: "55555555-0000-4000-8000-000000000001", callId: null, startedAt: "2026-12-24T05:00:00.000Z", durationMs: 61_400, status: "ready",
  participants: [{ id: PRIYA, name: "Priya Shah", side: "client" }], transcriptStatus: "ready", transcriptError: null, snippet: "Hello Priya",
};
const calls: unknown[][] = [];
const webhooksSoon = vi.fn();
vi.mock("@/lib/comm-webhooks", () => ({ sendCommWebhooksSoon: webhooksSoon }));
let convAgency = AGENCY;
let canArchive = true;
const railClient = (sub_account_id: string, name: string) => ({ conversation_id: null, sub_account_id, name, mine: false, unread: 0, last: null, last_message_at: null });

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
    getCommHubRail: async () => ({
      me: ME, agency_wide: true, can_manage_groups: canArchive, team: null, groups: [], teammates: [], client_dms: [],
      clients: [railClient("s1", "Acme"), { ...railClient("s3", "Solo Shop"), self_managed: true }], can_archive: canArchive, archived_clients: canArchive ? [railClient("s2", "Old Client")] : [],
    }),
    // As the database answers for a self-managed client (packages/core/test/self-managed-chat.test.ts).
    ensureCommClientConversation: async (_tx: unknown, sub: string) => {
      if (sub === SELF_MANAGED) throw new real.UserFacingError("This account is self-managed, so it has no chat with the agency. Use Support tickets instead.");
      return CONV;
    },
    getCommConversation: async (_tx: unknown, id: string) => (id === CONV ? conv() : null),
    listCommMessages: async (_tx: unknown, topic: string, opts: unknown) => (calls.push(["list", topic, opts]), { messages: [], more: false }),
    postCommMessage: async (_tx: unknown, input: unknown) => (calls.push(["post", input]), "m1"),
    sendCommMessagePush: async (run: unknown, id: string) => (calls.push(["push", typeof run, id]), { notifications: 1, sent: 1 }),
    moveCommMessage: async (_tx: unknown, id: string, to: string) => (calls.push(["move", id, to]), "s1"),
    createCommTopic: async (_tx: unknown, c: string, name: string) => (calls.push(["topic", c, name]), "t9"),
    listCommWebhooks: async (_tx: unknown, a: string) => (calls.push(["hooks", a]), [hook]),
    getCommWebhook: async (_tx: unknown, a: string, id: string) => {
      if (id !== HOOK_ID) throw new Error("Webhook not found.");
      return calls.push(["hook", a, id]), hook;
    },
    createCommWebhook: async (_tx: unknown, scope: unknown, kind: string, input: unknown) => (calls.push(["create", scope, kind, input]), { webhook: hook, signingSecret: SECRET }),
    updateCommWebhook: async (_tx: unknown, a: string, id: string, patch: Record<string, unknown>) => (calls.push(["update", a, id, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined))]), hook),
    rotateCommWebhookSecret: async (_tx: unknown, a: string, id: string) => (calls.push(["rotate", a, id]), { webhook: hook, signingSecret: SECRET }),
    deleteCommWebhook: async (_tx: unknown, a: string, id: string) => void calls.push(["delete", a, id]),
    sendCommWebhookTest: async (run: unknown, a: string, w: { id: string }) => (calls.push(["test", typeof run, a, w.id]), { ok: false, status: 401, error: "HTTP 401", deliveryId: "d1" }),
    listCallRecordings: async (_tx: unknown, f: unknown) => (calls.push(["recordings", f]), [recorded]),
    getCallRecording: async (_tx: unknown, id: string) =>
      id === recorded.id ? { ...recorded, agencyId: convAgency, transcript: { text: "Hello Priya", language: "en", segments: [{ start: 0, end: 1, speaker: "Speaker 1", text: "Hello Priya" }] } } : null,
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
    webhooksSoon.mockClear();
  });

  it("has the Phase A tool set and the webhooks", () => {
    expect(setup().names.sort()).toEqual([
      "comm_hub_create_group", "comm_hub_create_topic", "comm_hub_list_conversations", "comm_hub_list_groups",
      "comm_hub_list_topics", "comm_hub_move_message", "comm_hub_post_message", "comm_hub_read_messages",
      "create_team_chat_webhook", "delete_team_chat_webhook", "get_call_recording_transcript", "list_call_recordings", "list_team_chat_webhooks", "rotate_team_chat_webhook_secret", "test_team_chat_webhook", "update_team_chat_webhook",
    ]);
  });

  it("lists archived clients for the agency owner only, apart from the others", async () => {
    canArchive = true;
    const mine = (await setup().run("comm_hub_list_conversations", { agency_id: AGENCY })) as Record<string, { name: string }[]>;
    expect(mine.clients!.map((c) => c.name)).toEqual(["Acme", "Solo Shop"]);
    expect(mine.archived_clients!.map((c) => c.name)).toEqual(["Old Client"]);
    canArchive = false;
    const staff = (await setup().run("comm_hub_list_conversations", { agency_id: AGENCY })) as Record<string, unknown>;
    expect(staff).not.toHaveProperty("archived_clients");
  });

  it("marks a self-managed client, and reads, posts and adds topics nowhere for it", async () => {
    const t = setup();
    const { clients } = (await t.run("comm_hub_list_conversations", { agency_id: AGENCY })) as { clients: Record<string, unknown>[] };
    expect(clients.find((c) => c.name === "Solo Shop")).toMatchObject({ self_managed: true, conversation_id: null, unread: 0 });
    expect(clients.find((c) => c.name === "Acme")).not.toHaveProperty("self_managed");
    for (const [tool, args] of [["comm_hub_list_topics", {}], ["comm_hub_read_messages", {}], ["comm_hub_post_message", { message: "Hi" }], ["comm_hub_create_topic", { name: "Ads" }]] as const) {
      await expect(t.run(tool, { agency_id: AGENCY, sub_account_id: SELF_MANAGED, ...args }), tool).rejects.toThrow(/self-managed.*Support tickets/);
    }
    expect(calls).toEqual([]);
    expect(webhooksSoon).not.toHaveBeenCalled();
  });

  it("posts in General by default, with mentions found by name, links to the chat, and pushes it at once", async () => {
    const r = await setup().run("comm_hub_post_message", { agency_id: AGENCY, sub_account_id: "55555555-0000-4000-8000-000000000001", message: "Hi @Priya Shah" });
    // The push is sent right after the post went through (as the server), not left for the every-minute tick.
    expect(calls).toEqual([
      ["post", { topicId: GENERAL, body: "Hi @Priya Shah", parentId: null, alsoInTopic: false, mentions: [PRIYA] }],
      ["push", "function", "m1"],
    ]);
    expect(webhooksSoon).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ id: "m1", topic: "General" });
    expect((r as { url: string }).url).toContain(`/agency/${AGENCY}/chat?c=55555555-0000-4000-8000-000000000001`);
  });

  it("lists recorded calls by client and dates, and gives a whole transcript", async () => {
    const t = setup();
    const r = (await t.run("list_call_recordings", { agency_id: AGENCY, sub_account_id: recorded.subAccountId, from: "2026-12-01T00:00:00Z", to: "2026-12-31T00:00:00Z", limit: 5 })) as { recordings: unknown[] };
    expect(calls).toEqual([["recordings", { agencyId: AGENCY, subAccountId: recorded.subAccountId, from: new Date("2026-12-01T00:00:00Z"), before: new Date("2026-12-31T00:00:00Z"), search: null, limit: 5 }]]);
    expect(r.recordings).toEqual([expect.objectContaining({ id: recorded.id, sub_account_id: recorded.subAccountId, duration_seconds: 61, transcript_status: "ready", url: expect.stringContaining("&tab=calls"), snippet: "Hello Priya", participants: [{ name: "Priya Shah", side: "client", user_id: PRIYA }] })]);
    expect(await t.run("get_call_recording_transcript", { agency_id: AGENCY, recording_id: recorded.id })).toMatchObject({ transcript: "Hello Priya", segments: [{ start: 0, speaker: "Speaker 1" }] });
    // One the person can't see, or of another agency than the one asked for.
    await expect(t.run("get_call_recording_transcript", { agency_id: AGENCY, recording_id: CONV })).rejects.toThrow(/Recording not found/);
    convAgency = OTHER_AGENCY;
    await expect(t.run("get_call_recording_transcript", { agency_id: AGENCY, recording_id: recorded.id })).rejects.toThrow(/Recording not found/);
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

  it("lists webhooks with their status, the secret masked", async () => {
    const r = (await setup().run("list_team_chat_webhooks", { agency_id: AGENCY })) as { webhooks: unknown[]; url: string };
    expect(r.webhooks).toHaveLength(1);
    expect(JSON.stringify(r)).toContain("abab");
    expect(JSON.stringify(r)).toContain("HTTP 500");
    expect(JSON.stringify(r)).not.toContain(SECRET);
    expect(r.webhooks[0]).toMatchObject({ signing_secret: "••••abab" });
    expect(r.url).toBe(`https://crm.example.test/agency/${AGENCY}/chat/webhooks`);
  });

  it("makes a personal webhook unless the agency's is asked for, and gives the secret once with its header", async () => {
    const t = setup();
    const r = await t.run("create_team_chat_webhook", { agency_id: AGENCY, name: "Grok Bot", url: hook.url, client_filter_mode: "all", excluded_sub_account_ids: [PRIYA] });
    expect(r).toMatchObject({ signing_secret: SECRET, signature_header: "X-ASR-Signature" });
    expect(calls[0]).toEqual(["create", { agencyId: AGENCY, userId: ME }, "personal", expect.objectContaining({ name: "Grok Bot", url: hook.url, clientFilterMode: "all", excludedSubAccountIds: [PRIYA] })]);
    await t.run("create_team_chat_webhook", { agency_id: AGENCY, name: "All", url: hook.url, scope: "agency" });
    expect(calls[1]![2]).toBe("agency");
    expect(await t.run("rotate_team_chat_webhook_secret", { agency_id: AGENCY, webhook_id: HOOK_ID })).toMatchObject({ signing_secret: SECRET, signature_header: "X-ASR-Signature" });
  });

  it("changes only what's passed, tests after the person's own read, and deletes", async () => {
    const t = setup();
    const changed = await t.run("update_team_chat_webhook", { agency_id: AGENCY, webhook_id: HOOK_ID, enabled: false, chat_types: ["client", "dm"], skip_own_messages: false });
    expect(calls).toEqual([["update", AGENCY, HOOK_ID, { enabled: false, chatTypes: ["client", "dm"], skipOwnMessages: false }]]);
    expect(JSON.stringify(changed)).not.toContain(SECRET);
    calls.length = 0;
    expect(await t.run("test_team_chat_webhook", { agency_id: AGENCY, webhook_id: HOOK_ID })).toEqual({ delivered: false, status: 401, error: "HTTP 401", delivery_id: "d1" });
    expect(calls).toEqual([["hook", AGENCY, HOOK_ID], ["test", "function", AGENCY, HOOK_ID]]);
    calls.length = 0;
    await expect(t.run("test_team_chat_webhook", { agency_id: AGENCY, webhook_id: PRIYA })).rejects.toThrow(/not found/);
    expect(calls).toEqual([]);
    expect(await t.run("delete_team_chat_webhook", { agency_id: AGENCY, webhook_id: HOOK_ID })).toEqual({ deleted: true });
    expect(calls).toEqual([["delete", AGENCY, HOOK_ID]]);
  });
});
