import { communityMembers, courseEnrollments, courseModules, courses, reputationRequests, withAnon, withService, withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addLesson,
  addMemberByEmail,
  createCommunity,
  createAgency,
  createContact,
  createCourse,
  createSubAccount,
  createWorkflow,
  enrollByEmail,
  rateReviewRequest,
  saveWorkflow,
  setEnrollmentStatus,
  setLessonDone,
  setMemberStatus,
  setWorkflowStatus,
  studentCourse,
  studentSignedIn,
  workflowInput,
  type WorkflowTrigger,
} from "../src";

// Course triggers (0335): lesson completed, course started, access granted / removed, signed in to the portal.
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const svc = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

async function workflow(name: string, trigger: WorkflowTrigger) {
  const id = await as((tx) => createWorkflow(tx, scope(), name));
  await as((tx) => saveWorkflow(tx, subAccountId, id, { name, trigger, steps: [{ id: "a", type: "add_note", body: "hi" }] }));
  await as((tx) => setWorkflowStatus(tx, subAccountId, id, "active"));
  return id;
}
/** Runs of the automation for the contact (finished ones too). */
const runs = async (workflowId: string, contactId: string) =>
  (await t.admin.select().from(workflowEnrollments).where(and(eq(workflowEnrollments.workflowId, workflowId), eq(workflowEnrollments.contactId, contactId)))).length;
/** Ends the contact's runs, so a second event would start a new one. */
const finishRuns = (contactId: string) => t.admin.execute(sql`update workflow_enrollments set status = 'completed' where contact_id = ${contactId} and status = 'active'`);

async function publishedCourse(title: string) {
  const id = await as((tx) => createCourse(tx, scope(), title));
  await t.admin.update(courses).set({ status: "published" }).where(eq(courses.id, id));
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Academy" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("course triggers", () => {
  it("access granted / removed per course, once per change, and given back counts again", async () => {
    const a = await publishedCourse("Course A");
    const b = await publishedCourse("Course B");
    const grantedA = await workflow("Granted A", { type: "course_access_granted", courseId: a });
    const grantedAny = await workflow("Granted any", { type: "course_access_granted", courseId: null });
    const grantedB = await workflow("Granted B", { type: "course_access_granted", courseId: b });
    const removedA = await workflow("Removed A", { type: "course_access_removed", courseId: a });

    const contact = await as((tx) => enrollByEmail(tx, scope(), a, { email: "ravi@example.com", name: "Ravi" }));
    expect([await runs(grantedA, contact), await runs(grantedAny, contact), await runs(grantedB, contact), await runs(removedA, contact)]).toEqual([1, 1, 0, 0]);

    await finishRuns(contact);
    await as((tx) => enrollByEmail(tx, scope(), a, { email: "ravi@example.com" })); // already has it: no change
    expect(await runs(grantedA, contact)).toBe(1);

    const [en] = await t.admin.select().from(courseEnrollments).where(and(eq(courseEnrollments.courseId, a), eq(courseEnrollments.contactId, contact)));
    await as((tx) => setEnrollmentStatus(tx, subAccountId, en!.id, "revoked"));
    expect([await runs(removedA, contact), await runs(grantedA, contact)]).toEqual([1, 1]);
    await as((tx) => setEnrollmentStatus(tx, subAccountId, en!.id, "active"));
    expect(await runs(grantedA, contact)).toBe(2);
  });

  it("community access granted / removed per community", async () => {
    const c1 = await as((tx) => createCommunity(tx, scope(), "Inner circle"));
    const c2 = await as((tx) => createCommunity(tx, scope(), "Other group"));
    const granted1 = await workflow("Joined 1", { type: "community_access_granted", communityId: c1 });
    const granted2 = await workflow("Joined 2", { type: "community_access_granted", communityId: c2 });
    const removedAny = await workflow("Removed any", { type: "community_access_removed", communityId: null });
    const contact = await as((tx) => addMemberByEmail(tx, scope(), c1, { email: "dev@example.com" }));
    expect([await runs(granted1, contact), await runs(granted2, contact), await runs(removedAny, contact)]).toEqual([1, 0, 0]);
    const [m] = await t.admin.select().from(communityMembers).where(and(eq(communityMembers.communityId, c1), eq(communityMembers.contactId, contact)));
    await as((tx) => setMemberStatus(tx, subAccountId, m!.id, "removed"));
    expect(await runs(removedAny, contact)).toBe(1);
    await finishRuns(contact);
    await as((tx) => setMemberStatus(tx, subAccountId, m!.id, "removed")); // no change
    expect(await runs(removedAny, contact)).toBe(1);
    await as((tx) => addMemberByEmail(tx, scope(), c1, { email: "dev@example.com" })); // given back
    expect(await runs(granted1, contact)).toBe(2);
  });

  it("course started the first time the student opens it; lesson completed for each lesson", async () => {
    const a = await publishedCourse("Course C");
    const b = await publishedCourse("Course D");
    const [{ id: m }] = (await t.admin.select({ id: courseModules.id }).from(courseModules).where(eq(courseModules.courseId, a))) as [{ id: string }];
    const l1 = await as((tx) => addLesson(tx, { agencyId, subAccountId }, a, m, "Welcome"));
    const l2 = await as((tx) => addLesson(tx, { agencyId, subAccountId }, a, m, "Next"));
    const startedA = await workflow("Started C", { type: "course_started", courseId: a });
    const startedB = await workflow("Started D", { type: "course_started", courseId: b });
    const lessonA = await workflow("Lesson in C", { type: "lesson_completed", courseId: a });
    const lessonAny = await workflow("Any lesson", { type: "lesson_completed", courseId: null });
    const lessonB = await workflow("Lesson in D", { type: "lesson_completed", courseId: b });

    const contact = await as((tx) => enrollByEmail(tx, scope(), a, { email: "asha@example.com" }));
    expect(await runs(startedA, contact)).toBe(0);
    expect(await svc((tx) => studentCourse(tx, subAccountId, contact, a))).not.toBeNull();
    expect([await runs(startedA, contact), await runs(startedB, contact)]).toEqual([1, 0]);
    await finishRuns(contact);
    await svc((tx) => studentCourse(tx, subAccountId, contact, a)); // opened again: not a start
    expect(await runs(startedA, contact)).toBe(1);

    expect(await svc((tx) => setLessonDone(tx, subAccountId, contact, String(l1), true))).toBe(true);
    expect([await runs(lessonA, contact), await runs(lessonAny, contact), await runs(lessonB, contact)]).toEqual([1, 1, 0]);
    await finishRuns(contact);
    await svc((tx) => setLessonDone(tx, subAccountId, contact, String(l2), true));
    expect(await runs(lessonA, contact)).toBe(2);
  });

  it("signed in to the portal: each sign-in, only for a contact of the account; only the server can call it", async () => {
    const login = await workflow("Portal login", { type: "portal_login" });
    const contact = (await as((tx) => createContact(tx, scope(), { firstName: "Meera", email: "meera@example.com" }))).id;
    await svc((tx) => studentSignedIn(tx, subAccountId, contact));
    expect(await runs(login, contact)).toBe(1);
    await finishRuns(contact);
    await svc((tx) => studentSignedIn(tx, subAccountId, contact));
    expect(await runs(login, contact)).toBe(2);

    const otherAccount = await as((tx) => createSubAccount(tx, { agencyId, name: "Other" }));
    await svc((tx) => studentSignedIn(tx, otherAccount, contact)); // not this account's contact
    expect(await runs(login, contact)).toBe(2);

    const [g] = await t.admin.execute<{ a: boolean; s: boolean }>(
      sql`select has_function_privilege('authenticated', 'app.student_signed_in(uuid, uuid)', 'execute') as a, has_function_privilege('app_service', 'app.student_signed_in(uuid, uuid)', 'execute') as s`,
    );
    expect(g).toEqual({ a: false, s: true });
  });

  it("review request rated (a star range) and clicked through to the review site (0336)", async () => {
    const unhappy = await workflow("Unhappy", { type: "review_rated", minRating: 1, maxRating: 3 });
    const happy = await workflow("Happy", { type: "review_rated", minRating: 4, maxRating: 5 });
    const clicked = await workflow("Went to Google", { type: "review_link_clicked" });
    let n = 0;
    const request = async () => {
      const contact = (await as((tx) => createContact(tx, scope(), { firstName: `R${++n}` }))).id;
      const token = `tok-${n}-${"x".repeat(24)}`;
      const [r] = await t.admin.insert(reputationRequests).values({ agencyId, subAccountId, contactId: contact, channel: "email", token }).returning();
      return { contact, token, id: r!.id };
    };
    const a = await request();
    await withAnon(t.admin, (tx) => rateReviewRequest(tx, a.token, 2, "Waited too long"));
    expect([await runs(unhappy, a.contact), await runs(happy, a.contact)]).toEqual([1, 0]);
    await finishRuns(a.contact);
    await withAnon(t.admin, (tx) => rateReviewRequest(tx, a.token, 5)); // the first rating stays
    expect([await runs(unhappy, a.contact), await runs(happy, a.contact)]).toEqual([1, 0]);

    const b = await request();
    await withAnon(t.admin, (tx) => rateReviewRequest(tx, b.token, 5));
    expect([await runs(unhappy, b.contact), await runs(happy, b.contact), await runs(clicked, b.contact)]).toEqual([0, 1, 0]);
    await t.admin.update(reputationRequests).set({ reviewClickedAt: new Date() }).where(eq(reputationRequests.id, b.id));
    expect(await runs(clicked, b.contact)).toBe(1);
    await finishRuns(b.contact);
    await t.admin.update(reputationRequests).set({ reviewClickedAt: new Date() }).where(eq(reputationRequests.id, b.id)); // already recorded
    expect(await runs(clicked, b.contact)).toBe(1);
  });

  it("accepts the trigger settings", () => {
    const base = { name: "x", steps: [] };
    for (const type of ["lesson_completed", "course_started", "course_access_granted", "course_access_removed"])
      expect(workflowInput.parse({ ...base, trigger: { type, courseId: null } }).trigger).toEqual({ type, courseId: null });
    for (const type of ["community_access_granted", "community_access_removed"])
      expect(workflowInput.parse({ ...base, trigger: { type, communityId: null } }).trigger).toEqual({ type, communityId: null });
    expect(workflowInput.parse({ ...base, trigger: { type: "portal_login" } }).trigger).toEqual({ type: "portal_login" });
    expect(workflowInput.parse({ ...base, trigger: { type: "review_rated" } }).trigger).toEqual({ type: "review_rated", minRating: 1, maxRating: 5 });
    expect(workflowInput.safeParse({ ...base, trigger: { type: "review_rated", minRating: 0 } }).success).toBe(false);
  });
});
