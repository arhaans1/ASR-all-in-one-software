import { withService, withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addLesson,
  createAgency,
  createCourse,
  createSubAccount,
  createWorkflow,
  enrollByEmail,
  getCourse,
  runLevelReachedTriggers,
  runMemberInactiveTriggers,
  saveWorkflow,
  setWorkflowStatus,
  updateCourse,
  updateLesson,
  workflowInput,
  type WorkflowTrigger,
} from "../src";

// Learning automations (0988; docs/COURSES.md "Learning automations"): member inactive, watched X% of a lesson, level reached.
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let courseId: string;
let otherCourseId: string;
let lessons: string[];
let meera: string;
let ravi: string;
let teamContact: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const details = { title: "Wheel throwing", description: "", coverImageUrl: "", status: "published" as const };

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clay Studio" }));
  courseId = await as((tx) => createCourse(tx, scope(), "Wheel throwing"));
  const course = (await as((tx) => getCourse(tx, subAccountId, courseId)))!;
  lessons = [];
  for (const title of ["Centering", "Opening", "Pulling", "Trimming", "Glazing"]) {
    const id = await as((tx) => addLesson(tx, { agencyId, subAccountId }, courseId, course.modules[0]!.id, title));
    await as((tx) => updateLesson(tx, subAccountId, id, { title, videoUrl: "https://youtu.be/dQw4w9WgXcQ", body: "", attachments: [] }));
    lessons.push(id);
  }
  await as((tx) => updateCourse(tx, subAccountId, courseId, details));
  otherCourseId = await as((tx) => createCourse(tx, scope(), "Raku"));
  await as((tx) => updateCourse(tx, subAccountId, otherCourseId, { ...details, title: "Raku" }));
  meera = await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "meera@example.com", name: "Meera Iyer" }));
  ravi = await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "ravi@example.com", name: "Ravi Kumar" }));
  teamContact = await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "owner@example.com", name: "Owner" }));
  // The team's own portal identity (set by the app; the guard trigger is skipped here).
  await t.admin.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx.execute(sql`update contacts set team_user_id = ${owner} where id = ${teamContact}`);
  });
});
afterAll(async () => {
  await t?.cleanup();
});

async function listener(name: string, trigger: WorkflowTrigger) {
  const id = await as((tx) => createWorkflow(tx, scope(), name));
  await as((tx) => saveWorkflow(tx, subAccountId, id, { name, trigger, steps: [{ id: "w", type: "wait", amount: 1, unit: "days" }] }));
  await as((tx) => setWorkflowStatus(tx, subAccountId, id, "active"));
  return id;
}
const enrollments = async (wf: string) =>
  (await t.admin.select({ c: workflowEnrollments.contactId, ctx: workflowEnrollments.context }).from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, wf))).sort((a, b) =>
    a.c.localeCompare(b.c),
  );
const contacts = async (wf: string) => (await enrollments(wf)).map((e) => e.c);
const enrollmentOf = async (contactId: string) =>
  (await t.admin.execute<{ id: string }>(sql`select id from course_enrollments where contact_id = ${contactId} and course_id = ${courseId}`))[0]!.id;
const finishRuns = (wf: string) => t.admin.execute(sql`update workflow_enrollments set status = 'completed' where workflow_id = ${wf}`);

describe("learning automation triggers", () => {
  it("checks the new triggers' settings", () => {
    const base = { name: "x", steps: [] };
    expect(workflowInput.parse({ ...base, trigger: { type: "member_inactive", courseId: null } }).trigger).toMatchObject({ days: 7 });
    expect(workflowInput.safeParse({ ...base, trigger: { type: "member_inactive", courseId: null, days: 0 } }).success).toBe(false);
    expect(workflowInput.parse({ ...base, trigger: { type: "lesson_watched", courseId: null } }).trigger).toMatchObject({ percent: 50 });
    expect(workflowInput.safeParse({ ...base, trigger: { type: "lesson_watched", courseId: null, percent: 101 } }).success).toBe(false);
    expect(workflowInput.safeParse({ ...base, trigger: { type: "level_reached", level: 1 } }).error?.issues[0]?.message).toBe("Level 1 is where everyone starts");
  });

  it("member inactive: quiet members, once per quiet spell; recent visits and the team don't count", async () => {
    const anyMember = await listener("Quiet for a week", { type: "member_inactive", courseId: null, days: 7 });
    const raku = await listener("Quiet in Raku", { type: "member_inactive", courseId: otherCourseId, days: 7 });
    // Everyone got access (the course and its group) 10 days ago.
    await t.admin.execute(sql`update course_enrollments set enrolled_at = now() - interval '10 days' where sub_account_id = ${subAccountId}`);
    await t.admin.execute(sql`update community_members set joined_at = now() - interval '10 days' where sub_account_id = ${subAccountId}`);
    // Ravi visited the portal two days ago; Meera never came back.
    await t.admin.execute(sql`insert into portal_visits (agency_id, sub_account_id, contact_id, day, first_at, last_at)
      values (${agencyId}, ${subAccountId}, ${ravi}, current_date - 2, now() - interval '2 days', now() - interval '2 days')`);
    expect(await runMemberInactiveTriggers(run)).toBe(1);
    expect(await contacts(anyMember)).toEqual([meera]);
    expect((await enrollments(anyMember))[0]!.ctx).toHaveProperty("inactiveSince");
    expect(await contacts(raku)).toEqual([]);
    // Again: nothing new.
    expect(await runMemberInactiveTriggers(run)).toBe(0);
    // Meera comes back (a lesson finished 9 days ago counts as activity), the run ends, and she goes quiet again.
    await finishRuns(anyMember);
    await t.admin.execute(sql`insert into lesson_progress (agency_id, sub_account_id, enrollment_id, lesson_id, completed_at)
      values (${agencyId}, ${subAccountId}, ${await enrollmentOf(meera)}, ${lessons[0]!}, now() - interval '9 days')`);
    expect(await runMemberInactiveTriggers(run)).toBe(1);
    expect((await contacts(anyMember)).filter((c) => c === meera)).toHaveLength(2);
    expect((await contacts(anyMember)).includes(teamContact)).toBe(false);
    // Ravi's visit ages past 7 days: he's quiet now too.
    await t.admin.execute(sql`update portal_visits set last_at = now() - interval '8 days' where contact_id = ${ravi}`);
    expect(await runMemberInactiveTriggers(run)).toBe(1);
    expect(await contacts(anyMember)).toContain(ravi);
    await as((tx) => setWorkflowStatus(tx, subAccountId, anyMember, "paused"));
  });

  it("watched X% of a lesson: once, when the share crosses the number, for the chosen course", async () => {
    const forty = await listener("Watched 40%", { type: "lesson_watched", courseId, percent: 40 });
    const raku = await listener("Watched Raku", { type: "lesson_watched", courseId: otherCourseId, percent: 10 });
    const enrollment = await enrollmentOf(ravi);
    await t.admin.execute(sql`insert into lesson_watch_stats (agency_id, sub_account_id, enrollment_id, lesson_id, percent_watched)
      values (${agencyId}, ${subAccountId}, ${enrollment}, ${lessons[1]!}, 10)`);
    expect(await contacts(forty)).toEqual([]);
    await t.admin.execute(sql`update lesson_watch_stats set percent_watched = 45 where enrollment_id = ${enrollment} and lesson_id = ${lessons[1]!}`);
    expect(await enrollments(forty)).toEqual([{ c: ravi, ctx: { lessonId: lessons[1]!, percentWatched: 45 } }]);
    await finishRuns(forty);
    await t.admin.execute(sql`update lesson_watch_stats set percent_watched = 80 where enrollment_id = ${enrollment} and lesson_id = ${lessons[1]!}`);
    expect(await contacts(forty)).toEqual([ravi]);
    expect(await contacts(raku)).toEqual([]);
    // The team's own enrollment never starts it.
    await t.admin.execute(sql`insert into lesson_watch_stats (agency_id, sub_account_id, enrollment_id, lesson_id, percent_watched)
      values (${agencyId}, ${subAccountId}, ${await enrollmentOf(teamContact)}, ${lessons[1]!}, 90)`);
    expect(await contacts(forty)).toEqual([ravi]);
  });

  it("reached a level: only levels reached while it's on, once per member; the team doesn't count", async () => {
    const complete = async (contactId: string, when: string) => {
      const enrollment = await enrollmentOf(contactId);
      for (const lesson of lessons)
        await t.admin.execute(sql`insert into lesson_progress (agency_id, sub_account_id, enrollment_id, lesson_id, completed_at)
          values (${agencyId}, ${subAccountId}, ${enrollment}, ${lesson}, ${when}::timestamptz) on conflict do nothing`);
    };
    // Ravi reached level 2 (5 points: a finished lesson is 1) before the automation was turned on.
    await complete(ravi, new Date(Date.now() - 86_400_000).toISOString());
    const level2 = await listener("Level 2", { type: "level_reached", level: 2 });
    expect(await runLevelReachedTriggers(run)).toBe(0);
    // Meera (1 lesson from before) and the team's contact finish the rest now.
    await complete(meera, new Date().toISOString());
    await complete(teamContact, new Date().toISOString());
    expect(await runLevelReachedTriggers(run)).toBe(1);
    expect(await enrollments(level2)).toEqual([{ c: meera, ctx: { levelReached: "2" } }]);
    await finishRuns(level2);
    expect(await runLevelReachedTriggers(run)).toBe(0);
  });
});
