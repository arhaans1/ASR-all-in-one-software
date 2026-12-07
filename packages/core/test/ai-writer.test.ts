import { contacts, conversations, messages, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { applyEmailDraft, createAgency, createSubAccount, emptyEmailDesign, saveAiCredential, saveConversationAi, suggestReply, writeEmail, writeSocialPost, type AiClient, type AiCredential, type BlockEmailDesign } from "../src";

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

describe("Write with AI (email designer)", () => {
  it("drafts subject, preview text, heading, paragraphs and a button; keeps a link only when it's a real https address", async () => {
    next = { subject: "Your March batch seat is waiting", preheader: "20% off for past students until Friday", heading: "Come back for March", paragraphs: ["Hi {{contact.first_name | there}},", "Our March batch starts on [add the date].", " ", "Warm regards,\nYoga Studio"], buttonLabel: "Book my seat", buttonUrl: "javascript:alert(1)" };
    const draft = await writeEmail(as(owner), scope(), { instruction: "Invite past students to the March batch, 20% off till Friday" }, { ai: fakeAi });
    expect(draft).toEqual({ subject: "Your March batch seat is waiting", preheader: "20% off for past students until Friday", heading: "Come back for March", paragraphs: ["Hi {{contact.first_name | there}},", "Our March batch starts on [add the date].", "Warm regards,\nYoga Studio"], buttonLabel: "Book my seat", buttonUrl: "" });
    expect(calls.at(-1)!.prompt).toBe("Write an email about: Invite past students to the March batch, 20% off till Friday");
    expect(calls.at(-1)!.system).toContain("{{contact.first_name | there}}");
    expect(calls.at(-1)!.name).toBe("email");

    next = { ...(next as object), buttonUrl: "https://yoga.example.com/march" };
    const improved = await writeEmail(as(owner), scope(), { instruction: "", subject: "March batch", current: "# Hello\n\nWe have a new batch." }, { ai: fakeAi });
    expect(improved.buttonUrl).toBe("https://yoga.example.com/march");
    expect(calls.at(-1)!.prompt).toContain("Current email (subject: March batch):\n# Hello\n\nWe have a new batch.\n\nImprove it");
    expect((await aiUses()).slice(-2)).toEqual(["email_writer", "email_writer"]);

    await expect(writeEmail(as(owner), scope(), { instruction: "", current: " " }, { ai: fakeAi })).rejects.toThrow("Say what the email is about");
    await expect(writeEmail(as(staff), scope(), { instruction: "x" }, { ai: fakeAi })).rejects.toThrow("needs access to Funnels & Websites");
  });

  it("puts the draft in place of the email's words; pictures and other blocks stay where they were", () => {
    let n = 0;
    const id = () => `n${++n}`;
    const design: BlockEmailDesign = {
      ...emptyEmailDesign(),
      blocks: [
        { id: "img", type: "image", src: "https://cdn.example.com/logo.png", alt: "Logo", link: "", width: 40, align: "center" },
        { id: "h", type: "heading", text: "Old", size: "large", align: "left" },
        { id: "t", type: "text", text: "Old text", align: "left" },
        { id: "cd", type: "countdown", endsAt: "2026-12-31T19:00", timeZone: "Asia/Kolkata", endedText: "Over" },
        { id: "b", type: "button", label: "Old", url: "https://x.example.com", align: "center" },
      ],
    };
    const out = applyEmailDraft(design, { subject: "S", preheader: "P", heading: "New", paragraphs: ["One", "Two"], buttonLabel: "Go", buttonUrl: "" }, id);
    expect(out.preheader).toBe("P");
    expect(out.blocks.map((b) => b.id)).toEqual(["img", "n1", "n2", "n3", "n4", "cd"]);
    expect(out.blocks[1]).toMatchObject({ type: "heading", text: "New" });
    expect(out.blocks[4]).toMatchObject({ type: "button", label: "Go", url: "https://" }); // the designer asks for the link
    // No words yet: the draft goes on top; no button when the AI gave none.
    const bare = applyEmailDraft({ ...design, blocks: [design.blocks[0]!] }, { subject: "", preheader: "", heading: "", paragraphs: ["Only"], buttonLabel: "", buttonUrl: "" }, id);
    expect(bare.blocks.map((b) => b.type)).toEqual(["text", "image"]);
  });
});
