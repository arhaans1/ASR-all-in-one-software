import { courseEnrollments, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addLesson,
  createAgency,
  createCourse,
  createSubAccount,
  enrollByEmail,
  formatCertificateCode,
  getCertificate,
  getCourse,
  listStudents,
  setLessonDone,
  studentCertificate,
  submitQuiz,
  updateCourse,
  updateLesson,
} from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let courseId: string;
let lessons: string[];
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const anon = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const details = { title: "Conceive Naturally", description: "", coverImageUrl: "", status: "published" as const };

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  const scope = { agencyId, subAccountId, userId: owner };
  courseId = await as(owner, (tx) => createCourse(tx, scope, "Conceive Naturally"));
  const m = (await as(owner, (tx) => getCourse(tx, subAccountId, courseId)))!.modules[0]!.id;
  lessons = [await as(owner, (tx) => addLesson(tx, { agencyId, subAccountId }, courseId, m, "One")), await as(owner, (tx) => addLesson(tx, { agencyId, subAccountId }, courseId, m, "Two"))];
  await as(owner, (tx) => updateCourse(tx, subAccountId, courseId, details));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("course certificates", () => {
  it("are issued when every lesson is done (required quizzes passed) and checked by code without signing in", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    await as(owner, (tx) => updateCourse(tx, subAccountId, courseId, { ...details, certificateEnabled: true, certificateSigner: "Dr. Nivetha, Founder" }));
    await as(owner, (tx) => updateLesson(tx, subAccountId, lessons[1]!, { title: "Two", videoUrl: "", body: "", attachments: [], quiz: { passPercent: 100, required: true, questions: [{ id: "q1", prompt: "Pick A", options: ["A", "B"], correct: [0] }] } }));
    const priya = await as(owner, (tx) => enrollByEmail(tx, scope, courseId, { email: "priya@example.com", name: "Priya Shah" }));

    await server((tx) => setLessonDone(tx, subAccountId, priya, lessons[0]!, true));
    expect(await server((tx) => studentCertificate(tx, subAccountId, priya, courseId))).toBeNull();
    expect(await server((tx) => setLessonDone(tx, subAccountId, priya, lessons[1]!, true))).toBe(false); // quiz first
    await server((tx) => submitQuiz(tx, subAccountId, priya, lessons[1]!, { q1: [0] }));

    const code = (await server((tx) => studentCertificate(tx, subAccountId, priya, courseId)))!;
    expect(code).toMatch(/^[0-9A-F]{16}$/);
    expect((await as(owner, (tx) => listStudents(tx, courseId)))[0]).toMatchObject({ name: "Priya Shah", certificateCode: code });

    const pretty = formatCertificateCode(code);
    expect(pretty).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
    const cert = await anon((tx) => getCertificate(tx, pretty.toLowerCase()));
    expect(cert).toMatchObject({ code, name: "Priya Shah", course_title: "Conceive Naturally", business_name: "Lets Conceive", signer: "Dr. Nivetha, Founder" });
    expect(JSON.stringify(cert)).not.toContain("priya@example.com");
    expect(await anon((tx) => getCertificate(tx, "0000-0000-0000-0000"))).toBeNull();
    expect(await anon((tx) => getCertificate(tx, "short"))).toBeNull();

    // Same code every time; undoing a lesson doesn't take it away.
    await server((tx) => setLessonDone(tx, subAccountId, priya, lessons[0]!, false));
    expect(await server((tx) => studentCertificate(tx, subAccountId, priya, courseId))).toBe(code);

    // Revoked access: the public page stops showing it.
    await t.admin.update(courseEnrollments).set({ status: "revoked" }).where(eq(courseEnrollments.contactId, priya));
    expect(await anon((tx) => getCertificate(tx, code))).toBeNull();
    expect(await server((tx) => studentCertificate(tx, subAccountId, priya, courseId))).toBeNull();
  });

  it("turning certificates on issues them to students who already finished; off means no new ones", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    await as(owner, (tx) => updateCourse(tx, subAccountId, courseId, { ...details, certificateEnabled: false }));
    await as(owner, (tx) => updateLesson(tx, subAccountId, lessons[1]!, { title: "Two", videoUrl: "", body: "", attachments: [], quiz: null }));
    const ravi = await as(owner, (tx) => enrollByEmail(tx, scope, courseId, { email: "ravi@example.com", name: "Ravi" }));
    for (const l of lessons) await server((tx) => setLessonDone(tx, subAccountId, ravi, l, true));
    expect(await server((tx) => studentCertificate(tx, subAccountId, ravi, courseId))).toBeNull();
    expect((await as(owner, (tx) => listStudents(tx, courseId))).find((s) => s.contactId === ravi)!.certificateCode).toBeNull();

    // Saving the course without the certificate fields leaves the setting alone.
    await as(owner, (tx) => updateCourse(tx, subAccountId, courseId, { ...details, certificateEnabled: true }));
    await as(owner, (tx) => updateCourse(tx, subAccountId, courseId, details));
    expect((await as(owner, (tx) => getCourse(tx, subAccountId, courseId)))!.certificateEnabled).toBe(true);
    expect((await as(owner, (tx) => listStudents(tx, courseId))).find((s) => s.contactId === ravi)!.certificateCode).toMatch(/^[0-9A-F]{16}$/);
    // A student with no name shows as "Student".
    const anonStudent = await as(owner, (tx) => enrollByEmail(tx, scope, courseId, { email: "noname@example.com" }));
    for (const l of lessons) await server((tx) => setLessonDone(tx, subAccountId, anonStudent, l, true));
    const code = (await server((tx) => studentCertificate(tx, subAccountId, anonStudent, courseId)))!;
    expect(await anon((tx) => getCertificate(tx, code))).toMatchObject({ name: "Student", signer: "Dr. Nivetha, Founder" });
  });
});
