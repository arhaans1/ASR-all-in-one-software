import { contacts, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { checkAiFilter, createAgency, createCustomField, createPipeline, createSubAccount, findContactsWithAi, listPipelinesWithStages, saveAiCredential, type AiClient, type AiCredential, type FilterAiContext } from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

const ctx: FilterAiContext = {
  tags: ["VIP", "whatsapp-lead"],
  fields: [{ key: "renewal_date", label: "Renewal date", type: "date" }, { key: "budget", label: "Budget", type: "monetary" }],
  people: [{ id: "11111111-1111-4111-8111-111111111111", name: "Asha" }],
  pipelines: [{ id: "22222222-2222-4222-8222-222222222222", name: "Sales", stages: [{ id: "33333333-3333-4333-8333-333333333333", name: "Won" }] }],
  today: "2026-12-07",
};

describe("checkAiFilter", () => {
  it("keeps known tags (exact spelling), drops unknown ones, fixes the pipeline from the stage", () => {
    const out = checkAiFilter(JSON.stringify({ tagsAll: ["vip", "Diwali"], createdFrom: "2026-12-01", deal: { stageId: "33333333-3333-4333-8333-333333333333" }, fields: [{ key: "budget", op: "gt", value: "50000" }, { key: "email", op: "empty", value: "x" }] }), ctx);
    expect(out.dropped).toEqual(["Diwali"]);
    expect(out.filter).toEqual({
      tagsAll: ["VIP"],
      createdFrom: "2026-12-01",
      deal: { stageId: "33333333-3333-4333-8333-333333333333", pipelineId: "22222222-2222-4222-8222-222222222222" },
      fields: [{ key: "budget", op: "gt", value: "50000" }, { key: "email", op: "empty", value: "" }],
    });
  });

  it("refuses made-up fields, people and ids, and conditions that don't fit the field", () => {
    expect(() => checkAiFilter("not json", ctx)).toThrow("isn't valid JSON");
    expect(() => checkAiFilter(JSON.stringify({ fields: [{ key: "city", op: "is", value: "Pune" }] }), ctx)).toThrow('field "city"');
    expect(() => checkAiFilter(JSON.stringify({ fields: [{ key: "renewal_date", op: "contains", value: "x" }] }), ctx)).toThrow('"contains" can\'t be used');
    expect(() => checkAiFilter(JSON.stringify({ fields: [{ key: "renewal_date", op: "before", value: "next week" }] }), ctx)).toThrow("needs a date");
    expect(() => checkAiFilter(JSON.stringify({ owner: "44444444-4444-4444-8444-444444444444" }), ctx)).toThrow("isn't one of the people");
    expect(() => checkAiFilter(JSON.stringify({ deal: { pipelineId: "44444444-4444-4444-8444-444444444444" } }), ctx)).toThrow("deal.pipelineId");
    expect(() => checkAiFilter(JSON.stringify({ createdFrom: "1 Dec" }), ctx)).toThrow("doesn't fit");
  });
});

describe("findContactsWithAi", () => {
  let t: TestDb;
  let owner: string;
  let staff: string;
  let agencyId: string;
  let subAccountId: string;
  const as = (user: string) => <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: user }, fn);
  const scope = () => ({ agencyId, subAccountId });
  const answers: unknown[] = [];
  const calls: { system: string; prompt: string }[] = [];
  const fakeAi = (credential: AiCredential): AiClient => ({
    provider: credential.provider,
    model: credential.model,
    async generate({ system, prompt, schema }) {
      calls.push({ system, prompt });
      return { data: schema.parse(answers.shift()), inputTokens: 500, outputTokens: 60 };
    },
  });
  const aiUses = async () =>
    (await t.admin.execute<{ feature: string; input: number }>(sql`select metadata ->> 'feature' as feature, (metadata ->> 'inputTokens')::int as input from public.usage_events where sub_account_id = ${subAccountId} and meter = 'ai_requests' order by occurred_at, id`)).map((r) => r.feature);

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    staff = await t.createUser("staff@example.com");
    agencyId = await as(owner)((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    subAccountId = await as(owner)((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
    await t.admin.execute(sql`update public.agencies set plan = 'pro' where id = ${agencyId}`);
    await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: staff, role: "user", modules: ["contacts"] });
    await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Meera", tags: ["VIP", "whatsapp-lead"] });
    await as(owner)((tx) => createCustomField(tx, scope(), { label: "Renewal date", type: "date" }));
    await as(owner)((tx) => createPipeline(tx, scope(), { name: "Treatments", stages: ["Consultation", "Booked"] }));
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("needs the account's AI key", async () => {
    await expect(findContactsWithAi(as(owner), scope(), "VIP patients", { ai: fakeAi })).rejects.toThrow("Add your AI key first");
  });

  it("gives the AI the account's tags, fields, people and pipelines; a second try fixes a bad answer; usage once", async () => {
    await as(owner)((tx) => saveAiCredential(tx, { ...scope(), userId: owner }, { provider: "anthropic", model: "claude-sonnet-5-5", apiKey: "sk-ant-test-1234567890" }));
    const pipeline = (await as(owner)((tx) => listPipelinesWithStages(tx, subAccountId))).find((p) => p.name === "Treatments");
    const booked = pipeline!.stages.find((s) => s.name === "Booked")!;
    answers.push({ filter_json: JSON.stringify({ fields: [{ key: "city", op: "is", value: "Pune" }] }), note: "" });
    answers.push({ filter_json: JSON.stringify({ tagsAny: ["vip", "Diwali"], createdWithinDays: 30, deal: { stageId: booked.id } }), note: "VIP or Diwali contacts added in the last 30 days with a booked deal." });
    const out = await findContactsWithAi(as(owner), scope(), "VIP or Diwali people from the last month who booked", { ai: fakeAi, today: "2026-12-07" });
    expect(out.filter).toEqual({ tagsAny: ["VIP"], createdWithinDays: 30, deal: { stageId: booked.id, pipelineId: pipeline!.id } });
    expect(out.note).toBe("VIP or Diwali contacts added in the last 30 days with a booked deal. Left out unknown tag: Diwali.");
    const first = calls.at(-2)!;
    expect(first.system).toContain("Today is 2026-12-07");
    expect(first.system).toContain("Tags: VIP, whatsapp-lead");
    expect(first.system).toContain("- renewal_date (Renewal date; date)");
    expect(first.system).toContain(`  - ${booked.id}: Booked`);
    expect(first.system).toContain(`- ${owner}: `);
    expect(calls.at(-1)!.prompt).toContain('Your last answer had a problem: field "city" isn\'t one of the fields listed');
    expect(await aiUses()).toEqual(["contact_filter"]);
  });

  it("says so when nothing usable comes back; checks the request; a teammate without Funnels is sent to an admin", async () => {
    answers.push({ filter_json: JSON.stringify({ tagsAll: ["Diwali"] }), note: "" });
    await expect(findContactsWithAi(as(owner), scope(), "Diwali people", { ai: fakeAi })).rejects.toThrow('no tag called "Diwali"');
    await expect(findContactsWithAi(as(owner), scope(), "x", { ai: fakeAi })).rejects.toThrow("Say who you're looking for");
    await expect(findContactsWithAi(as(staff), scope(), "VIP patients", { ai: fakeAi })).rejects.toThrow("needs access to Funnels & Websites");
  });
});
