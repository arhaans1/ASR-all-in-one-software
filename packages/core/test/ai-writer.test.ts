import { contacts, conversations, messages, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, saveAiCredential, saveConversationAi, suggestReply, writeSocialPost, type AiClient, type AiCredential } from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let staff: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
let conversationId: string;
const as = (user: string) => <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: user }, fn);
const scope = () => ({ agencyId, subAccountId });

const calls: { system: string; prompt: string; key: string; name: string }[] = [];
let next: unknown = { reply: "Hi Meera, yes! Our 6 pm batch has seats. Shall I book you for Monday?" };
const fakeAi = (credential: AiCredential): AiClient => ({
  provider: credential.provider,
  model: credential.model,
  async generate({ system, prompt, schema, name }) {
    calls.push({ system, prompt, key: credential.apiKey, name });
    return { data: schema.parse(next), inputTokens: 200, outputTokens: 40 };
  },
});
const aiUses = async () =>
  (await t.admin.execute<{ feature: string }>(sql`select metadata ->> 'feature' as feature from public.usage_events where sub_account_id = ${subAccountId} and meter = 'ai_requests' order by occurred_at, id`)).map((r) => r.feature);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as(owner)((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner)((tx) => createSubAccount(tx, { agencyId, name: "Yoga Studio" }));
  await t.admin.execute(sql`update public.agencies set plan = 'pro' where id = ${agencyId}`);
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: staff, role: "user", modules: ["contacts", "conversations"] });
  const [c] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Meera", lastName: "Shah", phone: "+919800000001" }).returning({ id: contacts.id });
  const [cv] = await t.admin.insert(conversations).values({ agencyId, subAccountId, contactId: c!.id }).returning({ id: conversations.id });
  conversationId = cv!.id;
  const at = (min: number) => new Date(Date.now() - (60 - min) * 60_000);
  await t.admin.insert(messages).values([
    { agencyId, subAccountId, conversationId, direction: "inbound", channel: "whatsapp_qr", body: "Hi, do you have evening yoga classes?", createdAt: at(1) },
    { agencyId, subAccountId, conversationId, direction: "outbound", channel: "note", body: "VIP lead from Instagram, offer the trial", createdAt: at(2) },
    { agencyId, subAccountId, conversationId, direction: "outbound", channel: "whatsapp_qr", body: "Hello! Yes we do.", createdAt: at(3) },
    { agencyId, subAccountId, conversationId, direction: "inbound", channel: "whatsapp_qr", body: "What time and is there space?", createdAt: at(4) },
  ]);
});
afterAll(async () => {
  await t?.cleanup();
});

describe("Suggest a reply", () => {
  it("needs the account's AI key", async () => {
    await expect(suggestReply(as(owner), scope(), conversationId, "", { ai: fakeAi })).rejects.toThrow("Add your AI key first");
  });

  it("drafts the next message from the conversation, the AI replies' business details and the note; records the usage", async () => {
    await as(owner)((tx) => saveAiCredential(tx, { ...scope(), userId: owner }, { provider: "anthropic", model: "claude-sonnet-5-5", apiKey: "sk-ant-test-1234567890" }));
    await as(owner)((tx) => saveConversationAi(tx, { ...scope(), userId: owner }, { enabled: false, instructions: "Aim to book a free trial class.", knowledge: "Evening batches: 6 pm and 7 pm, Monday to Friday. Trial class is free." }));
    expect(await suggestReply(as(owner), scope(), conversationId, "offer Monday", { ai: fakeAi })).toEqual({ text: "Hi Meera, yes! Our 6 pm batch has seats. Shall I book you for Monday?" });
    const call = calls.at(-1)!;
    expect(call.key).toBe("sk-ant-test-1234567890");
    expect(call.system).toContain("Evening batches: 6 pm and 7 pm");
    expect(call.system).toContain("Aim to book a free trial class.");
    expect(call.system).toContain("on WhatsApp");
    expect(call.prompt).toContain("Customer's name: Meera Shah");
    expect(call.prompt).toContain("Customer: Hi, do you have evening yoga classes?\nTeam note (private): VIP lead from Instagram, offer the trial\nTeam: Hello! Yes we do.\nCustomer: What time and is there space?");
    expect(call.prompt).toContain("What the team member wants the reply to say or do: offer Monday");
    expect(await aiUses()).toEqual(["reply_suggestion"]);
    // Nothing was sent or saved in the conversation.
    const [n] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from messages where conversation_id = ${conversationId}`);
    expect(n!.n).toBe(4);
  });

  it("a teammate without Funnels is told to ask an admin; people outside the account see nothing", async () => {
    await expect(suggestReply(as(staff), scope(), conversationId, "", { ai: fakeAi })).rejects.toThrow("needs access to Funnels & Websites");
    await expect(suggestReply(as(outsider), scope(), conversationId, "", { ai: fakeAi })).rejects.toThrow();
    await expect(suggestReply(as(owner), scope(), "00000000-0000-4000-8000-000000000000", "", { ai: fakeAi })).rejects.toThrow("Conversation not found.");
    await expect(suggestReply(as(owner), scope(), conversationId, "x".repeat(501), { ai: fakeAi })).rejects.toThrow("under 500 characters");
  });
});

describe("Write with AI (social planner)", () => {
  it("writes a post from a description, or improves the current text", async () => {
    next = { text: "Diwali glow-up ✨\n\n20% off teeth whitening.\nBook now: [add the link]\n\n#Diwali #SmileBright #Pune" };
    const out = await writeSocialPost(as(owner), scope(), { instruction: "Diwali offer: 20% off whitening", draft: "", platforms: ["instagram"] }, { ai: fakeAi });
    expect(out.text).toContain("20% off teeth whitening");
    expect(calls.at(-1)!.prompt).toBe("Write a post about: Diwali offer: 20% off whitening");
    expect(calls.at(-1)!.system).toContain("Instagram: under 2,200 characters");

    await writeSocialPost(as(owner), scope(), { instruction: "", draft: "We are open on Sunday", platforms: ["facebook"] }, { ai: fakeAi });
    expect(calls.at(-1)!.prompt).toContain("Current post:\nWe are open on Sunday\n\nImprove it");
    expect(await aiUses()).toEqual(["reply_suggestion", "social_post", "social_post"]);
    await expect(writeSocialPost(as(owner), scope(), { instruction: " ", draft: "", platforms: [] }, { ai: fakeAi })).rejects.toThrow("Say what the post is about");
  });
});
