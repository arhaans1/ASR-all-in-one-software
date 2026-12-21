import { contacts, courseEnrollments, withService, withUser, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addLesson,
  courseProgress,
  createAgency,
  createCourse,
  createSubAccount,
  enrollByEmail,
  getCourse,
  setEnrollmentStatus,
  setLessonDone,
  studentCourse,
  studentLevelUnlocks,
  studentUnlockCourse,
  updateCourse,
} from "../src";

// Unlock at a level (docs/COURSES.md "Unlock at a level"): members open a course themselves once their community level gets there.
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let starterId: string;
let vipId: string;
let contactId: string;
const lessons: string[] = [];
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const publish = (id: string, title: string, unlockLevel?: number | null) =>
  as(owner, (tx) => updateCourse(tx, subAccountId, id, { title, description: "", coverImageUrl: "", status: "published", unlockLevel }));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  const scope = { agencyId, subAccountId, userId: owner };
  starterId = await as(owner, (tx) => createCourse(tx, scope, "Starter"));
  const starter = (await as(owner, (tx) => getCourse(tx, subAccountId, starterId)))!;
  for (let i = 1; i <= 5; i++) lessons.push(await as(owner, (tx) => addLesson(tx, { agencyId, subAccountId }, starterId, starter.modules[0]!.id, `Lesson ${i}`)));
  await publish(starterId, "Starter");
  vipId = await as(owner, (tx) => createCourse(tx, scope, "VIP masterclass"));
  contactId = await as(owner, (tx) => enrollByEmail(tx, scope, starterId, { email: "priya@example.com", name: "Priya" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("Unlock at a level", () => {
  it("is a level from 2 to 20 on the course", async () => {
    await expect(publish(vipId, "VIP masterclass", 1)).rejects.toThrow("Pick a level from 2 to 20");
    await expect(publish(vipId, "VIP masterclass", 21)).rejects.toThrow("Pick a level from 2 to 20");
    await publish(vipId, "VIP masterclass", 2);
    expect((await as(owner, (tx) => getCourse(tx, subAccountId, vipId)))!.unlockLevel).toBe(2);
  });

  it("opens once the member reaches the level, and only then", async () => {
    expect(await server((tx) => studentLevelUnlocks(tx, subAccountId, contactId))).toEqual({ points: 0, level: 1, courses: { [vipId]: 2 } });
    expect(await server((tx) => studentUnlockCourse(tx, subAccountId, contactId, vipId))).toBe("level");
    // Five finished lessons are five points, and finishing their module and course 3 and 10 more: level 2.
    for (const l of lessons) await server((tx) => setLessonDone(tx, subAccountId, contactId, l, true));
    expect(await server((tx) => studentLevelUnlocks(tx, subAccountId, contactId))).toEqual({ points: 18, level: 2, courses: { [vipId]: 2 } });
    expect(await server((tx) => studentUnlockCourse(tx, subAccountId, contactId, vipId))).toBe("unlocked");
    expect((await server((tx) => studentCourse(tx, subAccountId, contactId, vipId)))?.title).toBe("VIP masterclass");
    const [e] = await t.admin.select().from(courseEnrollments).where(and(eq(courseEnrollments.courseId, vipId), eq(courseEnrollments.contactId, contactId)));
    expect(e).toMatchObject({ status: "active", source: "level" });
    expect((await server((tx) => studentLevelUnlocks(tx, subAccountId, contactId)))?.courses).toEqual({});
    expect(await server((tx) => studentUnlockCourse(tx, subAccountId, contactId, vipId))).toBe("unlocked");

    // Access the team removes stays removed.
    await as(owner, (tx) => setEnrollmentStatus(tx, subAccountId, e!.id, "revoked"));
    expect(await server((tx) => studentUnlockCourse(tx, subAccountId, contactId, vipId))).toBe("none");
    expect((await server((tx) => studentLevelUnlocks(tx, subAccountId, contactId)))?.courses).toEqual({});
  });

  it("does nothing for courses without a level, drafts, made-up ids or people without access", async () => {
    expect(await server((tx) => studentUnlockCourse(tx, subAccountId, contactId, starterId))).toBe("none");
    const scope = { agencyId, subAccountId, userId: owner };
    const plainId = await as(owner, (tx) => createCourse(tx, scope, "Plain"));
    await publish(plainId, "Plain");
    expect(await server((tx) => studentUnlockCourse(tx, subAccountId, contactId, plainId))).toBe("none");
    const draftId = await as(owner, (tx) => createCourse(tx, scope, "Draft"));
    await as(owner, (tx) => updateCourse(tx, subAccountId, draftId, { title: "Draft", description: "", coverImageUrl: "", status: "draft", unlockLevel: 2 }));
    expect(await server((tx) => studentUnlockCourse(tx, subAccountId, contactId, draftId))).toBe("none");
    expect(await server((tx) => studentUnlockCourse(tx, subAccountId, contactId, "nope"))).toBe("none");
    // Turning it off (null) takes it out of the list.
    await publish(vipId, "VIP masterclass", null);
    expect((await as(owner, (tx) => getCourse(tx, subAccountId, vipId)))!.unlockLevel).toBeNull();
    // A contact with nothing open in the portal.
    const [stranger] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Stranger" }).returning();
    const strangerId = stranger!.id;
    expect(await server((tx) => studentLevelUnlocks(tx, subAccountId, strangerId))).toBeNull();
  });
});

describe("Course progress", () => {
  it("counts students with access, started, finished, average progress and each lesson", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const second = await as(owner, (tx) => enrollByEmail(tx, scope, starterId, { email: "asha@example.com", name: "Asha" }));
    await server((tx) => setLessonDone(tx, subAccountId, second, lessons[0]!, true));
    await server((tx) => setLessonDone(tx, subAccountId, second, lessons[1]!, true));
    const third = await as(owner, (tx) => enrollByEmail(tx, scope, starterId, { email: "noor@example.com", name: "Noor" }));
    const p = await as(owner, (tx) => courseProgress(tx, starterId));
    expect(p).toMatchObject({ students: 3, started: 2, finished: 1 });
    expect(p.average).toBeCloseTo((1 + 0.4 + 0) / 3);
    expect(p.lessons.map((l) => [l.title, l.moduleTitle, l.done])).toEqual([
      ["Lesson 1", "Module 1", 2],
      ["Lesson 2", "Module 1", 2],
      ["Lesson 3", "Module 1", 1],
      ["Lesson 4", "Module 1", 1],
      ["Lesson 5", "Module 1", 1],
    ]);
    // Students whose access was removed don't count.
    const [e] = await t.admin.select().from(courseEnrollments).where(and(eq(courseEnrollments.courseId, starterId), eq(courseEnrollments.contactId, third)));
    await as(owner, (tx) => setEnrollmentStatus(tx, subAccountId, e!.id, "revoked"));
    expect(await as(owner, (tx) => courseProgress(tx, starterId))).toMatchObject({ students: 2, started: 2, finished: 1 });
  });
});
