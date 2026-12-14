import { subAccountMembers, withService, withUser, workflowEnrollments, type UserTx } from "@asr/db";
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
  reviewAssignment,
  saveWorkflow,
  setWorkflowStatus,
  submitAssignment,
  updateCourse,
  updateLesson,
  workflowInput,
  type WorkflowTrigger,
} from "../src";

// Assignment alerts (1150; docs/COURSES.md "Assignments"): the reviewers' bell when an answer comes in, and the
// "Assignment handed in" / "Assignment reviewed" automation triggers with {{assignment.*}}.
let t: TestDb;
let owner: string;
let reviewer: string;
let viewer: string;
let agencyId: string;
let subAccountId: string;
let courseId: string;
let otherCourseId: string;
let lessonId: string;
let otherLessonId: string;
let priya: string;
let ravi: string;
let teamContact: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const published = { description: "", coverImageUrl: "", status: "published" as const };
const assignment = { prompt: "Write down your last three cycle lengths", required: false };

async function courseWithLesson(title: string) {
  const id = await as(owner, (tx) => createCourse(tx, scope(), title));
  const course = (await as(owner, (tx) => getCourse(tx, subAccountId, id)))!;
  const lesson = await as(owner, (tx) => addLesson(tx, { agencyId, subAccountId }, id, course.modules[0]!.id, "Your cycle"));
  await as(owner, (tx) => updateLesson(tx, subAccountId, lesson, { title: "Your cycle", videoUrl: "", body: "", attachments: [], assignment }));
  await as(owner, (tx) => updateCourse(tx, subAccountId, id, { title, ...published }));
  return [id, lesson] as const;
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  reviewer = await t.createUser("coach@example.com");
  viewer = await t.createUser("viewer@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  await t.admin.insert(subAccountMembers).values([
    { subAccountId, agencyId, userId: reviewer, role: "user", modules: ["courses"] },
    { subAccountId, agencyId, userId: viewer, role: "user", modules: ["courses"] },
  ]);
  // The viewer can open courses but not review answers.
  await t.admin.execute(sql`insert into membership_overrides (membership_id, permission_key, effect)
    select id, 'courses.edit', 'deny' from memberships where user_id = ${viewer} and sub_account_id = ${subAccountId}
    on conflict (membership_id, permission_key) do update set effect = 'deny'`);
  [courseId, lessonId] = await courseWithLesson("Conceive Naturally");
  [otherCourseId, otherLessonId] = await courseWithLesson("Fertility Food");
  priya = await as(owner, (tx) => enrollByEmail(tx, scope(), courseId, { email: "priya@example.com", name: "Priya Shah" }));
  ravi = await as(owner, (tx) => enrollByEmail(tx, scope(), courseId, { email: "ravi@example.com", name: "Ravi Kumar" }));
  await as(owner, (tx) => enrollByEmail(tx, scope(), otherCourseId, { email: "priya@example.com", name: "Priya Shah" }));
  teamContact = await as(owner, (tx) => enrollByEmail(tx, scope(), courseId, { email: "owner@example.com", name: "Owner" }));
  // The team's own portal identity (set by the app; the guard trigger is skipped here).
  await t.admin.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx.execute(sql`update contacts set team_user_id = ${owner} where id = ${teamContact}`);
  });
});

afterAll(async () => {
  await t?.cleanup();
});

const alerts = (userId: string) =>
  t.admin.execute<{ title: string; body: string; link: string; read_at: string | null }>(
    sql`select title, body, link, read_at from team_notifications where user_id = ${userId} and kind = 'assignment_submitted' order by created_at, id`,
  );
const hand = (contactId: string, lesson: string, answer: string) => server((tx) => submitAssignment(tx, subAccountId, contactId, lesson, answer));
const submissionOf = async (contactId: string, lesson = lessonId) =>
  (await t.admin.execute<{ id: string }>(sql`select s.id from assignment_submissions s join course_enrollments e on e.id = s.enrollment_id
    where e.contact_id = ${contactId} and s.lesson_id = ${lesson}`))[0]!.id;

async function listener(name: string, trigger: WorkflowTrigger) {
  const id = await as(owner, (tx) => createWorkflow(tx, scope(), name));
  await as(owner, (tx) => saveWorkflow(tx, subAccountId, id, { name, trigger, steps: [{ id: "w", type: "wait", amount: 1, unit: "days" }] }));
  await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, id, "active"));
  return id;
}
const enrolled = async (wf: string) =>
  (await t.admin.select({ c: workflowEnrollments.contactId, ctx: workflowEnrollments.context, id: workflowEnrollments.id }).from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, wf)));

describe("Assignment alerts", () => {
  let handedIn: string;
  let handedInOther: string;
  let reviewedAny: string;
  let reviewedChanges: string;
  let reviewedApproved: string;

  it("the two triggers are checked like the others", () => {
    const base = { name: "x", steps: [] };
    expect(workflowInput.safeParse({ ...base, trigger: { type: "assignment_submitted", courseId: null } }).success).toBe(true);
    expect(workflowInput.safeParse({ ...base, trigger: { type: "assignment_reviewed", courseId: null, result: "changes" } }).success).toBe(true);
    expect(workflowInput.safeParse({ ...base, trigger: { type: "assignment_reviewed", courseId: null, result: "maybe" } }).success).toBe(false);
  });

  it("a hand-in alerts the account's reviewers once per course until they open it", async () => {
    handedIn = await listener("Handed in", { type: "assignment_submitted", courseId });
    handedInOther = await listener("Handed in elsewhere", { type: "assignment_submitted", courseId: otherCourseId });
    reviewedAny = await listener("Reviewed", { type: "assignment_reviewed", courseId: null, result: null });
    reviewedChanges = await listener("Changes", { type: "assignment_reviewed", courseId, result: "changes" });
    reviewedApproved = await listener("Approved", { type: "assignment_reviewed", courseId: null, result: "approved" });

    await hand(priya, lessonId, "28, 30 and 29 days");
    const [alert, ...more] = await alerts(reviewer);
    expect(more).toEqual([]);
    expect(alert).toMatchObject({
      title: "Priya Shah handed in an assignment",
      body: '"Your cycle" in Conceive Naturally is waiting for review.',
      link: `/s/${subAccountId}/learning/courses/${courseId}?tab=assignments`,
      read_at: null,
    });
    // Can't review: no alert. The agency owner isn't bothered while the account has its own reviewers.
    expect(await alerts(viewer)).toEqual([]);
    expect(await alerts(owner)).toEqual([]);

    // Another answer to the same course while the alert is unread: still one.
    await hand(ravi, lessonId, "27 days");
    expect(await alerts(reviewer)).toHaveLength(1);
    // Once it's read, the next answer alerts again; another course has its own alert.
    await t.admin.execute(sql`update team_notifications set read_at = now() where user_id = ${reviewer}`);
    await hand(priya, otherLessonId, "Dal and rice");
    const after = await alerts(reviewer);
    expect(after).toHaveLength(2);
    expect(after[1]).toMatchObject({ link: `/s/${subAccountId}/learning/courses/${otherCourseId}?tab=assignments`, read_at: null });
  });

  it("team members' own answers never alert or start automations", async () => {
    const before = (await alerts(reviewer)).length;
    await hand(teamContact, lessonId, "Testing the lesson");
    expect(await alerts(reviewer)).toHaveLength(before);
    expect((await enrolled(handedIn)).map((e) => e.c).sort()).toEqual([priya, ravi].sort());
  });

  it("'Assignment handed in' starts for the course's answers, with the answer in the run", async () => {
    const runs = await enrolled(handedIn);
    const mine = runs.find((r) => r.c === priya)!;
    expect(mine.ctx).toMatchObject({ submissionId: await submissionOf(priya), lessonId, courseId });
    expect((await enrolled(handedInOther)).map((e) => e.c)).toEqual([priya]);
    const [row] = await server((tx) => tx.execute<{ a: Record<string, string> }>(sql`select app.workflow_assignment_context(${mine.id}) as a`));
    expect(row!.a).toEqual({ lesson: "Your cycle", course: "Conceive Naturally", result: "waiting for review", feedback: "" });
  });

  it("'Assignment reviewed' follows the review and its result", async () => {
    const priyas = { id: await submissionOf(priya) };
    await as(reviewer, (tx) => reviewAssignment(tx, subAccountId, priyas.id, { status: "changes", feedback: "Add the dates too." }));
    expect((await enrolled(reviewedAny)).map((e) => e.c)).toEqual([priya]);
    expect((await enrolled(reviewedChanges)).map((e) => e.c)).toEqual([priya]);
    expect(await enrolled(reviewedApproved)).toEqual([]);
    const run = (await enrolled(reviewedChanges))[0]!;
    const [row] = await server((tx) => tx.execute<{ a: Record<string, string> }>(sql`select app.workflow_assignment_context(${run.id}) as a`));
    expect(row!.a).toEqual({ lesson: "Your cycle", course: "Conceive Naturally", result: "changes requested", feedback: "Add the dates too." });

    // Feedback edits alone aren't a new review.
    await as(reviewer, (tx) => reviewAssignment(tx, subAccountId, priyas.id, { status: "changes", feedback: "Add the dates, please." }));
    expect(await enrolled(reviewedChanges)).toHaveLength(1);

    // Handed in again (alerts the reviewer again), then approved.
    await t.admin.execute(sql`update team_notifications set read_at = now() where user_id = ${reviewer}`);
    await hand(priya, lessonId, "28 (1 Oct), 30 (29 Oct), 29 (28 Nov)");
    expect((await alerts(reviewer)).filter((a) => a.read_at === null)).toHaveLength(1);
    await as(reviewer, (tx) => reviewAssignment(tx, subAccountId, priyas.id, { status: "approved" }));
    expect((await enrolled(reviewedApproved)).map((e) => e.c)).toEqual([priya]);
  });

  it("an account without its own reviewers alerts the agency's", async () => {
    const solo = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Solo Coach" }));
    const id = await as(owner, (tx) => createCourse(tx, { agencyId, subAccountId: solo, userId: owner }, "Yoga basics"));
    const course = (await as(owner, (tx) => getCourse(tx, solo, id)))!;
    const lesson = await as(owner, (tx) => addLesson(tx, { agencyId, subAccountId: solo }, id, course.modules[0]!.id, "Breathing"));
    await as(owner, (tx) => updateLesson(tx, solo, lesson, { title: "Breathing", videoUrl: "", body: "", attachments: [], assignment }));
    await as(owner, (tx) => updateCourse(tx, solo, id, { title: "Yoga basics", ...published }));
    const student = await as(owner, (tx) => enrollByEmail(tx, { agencyId, subAccountId: solo, userId: owner }, id, { email: "asha@example.com", name: "Asha" }));
    await server((tx) => submitAssignment(tx, solo, student, lesson, "Box breathing, 4 counts"));
    expect(await alerts(owner)).toEqual([
      expect.objectContaining({ title: "Asha handed in an assignment", link: `/s/${solo}/learning/courses/${id}?tab=assignments` }),
    ]);
  });
});
