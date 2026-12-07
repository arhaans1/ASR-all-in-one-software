import { courseLessons, courseModules, courses, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { asc, eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { buildCourseWithAi, createAgency, createSubAccount, saveAiCredential, type AiClient, type AiCredential } from "../src";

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
    return { data: schema.parse(answers.shift()), inputTokens: 800, outputTokens: 1500 };
  },
});
const lesson = (title: string) => ({ title, notes: `Goal: ${title}.\n- Point one\n- Point two\nAction: try it today.` });
const good = () => ({
  title: "Eggless Baking at Home",
  description: "For home bakers who want to sell cakes to neighbours.",
  summary: "Three modules, seven lessons. Add your videos and your own story.",
  modules: [
    { title: "Start here", lessons: [lesson("Welcome and how to use this course")] },
    { title: "Your first cakes", lessons: [lesson("Tools you need"), lesson("Basic sponge"), lesson("Frosting")] },
    { title: "Selling", lessons: [lesson("Pricing [add your costs]"), lesson("WhatsApp orders"), lesson("Next steps")] },
  ],
});
const usage = async () => (await t.admin.execute<{ feature: string; n: number }>(sql`select metadata ->> 'feature' as feature, count(*)::int as n from public.usage_events where sub_account_id = ${subAccountId} and meter = 'ai_requests' group by 1`)).map((r) => [r.feature, r.n]);
const courseCount = async () => (await t.admin.select({ id: courses.id }).from(courses).where(eq(courses.subAccountId, subAccountId))).length;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  agencyId = await as(owner)((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner)((tx) => createSubAccount(tx, { agencyId, name: "Bake With Priya" }));
  await t.admin.execute(sql`update public.agencies set plan = 'pro' where id = ${agencyId}`);
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: staff, role: "user", modules: ["contacts", "courses"] });
});
afterAll(async () => {
  await t?.cleanup();
});

describe("Build with AI (courses)", () => {
  it("needs the account's AI key and a real description", async () => {
    await expect(buildCourseWithAi(as(owner), scope(), { description: "baking" }, { ai: fakeAi })).rejects.toThrow("Describe the course");
    await expect(buildCourseWithAi(as(owner), scope(), { description: "Eggless baking for home bakers" }, { ai: fakeAi })).rejects.toThrow("Add your AI key first");
    await as(owner)((tx) => saveAiCredential(tx, { agencyId, subAccountId, userId: owner }, { provider: "anthropic", model: "claude-sonnet-5-5", apiKey: "sk-ant-test-1234567890" }));
  });

  it("saves a draft course with its modules and lessons in order, notes as the lesson text", async () => {
    answers = [good()];
    const out = await buildCourseWithAi(as(owner), scope(), { description: "Eggless baking for home bakers who want to sell" }, { ai: fakeAi });
    expect(out).toMatchObject({ title: "Eggless Baking at Home", modules: 3, lessons: 7, summary: expect.stringContaining("Add your videos") });
    expect(calls.at(-1)!.prompt).toBe("Plan this course: Eggless baking for home bakers who want to sell");
    const [c] = await t.admin.select().from(courses).where(eq(courses.id, out.id));
    expect(c).toMatchObject({ status: "draft", description: "For home bakers who want to sell cakes to neighbours." });
    const mods = await t.admin.select().from(courseModules).where(eq(courseModules.courseId, out.id)).orderBy(asc(courseModules.position));
    expect(mods.map((m) => m.title)).toEqual(["Start here", "Your first cakes", "Selling"]);
    const lessons = await t.admin.select().from(courseLessons).where(eq(courseLessons.moduleId, mods[1]!.id)).orderBy(asc(courseLessons.position));
    expect(lessons.map((l) => l.title)).toEqual(["Tools you need", "Basic sponge", "Frosting"]);
    expect(lessons[1]!.body).toContain("- Point one\n- Point two\nAction: try it today.");
    expect(lessons[1]!.videoUrl).toBeNull();
    expect(await usage()).toEqual([["course_builder", 1]]);
  });

  it("sends a wrong outline back once with the problem; gives up (nothing saved) if the second is wrong too", async () => {
    const before = await courseCount();
    answers = [{ ...good(), modules: [{ title: "Only module", lessons: [] }] }, good()];
    await buildCourseWithAi(as(owner), scope(), { description: "Eggless baking for home bakers" }, { ai: fakeAi });
    expect(calls.at(-1)!.prompt).toContain('Module "Only module" has no lessons.');
    expect(await courseCount()).toBe(before + 1);

    const many = { ...good(), modules: Array.from({ length: 11 }, (_, i) => ({ title: `M${i}`, lessons: [lesson("x")] })) };
    answers = [many, { ...good(), title: "  " }];
    await expect(buildCourseWithAi(as(owner), scope(), { description: "Eggless baking for home bakers" }, { ai: fakeAi })).rejects.toThrow("didn't pass the checks (The course has no title.)");
    expect(calls.at(-1)!.prompt).toContain("Use at most 10 modules.");
    expect(await courseCount()).toBe(before + 1);
    expect(await usage()).toEqual([["course_builder", 3]]);
  });

  it("a teammate without Funnels (where the AI key lives) is told to ask an admin", async () => {
    await expect(buildCourseWithAi(as(staff), scope(staff), { description: "Eggless baking for home bakers" }, { ai: fakeAi })).rejects.toThrow("needs access to Funnels & Websites");
  });
});
