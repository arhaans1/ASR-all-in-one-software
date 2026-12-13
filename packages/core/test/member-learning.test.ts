import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addLesson,
  addModule,
  createAgency,
  createCourse,
  createSubAccount,
  enrollByEmail,
  getCourse,
  memberLearning,
  recordPortalVisit,
  saveVideoPosition,
  setLessonDone,
  teamLessonProgress,
  teamResetCourse,
  updateCourse,
  updateLesson,
  UserFacingError,
} from "../src";

// One member's learning and the team's actions on it (docs/COURSES.md "Member detail", Phase 5d).
let t: TestDb;
let owner: string;
let subAccountId: string;
let courseId: string;
let lessons: string[];
let kiran: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  const agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clay Studio" }));
  const scope = { agencyId, subAccountId, userId: owner };
  courseId = await as(owner, (tx) => createCourse(tx, scope, "Wheel throwing"));
  const first = (await as(owner, (tx) => getCourse(tx, subAccountId, courseId)))!.modules[0]!.id;
  const second = await as(owner, (tx) => addModule(tx, { agencyId, subAccountId }, courseId, "Glazing"));
  lessons = [
    await as(owner, (tx) => addLesson(tx, { agencyId, subAccountId }, courseId, first, "Centering")),
    await as(owner, (tx) => addLesson(tx, { agencyId, subAccountId }, courseId, second, "Dipping")),
  ];
  await as(owner, (tx) => updateLesson(tx, subAccountId, lessons[0]!, { title: "Centering", videoUrl: "https://youtu.be/dQw4w9WgXcQ", body: "", attachments: [] }));
  await as(owner, (tx) => updateCourse(tx, subAccountId, courseId, { title: "Wheel throwing", description: "", coverImageUrl: "", status: "published" }));
  kiran = await as(owner, (tx) => enrollByEmail(tx, scope, courseId, { email: "kiran@example.com", name: "Kiran" }));
  await service((tx) => setLessonDone(tx, subAccountId, kiran, lessons[0]!, true));
  for (let p = 15; p <= 120; p += 15) {
    await service((tx) => saveVideoPosition(tx, subAccountId, kiran, lessons[0]!, p, 600));
    await t.admin.execute(sql`update lesson_watch_stats set last_watched_at = last_watched_at - interval '15 seconds'`);
  }
  await service((tx) => recordPortalVisit(tx, subAccountId, kiran));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("Member detail", () => {
  it("each course by module and lesson, with watch time, plus level and visits", async () => {
    const m = (await as(owner, (tx) => memberLearning(tx, subAccountId, kiran)))!;
    expect(m).toMatchObject({ name: "Kiran", email: "kiran@example.com", team: false, points: 1, level: 1, activeDays: 1 });
    const [c] = m.courses;
    expect(c).toMatchObject({ title: "Wheel throwing", lessonsDone: 1, lessons: 2, completedAt: null, secondsWatched: 120, certificate: null });
    expect(c!.modules.map((x) => [x.title, x.done, x.lessons.length])).toEqual([[expect.any(String), 1, 1], ["Glazing", 0, 1]]);
    expect(c!.modules[0]!.lessons[0]).toMatchObject({ title: "Centering", hasVideo: true, percentWatched: 20, secondsWatched: 120, quiz: null, assignment: null });
    expect(c!.modules[0]!.lessons[0]!.completedAt).toBeInstanceOf(Date);
    expect(m.community).toMatchObject({ postCount: 0, commentCount: 0, posts: [] });
    expect(await as(owner, (tx) => memberLearning(tx, subAccountId, "00000000-0000-4000-8000-000000000000"))).toBeNull();
  });

  it("the team marks a lesson complete, resets a lesson and resets the course, each with a contact note", async () => {
    expect(await as(owner, (tx) => teamLessonProgress(tx, subAccountId, kiran, lessons[1]!, "complete"))).toBe(true);
    let c = (await as(owner, (tx) => memberLearning(tx, subAccountId, kiran)))!.courses[0]!;
    expect(c.lessonsDone).toBe(2);
    expect(c.completedAt).toBeInstanceOf(Date);

    expect(await as(owner, (tx) => teamLessonProgress(tx, subAccountId, kiran, lessons[0]!, "reset"))).toBe(true);
    c = (await as(owner, (tx) => memberLearning(tx, subAccountId, kiran)))!.courses[0]!;
    expect(c.modules[0]!.lessons[0]).toMatchObject({ completedAt: null, percentWatched: null, secondsWatched: 0 });
    const [pos] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from lesson_video_positions where lesson_id = ${lessons[0]!}`);
    expect(pos!.n).toBe(0);

    expect(await as(owner, (tx) => teamResetCourse(tx, subAccountId, kiran, courseId))).toBe(1);
    c = (await as(owner, (tx) => memberLearning(tx, subAccountId, kiran)))!.courses[0]!;
    expect(c.lessonsDone).toBe(0);

    const notes = await t.admin.execute<{ body: string; author_user_id: string }>(sql`select body, author_user_id from contact_notes where contact_id = ${kiran} order by created_at`);
    expect(notes.map((n) => n.body)).toEqual([
      'Lesson "Dipping" in Wheel throwing marked complete by the team.',
      'Lesson "Centering" in Wheel throwing reset by the team: its completion, watch time and video position were cleared.',
      "Wheel throwing reset by the team: 1 completed lesson, watch time and video positions cleared. Quiz results and certificates are kept.",
    ]);
    expect(notes.every((n) => n.author_user_id === owner)).toBe(true);
    const audit = await t.admin.execute<{ action: string }>(sql`select action from audit_log where entity_type = 'course_enrollments' and action like 'team_%' and actor_user_id = ${owner} order by created_at, id`);
    expect(audit.map((a) => a.action).sort()).toEqual(["team_course_reset", "team_lesson_complete", "team_lesson_reset"]);
  });

  it("refuses people without Edit courses, and lessons they don't have", async () => {
    const stranger = await t.createUser("stranger@example.com");
    await expect(as(stranger, (tx) => teamLessonProgress(tx, subAccountId, kiran, lessons[0]!, "complete"))).rejects.toBeInstanceOf(UserFacingError);
    await expect(as(stranger, (tx) => teamResetCourse(tx, subAccountId, kiran, courseId))).rejects.toBeInstanceOf(UserFacingError);
    expect(await as(owner, (tx) => teamResetCourse(tx, subAccountId, kiran, "00000000-0000-4000-8000-000000000000"))).toBeNull();
    expect((await as(stranger, (tx) => memberLearning(tx, subAccountId, kiran)))).toBeNull();
  });
});
