import { contactNotes, contacts, conversations, messages, opportunities, pipelines, pipelineStages, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, saveAiCredential, summarizeContact, type AiClient, type AiCredential } from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let staff: string;
let agencyId: string;
let subAccountId: string;
let contactId: string;
const as = (user: string) => <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: user }, fn);
const scope = () => ({ agencyId, subAccountId });

const calls: { system: string; prompt: string }[] = [];
const fakeAi = (credential: AiCredential): AiClient => ({
  provider: credential.provider,
  model: credential.model,
  async generate({ system, prompt, schema }) {
    calls.push({ system, prompt });
    return { data: schema.parse({ summary: "- Asked about the 6 pm batch.\n- Deal in Trial booked.", next_step: "Confirm Monday's trial on WhatsApp." }), inputTokens: 600, outputTokens: 80 };
  },
});

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  agencyId = await as(owner)((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner)((tx) => createSubAccount(tx, { agencyId, name: "Yoga Studio" }));
  await t.admin.execute(sql`update public.agencies set plan = 'pro' where id = ${agencyId}`);
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: staff, role: "user", modules: ["contacts"] });
  const [c] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Meera", lastName: "Shah", phone: "+919800000001", tags: ["instagram"], source: "Instagram ad" }).returning({ id: contacts.id });
  contactId = c!.id;
  const [cv] = await t.admin.insert(conversations).values({ agencyId, subAccountId, contactId }).returning({ id: conversations.id });
  await t.admin.insert(messages).values([
    { agencyId, subAccountId, conversationId: cv!.id, direction: "inbound", channel: "whatsapp_qr", body: "Hi, is there space in the 6 pm batch?", createdAt: new Date("2026-12-01T10:00:00Z") },
    { agencyId, subAccountId, conversationId: cv!.id, direction: "outbound", channel: "whatsapp_qr", body: "Yes! Want a free trial on Monday?", createdAt: new Date("2026-12-01T10:05:00Z") },
  ]);
  await t.admin.insert(contactNotes).values({ agencyId, subAccountId, contactId, body: "Prefers evenings; knee injury last year." });
  const [p] = await t.admin.insert(pipelines).values({ agencyId, subAccountId, name: "Memberships" }).returning({ id: pipelines.id });
  const [s] = await t.admin.insert(pipelineStages).values({ agencyId, subAccountId, pipelineId: p!.id, name: "Trial booked", position: 0 }).returning({ id: pipelineStages.id });
  await t.admin.insert(opportunities).values({ agencyId, subAccountId, pipelineId: p!.id, stageId: s!.id, contactId, title: "Meera membership", value: "4999" });
});
afterAll(async () => {
  await t?.cleanup();
});

describe("Summarise with AI (contacts)", () => {
  it("needs the account's AI key", async () => {
    await expect(summarizeContact(as(owner), scope(), contactId, { ai: fakeAi })).rejects.toThrow("Add your AI key first");
    await as(owner)((tx) => saveAiCredential(tx, { ...scope(), userId: owner }, { provider: "anthropic", model: "claude-sonnet-5-5", apiKey: "sk-ant-test-1234567890" }));
  });

  it("summarises what the person can see: details, deal, notes and messages in order; records the usage; saves nothing", async () => {
    const out = await summarizeContact(as(owner), scope(), contactId, { ai: fakeAi });
    expect(out).toEqual({ summary: "- Asked about the 6 pm batch.\n- Deal in Trial booked.", nextStep: "Confirm Monday's trial on WhatsApp." });
    const p = calls.at(-1)!.prompt;
    expect(p).toContain("Name: Meera Shah\nSource: Instagram ad");
    expect(p).toContain("Tags: instagram");
    expect(p).toContain("Meera membership: open, stage Trial booked (Memberships), INR 4999.00");
    expect(p).toContain("Prefers evenings; knee injury last year.");
    expect(p).toContain("2026-12-01 Contact (whatsapp_qr): Hi, is there space in the 6 pm batch?\n- 2026-12-01 Team (whatsapp_qr): Yes! Want a free trial on Monday?");
    const [u] = await t.admin.execute<{ feature: string }>(sql`select metadata ->> 'feature' as feature from public.usage_events where sub_account_id = ${subAccountId} and meter = 'ai_requests'`);
    expect(u!.feature).toBe("contact_summary");
    const [n] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from contact_notes where contact_id = ${contactId}`);
    expect(n!.n).toBe(1);
  });

  it("an unknown contact isn't found; a teammate without Funnels is told to ask an admin", async () => {
    await expect(summarizeContact(as(owner), scope(), "00000000-0000-4000-8000-000000000000", { ai: fakeAi })).rejects.toThrow("Contact not found.");
    await expect(summarizeContact(as(staff), scope(), contactId, { ai: fakeAi })).rejects.toThrow("needs access to Funnels & Websites");
  });
});
