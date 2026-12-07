import { assignmentSubmissions, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addLesson,
  courseAssignmentSubmissions,
  createAgency,
  createCourse,
  createSubAccount,
  enrollByEmail,
  getCourse,
  reviewAssignment,
  setLessonDone,
  storedAssignment,
  studentCourse,
  studentLesson,
  submitAssignment,
  updateCourse,
  updateLesson,
} from "../src";

// Course assignments (GHL memberships' assignments): a written answer the team approves or sends back.
let t: TestDb;
let owner: string;
let viewer: string;
let agencyId: string;
let subAccountId: string;
let courseId: string;
let lessonId: string;
let contactId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const lesson = () => server((tx) => studentLesson(tx, subAccountId, contactId, lessonId));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  viewer = await t.createUser("viewer@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: viewer, role: "user", modules: ["courses"] });
  // Can open courses but not edit them.
  await t.admin.execute(sql`insert into membership_overrides (membership_id, permission_key, effect)
    select id, 'courses.edit', 'deny' from memberships where user_id = ${viewer} and sub_account_id = ${subAccountId}
    on conflict (membership_id, permission_key) do update set effect = 'deny'`);
  const scope = { agencyId, subAccountId, userId: owner };
  courseId = await as(owner, (tx) => createCourse(tx, scope, "Conceive Naturally"));
  const course = (await as(owner, (tx) => getCourse(tx, subAccountId, courseId)))!;
  lessonId = await as(owner, (tx) => addLesson(tx, { agencyId, subAccountId }, courseId, course.modules[0]!.id, "Your cycle"));
  await as(owner, (tx) => updateCourse(tx, subAccountId, courseId, { title: "Conceive Naturally", description: "", coverImageUrl: "", status: "published" }));
  contactId = await as(owner, (tx) => enrollByEmail(tx, scope, courseId, { email: "priya@example.com", name: "Priya Shah" }));
});

afterAll(async () => {
  await t?.cleanup();
});

const save = (assignment: { prompt: string; required: boolean } | null) =>
  as(owner, (tx) => updateLesson(tx, subAccountId, lessonId, { title: "Your cycle", videoUrl: "", body: "", attachments: [], assignment }));

describe("Course assignments", () => {
  it("are saved on the lesson; students see the prompt", async () => {
    expect(storedAssignment({ prompt: "", required: true })).toBeNull();
    expect(await server((tx) => submitAssignment(tx, subAccountId, contactId, lessonId, "Hello"))).toBeNull();
    await save({ prompt: "Write down your last three cycle lengths.", required: true });
    expect((await lesson())?.assignment).toEqual({ prompt: "Write down your last three cycle lengths.", required: true, submission: null });
  });

  it("a required assignment completes the lesson only when the team approves it", async () => {
    expect(await server((tx) => setLessonDone(tx, subAccountId, contactId, lessonId, true))).toBe(false);
    await expect(server((tx) => submitAssignment(tx, subAccountId, contactId, lessonId, "   "))).rejects.toThrow("Write your answer first");
    expect(await server((tx) => submitAssignment(tx, subAccountId, contactId, lessonId, "28, 30 and 29 days"))).toBe("submitted");
    // Waiting for review: it can't be rewritten yet.
    await expect(server((tx) => submitAssignment(tx, subAccountId, contactId, lessonId, "Changed"))).rejects.toThrow("waiting for review");

    const [row] = await as(owner, (tx) => courseAssignmentSubmissions(tx, courseId));
    expect(row).toMatchObject({ lessonTitle: "Your cycle", contactId, name: "Priya Shah", answer: "28, 30 and 29 days", status: "submitted", reviewedAt: null });

    // Viewing courses isn't enough to review, and the team can't touch the answer itself.
    await expect(as(viewer, (tx) => reviewAssignment(tx, subAccountId, row!.id, { status: "approved" }))).rejects.toThrow("Edit courses");
    await expect(as(owner, (tx) => tx.update(assignmentSubmissions).set({ answer: "forged" }).where(eq(assignmentSubmissions.id, row!.id)))).rejects.toThrow();
    await expect(as(owner, (tx) => reviewAssignment(tx, subAccountId, row!.id, { status: "changes" }))).rejects.toThrow("Tell the student what to change");

    await as(owner, (tx) => reviewAssignment(tx, subAccountId, row!.id, { status: "changes", feedback: "Add the dates too." }));
    let mine = (await lesson())?.assignment?.submission;
    expect(mine).toMatchObject({ status: "changes", feedback: "Add the dates too." });
    expect((await lesson())?.completed).toBe(false);
    const [bell] = await t.admin.execute<{ n: { items: { kind: string; status: string; text: string }[] } }>(sql`select app.student_notifications(${subAccountId}, ${contactId}) as n`);
    expect(bell!.n.items.find((i) => i.kind === "assignment")).toMatchObject({ status: "changes", text: "Add the dates too." });

    // Handed in again, then approved: the lesson is complete and the answer is locked.
    await server((tx) => submitAssignment(tx, subAccountId, contactId, lessonId, "28 (1 Oct), 30 (29 Oct), 29 (28 Nov)"));
    mine = (await lesson())?.assignment?.submission;
    expect(mine).toMatchObject({ status: "submitted", answer: "28 (1 Oct), 30 (29 Oct), 29 (28 Nov)", feedback: "Add the dates too." });
    await as(owner, (tx) => reviewAssignment(tx, subAccountId, row!.id, { status: "approved", feedback: "" }));
    expect(await lesson()).toMatchObject({ completed: true, assignment: { submission: { status: "approved", feedback: null } } });
    const course = await server((tx) => studentCourse(tx, subAccountId, contactId, courseId));
    expect(course?.modules[0]?.lessons[0]?.completed).toBe(true);
    await expect(server((tx) => submitAssignment(tx, subAccountId, contactId, lessonId, "again"))).rejects.toThrow("already approved");
    const [reviewed] = await t.admin.select({ by: assignmentSubmissions.reviewedBy }).from(assignmentSubmissions).where(eq(assignmentSubmissions.id, row!.id));
    expect(reviewed?.by).toBe(owner);
  });

  it("an optional assignment leaves Mark as complete working", async () => {
    await save({ prompt: "Optional reflection.", required: false });
    expect(await server((tx) => setLessonDone(tx, subAccountId, contactId, lessonId, false))).toBe(true);
    expect(await server((tx) => setLessonDone(tx, subAccountId, contactId, lessonId, true))).toBe(true);
    await save(null);
    expect((await lesson())?.assignment).toBeNull();
  });
});
