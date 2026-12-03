import { courseEnrollments, quizAttempts, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addLesson,
  courseQuizResults,
  createCourse,
  createAgency,
  createSubAccount,
  enrollByEmail,
  getCourse,
  quizSchema,
  setLessonDone,
  storedQuiz,
  studentCourse,
  studentLesson,
  submitQuiz,
  updateCourse,
  updateLesson,
  type Quiz,
} from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let courseId: string;
let lessonId: string;
let contactId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

const quiz: Quiz = {
  passPercent: 60,
  required: true,
  questions: [
    { id: "q1", prompt: "Best time to test?", options: ["Morning", "Night"], correct: [0] },
    { id: "q2", prompt: "Which are fertile signs?", options: ["Clear mucus", "Low temperature", "LH surge"], correct: [0, 2] },
    { id: "q3", prompt: "Cycle length is counted from?", options: ["Day 1 of period", "Ovulation"], correct: [0] },
  ],
};

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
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

describe("lesson quizzes", () => {
  it("checks the quiz shape", () => {
    expect(quizSchema.safeParse(quiz).success).toBe(true);
    expect(quizSchema.safeParse({ questions: [] }).success).toBe(false);
    expect(quizSchema.safeParse({ questions: [{ id: "a", prompt: "Q", options: ["Yes", "No"], correct: [2] }] }).success).toBe(false);
    expect(quizSchema.safeParse({ questions: [{ id: "a", prompt: "Q", options: ["Only one"], correct: [0] }] }).success).toBe(false);
    expect(quizSchema.parse({ questions: [{ id: "a", prompt: "Q", options: ["Yes", "No"], correct: [0] }] })).toMatchObject({ passPercent: 70, required: false });
    expect(storedQuiz(null)).toBeNull();
    expect(storedQuiz({ questions: "nope" })).toBeNull();
  });

  it("students see questions without answers; grading is on the server; a required quiz gates completion", async () => {
    await as(owner, (tx) => updateLesson(tx, subAccountId, lessonId, { title: "Your cycle", videoUrl: "", body: "", attachments: [], quiz }));
    const lesson = (await server((tx) => studentLesson(tx, subAccountId, contactId, lessonId)))!;
    expect(lesson.quiz).toEqual({
      pass_percent: 60,
      required: true,
      attempts: 0,
      best: null,
      questions: [
        { id: "q1", prompt: "Best time to test?", options: ["Morning", "Night"], multi: false },
        { id: "q2", prompt: "Which are fertile signs?", options: ["Clear mucus", "Low temperature", "LH surge"], multi: true },
        { id: "q3", prompt: "Cycle length is counted from?", options: ["Day 1 of period", "Ovulation"], multi: false },
      ],
    });
    expect(JSON.stringify(lesson)).not.toContain("correct");

    // "Mark as complete" doesn't work until the quiz is passed.
    expect(await server((tx) => setLessonDone(tx, subAccountId, contactId, lessonId, true))).toBe(false);

    // One right, a partly right multi-answer counts as wrong, one left blank: 33%.
    const fail = await server((tx) => submitQuiz(tx, subAccountId, contactId, lessonId, { q1: [0], q2: [0], junk: [1] }));
    expect(fail).toEqual({ score: 33, passed: false, pass_percent: 60, wrong: ["q2", "q3"] });
    expect((await server((tx) => studentCourse(tx, subAccountId, contactId, courseId)))!.modules[0]!.lessons[0]!.completed).toBe(false);

    // Out-of-range and duplicate picks are dropped before grading.
    const pass = await server((tx) => submitQuiz(tx, subAccountId, contactId, lessonId, { q1: [0], q2: [2, 0, 0, 99], q3: [1] }));
    expect(pass).toEqual({ score: 67, passed: true, pass_percent: 60, wrong: ["q3"] });
    expect((await server((tx) => studentCourse(tx, subAccountId, contactId, courseId)))!.modules[0]!.lessons[0]!.completed).toBe(true);
    expect((await server((tx) => studentLesson(tx, subAccountId, contactId, lessonId)))!.quiz).toMatchObject({ attempts: 2, best: { score: 67, passed: true } });

    // Only the cleaned answers are stored.
    const stored = await t.admin.select().from(quizAttempts).where(eq(quizAttempts.lessonId, lessonId));
    expect(stored.map((a) => a.answers)).toContainEqual({ q1: [0], q2: [0, 2], q3: [1] });

    // The team sees each student's best result.
    const results = await as(owner, (tx) => courseQuizResults(tx, courseId));
    expect(results).toEqual([expect.objectContaining({ lessonId, lessonTitle: "Your cycle", contactId, name: "Priya Shah", attempts: 2, best: 67, passed: true })]);
  });

  it("refuses students who can't open the lesson and limits tries per day", async () => {
    const other = "00000000-0000-4000-8000-000000000000";
    expect(await server((tx) => submitQuiz(tx, subAccountId, other, lessonId, { q1: [0] }))).toBeNull();
    expect(await server((tx) => submitQuiz(tx, subAccountId, contactId, "not-a-uuid", { q1: [0] }))).toBeNull();

    const [enr] = await t.admin.select().from(courseEnrollments).where(eq(courseEnrollments.contactId, contactId));
    await t.admin.insert(quizAttempts).values(Array.from({ length: 18 }, () => ({ agencyId, subAccountId, enrollmentId: enr!.id, lessonId, score: 0, passed: false, answers: {} })));
    await expect(server((tx) => submitQuiz(tx, subAccountId, contactId, lessonId, { q1: [0] }))).rejects.toThrow("a lot of tries");

    // A lesson without a quiz can't be submitted.
    await as(owner, (tx) => updateLesson(tx, subAccountId, lessonId, { title: "Your cycle", videoUrl: "", body: "", attachments: [], quiz: null }));
    expect(await server((tx) => submitQuiz(tx, subAccountId, contactId, lessonId, { q1: [0] }))).toBeNull();
    expect((await server((tx) => studentLesson(tx, subAccountId, contactId, lessonId)))!.quiz).toBeNull();

    // Access revoked: nothing.
    await t.admin.update(courseEnrollments).set({ status: "revoked" }).where(eq(courseEnrollments.id, enr!.id));
    await as(owner, (tx) => updateLesson(tx, subAccountId, lessonId, { title: "Your cycle", videoUrl: "", body: "", attachments: [], quiz }));
    expect(await server((tx) => submitQuiz(tx, subAccountId, contactId, lessonId, { q1: [0] }))).toBeNull();
  });
});
