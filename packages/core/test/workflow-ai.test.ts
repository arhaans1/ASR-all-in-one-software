import { forms, subAccountMembers, withUser, workflows, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { buildWorkflowWithAi, createAgency, createSubAccount, saveAiCredential, type AiClient, type AiCredential } from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let staff: string;
let agencyId: string;
let subAccountId: string;
let formId: string;
const as = (user: string) => <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: user }, fn);
const scope = (userId = owner) => ({ agencyId, subAccountId, userId });

const calls: { system: string; prompt: string }[] = [];
let answers: unknown[] = [];
const fakeAi = (credential: AiCredential): AiClient => ({
  provider: credential.provider,
  model: credential.model,
  async generate({ system, prompt, schema }) {
    calls.push({ system, prompt });
    return { data: schema.parse(answers.shift()), inputTokens: 900, outputTokens: 300 };
  },
});
const answer = (wf: unknown) => ({ name: "Webinar follow-up", summary: "Confirms the seat by email, then reminds on WhatsApp. Add the webinar link.", workflow_json: JSON.stringify(wf) });
const good = () => ({
  trigger: { type: "form_submitted", formIds: [formId] },
  steps: [
    { type: "add_tag", tag: "registered" },
    { type: "send_email", subject: "Your seat is confirmed", preheader: "See you on Sunday", text: "Hi {{contact.first_name | there}},\n\nYou're in. Join here: [add the webinar link]" },
    { type: "wait", amount: 1, unit: "days" },
    { type: "send_whatsapp", channel: "qr", body: "Reminder: the webinar is tomorrow. [add the time]" },
  ],
  exit_on: [{ type: "order_paid" }],
});
const usage = async () => (await t.admin.execute<{ feature: string; n: number }>(sql`select metadata ->> 'feature' as feature, count(*)::int as n from public.usage_events where sub_account_id = ${subAccountId} and meter = 'ai_requests' group by 1`)).map((r) => [r.feature, r.n]);
const workflowCount = async () => (await t.admin.select({ id: workflows.id }).from(workflows).where(eq(workflows.subAccountId, subAccountId))).length;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  agencyId = await as(owner)((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner)((tx) => createSubAccount(tx, { agencyId, name: "Yoga Studio" }));
  await t.admin.execute(sql`update public.agencies set plan = 'pro' where id = ${agencyId}`);
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: staff, role: "user", modules: ["contacts", "automations"] });
  const [f] = await t.admin.insert(forms).values({ agencyId, subAccountId, name: "Webinar registration" }).returning({ id: forms.id });
  formId = f!.id;
});
afterAll(async () => {
  await t?.cleanup();
});

describe("Build with AI (automations)", () => {
  it("needs the account's AI key and a real description", async () => {
    await expect(buildWorkflowWithAi(as(owner), scope(), { description: "short" }, { ai: fakeAi })).rejects.toThrow("Describe the automation");
    await expect(buildWorkflowWithAi(as(owner), scope(), { description: "When someone registers, confirm by email" }, { ai: fakeAi })).rejects.toThrow("Add your AI key first");
    await as(owner)((tx) => saveAiCredential(tx, { agencyId, subAccountId, userId: owner }, { provider: "anthropic", model: "claude-sonnet-5-5", apiKey: "sk-ant-test-1234567890" }));
  });

  it("saves a checked draft from the account's own forms, with the email's text and preview", async () => {
    answers = [answer(good())];
    const out = await buildWorkflowWithAi(as(owner), scope(), { description: "When someone fills the webinar form, confirm by email and remind on WhatsApp the next day", folder: "Webinar" }, { ai: fakeAi });
    expect(out.name).toBe("Webinar follow-up");
    expect(out.summary).toContain("Add the webinar link");
    const sys = calls.at(-1)!.system;
    expect(sys).toContain(`Webinar registration (id ${formId})`);
    expect(sys).toContain("send_whatsapp");
    const [wf] = await t.admin.select().from(workflows).where(eq(workflows.id, out.id));
    expect(wf!.status).toBe("draft");
    expect(wf!.folder).toBe("Webinar");
    expect(wf!.trigger).toMatchObject({ type: "form_submitted", formIds: [formId] });
    const steps = wf!.steps as Record<string, unknown>[];
    expect(steps.map((s) => s.type)).toEqual(["add_tag", "send_email", "wait", "send_whatsapp"]);
    expect(steps[1]).toMatchObject({ subject: "Your seat is confirmed", body: expect.stringContaining("You're in."), design: { preheader: "See you on Sunday" } });
    expect(wf!.exitOn).toEqual([{ type: "order_paid" }]);
    expect(await usage()).toEqual([["workflow_builder", 1]]);
  });

  it("sends a wrong answer back once with the problem; gives up (nothing saved) if the second is wrong too", async () => {
    const made = await workflowCount();
    answers = [answer({ ...good(), trigger: { type: "form_submitted", formIds: ["11111111-2222-4333-8444-555555555555"] } }), answer(good())];
    await buildWorkflowWithAi(as(owner), scope(), { description: "When someone fills the webinar form, confirm by email" }, { ai: fakeAi });
    expect(calls.at(-1)!.prompt).toContain("These ids aren't in the account: 11111111-2222-4333-8444-555555555555");
    expect(await workflowCount()).toBe(made + 1);

    answers = [answer({ ...good(), steps: [{ type: "delete_contact" }] }), answer({ ...good(), steps: [{ type: "teleport" }] })];
    await expect(buildWorkflowWithAi(as(owner), scope(), { description: "Delete everyone who fills the form" }, { ai: fakeAi })).rejects.toThrow("didn't pass the checks");
    expect(calls.at(-1)!.prompt).toContain("delete_contact isn't allowed");
    expect(await workflowCount()).toBe(made + 1);
    expect(await usage()).toEqual([["workflow_builder", 3]]);
  });

  it("a teammate without Funnels (where the AI key lives) is told to ask an admin", async () => {
    await expect(buildWorkflowWithAi(as(staff), scope(staff), { description: "When someone fills the webinar form, confirm by email" }, { ai: fakeAi })).rejects.toThrow("needs access to Funnels & Websites");
  });
});
