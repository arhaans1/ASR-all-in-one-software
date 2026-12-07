import { contacts, conversations, withService, withUser, workflowEnrollments, workflowEvents, type UserTx } from "@asr/db";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addLesson,
  createAgency,
  createContact,
  createCourse,
  createSubAccount,
  createWorkflow,
  enrollByEmail,
  getCourse,
  runDueWorkflows,
  saveWorkflow,
  setWorkflowStatus,
  submitQuiz,
  updateCourse,
  updateLesson,
  type Quiz,
  type WorkflowStep,
  type WorkflowTrigger,
} from "../src";
import { stepSchema, triggerSchema } from "../src/workflow-schema";

// Trigger "Quiz submitted" ({{quiz.*}}) and step "AI replies on / off" (0340).
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let courseId: string;
let otherCourseId: string;
let lessonId: string;
let otherLessonId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const quiz: Quiz = {
  passPercent: 50,
  required: false,
  questions: [
    { id: "q1", prompt: "One?", options: ["Yes", "No"], correct: [0] },
    { id: "q2", prompt: "Two?", options: ["Yes", "No"], correct: [0] },
  ],
};

async function courseWithQuiz(title: string, lesson: string) {
  const id = await as((tx) => createCourse(tx, scope(), title));
  const course = (await as((tx) => getCourse(tx, subAccountId, id)))!;
  const l = await as((tx) => addLesson(tx, { agencyId, subAccountId }, id, course.modules[0]!.id, lesson));
  await as((tx) => updateLesson(tx, subAccountId, l, { title: lesson, videoUrl: "", body: "", attachments: [], quiz }));
  await as((tx) => updateCourse(tx, subAccountId, id, { title, description: "", coverImageUrl: "", status: "published" }));
  return [id, l] as const;
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Academy" }));
  [courseId, lessonId] = await courseWithQuiz("Ads Basics", "Targeting");
  [otherCourseId, otherLessonId] = await courseWithQuiz("Copywriting", "Headlines");
});

afterAll(async () => {
  await t?.cleanup();
});

async function workflow(name: string, trigger: WorkflowTrigger, steps: WorkflowStep[] = [{ id: "a", type: "wait", amount: 1, unit: "days" }]) {
  const id = await as((tx) => createWorkflow(tx, scope(), name));
  await as((tx) => saveWorkflow(tx, subAccountId, id, { name, trigger, steps }));
  await as((tx) => setWorkflowStatus(tx, subAccountId, id, "active"));
  return id;
}
const pause = (id: string) => as((tx) => setWorkflowStatus(tx, subAccountId, id, "paused"));
const enrolled = async (wf: string) => (await t.admin.select({ c: workflowEnrollments.contactId }).from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, wf))).map((r) => r.c).sort();
const details = async (wf: string) =>
  (await t.admin.select().from(workflowEvents).where(eq(workflowEvents.workflowId, wf)).orderBy(asc(workflowEvents.createdAt)))
    .filter((e) => e.kind !== "enrolled" && e.kind !== "completed")
    .map((e) => [e.kind, e.detail]);
let n = 0;
const student = async (course = courseId) => as((tx) => enrollByEmail(tx, scope(), course, { email: `st${++n}-quiz@example.com`, name: `Student ${n}` }));
const pass = { q1: [0], q2: [0] };
const fail = { q1: [1], q2: [1] };

describe("Quiz submitted trigger", () => {
  it("starts on each quiz handed in, narrowed by course and result; steps get {{quiz.*}}", async () => {
    const failed = await workflow("Failed Ads quiz", { type: "quiz_submitted", courseId, result: "failed" }, [
      { id: "n", type: "add_note", body: "{{quiz.result}} {{quiz.score}}% on {{quiz.lesson}} ({{quiz.course}})" },
    ]);
    const any = await workflow("Any quiz", { type: "quiz_submitted", courseId: null, result: null });
    const a = await student();
    const b = await student();
    const c = await student(otherCourseId);
    await run((tx) => submitQuiz(tx, subAccountId, a, lessonId, fail));
    await run((tx) => submitQuiz(tx, subAccountId, b, lessonId, pass));
    await run((tx) => submitQuiz(tx, subAccountId, c, otherLessonId, fail));
    expect(await enrolled(failed)).toEqual([a]);
    expect(await enrolled(any)).toEqual([a, b, c].sort());

    await runDueWorkflows(run);
    const [note] = await t.admin.execute<{ body: string }>(sql`select body from contact_notes where contact_id = ${a}`);
    expect(note!.body).toBe("failed 0% on Targeting (Ads Basics)");
    await pause(failed);
    await pause(any);
  });

  it("validates", () => {
    expect(triggerSchema.parse({ type: "quiz_submitted", courseId: null })).toEqual({ type: "quiz_submitted", courseId: null, result: null });
    expect(triggerSchema.safeParse({ type: "quiz_submitted", courseId: null, result: "maybe" }).success).toBe(false);
  });
});

describe("AI replies on / off step", () => {
  it("turns AI replies off for the contact's conversation and on again (count reset); skips when unchanged or no conversation", async () => {
    const mk = async () => (await as((tx) => createContact(tx, scope(), { firstName: `C${++n}`, email: `c${n}-ai@example.com` }))).id;
    const withConv = await mk();
    const none = await mk();
    await t.admin.insert(conversations).values({ agencyId, subAccountId, contactId: withConv, aiStatus: "active", aiReplies: 4, aiPendingAt: new Date() });
    const off = await workflow("AI off", { type: "tag_added", tag: "human" }, [
      { id: "x", type: "set_conversation_ai", on: false },
      { id: "y", type: "set_conversation_ai", on: false },
    ]);
    for (const c of [withConv, none]) await t.admin.update(contacts).set({ tags: ["human"] }).where(eq(contacts.id, c));
    await t.admin.execute(sql`select app.enroll_contact(${subAccountId}, ${withConv}, 'tag_added', null, 'human')`);
    await t.admin.execute(sql`select app.enroll_contact(${subAccountId}, ${none}, 'tag_added', null, 'human')`);
    await runDueWorkflows(run);
    let [conv] = await t.admin.select().from(conversations).where(eq(conversations.contactId, withConv));
    expect([conv!.aiStatus, conv!.aiPendingAt]).toEqual(["off", null]);
    const d = await details(off);
    expect(d).toContainEqual(["step", "AI replies: turn off: done"]);
    expect(d).toContainEqual(["skipped", "AI replies: turn off: it already was"]);
    expect(d).toContainEqual(["skipped", "AI replies: turn off: they have no conversation yet"]);
    await pause(off);

    const on = await workflow("AI on", { type: "tag_added", tag: "bot" }, [{ id: "z", type: "set_conversation_ai", on: true }]);
    await t.admin.execute(sql`select app.enroll_contact(${subAccountId}, ${withConv}, 'tag_added', null, 'bot')`);
    await runDueWorkflows(run);
    [conv] = await t.admin.select().from(conversations).where(eq(conversations.contactId, withConv));
    expect([conv!.aiStatus, conv!.aiReplies]).toEqual([null, 0]);
    expect(await details(on)).toContainEqual(["step", "AI replies: turn on: done"]);
    await pause(on);
  });

  it("validates, and only the service role runs the helpers", async () => {
    expect(stepSchema.parse({ id: "s", type: "set_conversation_ai" })).toEqual({ id: "s", type: "set_conversation_ai", on: false });
    for (const fn of ["app.workflow_set_conversation_ai(uuid, boolean)", "app.workflow_quiz_context(uuid)"]) {
      const [g] = await t.admin.execute<{ a: boolean; n: boolean; s: boolean }>(
        sql`select has_function_privilege('authenticated', ${fn}, 'execute') as a, has_function_privilege('anon', ${fn}, 'execute') as n, has_function_privilege('app_service', ${fn}, 'execute') as s`,
      );
      expect(g).toEqual({ a: false, n: false, s: true });
    }
    const [h] = await t.admin.execute<{ a: boolean }>(sql`select has_function_privilege('authenticated', 'app.on_quiz_submitted()', 'execute') as a`);
    expect(h!.a).toBe(false);
  });
});
