import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withUser, type UserTx } from "../src/client";
import { subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Draft courses in the team's own portal (0942, docs/COURSES.md "Team in the portal"): a team enrollment opens a draft
 * course, marked with its status; a student enrolled in the same draft never sees it.
 */

let t: TestDb;
let owner: string;
let agencyId: string;
let subId: string;
let courseId: string;
let lessonId: string;
let team: string;
let student: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const one = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => [...(await t.admin.execute(query))][0] as T;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'agency') as id`))[0]!.id);
  subId = await as(owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name: "Client" }).returning())[0]!.id);
  courseId = (await one<{ id: string }>(sql`insert into courses (agency_id, sub_account_id, title, comments_enabled) values (${agencyId}, ${subId}, 'Launch soon', true) returning id`)).id;
  const moduleId = (await one<{ id: string }>(sql`insert into course_modules (agency_id, sub_account_id, course_id, title) values (${agencyId}, ${subId}, ${courseId}, 'Start') returning id`)).id;
  lessonId = (await one<{ id: string }>(
    sql`insert into course_lessons (agency_id, sub_account_id, course_id, module_id, title, quiz)
        values (${agencyId}, ${subId}, ${courseId}, ${moduleId}, 'Welcome', ${JSON.stringify({ questions: [{ id: "q1", text: "2+2?", options: ["3", "4"], correct: [1] }] })}::jsonb) returning id`,
  )).id;
  team = (await one<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, email, first_name) values (${agencyId}, ${subId}, 'staff@example.com', 'Staff') returning id`)).id;
  student = (await one<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, email, first_name) values (${agencyId}, ${subId}, 'priya@example.com', 'Priya') returning id`)).id;
  await t.admin.execute(sql`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id, source) values
    (${agencyId}, ${subId}, ${courseId}, ${team}, 'team'), (${agencyId}, ${subId}, ${courseId}, ${student}, 'manual')`);
});

afterAll(async () => {
  await t?.cleanup();
});

const course = (contact: string) => one<{ j: { status: string; modules: { lessons: { id: string }[] }[] } | null }>(sql`select app.student_course(${subId}, ${contact}, ${courseId}) as j`);
const space = (contact: string) => one<{ j: { courses: { id: string; status: string; access: boolean }[] } }>(sql`select app.student_space(${subId}, ${contact}) as j`);
const home = (contact: string) => one<{ j: { courses: { id: string; status: string }[] } }>(sql`select app.student_home(${subId}, ${contact}) as j`);

describe("a draft course", () => {
  it("opens for the team's own enrollment, marked Draft", async () => {
    const c = (await course(team)).j;
    expect(c?.status).toBe("draft");
    expect(c?.modules[0]?.lessons.map((l) => l.id)).toEqual([lessonId]);
    expect((await space(team)).j.courses).toEqual([expect.objectContaining({ id: courseId, status: "draft", access: true })]);
    expect((await home(team)).j.courses).toEqual([expect.objectContaining({ id: courseId, status: "draft" })]);
    expect((await one<{ j: { id: string } | null }>(sql`select app.student_lesson(${subId}, ${team}, ${lessonId}) as j`)).j?.id).toBe(lessonId);
    expect((await one<{ ok: boolean }>(sql`select app.student_save_video_position(${subId}, ${team}, ${lessonId}, 30, 600) as ok`)).ok).toBe(true);
    expect((await one<{ j: { passed: boolean } | null }>(sql`select app.student_submit_quiz(${subId}, ${team}, ${lessonId}, ${JSON.stringify({ q1: [1] })}::jsonb) as j`)).j?.passed).toBe(true);
    expect((await one<{ id: string | null }>(sql`select app.student_comment_enrollment(${subId}, ${team}, ${lessonId}) as id`)).id).not.toBeNull();
  });

  it("stays hidden from a student enrolled in it", async () => {
    expect((await course(student)).j).toBeNull();
    expect((await space(student)).j.courses).toEqual([]);
    expect((await home(student)).j.courses).toEqual([]);
    expect((await one<{ j: unknown }>(sql`select app.student_lesson(${subId}, ${student}, ${lessonId}) as j`)).j).toBeNull();
    expect((await one<{ ok: boolean }>(sql`select app.student_save_video_position(${subId}, ${student}, ${lessonId}, 30, 600) as ok`)).ok).toBe(false);
    expect((await one<{ j: unknown }>(sql`select app.student_submit_quiz(${subId}, ${student}, ${lessonId}, ${JSON.stringify({ q1: [1] })}::jsonb) as j`)).j).toBeNull();
    expect((await one<{ id: string | null }>(sql`select app.student_comment_enrollment(${subId}, ${student}, ${lessonId}) as id`)).id).toBeNull();
  });

  it("opens for everyone once published, with its status", async () => {
    await t.admin.execute(sql`update courses set status = 'published' where id = ${courseId}`);
    expect((await course(student)).j?.status).toBe("published");
    expect((await space(student)).j.courses).toEqual([expect.objectContaining({ id: courseId, status: "published", access: true })]);
    await t.admin.execute(sql`update courses set status = 'draft' where id = ${courseId}`);
  });

  it("app.course_visible is for the server only", async () => {
    const grants = await one<{ anon: boolean; auth: boolean; svc: boolean }>(sql`select
      has_function_privilege('anon', 'app.course_visible(text, text)', 'execute') as anon,
      has_function_privilege('authenticated', 'app.course_visible(text, text)', 'execute') as auth,
      has_function_privilege('app_service', 'app.course_visible(text, text)', 'execute') as svc`);
    expect(grants).toEqual({ anon: false, auth: false, svc: true });
  });
});
