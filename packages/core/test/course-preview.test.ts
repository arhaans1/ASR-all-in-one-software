import { withService, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { addLesson, createAgency, createContact, createCourse, createSubAccount, getCourse, studentCourse, studentCoursePreview, updateCourse, updateLesson } from "../src";

// Free preview lessons (GHL memberships' "free preview"): a locked course still opens the lessons marked free.
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
let courseId: string;
let freeId: string;
let paidId: string;
let contactId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other clinic" }));
  const scope = { agencyId, subAccountId, userId: owner };
  courseId = await as(owner, (tx) => createCourse(tx, scope, "Conceive Naturally"));
  const course = (await as(owner, (tx) => getCourse(tx, subAccountId, courseId)))!;
  freeId = await as(owner, (tx) => addLesson(tx, { agencyId, subAccountId }, courseId, course.modules[0]!.id, "Welcome"));
  paidId = await as(owner, (tx) => addLesson(tx, { agencyId, subAccountId }, courseId, course.modules[0]!.id, "Your cycle"));
  ({ id: contactId } = await as(owner, (tx) => createContact(tx, { agencyId, subAccountId, userId: owner }, { firstName: "Priya", email: "priya@example.com" })));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("Free preview lessons", () => {
  it("are saved on the lesson and shown only once the course is published", async () => {
    await as(owner, (tx) => updateLesson(tx, subAccountId, freeId, { title: "Welcome", videoUrl: "https://youtu.be/abc123", body: "Start here", attachments: [{ name: "Workbook", url: "https://example.com/w.pdf" }], freePreview: true }));
    const course = (await as(owner, (tx) => getCourse(tx, subAccountId, courseId)))!;
    expect(course.modules[0]!.lessons.map((l) => [l.title, l.freePreview])).toEqual([["Welcome", true], ["Your cycle", false]]);
    // A draft course shows nothing.
    expect(await server((tx) => studentCoursePreview(tx, subAccountId, contactId, courseId))).toBeNull();
    await as(owner, (tx) => updateCourse(tx, subAccountId, courseId, { title: "Conceive Naturally", description: "", coverImageUrl: "", status: "published" }));
  });

  it("a contact without the course sees only the free lessons", async () => {
    expect(await server((tx) => studentCourse(tx, subAccountId, contactId, courseId))).toBeNull();
    const list = await server((tx) => studentCoursePreview(tx, subAccountId, contactId, courseId));
    expect(list).toEqual({ lessons: [{ id: freeId, title: "Welcome", module_title: "Module 1" }], lesson: null });
    const open = await server((tx) => studentCoursePreview(tx, subAccountId, contactId, courseId, freeId));
    expect(open?.lesson).toEqual({ id: freeId, title: "Welcome", video_url: "https://youtu.be/abc123", body: "Start here", attachments: [{ name: "Workbook", url: "https://example.com/w.pdf" }] });
    // A paid lesson, a made-up id or another account's contact opens nothing.
    expect((await server((tx) => studentCoursePreview(tx, subAccountId, contactId, courseId, paidId)))?.lesson).toBeNull();
    expect((await server((tx) => studentCoursePreview(tx, subAccountId, contactId, courseId, "nope")))?.lesson).toBeNull();
    expect(await server((tx) => studentCoursePreview(tx, otherSub, contactId, courseId, freeId))).toBeNull();
    // Turning it off hides it again.
    await as(owner, (tx) => updateLesson(tx, subAccountId, freeId, { title: "Welcome", videoUrl: "", body: "", attachments: [], freePreview: false }));
    expect(await server((tx) => studentCoursePreview(tx, subAccountId, contactId, courseId))).toEqual({ lessons: [], lesson: null });
  });
});
