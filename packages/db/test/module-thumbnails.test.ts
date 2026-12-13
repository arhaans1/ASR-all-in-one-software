import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withUser, type UserTx } from "../src/client";
import { subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/** Module thumbnails (0947/0948, docs/COURSES.md "Thumbnails"): https only, and the portal's course read returns them. */

let t: TestDb;
let owner: string;
let agencyId: string;
let subId: string;
let courseId: string;
let moduleId: string;
let student: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const one = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => [...(await t.admin.execute(query))][0] as T;
const code = (p: Promise<unknown>) => p.then(() => undefined, (e: { code?: string; cause?: { code?: string } }) => e.cause?.code ?? e.code);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'agency') as id`))[0]!.id);
  subId = await as(owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name: "Client" }).returning())[0]!.id);
  courseId = (await one<{ id: string }>(sql`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subId}, 'Glow', 'published') returning id`)).id;
  moduleId = (await one<{ id: string }>(sql`insert into course_modules (agency_id, sub_account_id, course_id, title) values (${agencyId}, ${subId}, ${courseId}, 'Start') returning id`)).id;
  await t.admin.execute(sql`insert into course_lessons (agency_id, sub_account_id, course_id, module_id, title) values (${agencyId}, ${subId}, ${courseId}, ${moduleId}, 'Welcome')`);
  student = (await one<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, email, first_name) values (${agencyId}, ${subId}, 'priya@example.com', 'Priya') returning id`)).id;
  await t.admin.execute(sql`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id, source) values (${agencyId}, ${subId}, ${courseId}, ${student}, 'manual')`);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("module thumbnails", () => {
  it("take https images only", async () => {
    expect(await code(t.admin.execute(sql`update course_modules set thumbnail_url = 'http://x.test/a.png' where id = ${moduleId}`))).toBe("23514");
    expect(await code(t.admin.execute(sql`update course_modules set thumbnail_url = 'https://x.test/a b.png' where id = ${moduleId}`))).toBe("23514");
  });

  it("are in the portal's course read, null when not set", async () => {
    const read = () => one<{ j: { modules: { id: string; thumbnail_url: string | null }[] } }>(sql`select app.student_course(${subId}, ${student}, ${courseId}) as j`);
    expect((await read()).j.modules[0]).toMatchObject({ id: moduleId, thumbnail_url: null });
    await as(owner, (tx) => tx.execute(sql`update course_modules set thumbnail_url = 'https://cdn.test/start.png' where id = ${moduleId}`));
    expect((await read()).j.modules[0]!.thumbnail_url).toBe("https://cdn.test/start.png");
  });
});
