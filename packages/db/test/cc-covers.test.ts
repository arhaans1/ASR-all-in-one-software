import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withService, withUser, type UserTx } from "../src/client";
import { subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Community banners and lesson thumbnails (0940/0941, docs/COMMUNITY.md "Banner", docs/COURSES.md "Lesson thumbnails"):
 * the portal's community feed returns the banner, the student's course returns each lesson's thumbnail, and the
 * thumbnail column only takes https links.
 */

let t: TestDb;
let owner: string;
let agencyId: string;
let subId: string;
let general: string;
let course: string;
let lesson: string;
let student: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const call = async <T>(query: ReturnType<typeof sql>) => withService(t.admin, async (tx) => (await tx.execute<{ r: T }>(sql`select ${query} as r`))[0]!.r);
const one = async <T>(query: ReturnType<typeof sql>) => [...(await t.admin.execute(query))][0] as T;

async function pgError(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code ?? "unknown";
  }
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'agency') as id`))[0]!.id);
  subId = await as(owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name: "Client" }).returning())[0]!.id);
  general = (await one<{ id: string }>(sql`select app.ensure_general_community(${subId}) as id`)).id;
  course = (await one<{ id: string }>(sql`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subId}, 'Course', 'published') returning id`)).id;
  const mod = (await one<{ id: string }>(sql`insert into course_modules (agency_id, sub_account_id, course_id, title) values (${agencyId}, ${subId}, ${course}, 'M') returning id`)).id;
  lesson = (await one<{ id: string }>(
    sql`insert into course_lessons (agency_id, sub_account_id, course_id, module_id, title, thumbnail_url) values (${agencyId}, ${subId}, ${course}, ${mod}, 'L1', 'https://cdn.example.com/l1.png') returning id`,
  )).id;
  await t.admin.execute(sql`insert into course_lessons (agency_id, sub_account_id, course_id, module_id, title, position) values (${agencyId}, ${subId}, ${course}, ${mod}, 'L2', 1)`);
  student = (await one<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subId}, 'S', 's@example.com') returning id`)).id;
  await t.admin.execute(sql`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id) values (${agencyId}, ${subId}, ${course}, ${student})`);
  await t.admin.execute(sql`update communities set status = 'published', cover_image_url = 'https://cdn.example.com/banner.png' where id = ${general}`);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("covers", () => {
  it("the portal feed returns the community's banner", async () => {
    const feed = await call<{ community: { cover_image_url: string | null } } | null>(sql`app.community_feed(${subId}, ${student}, ${general}, null::uuid, 20)`);
    expect(feed?.community.cover_image_url).toBe("https://cdn.example.com/banner.png");
    await t.admin.execute(sql`update communities set cover_image_url = null where id = ${general}`);
    const none = await call<{ community: { cover_image_url: string | null } } | null>(sql`app.community_feed(${subId}, ${student}, ${general}, null::uuid, 20)`);
    expect(none?.community.cover_image_url).toBeNull();
  });

  it("the student's course returns each lesson's thumbnail", async () => {
    const c = await call<{ modules: { lessons: { title: string; thumbnail_url: string | null }[] }[] } | null>(sql`app.student_course(${subId}, ${student}, ${course})`);
    expect(c?.modules[0]!.lessons.map((l) => [l.title, l.thumbnail_url])).toEqual([
      ["L1", "https://cdn.example.com/l1.png"],
      ["L2", null],
    ]);
  });

  it("thumbnails are https links only, and admins set them under RLS", async () => {
    expect(await pgError(t.admin.execute(sql`update course_lessons set thumbnail_url = 'javascript:alert(1)' where id = ${lesson}`))).toBe("23514");
    expect(await pgError(t.admin.execute(sql`update course_lessons set thumbnail_url = 'http://insecure.example.com/a.png' where id = ${lesson}`))).toBe("23514");
    await as(owner, (tx) => tx.execute(sql`update course_lessons set thumbnail_url = 'https://cdn.example.com/new.png' where id = ${lesson}`));
    expect((await one<{ u: string }>(sql`select thumbnail_url as u from course_lessons where id = ${lesson}`)).u).toBe("https://cdn.example.com/new.png");
  });

  it("only the app's server can call the portal functions", async () => {
    const r = await one<{ feed: boolean; course: boolean }>(
      sql`select has_function_privilege('authenticated', 'app.community_feed(uuid,uuid,uuid,uuid,int)', 'execute') as feed,
                 has_function_privilege('anon', 'app.student_course(uuid,uuid,uuid)', 'execute') as course`,
    );
    expect(r).toEqual({ feed: false, course: false });
  });
});
