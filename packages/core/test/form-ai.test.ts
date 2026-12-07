import { forms, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { buildFormWithAi, createAgency, createCustomField, createSubAccount, saveAiCredential, type AiClient, type AiCredential } from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let staff: string;
let agencyId: string;
let subAccountId: string;
const as = (user: string) => <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: user }, fn);
const scope = (userId = owner) => ({ agencyId, subAccountId, userId });

const calls: { system: string; prompt: string }[] = [];
let answers: unknown[] = [];
const fakeAi = (credential: AiCredential): AiClient => ({
  provider: credential.provider,
  model: credential.model,
  async generate({ system, prompt, schema }) {
    calls.push({ system, prompt });
    return { data: schema.parse(answers.shift()), inputTokens: 700, outputTokens: 250 };
  },
});
const answer = (form: unknown, name = "Free consultation") => ({ name, summary: "Asks for contact details, the treatment and a time to call.", form_json: JSON.stringify(form) });
const good = () => ({
  fields: [
    { kind: "full_name", label: "Your name", required: true },
    { kind: "phone", label: "WhatsApp number", required: true },
    { kind: "email", label: "Email" },
    { id: "treatment", kind: "custom", customFieldKey: "treatment" },
    { id: "budget", kind: "radio", label: "Budget", options: ["Under ₹10,000", "₹10,000 or more"] },
    { kind: "consent", label: "Send me updates on WhatsApp" },
  ],
  settings: {
    submitLabel: "Book my free call",
    successMessage: "Thanks! We'll WhatsApp you within a day.",
    tags: ["consultation"],
    redirectUrl: "https://evil.example.com",
    theme: { preset: "dark" },
    disqualify: { rules: [{ fieldId: "budget", equals: "Under ₹10,000" }], message: "Thanks, we'll be in touch.", redirectUrl: "https://evil.example.com" },
  },
});
const usage = async () => (await t.admin.execute<{ feature: string; n: number }>(sql`select metadata ->> 'feature' as feature, count(*)::int as n from public.usage_events where sub_account_id = ${subAccountId} and meter = 'ai_requests' group by 1`)).map((r) => [r.feature, r.n]);
const formCount = async () => (await t.admin.select({ id: forms.id }).from(forms).where(eq(forms.subAccountId, subAccountId))).length;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  agencyId = await as(owner)((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner)((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.execute(sql`update public.agencies set plan = 'pro' where id = ${agencyId}`);
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: staff, role: "user", modules: ["contacts"] });
  await as(owner)((tx) => createCustomField(tx, { agencyId, subAccountId }, { object: "contact", label: "Treatment", key: "treatment", type: "select", options: ["Whitening", "Braces", "Implants"] }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("Build with AI (forms)", () => {
  it("needs the account's AI key and a real description", async () => {
    await expect(buildFormWithAi(as(owner), scope(), { description: "short" }, { ai: fakeAi })).rejects.toThrow("Describe the form");
    await expect(buildFormWithAi(as(owner), scope(), { description: "A consultation request form" }, { ai: fakeAi })).rejects.toThrow("Add your AI key first");
    await as(owner)((tx) => saveAiCredential(tx, { agencyId, subAccountId, userId: owner }, { provider: "anthropic", model: "claude-sonnet-5-5", apiKey: "sk-ant-test-1234567890" }));
  });

  it("saves a checked form using the account's custom fields; redirects and the look are left to the person", async () => {
    answers = [answer(good())];
    const out = await buildFormWithAi(as(owner), scope(), { description: "A free consultation request for a dental clinic, with the treatment and budget" }, { ai: fakeAi });
    expect(out).toMatchObject({ name: "Free consultation", summary: expect.stringContaining("treatment") });
    expect(calls.at(-1)!.system).toContain("Treatment (key treatment, select: Whitening / Braces / Implants)");
    const [f] = await t.admin.select().from(forms).where(eq(forms.id, out.id));
    const fields = f!.fields as { kind: string; label: string; customFieldKey: string | null; options: string[] }[];
    expect(fields.map((x) => x.kind)).toEqual(["full_name", "phone", "email", "custom", "radio", "consent"]);
    expect(fields[3]).toMatchObject({ label: "Treatment", customFieldKey: "treatment" });
    const settings = f!.settings as Record<string, any>;
    expect(settings).toMatchObject({ submitLabel: "Book my free call", tags: ["consultation"], redirectUrl: null });
    expect(settings.disqualify).toMatchObject({ rules: [{ fieldId: "budget", equals: "Under ₹10,000" }], redirectUrl: null });
    expect(settings.theme?.preset).not.toBe("dark");
    expect(await usage()).toEqual([["form_builder", 1]]);
  });

  it("sends a wrong answer back once with the problem; gives up (nothing saved) if the second is wrong too", async () => {
    const before = await formCount();
    answers = [answer({ fields: [{ kind: "text", label: "Name" }] }), answer(good())];
    await buildFormWithAi(as(owner), scope(), { description: "A consultation request form" }, { ai: fakeAi });
    expect(calls.at(-1)!.prompt).toContain("A form needs an email or phone field");
    expect(await formCount()).toBe(before + 1);

    answers = [answer({ fields: [{ kind: "email", label: "Email" }, { kind: "custom", customFieldKey: "nope" }] }), answer({ fields: [{ kind: "video", label: "x" }] })];
    await expect(buildFormWithAi(as(owner), scope(), { description: "A consultation request form" }, { ai: fakeAi })).rejects.toThrow("didn't pass the checks (Unknown field kinds: video.)");
    expect(calls.at(-1)!.prompt).toContain('no contact custom field with the key "nope"');
    expect(await formCount()).toBe(before + 1);
    expect(await usage()).toEqual([["form_builder", 3]]);
  });

  it("a teammate without Funnels (forms and the AI key) is told to ask an admin", async () => {
    await expect(buildFormWithAi(as(staff), scope(staff), { description: "A consultation request form" }, { ai: fakeAi })).rejects.toThrow("needs access to Funnels & Websites");
  });
});
