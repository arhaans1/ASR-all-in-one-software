import { contacts, conversations, messages, subAccountMembers, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { asc, eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  chatMessages,
  connectWhatsAppChannel,
  conversationAiPrompt,
  createAgency,
  createSubAccount,
  getConversationAi,
  queueMessage,
  removeAgencyAiKey,
  runConversationAi,
  saveAgencyAiKey,
  saveAiCredential,
  saveChatWidget,
  saveConversationAi,
  sendChatMessage,
  setConversationAi,
  startChat,
  type AiClient,
  type AiCredential,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let staff: string;
let agencyId: string;
let subAccountId: string;
let chatId: string;
const as = <T>(user: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: user }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

type Reply = { reply: string; handoff: boolean; reason: string };
const prompts: { system: string; prompt: string; key: string }[] = [];
let next: Reply | Error = { reply: "Yes, we have 6 pm and 7 pm batches.", handoff: false, reason: "" };
const fakeAi = (credential: AiCredential): AiClient => ({
  provider: credential.provider,
  model: credential.model,
  async generate({ system, prompt, schema }) {
    prompts.push({ system, prompt, key: credential.apiKey });
    if (next instanceof Error) throw next;
    return { data: schema.parse(next), inputTokens: 120, outputTokens: 30 };
  },
});
const waCalls: { url: string; body: string }[] = [];
const fakeWa = (async (url: string, init?: RequestInit) => {
  waCalls.push({ url, body: String(init?.body ?? "") });
  if (url.includes("fields=display_phone_number")) return Response.json({ display_phone_number: "+91 90000 11111" });
  if (url.endsWith("/messages")) return Response.json({ messages: [{ id: `wamid.out${waCalls.length}` }] });
  return Response.json({ error: { message: "nope" } }, { status: 400 });
}) as unknown as typeof fetch;
const run = (deps: Parameters<typeof runConversationAi>[1] = {}) => runConversationAi(server, { ai: fakeAi, fetch: fakeWa, ...deps });
const conv = async (id: string) => (await t.admin.select().from(conversations).where(eq(conversations.id, id)))[0]!;
const thread = async (id: string) =>
  (await t.admin.select().from(messages).where(eq(messages.conversationId, id)).orderBy(asc(messages.createdAt))).map((m) => [m.direction, m.body, m.origin ?? null]);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Yoga Studio" }));
  await t.admin.execute(sql`update public.agencies set plan = 'pro' where id = ${agencyId}`);
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: staff, role: "user", modules: ["contacts", "conversations"] });
  chatId = await as(owner, (tx) => saveChatWidget(tx, scope(), { title: "Talk to us" }));
});
afterAll(async () => {
  await t?.cleanup();
});

async function chat(name: string, email: string, message: string) {
  const token = await visitor((tx) => startChat(tx, chatId, { name, email, message }));
  const [c] = await t.admin.select().from(contacts).where(eq(contacts.email, email));
  const [cv] = await t.admin.select().from(conversations).where(eq(conversations.contactId, c!.id));
  return { token, id: cv!.id };
}

describe("conversation AI", () => {
  it("settings: off by default, admins only, and it needs something to go on before turning on", async () => {
    expect(await as(owner, (tx) => getConversationAi(tx, subAccountId))).toMatchObject({ enabled: false, channels: ["chat"], maxReplies: 10 });
    await expect(as(owner, (tx) => saveConversationAi(tx, scope(), { enabled: true }))).rejects.toThrow("Tell the AI about the business");
    await expect(as(owner, (tx) => saveConversationAi(tx, scope(), { enabled: true, instructions: "Help", channels: [] }))).rejects.toThrow("at least one channel");
    await expect(as(staff, (tx) => saveConversationAi(tx, { ...scope(), userId: staff }, { enabled: true, instructions: "Help" }))).rejects.toThrow("Only admins");
    // Nothing is waiting while it's off.
    await chat("Before", "before@example.com", "Hello?");
    expect(await run()).toMatchObject({ claimed: 0 });

    await as(owner, (tx) =>
      saveConversationAi(tx, scope(), {
        enabled: true,
        channels: ["chat", "whatsapp"],
        name: "Asha from Yoga Studio",
        instructions: "Help people pick a batch and book a free trial class.",
        knowledge: "Batches: 6 am, 7 am, 6 pm, 7 pm. Trial class is free.",
        maxReplies: 3,
      }),
    );
    // Staff can see it (the inbox shows whether the AI is on) but not change it.
    expect(await as(staff, (tx) => getConversationAi(tx, subAccountId))).toMatchObject({ enabled: true, name: "Asha from Yoga Studio", maxReplies: 3 });
  });

  it("without an AI key the conversation goes straight to the team with a note", async () => {
    const c = await chat("Ravi", "ravi@example.com", "Do you have evening batches?");
    expect((await conv(c.id)).aiPendingAt).not.toBeNull();
    expect(await run()).toMatchObject({ claimed: 1, handedOff: 1 });
    const cv = await conv(c.id);
    expect(cv).toMatchObject({ aiStatus: "handed_off", aiPendingAt: null, unreadCount: 1 });
    const th = await thread(c.id);
    expect(th[1]).toEqual(["outbound", "Thanks for your message! Someone from our team will reply shortly.", "ai"]);
    expect(th[2]![0]).toBe("note");
    expect(th[2]![1]).toContain("No AI key");
    // Handed off: further messages wait for the team.
    await server((tx) => sendChatMessage(tx, chatId, c.token, "Hello?"));
    expect(await run()).toMatchObject({ claimed: 0 });
    expect(prompts).toHaveLength(0);
  });

  it("uses the agency's key when the account has none of its own (Settings → AI)", async () => {
    await as(owner, (tx) => saveAgencyAiKey(tx, agencyId, { provider: "openai", apiKey: "sk-agency-test-1234567890" }));
    const c = await chat("Lakshmi", "lakshmi@example.com", "Are you open on Sunday?");
    expect(await run()).toMatchObject({ claimed: 1, replied: 1 });
    expect(prompts.at(-1)!.key).toBe("sk-agency-test-1234567890");
    // Back to no key for the tests below; the usage stays out of their counts.
    await as(owner, (tx) => removeAgencyAiKey(tx, agencyId, "openai"));
    await t.admin.execute(sql`delete from public.usage_events where sub_account_id = ${subAccountId}`);
    expect(await conv(c.id)).toMatchObject({ aiStatus: "active", aiReplies: 1 });
  });

  it("replies on website chat with the account's key, and the visitor sees it", async () => {
    await as(owner, (tx) => saveAiCredential(tx, scope(), { provider: "anthropic", model: "claude-sonnet-5-5", apiKey: "sk-ant-test-1234567890" }));
    const c = await chat("Meera Iyer", "meera@example.com", "Do you have evening batches?");
    expect(await run()).toMatchObject({ claimed: 1, replied: 1 });
    expect(prompts.at(-1)!.key).toBe("sk-ant-test-1234567890");
    expect(prompts.at(-1)!.system).toContain("Asha from Yoga Studio");
    expect(prompts.at(-1)!.system).toContain("Batches: 6 am");
    expect(prompts.at(-1)!.prompt).toContain("Customer's name: Meera Iyer");
    expect(prompts.at(-1)!.prompt).toContain("Customer: Do you have evening batches?");
    expect(await conv(c.id)).toMatchObject({ aiStatus: "active", aiReplies: 1 });
    const seen = (await server((tx) => chatMessages(tx, chatId, c.token)))!;
    expect(seen.map((m) => [m.direction, m.body])).toEqual([
      ["inbound", "Do you have evening batches?"],
      ["outbound", "Yes, we have 6 pm and 7 pm batches."],
    ]);
    // Claimed once: running again does nothing.
    expect(await run()).toMatchObject({ claimed: 0 });
    // Usage goes on the client's account.
    const [u] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.usage_events where sub_account_id = ${subAccountId} and meter = 'ai_requests'`);
    expect(u!.n).toBe(1);

    // The next message includes the earlier reply as "You".
    next = { reply: "The trial class is free. Shall I book you in?", handoff: false, reason: "" };
    await server((tx) => sendChatMessage(tx, chatId, c.token, "How much is a trial?"));
    expect(await run()).toMatchObject({ replied: 1 });
    expect(prompts.at(-1)!.prompt).toContain("You: Yes, we have 6 pm and 7 pm batches.");

    // The third reply reaches the limit (3): it is sent, then the conversation goes to the team.
    next = { reply: "Great, see you at 6 pm!", handoff: false, reason: "" };
    await server((tx) => sendChatMessage(tx, chatId, c.token, "Book 6 pm please"));
    expect(await run()).toMatchObject({ handedOff: 1 });
    expect(await conv(c.id)).toMatchObject({ aiStatus: "handed_off", aiReplies: 3 });
    expect((await thread(c.id)).at(-1)![1]).toContain("reached 3 replies");
  });

  it("hands off when the AI asks for a person, and when the AI service fails", async () => {
    next = { reply: "I'll ask a team member to help with your refund.", handoff: true, reason: "Refund request" };
    const a = await chat("Kiran", "kiran@example.com", "I want a refund");
    expect(await run()).toMatchObject({ handedOff: 1 });
    expect((await thread(a.id)).slice(1)).toEqual([
      ["outbound", "I'll ask a team member to help with your refund.", "ai"],
      ["note", "AI replies handed this conversation to the team: Refund request", null],
    ]);

    next = new Error("boom");
    const b = await chat("Dev", "dev@example.com", "Hi");
    expect(await run()).toMatchObject({ handedOff: 1 });
    expect((await thread(b.id)).at(-1)![1]).toContain("AI couldn't reply");
  });

  it("a team member's reply stops the AI; Stop AI / Let AI reply switch it per conversation", async () => {
    next = { reply: "Hi! How can I help?", handoff: false, reason: "" };
    const c = await chat("Neha", "neha@example.com", "Hi");
    expect(await run()).toMatchObject({ replied: 1 });
    await as(owner, (tx) => queueMessage(tx, scope(), c.id, { channel: "chat", body: "Hi Neha, Priya here." }));
    expect(await conv(c.id)).toMatchObject({ aiStatus: "off" });
    await server((tx) => sendChatMessage(tx, chatId, c.token, "Thanks Priya"));
    expect(await run()).toMatchObject({ claimed: 0 });

    // Let AI reply again (anyone who can open the conversation), then Stop AI.
    await as(staff, (tx) => setConversationAi(tx, subAccountId, c.id, true));
    expect(await conv(c.id)).toMatchObject({ aiStatus: null, aiReplies: 0 });
    await server((tx) => sendChatMessage(tx, chatId, c.token, "One more question"));
    expect((await conv(c.id)).aiPendingAt).not.toBeNull();
    await as(staff, (tx) => setConversationAi(tx, subAccountId, c.id, false));
    expect(await conv(c.id)).toMatchObject({ aiStatus: "off", aiPendingAt: null });
    expect(await run()).toMatchObject({ claimed: 0 });
  });

  it("replies on WhatsApp through the channel, and leaves old messages for the team", async () => {
    next = { reply: "Namaste! Our evening batches are at 6 and 7 pm.", handoff: false, reason: "" };
    await as(owner, (tx) => connectWhatsAppChannel(tx, scope(), { phoneNumberId: "1234567890", accessToken: "EAAG".padEnd(40, "x"), appSecret: "app_secret_123456" }, fakeWa));
    const [{ id: ch }] = await t.admin.execute<{ id: string }>(sql`select id from public.messaging_channels where kind = 'whatsapp' and sub_account_id = ${subAccountId}`) as unknown as [{ id: string }];
    await server((tx) => tx.execute(sql`select app.record_inbound_message(${ch}, ${"919876543210"}, ${"Sunil"}, ${"Evening batches?"}, ${"wamid.in1"})`));
    const [c] = await t.admin.select().from(contacts).where(eq(contacts.firstName, "Sunil"));
    const [cv] = await t.admin.select().from(conversations).where(eq(conversations.contactId, c!.id));
    expect(await run()).toMatchObject({ replied: 1 });
    const sent = waCalls.filter((w) => w.url.endsWith("/messages")).at(-1)!;
    expect(JSON.parse(sent.body)).toMatchObject({ to: "919876543210", text: { body: "Namaste! Our evening batches are at 6 and 7 pm." } });
    const out = (await t.admin.select().from(messages).where(eq(messages.conversationId, cv!.id))).find((x) => x.origin === "ai")!;
    expect(out).toMatchObject({ channel: "whatsapp", status: "sent" });

    // A message that waited more than 30 minutes (the app was down) is left for the team.
    await server((tx) => tx.execute(sql`select app.record_inbound_message(${ch}, ${"919876543210"}, ${"Sunil"}, ${"Still there?"}, ${"wamid.in2"})`));
    const before = prompts.length;
    expect(await run({ now: () => new Date(Date.now() + 31 * 60_000) })).toMatchObject({ claimed: 1, replied: 0, handedOff: 0 });
    expect(prompts.length).toBe(before);
  });

  it("the prompt keeps to the business's facts", () => {
    const p = conversationAiPrompt({
      business: "Smile Dental",
      channel: "whatsapp",
      contactName: null,
      settings: { name: "", instructions: "", knowledge: "", handoff_message: "", max_replies: 10 },
      history: [{ d: "inbound", b: "Price of braces?", ai: false }, { d: "outbound", b: "Let me check.", ai: false }],
    });
    expect(p.system).toContain("the assistant for Smile Dental");
    expect(p.system).toContain("Never invent prices");
    expect(p.prompt).toContain("Team member: Let me check.");
    expect(p.prompt).not.toContain("Customer's name");
  });

  it("the server functions aren't open to signed-in users or the public", async () => {
    const r = await t.admin.execute<{ a: boolean; b: boolean; c: boolean; d: boolean }>(sql`select
      has_function_privilege('authenticated', 'app.conversation_ai_claim(int)', 'execute') as a,
      has_function_privilege('anon', 'app.conversation_ai_reply(uuid, text, text, boolean, text, int, text, text)', 'execute') as b,
      has_function_privilege('authenticated', 'app.conversation_ai_reply(uuid, text, text, boolean, text, int, text, text)', 'execute') as c,
      has_function_privilege('app_service', 'app.conversation_ai_claim(int)', 'execute') as d`);
    expect(r[0]).toEqual({ a: false, b: false, c: false, d: true });
  });
});
