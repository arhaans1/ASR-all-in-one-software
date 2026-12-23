import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addLesson,
  courseAnalytics,
  courseLessonProgress,
  courseWatchReport,
  createAgency,
  createCourse,
  createSubAccount,
  enrollByEmail,
  getCourse,
  learningOverviewStats,
  lessonRetention,
  listPortalMembers,
  recordPortalVisit,
  saveVideoPosition,
  setLessonDone,
  updateCourse,
  updateLesson,
} from "../src";

// Courses & Community → Analytics (docs/COURSES.md "Analytics", Phase 5b).
let t: TestDb;
let owner: string;
let subAccountId: string;
let courseId: string;
let lessons: string[];
let asha: string;
let ravi: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  const agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clay Studio" }));
  const scope = { agencyId, subAccountId, userId: owner };
  courseId = await as(owner, (tx) => createCourse(tx, scope, "Wheel throwing"));
  const moduleId = (await as(owner, (tx) => getCourse(tx, subAccountId, courseId)))!.modules[0]!.id;
  lessons = [
    await as(owner, (tx) => addLesson(tx, { agencyId, subAccountId }, courseId, moduleId, "Centering")),
    await as(owner, (tx) => addLesson(tx, { agencyId, subAccountId }, courseId, moduleId, "Pulling")),
  ];
  await as(owner, (tx) => updateLesson(tx, subAccountId, lessons[0]!, { title: "Centering", videoUrl: "https://youtu.be/dQw4w9WgXcQ", body: "", attachments: [] }));
  await as(owner, (tx) => updateCourse(tx, subAccountId, courseId, { title: "Wheel throwing", description: "", coverImageUrl: "", status: "published" }));
  asha = await as(owner, (tx) => enrollByEmail(tx, scope, courseId, { email: "asha@example.com", name: "Asha" }));
  ravi = await as(owner, (tx) => enrollByEmail(tx, scope, courseId, { email: "ravi@example.com", name: "Ravi" }));
  // Asha finishes both lessons and watches the first video's first half; Ravi does nothing but visit.
  for (const l of lessons) await service((tx) => setLessonDone(tx, subAccountId, asha, l, true));
  for (let p = 15; p <= 300; p += 15) {
    await service((tx) => saveVideoPosition(tx, subAccountId, asha, lessons[0]!, p, 600));
    await t.admin.execute(sql`update lesson_watch_stats set last_watched_at = last_watched_at - interval '15 seconds'`);
  }
  await service((tx) => recordPortalVisit(tx, subAccountId, ravi));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("Analytics", () => {
  it("overview: members, new, active, completion, 12 weeks and the activity heatmap", async () => {
    const o = await as(owner, (tx) => learningOverviewStats(tx, subAccountId, "Asia/Kolkata"));
    expect(o).toMatchObject({ members: 2, newMembers: 2, newMembersBefore: 0, active7: 1, active30: 1, averageCompletion: 0.5 });
    expect(o.weeks).toHaveLength(12);
    expect(o.weeks.at(-1)!.visitors).toBe(1);
    // Two lesson completions and a visit.
    expect(o.heatmap.flat().reduce((a, b) => a + b, 0)).toBe(3);
    const stranger = await t.createUser("stranger@example.com");
    expect(await as(stranger, (tx) => learningOverviewStats(tx, subAccountId, "Asia/Kolkata"))).toMatchObject({ members: 0, active7: 0 });
  });

  it("courses: enrolled, started, completed, progress, time to complete and the previous 30 days", async () => {
    const [c] = await as(owner, (tx) => courseAnalytics(tx, subAccountId));
    expect(c).toMatchObject({ id: courseId, enrolled: 2, started: 1, completed: 1, averageProgress: 0.5, enrolled30: 2, enrolledBefore30: 0, completed30: 1 });
    expect(c!.averageDaysToComplete).toBeLessThan(1);
  });

  it("a course: completion bands, per-lesson watch funnel and the retention curve", async () => {
    const r = await as(owner, (tx) => courseWatchReport(tx, subAccountId, courseId));
    expect(r.bands).toEqual([1, 0, 0, 0, 0, 1]);
    expect(r.lessons[0]).toMatchObject({ title: "Centering", hasVideo: true, done: 1, viewers: 1, averageWatched: 50, funnel: [1, 1, 0, 0], averageMinutes: 5 });
    expect(r.lessons[1]).toMatchObject({ title: "Pulling", hasVideo: false, viewers: 0, averageWatched: null });
    const curve = await as(owner, (tx) => lessonRetention(tx, subAccountId, lessons[0]!));
    expect(curve!.viewers).toBe(1);
    expect(curve!.curve.slice(0, 50).every((v) => v === 1)).toBe(true);
    expect(curve!.curve.slice(50).every((v) => v === 0)).toBe(true);
    expect(await as(owner, (tx) => lessonRetention(tx, subAccountId, lessons[1]!))).toBeNull();
  });

  it("members table: completed courses, modules and lessons, watch time, active days, level, sort and filters", async () => {
    const { members } = await as(owner, (tx) => listPortalMembers(tx, subAccountId, { sort: "watch" }));
    expect(members.map((m) => m.name)).toEqual(["Asha", "Ravi"]);
    expect(members[0]!.stats).toMatchObject({ coursesCompleted: 1, modulesCompleted: 1, lessonsCompleted: 2, watchSeconds: 300, activeDays: 1, posts: 0, level: 2, points: 15 }); // 2 lessons, their module (3) and the course (10)
    // Completing lessons counts as an active day too (both on the same day here).
    expect(members[0]!.stats.joinedAt).toBeInstanceOf(Date);
    expect(members[1]!.stats).toMatchObject({ coursesCompleted: 0, modulesCompleted: 0, lessonsCompleted: 0, watchSeconds: 0, activeDays: 1 });
    // A portal visit counts as activity.
    expect(members[1]!.lastActive).toBeInstanceOf(Date);
    const byName = await as(owner, (tx) => listPortalMembers(tx, subAccountId, { sort: "name", dir: "desc" }));
    expect(byName.members.map((m) => m.name)).toEqual(["Ravi", "Asha"]);
    const notStarted = await as(owner, (tx) => listPortalMembers(tx, subAccountId, { notStarted: true }));
    expect(notStarted.members.map((m) => m.name)).toEqual(["Ravi"]);
    const joined = members[0]!.stats.joinedAt!.getTime();
    const between = (from: number, to: number) => as(owner, (tx) => listPortalMembers(tx, subAccountId, { joined: { from: new Date(from), to: new Date(to) } })).then((l) => l.members.map((m) => m.name));
    expect(await between(joined, joined + 1)).toContain("Asha");
    expect(await between(joined - 1000, joined)).not.toContain("Asha");
    const one = await as(owner, (tx) => listPortalMembers(tx, subAccountId, { sort: "name" }, new Date(), 1));
    expect(one).toMatchObject({ total: 2, capped: true });
    expect(one.members).toHaveLength(1);
  });

  it("a course's lesson-by-lesson progress for the export", async () => {
    const p = await as(owner, (tx) => courseLessonProgress(tx, subAccountId, courseId));
    expect(p.lessons.map((l) => l.title)).toEqual(["Centering", "Pulling"]);
    const a = p.students.find((s) => s.name === "Asha")!;
    expect(a.cells[0]).toMatchObject({ watched: 50 });
    expect(a.cells.every((c) => c.completedAt instanceof Date)).toBe(true);
    const r = p.students.find((s) => s.name === "Ravi")!;
    expect(r.cells).toEqual([{ completedAt: null, watched: null }, { completedAt: null, watched: null }]);
    const stranger = await t.createUser("nobody@example.com");
    expect((await as(stranger, (tx) => courseLessonProgress(tx, subAccountId, courseId))).students).toEqual([]);
  });
});
