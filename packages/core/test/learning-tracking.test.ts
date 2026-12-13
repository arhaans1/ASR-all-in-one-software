import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { addLesson, createAgency, createCourse, createSubAccount, enrollByEmail, getCourse, recordPortalVisit, saveVideoPosition, updateCourse, updateLesson } from "../src";

// Watch time and portal visits (docs/COURSES.md "Watch time", "Portal visits"; Courses & Community Phase 5a).
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let courseId: string;
let lessonId: string;
let contactId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const details = { title: "Wheel throwing", description: "", coverImageUrl: "", status: "published" as const };
type Stats = { seconds_watched: number; percent_watched: number; max_position: number; last_position: number; sessions: number };

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clay Studio" }));
  const scope = { agencyId, subAccountId, userId: owner };
  courseId = await as(owner, (tx) => createCourse(tx, scope, "Wheel throwing"));
  const course = (await as(owner, (tx) => getCourse(tx, subAccountId, courseId)))!;
  lessonId = await as(owner, (tx) => addLesson(tx, { agencyId, subAccountId }, courseId, course.modules[0]!.id, "Centering"));
  await as(owner, (tx) => updateLesson(tx, subAccountId, lessonId, { title: "Centering", videoUrl: "https://youtu.be/dQw4w9WgXcQ", body: "", attachments: [] }));
  await as(owner, (tx) => updateCourse(tx, subAccountId, courseId, details));
  contactId = await as(owner, (tx) => enrollByEmail(tx, scope, courseId, { email: "meera@example.com", name: "Meera Iyer" }));
});
afterAll(async () => {
  await t?.cleanup();
});

const save = (pos: number, dur: number | null = 600, who = contactId) => withService(t.admin, (tx) => saveVideoPosition(tx, subAccountId, who, lessonId, pos, dur));
/** The saves come `seconds` apart in real time. */
const later = (seconds: number) => t.admin.execute(sql`update lesson_watch_stats set last_watched_at = last_watched_at - make_interval(secs => ${seconds})`);
const stats = async (who = contactId) =>
  (
    await t.admin.execute<Stats>(sql`select w.seconds_watched, w.percent_watched, w.max_position, w.last_position, w.sessions from lesson_watch_stats w
      join course_enrollments e on e.id = w.enrollment_id where e.contact_id = ${who} and w.lesson_id = ${lessonId}`)
  )[0];
const completed = async () =>
  (await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from lesson_progress p join course_enrollments e on e.id = p.enrollment_id where e.contact_id = ${contactId} and p.lesson_id = ${lessonId}`))[0]!.n;

describe("watch time", () => {
  it("half of a 10-minute video watched shows about 50% and 5 minutes; skipping ahead adds nothing", async () => {
    for (let p = 15; p <= 300; p += 15) {
      expect(await save(p)).toBe(true);
      await later(15);
    }
    expect(await stats()).toMatchObject({ seconds_watched: 300, percent_watched: 50, max_position: 300, sessions: 1 });
    // A skip to near the end, then the last 10 seconds played: only those count.
    await save(590);
    expect(await stats()).toMatchObject({ seconds_watched: 300, percent_watched: 50, max_position: 590, last_position: 590 });
    await later(10);
    await save(600);
    expect(await stats()).toMatchObject({ seconds_watched: 310, percent_watched: 52 });
    // Going back to rewatch the start adds time but not coverage; a jump back counts nothing.
    await later(5);
    await save(0);
    await later(15);
    await save(15);
    expect(await stats()).toMatchObject({ seconds_watched: 325, percent_watched: 52 });
    // More than 15 seconds of video in 5 seconds of real time (faster than 2x) is a skip.
    await later(5);
    await save(40);
    expect(await stats()).toMatchObject({ seconds_watched: 325, percent_watched: 52 });
    // After half an hour it's a new session: the 15 seconds before the save count.
    await later(3600);
    await save(400);
    expect(await stats()).toMatchObject({ seconds_watched: 340, sessions: 2 });
  });

  it("completes a video lesson at the course's share watched, not before", async () => {
    expect(await completed()).toBe(0);
    await as(owner, (tx) => updateCourse(tx, subAccountId, courseId, { ...details, completeAtPercent: 60 }));
    expect((await as(owner, (tx) => getCourse(tx, subAccountId, courseId)))!.completeAtPercent).toBe(60);
    await expect(as(owner, (tx) => updateCourse(tx, subAccountId, courseId, { ...details, completeAtPercent: 30 }))).rejects.toThrow("Pick 50% to 100%");
    // 55% so far (0-50%, 64-66%, 98-99%); a new session at 315 adds 50-52%, then watching on to 360 reaches 65%.
    await later(3600);
    await save(315);
    expect((await stats())!.percent_watched).toBe(58);
    expect(await completed()).toBe(0);
    for (let p = 330; p <= 360; p += 15) {
      await later(15);
      await save(p);
    }
    expect((await stats())!.percent_watched).toBe(65);
    expect(await completed()).toBe(1);
  });

  it("leaves the team's own portal identity and people without the course out; the team reads with Courses only", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const teamContact = await as(owner, (tx) => enrollByEmail(tx, scope, courseId, { email: "team@example.com", name: "Team" }));
    await t.admin.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.team_sync', 'on', true)`);
      await tx.execute(sql`update contacts set team_user_id = ${owner} where id = ${teamContact}`);
    });
    expect(await save(15, 600, teamContact)).toBe(true);
    expect(await stats(teamContact)).toBeUndefined();
    expect(await save(15, 600, owner)).toBe(false);
    const seen = await as(owner, (tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from lesson_watch_stats`));
    expect(seen[0]!.n).toBe(1);
    const stranger = await t.createUser("stranger@example.com");
    expect((await as(stranger, (tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from lesson_watch_stats`)))[0]!.n).toBe(0);
    await expect(as(owner, (tx) => tx.execute(sql`update lesson_watch_stats set seconds_watched = 0`))).rejects.toThrow();
  });
});

describe("portal visits", () => {
  it("counts page loads per member and day, not for the team's identity, readable by the team", async () => {
    await withService(t.admin, (tx) => recordPortalVisit(tx, subAccountId, contactId));
    await withService(t.admin, (tx) => recordPortalVisit(tx, subAccountId, contactId));
    const [teamContact] = await t.admin.execute<{ id: string }>(sql`select id from contacts where team_user_id is not null`);
    await withService(t.admin, (tx) => recordPortalVisit(tx, subAccountId, teamContact!.id));
    // A contact of another account isn't recorded here.
    await withService(t.admin, (tx) => recordPortalVisit(tx, subAccountId, "00000000-0000-0000-0000-000000000000"));
    const rows = await as(owner, (tx) => tx.execute<{ contact_id: string; page_views: number; today: boolean }>(
      sql`select contact_id, page_views, day = (now() at time zone 'Asia/Kolkata')::date as today from portal_visits`,
    ));
    expect(rows).toEqual([{ contact_id: contactId, page_views: 2, today: true }]);
    const stranger = await t.createUser("stranger2@example.com");
    expect(await as(stranger, (tx) => tx.execute(sql`select * from portal_visits`))).toEqual([]);
    await expect(as(owner, (tx) => tx.execute(sql`delete from portal_visits`))).rejects.toThrow();
  });
});
