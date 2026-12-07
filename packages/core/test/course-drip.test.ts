import { withService, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { addLesson, addModule, createAgency, createCourse, createSubAccount, enrollByEmail, getCourse, setLessonDone, studentCourse, studentLesson, updateCourse, updateModule } from "../src";

// Drip on a date and lessons in order (GHL memberships' drip by date and lesson lock).
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let courseId: string;
let contactId: string;
let m1: string;
let m2: string;
let a: string;
let b: string;
let c: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const outline = async () => (await server((tx) => studentCourse(tx, subAccountId, contactId, courseId)))!;
const open = async () => (await outline()).modules.flatMap((m) => m.lessons.map((l) => [l.id, l.open]));
const details = { title: "Conceive Naturally", description: "", coverImageUrl: "", status: "published" as const };

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  const scope = { agencyId, subAccountId, userId: owner };
  courseId = await as(owner, (tx) => createCourse(tx, scope, "Conceive Naturally"));
  await as(owner, (tx) => addModule(tx, { agencyId, subAccountId }, courseId, "Week 2"));
  const course = (await as(owner, (tx) => getCourse(tx, subAccountId, courseId)))!;
  [m1, m2] = [course.modules[0]!.id, course.modules[1]!.id];
  a = await as(owner, (tx) => addLesson(tx, { agencyId, subAccountId }, courseId, m1, "A"));
  b = await as(owner, (tx) => addLesson(tx, { agencyId, subAccountId }, courseId, m1, "B"));
  c = await as(owner, (tx) => addLesson(tx, { agencyId, subAccountId }, courseId, m2, "C"));
  await as(owner, (tx) => updateCourse(tx, subAccountId, courseId, details));
  contactId = await as(owner, (tx) => enrollByEmail(tx, scope, courseId, { email: "priya@example.com", name: "Priya Shah" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("Course drip", () => {
  it("a module with a date opens on that date, whenever the student enrolled", async () => {
    await expect(as(owner, (tx) => updateModule(tx, subAccountId, m2, { title: "Week 2", dripDays: 0, dripOn: "2099-02-30" }))).rejects.toThrow("Pick a date");
    await as(owner, (tx) => updateModule(tx, subAccountId, m2, { title: "Week 2", dripDays: 0, dripOn: "2099-01-01" }));
    const week2 = (await outline()).modules[1]!;
    expect(week2).toMatchObject({ unlocked: false, lessons: [{ id: c, open: false }] });
    expect(new Date(week2.unlock_at).toISOString()).toBe("2098-12-31T18:30:00.000Z"); // midnight in India
    expect(await server((tx) => studentLesson(tx, subAccountId, contactId, c))).toBeNull();
    // A past date opens it even with days still to wait; leaving the date out keeps it.
    await as(owner, (tx) => updateModule(tx, subAccountId, m2, { title: "Week 2", dripDays: 30, dripOn: "2020-01-01" }));
    await as(owner, (tx) => updateModule(tx, subAccountId, m2, { title: "Week 2", dripDays: 30 }));
    expect((await outline()).modules[1]!.unlocked).toBe(true);
    expect((await server((tx) => studentLesson(tx, subAccountId, contactId, c)))?.id).toBe(c);
    // Clearing the date goes back to the days.
    await as(owner, (tx) => updateModule(tx, subAccountId, m2, { title: "Week 2", dripDays: 30, dripOn: null }));
    expect((await outline()).modules[1]!.unlocked).toBe(false);
    await as(owner, (tx) => updateModule(tx, subAccountId, m2, { title: "Week 2", dripDays: 0 }));
  });

  it("with lessons in order, each lesson opens once the ones before it are complete", async () => {
    expect(await open()).toEqual([[a, true], [b, true], [c, true]]);
    await as(owner, (tx) => updateCourse(tx, subAccountId, courseId, { ...details, lessonsInOrder: true }));
    expect((await outline()).lessons_in_order).toBe(true);
    expect(await open()).toEqual([[a, true], [b, false], [c, false]]);
    expect(await server((tx) => studentLesson(tx, subAccountId, contactId, b))).toBeNull();
    expect(await server((tx) => setLessonDone(tx, subAccountId, contactId, b, true))).toBe(false);

    expect(await server((tx) => setLessonDone(tx, subAccountId, contactId, a, true))).toBe(true);
    expect(await open()).toEqual([[a, true], [b, true], [c, false]]);
    expect(await server((tx) => setLessonDone(tx, subAccountId, contactId, b, true))).toBe(true);
    expect(await open()).toEqual([[a, true], [b, true], [c, true]]);
    // Un-completing an earlier lesson closes the later ones again; turning the setting off opens everything.
    expect(await server((tx) => setLessonDone(tx, subAccountId, contactId, a, false))).toBe(true);
    expect(await open()).toEqual([[a, true], [b, false], [c, false]]);
    await as(owner, (tx) => updateCourse(tx, subAccountId, courseId, { ...details, lessonsInOrder: false }));
    expect(await open()).toEqual([[a, true], [b, true], [c, true]]);
  });
});
