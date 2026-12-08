import { contacts, conversations, messages, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, loadReplyContext, saveConversationAi, suggestReply, suggestReplyPrompt, summarizeConversation, summaryPrompt, writeSocialPostText, type AiClient, type BrandContext } from "../src";

// docs/CONVERSATIONS.md "Suggest a reply", docs/SOCIAL.md "Write with AI".
let t: TestDb;
let owner: string;
let staff: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
let convId: string;
const as = <T>(user: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: user }, fn);
const brand: BrandContext = { businessName: "Smile Dental", primaryColor: null, voice: "Friendly and calm", facts: [{ name: "Phone", value: "+91 90000 11111" }] } as BrandContext;

const calls: { system: string; prompt: string; name?: string }[] = [];
let answer: Record<string, unknown> = {};
const fakeAi: AiClient = {
  provider: "anthropic",
  model: "test-model",
  async generate({ system, prompt, schema, name }) {
    calls.push({ system, prompt, name });
    return { data: schema.parse(answer), inputTokens: 50, outputTokens: 20 };
  },
};

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.execute(sql`update public.agencies set plan = 'pro' where id = ${agencyId}`);
  await t.admin.insert(subAccountMembers).values([
    { subAccountId, agencyId, userId: staff, role: "user", modules: ["contacts", "conversations"] },
    { subAccountId, agencyId, userId: outsider, role: "user", modules: ["contacts"] },
  ]);
  const [c] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Priya", lastName: "Shah", email: "priya@example.com" }).returning({ id: contacts.id });
  const [cv] = await t.admin.insert(conversations).values({ agencyId, subAccountId, contactId: c!.id }).returning({ id: conversations.id });
  convId = cv!.id;
  const at = (m: number) => new Date(Date.now() - (10 - m) * 60_000);
  await t.admin.insert(messages).values([
    { agencyId, subAccountId, conversationId: convId, direction: "inbound", channel: "whatsapp", body: "Hi, how much is teeth whitening?", createdAt: at(1) },
    { agencyId, subAccountId, conversationId: convId, direction: "outbound", channel: "whatsapp", body: "Hello Priya! Let me check.", status: "sent", createdAt: at(2) },
    { agencyId, subAccountId, conversationId: convId, direction: "note", channel: "note", body: "SECRET internal note: VIP", createdAt: at(3) },
    { agencyId, subAccountId, conversationId: convId, direction: "inbound", channel: "whatsapp", body: "Also, are you open on Sunday?", createdAt: at(4) },
  ]);
});
afterAll(async () => {
  await t?.cleanup();
});

describe("AI writing help", () => {
  it("loads the conversation as the person sees it, without internal notes", async () => {
    const ctx = await as(staff, (tx) => loadReplyContext(tx, subAccountId, convId));
    expect(ctx).toMatchObject({ channel: "whatsapp", contactName: "Priya Shah", instructions: "", knowledge: "" });
    expect(ctx.history.map((m) => [m.from, m.text])).toEqual([
      ["customer", "Hi, how much is teeth whitening?"],
      ["team", "Hello Priya! Let me check."],
      ["customer", "Also, are you open on Sunday?"],
    ]);
    // Someone without Conversations can't use it on the conversation.
    await expect(as(outsider, (tx) => loadReplyContext(tx, subAccountId, convId))).rejects.toThrow("doesn't exist");
  });

  it("suggests a reply from the conversation, the brand and the AI replies settings", async () => {
    await as(owner, (tx) =>
      saveConversationAi(tx, { agencyId, subAccountId, userId: owner }, { enabled: false, instructions: "Offer a free check-up.", knowledge: "Open Monday to Saturday, 10 am to 7 pm. Closed Sunday." }),
    );
    const ctx = await as(staff, (tx) => loadReplyContext(tx, subAccountId, convId, "whatsapp"));
    answer = { reply: "  Hi Priya! We're closed on Sundays, but open Monday to Saturday. [add the price] for whitening.  " };
    const r = await suggestReply(fakeAi, brand, ctx, "mention the free check-up");
    expect(r).toEqual({ text: "Hi Priya! We're closed on Sundays, but open Monday to Saturday. [add the price] for whitening.", usage: { inputTokens: 50, outputTokens: 20 } });
    const call = calls.at(-1)!;
    expect(call.system).toContain("on WhatsApp");
    expect(call.system).toContain("Friendly and calm");
    expect(call.system).toContain("Closed Sunday.");
    expect(call.system).toContain("Offer a free check-up.");
    expect(call.system).toContain("Phone: +91 90000 11111");
    expect(call.prompt).toContain("Customer's name: Priya Shah");
    expect(call.prompt).toContain("Customer: Also, are you open on Sunday?");
    expect(call.prompt).toContain("Team: Hello Priya! Let me check.");
    expect(call.prompt).toContain("note for this reply: mention the free check-up");
    expect(call.prompt).not.toContain("SECRET");
    // Email replies get an email body with a sign-off; the subject is shown.
    const email = suggestReplyPrompt(brand, { ...ctx, channel: "email", history: [{ from: "customer", text: "Hello", subject: "Booking" }] });
    expect(email.system).toContain("An email body");
    expect(email.prompt).toContain("(subject: Booking) Hello");
    // No messages yet: a first message.
    expect(suggestReplyPrompt(brand, { ...ctx, history: [] }).prompt).toContain("no messages yet");
  });

  it("writes and rewrites social posts", async () => {
    await expect(writeSocialPostText(fakeAi, brand, { idea: "  ", platform: "both" })).rejects.toThrow("Say what the post should be about.");
    answer = { text: "Smile brighter this Diwali ✨\n\nBook now.\n\n#smile" };
    const r = await writeSocialPostText(fakeAi, brand, { idea: "Diwali whitening offer", platform: "instagram" });
    expect(r.text).toBe("Smile brighter this Diwali ✨\n\nBook now.\n\n#smile");
    expect(calls.at(-1)!.system).toContain("on Instagram");
    expect(calls.at(-1)!.system).toContain("5 to 10 relevant hashtags");
    expect(calls.at(-1)!.prompt).toBe("Write a post about: Diwali whitening offer");
    await writeSocialPostText(fakeAi, brand, { idea: "make it shorter", platform: "facebook", current: "Long post text" });
    expect(calls.at(-1)!.system).toContain("Up to 3 hashtags");
    expect(calls.at(-1)!.prompt).toContain("Here is the current post:\nLong post text");
    expect(calls.at(-1)!.prompt).toContain("Rewrite it: make it shorter");
  });

  it("summarises the conversation without its internal notes", async () => {
    const ctx = await as(staff, (tx) => loadReplyContext(tx, subAccountId, convId));
    answer = { summary: "- Asked about whitening price\n- Asked if open Sunday", next_step: "Send the whitening price." };
    const r = await summarizeConversation(fakeAi, brand, ctx);
    expect(r).toEqual({ summary: "- Asked about whitening price\n- Asked if open Sunday", nextStep: "Send the whitening price.", usage: { inputTokens: 50, outputTokens: 20 } });
    const call = calls.at(-1)!;
    expect(call.prompt).toContain("Customer: Priya Shah");
    expect(call.prompt).toContain("Customer: Also, are you open on Sunday?");
    expect(call.prompt).not.toContain("SECRET");
    expect(summaryPrompt(brand, ctx).system).toContain("Smile Dental");
    await expect(summarizeConversation(fakeAi, brand, { ...ctx, history: [] })).rejects.toThrow("nothing to summarise");
  });
});
