import { withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addMemberByEmail,
  createAgency,
  createCommunity,
  createCourse,
  createSubAccount,
  getCourse,
  groupCourseRuleText,
  listCourseGroups,
  makeCoursePrivate,
  setCourseUnlockLevel,
  setGroupCourse,
  updateCourse,
} from "../src";

// "Who gets this course" in one place (docs/COURSES.md "Who gets a course"; Courses & Community 6e).
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let courseId: string;
let groupId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clay Studio" }));
  courseId = await as((tx) => createCourse(tx, scope(), "Glazing"));
  await as((tx) => updateCourse(tx, subAccountId, courseId, { title: "Glazing", description: "", coverImageUrl: "", status: "published" }));
  groupId = await as((tx) => createCommunity(tx, scope(), "Cohort A"));
  await t.admin.execute(sql`update communities set kind = 'group', status = 'published' where id = ${groupId}`);
  await as((tx) => addMemberByEmail(tx, scope(), groupId, { email: "meera@example.com", name: "Meera" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("who gets a course", () => {
  it("a group gives it days after joining or on a date, with the right checks", async () => {
    await expect(as((tx) => setGroupCourse(tx, scope(), { communityId: groupId, courseId, mode: "after_days" }))).rejects.toThrow("Enter how many days after joining the group (1 to 365).");
    await expect(as((tx) => setGroupCourse(tx, scope(), { communityId: groupId, courseId, mode: "on_date" }))).rejects.toThrow("Pick the date the course opens.");
    await as((tx) => setGroupCourse(tx, scope(), { communityId: groupId, courseId, mode: "after_days", afterDays: 7 }));
    let [g] = await as((tx) => listCourseGroups(tx, courseId));
    expect(g).toMatchObject({ mode: "included", rule: "after_days", afterDays: 7, opensOn: null });
    expect(groupCourseRuleText(g!)).toBe("Everyone in the group, 7 days after joining");
    // Meera joined today: not yet.
    const [e] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from course_enrollments where course_id = ${courseId}`);
    expect(e!.n).toBe(0);

    await as((tx) => setGroupCourse(tx, scope(), { communityId: groupId, courseId, mode: "on_date", opensOn: "2030-02-03", afterDays: 7 }));
    [g] = await as((tx) => listCourseGroups(tx, courseId));
    expect(g).toMatchObject({ rule: "on_date", afterDays: null, opensOn: "2030-02-03" });
    expect(groupCourseRuleText(g!)).toBe("Everyone in the group, from 3 Feb 2030");

    await as((tx) => setGroupCourse(tx, scope(), { communityId: groupId, courseId, mode: "included" }));
    [g] = await as((tx) => listCourseGroups(tx, courseId));
    expect(g).toMatchObject({ rule: "included", afterDays: null, opensOn: null });
    const [given] = await t.admin.execute<{ source: string; status: string }>(sql`select source, status from course_enrollments where course_id = ${courseId}`);
    expect(given).toEqual({ source: "group", status: "active" });
  });

  it("the level is set on its own, and Make private clears groups and level", async () => {
    await as((tx) => setCourseUnlockLevel(tx, subAccountId, courseId, 4));
    expect((await as((tx) => getCourse(tx, subAccountId, courseId)))!.unlockLevel).toBe(4);
    await expect(as((tx) => setCourseUnlockLevel(tx, subAccountId, courseId, 21))).rejects.toThrow();

    await as((tx) => makeCoursePrivate(tx, subAccountId, courseId));
    expect(await as((tx) => listCourseGroups(tx, courseId))).toEqual([]);
    expect((await as((tx) => getCourse(tx, subAccountId, courseId)))!.unlockLevel).toBeNull();
    // What only the group gave is gone.
    const [after] = await t.admin.execute<{ status: string }>(sql`select status from course_enrollments where course_id = ${courseId}`);
    expect(after!.status).toBe("revoked");
  });
});
