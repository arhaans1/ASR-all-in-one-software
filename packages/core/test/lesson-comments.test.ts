import { memberships, profiles, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addLesson,
  addStudentLessonComment,
  countCourseComments,
  createAgency,
  createCourse,
  createSubAccount,
  deleteLessonComment,
  deleteStudentLessonComment,
  enrollByEmail,
  getCourse,
  listCourseComments,
  replyToLessonComment,
  studentLessonComments,
  updateCourse,
  updateModule,
} from "../src";

let t: TestDb;
let owner: string;
let viewer: string;
let agencyId: string;
let subAccountId: string;
let courseId: string;
let lesson: string;
let locked: string;
let priya: string;
let ravi: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const details = { title: "Conceive Naturally", description: "", coverImageUrl: "", status: "published" as const };

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  await t.admin.update(profiles).set({ fullName: "Dr. Nivetha" }).where(eq(profiles.id, owner));
  viewer = await t.createUser("viewer@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: viewer, role: "user", modules: ["courses"] });
  // The viewer can open courses but not edit them.
  const [m] = await t.admin.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.userId, viewer), eq(memberships.subAccountId, subAccountId)));
  await t.admin.execute(sql`insert into public.membership_overrides (membership_id, permission_key, effect) values (${m!.id}, 'courses.edit', 'deny')
    on conflict (membership_id, permission_key) do update set effect = 'deny'`);
  const scope = { agencyId, subAccountId, userId: owner };
  courseId = await as(owner, (tx) => createCourse(tx, scope, "Conceive Naturally"));
  const m1 = (await as(owner, (tx) => getCourse(tx, subAccountId, courseId)))!.modules[0]!.id;
  lesson = await as(owner, (tx) => addLesson(tx, { agencyId, subAccountId }, courseId, m1, "Welcome"));
  await as(owner, (tx) => updateCourse(tx, subAccountId, courseId, details));
  priya = await as(owner, (tx) => enrollByEmail(tx, scope, courseId, { email: "priya@example.com", name: "Priya Shah" }));
  ravi = await as(owner, (tx) => enrollByEmail(tx, scope, courseId, { email: "ravi@example.com", name: "Ravi Kumar" }));
  // A second module that unlocks in a week.
  const { addModule } = await import("../src");
  await as(owner, (tx) => addModule(tx, { agencyId, subAccountId }, courseId, "Week 2"));
  const m2 = (await as(owner, (tx) => getCourse(tx, subAccountId, courseId)))!.modules[1]!.id;
  await as(owner, (tx) => updateModule(tx, subAccountId, m2, { title: "Week 2", dripDays: 7 }));
  locked = await as(owner, (tx) => addLesson(tx, { agencyId, subAccountId }, courseId, m2, "Later"));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("lesson comments", () => {
  it("students comment and reply; the team replies as itself and moderates", async () => {
    expect(await server((tx) => studentLessonComments(tx, subAccountId, priya, lesson))).toEqual([]);
    const q = (await server((tx) => addStudentLessonComment(tx, subAccountId, priya, lesson, null, "  Is it OK to drink coffee?  ")))!;
    await server((tx) => addStudentLessonComment(tx, subAccountId, ravi, lesson, q, "I'd like to know too"));
    const teamReply = await as(owner, (tx) => replyToLessonComment(tx, { agencyId, subAccountId, userId: owner }, q, "One cup a day is fine."));
    // Replying to a reply goes under the same thread.
    await as(owner, (tx) => replyToLessonComment(tx, { agencyId, subAccountId, userId: owner }, teamReply, "Ask me anything else!"));
    await server((tx) => addStudentLessonComment(tx, subAccountId, ravi, lesson, null, "Great lesson"));

    const seen = (await server((tx) => studentLessonComments(tx, subAccountId, priya, lesson)))!;
    expect(seen.map((c) => [c.body, c.author.name, c.mine])).toEqual([
      ["Great lesson", "Ravi K", false],
      ["Is it OK to drink coffee?", "Priya S", true],
    ]);
    expect(seen[1]!.replies.map((r) => [r.body, r.author.name, r.author.team])).toEqual([
      ["I'd like to know too", "Ravi K", false],
      ["One cup a day is fine.", "Dr. Nivetha", true],
      ["Ask me anything else!", "Dr. Nivetha", true],
    ]);
    expect(JSON.stringify(seen)).not.toContain("ravi@example.com");

    const team = await as(owner, (tx) => listCourseComments(tx, courseId));
    expect(team.map((c) => [c.lessonTitle, c.body, c.author.name, c.replies.length])).toEqual([
      ["Welcome", "Great lesson", "Ravi Kumar", 0],
      ["Welcome", "Is it OK to drink coffee?", "Priya Shah", 3],
    ]);
    expect(await as(owner, (tx) => countCourseComments(tx, courseId))).toBe(5);

    // Members who can only view courses read but can't reply or remove.
    expect(await as(viewer, (tx) => listCourseComments(tx, courseId))).toHaveLength(2);
    await expect(as(viewer, (tx) => replyToLessonComment(tx, { agencyId, subAccountId, userId: viewer }, q, "hi"))).rejects.toThrow("Edit courses");
    await expect(as(viewer, (tx) => deleteLessonComment(tx, subAccountId, q))).rejects.toThrow("can't remove");

    // Students delete only their own; deleting a thread removes its replies.
    expect(await server((tx) => deleteStudentLessonComment(tx, subAccountId, ravi, q))).toBe(false);
    expect(await server((tx) => deleteStudentLessonComment(tx, subAccountId, priya, q))).toBe(true);
    expect(await as(owner, (tx) => countCourseComments(tx, courseId))).toBe(1);
    await as(owner, (tx) => deleteLessonComment(tx, subAccountId, team[0]!.id));
    expect(await as(owner, (tx) => countCourseComments(tx, courseId))).toBe(0);
  });

  it("only enrolled students on unlocked lessons, when comments are on; limits and lengths", async () => {
    const stranger = "00000000-0000-4000-8000-000000000000";
    expect(await server((tx) => studentLessonComments(tx, subAccountId, stranger, lesson))).toBeNull();
    expect(await server((tx) => addStudentLessonComment(tx, subAccountId, stranger, lesson, null, "hi"))).toBeNull();
    expect(await server((tx) => addStudentLessonComment(tx, subAccountId, priya, locked, null, "hi"))).toBeNull();
    await expect(server((tx) => addStudentLessonComment(tx, subAccountId, priya, lesson, null, "   "))).rejects.toThrow("Write a comment");
    await expect(server((tx) => addStudentLessonComment(tx, subAccountId, priya, lesson, null, "x".repeat(2001)))).rejects.toThrow("2,000");
    // A reply must be to a top-level comment on the same lesson.
    const top = (await server((tx) => addStudentLessonComment(tx, subAccountId, priya, lesson, null, "Top")))!;
    const reply = (await server((tx) => addStudentLessonComment(tx, subAccountId, ravi, lesson, top, "Reply")))!;
    expect(await server((tx) => addStudentLessonComment(tx, subAccountId, ravi, lesson, reply, "Nested"))).toBeNull();

    for (let i = 0; i < 29; i++) await server((tx) => addStudentLessonComment(tx, subAccountId, priya, lesson, null, `note ${i}`));
    await expect(server((tx) => addStudentLessonComment(tx, subAccountId, priya, lesson, null, "one more"))).rejects.toThrow("a lot today");

    await as(owner, (tx) => updateCourse(tx, subAccountId, courseId, { ...details, commentsEnabled: false }));
    expect(await server((tx) => studentLessonComments(tx, subAccountId, ravi, lesson))).toBeNull();
    expect(await server((tx) => addStudentLessonComment(tx, subAccountId, ravi, lesson, null, "hello"))).toBeNull();
    // The team still sees them.
    expect((await as(owner, (tx) => listCourseComments(tx, courseId))).length).toBeGreaterThan(0);
  });
});
