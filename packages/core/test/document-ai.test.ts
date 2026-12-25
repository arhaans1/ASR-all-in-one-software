import { billingDocuments, products, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createDocument, createSubAccount, saveAiCredential, writeDocumentText, type AiClient, type AiCredential } from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let staff: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
let proposalId: string;
let invoiceId: string;
const as = (user: string) => <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: user }, fn);
const scope = () => ({ agencyId, subAccountId });

const calls: { system: string; prompt: string; name: string }[] = [];
let next: unknown = { text: "" };
const fakeAi = (credential: AiCredential): AiClient => ({
  provider: credential.provider,
  model: credential.model,
  async generate({ system, prompt, schema, name }) {
    calls.push({ system, prompt, name });
    return { data: schema.parse(next), inputTokens: 300, outputTokens: 500 };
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
  subAccountId = await as(owner)((tx) => createSubAccount(tx, { agencyId, name: "Growth Studio" }));
  await t.admin.execute(sql`update public.agencies set plan = 'pro' where id = ${agencyId}`);
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: staff, role: "user", modules: ["payments"] });
  const [{ id: productId }] = (await t.admin
    .insert(products)
    .values({ agencyId, subAccountId, name: "Meta ads management", description: "Campaign setup, creatives and weekly optimisation", amount: 2_500_000, currency: "INR", provider: "razorpay" })
    .returning({ id: products.id })) as [{ id: string }];
  const userScope = { agencyId, subAccountId, userId: owner };
  const contact = await as(owner)((tx) => createContact(tx, userScope, { firstName: "Priya", lastName: "Nair", email: "priya@example.com" }));
  proposalId = await as(owner)((tx) => createDocument(tx, userScope, { kind: "proposal", contactId: contact.id, productIds: [productId], title: "Lead generation for Q1" }));
  invoiceId = await as(owner)((tx) => createDocument(tx, userScope, { kind: "invoice" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("Write with AI (documents)", () => {
  it("needs the account's AI key", async () => {
    await expect(writeDocumentText(as(owner), scope(), proposalId, { instruction: "x" }, { ai: fakeAi })).rejects.toThrow("Add your AI key first");
  });

  it("writes proposal text from the client, the lines and the description; nothing is saved", async () => {
    await as(owner)((tx) => saveAiCredential(tx, { ...scope(), userId: owner }, { provider: "anthropic", model: "claude-sonnet-5-5", apiKey: "sk-ant-test-1234567890" }));
    next = { text: "## YOUR GOAL\n\nYou want **more leads** in Q1.\n\nNEXT STEPS\n- Accept this proposal" };
    const out = await writeDocumentText(as(owner), scope(), proposalId, { instruction: "3-month retainer, start in January" }, { ai: fakeAi });
    expect(out.text).toBe("## YOUR GOAL\n\nYou want **more leads** in Q1.\n\nNEXT STEPS\n- Accept this proposal"); // kept: the document shows Markdown
    const call = calls.at(-1)!;
    expect(call.name).toBe("document_text");
    expect(call.system).toContain("a business proposal for Growth Studio");
    expect(call.system).toContain("Title: Lead generation for Q1");
    expect(call.system).toContain("Client: Priya Nair");
    expect(call.system).toContain("- Meta ads management (Campaign setup, creatives and weekly optimisation)");
    expect(call.system).toMatch(/Total: ₹[\d,]+/);
    expect(call.prompt).toBe("Write the proposal. What it's about: 3-month retainer, start in January");
    expect(await aiUses()).toEqual(["document_text"]);
    const [doc] = await t.admin.select({ body: billingDocuments.body }).from(billingDocuments).where(eq(billingDocuments.id, proposalId));
    expect(doc!.body).toBeNull();

    // Improving the text in the box; a contract gets agreement parts.
    next = { text: "Better text" };
    await writeDocumentText(as(owner), scope(), proposalId, { instruction: "", draft: "We will run ads." }, { ai: fakeAi });
    expect(calls.at(-1)!.prompt).toContain("Current text:\nWe will run ads.\n\nImprove it");
    const contractId = await as(owner)((tx) => createDocument(tx, { ...scope(), userId: owner }, { kind: "contract" }));
    await writeDocumentText(as(owner), scope(), contractId, {}, { ai: fakeAi });
    expect(calls.at(-1)!.system).toContain("a service agreement (contract)");
    expect(calls.at(-1)!.system).toContain("limitation of liability");
    expect(calls.at(-1)!.system).toContain("(no lines yet)");
    expect(calls.at(-1)!.prompt).toBe("Write the agreement from the lines above.");
  });

  it("only proposals and contracts; others in the account need Funnels; outsiders see nothing", async () => {
    await expect(writeDocumentText(as(owner), scope(), invoiceId, {}, { ai: fakeAi })).rejects.toThrow("Only proposals and contracts");
    await expect(writeDocumentText(as(owner), scope(), "00000000-0000-4000-8000-000000000000", {}, { ai: fakeAi })).rejects.toThrow("Document not found.");
    await expect(writeDocumentText(as(staff), scope(), proposalId, {}, { ai: fakeAi })).rejects.toThrow("needs access to Funnels & Websites");
    await expect(writeDocumentText(as(outsider), scope(), proposalId, {}, { ai: fakeAi })).rejects.toThrow();
    await expect(writeDocumentText(as(owner), scope(), proposalId, { instruction: "x".repeat(2001) }, { ai: fakeAi })).rejects.toThrow("under 2,000 characters");
    next = { text: "   " };
    await expect(writeDocumentText(as(owner), scope(), proposalId, {}, { ai: fakeAi })).rejects.toThrow("didn't write anything");
  });
});
