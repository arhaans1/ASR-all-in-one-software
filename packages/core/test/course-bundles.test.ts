import { courseEnrollments, withService, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createCourse, createSubAccount, deleteCourse, enrollByEmail, getCourse, listCourses, setBundleCourses, setEnrollmentStatus, studentBundles, studentCourse, updateCourse } from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const publish = (id: string, title: string) => as(owner, (tx) => updateCourse(tx, subAccountId, id, { title, description: "", coverImageUrl: "", status: "published" }));

async function access(contactId: string) {
  const rows = await t.admin.select({ courseId: courseEnrollments.courseId, status: courseEnrollments.status, source: courseEnrollments.source }).from(courseEnrollments).where(eq(courseEnrollments.contactId, contactId));
  return Object.fromEntries(rows.map((r) => [r.courseId, `${r.status}:${r.source}`]));
}
const enrollmentId = async (courseId: string, contactId: string) =>
  (await t.admin.select({ id: courseEnrollments.id }).from(courseEnrollments).where(and(eq(courseEnrollments.courseId, courseId), eq(courseEnrollments.contactId, contactId))))[0]!.id;

let bundle: string;
let other: string;
let a: string;
let b: string;
let c: string;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  const scope = { agencyId, subAccountId, userId: owner };
  [bundle, other, a, b, c] = [
    await as(owner, (tx) => createCourse(tx, scope, "Everything")),
    await as(owner, (tx) => createCourse(tx, scope, "Starter pack")),
    await as(owner, (tx) => createCourse(tx, scope, "Fertility food")),
    await as(owner, (tx) => createCourse(tx, scope, "Yoga")),
    await as(owner, (tx) => createCourse(tx, scope, "Sleep")),
  ];
  for (const [id, title] of [[bundle, "Everything"], [other, "Starter pack"], [a, "Fertility food"], [b, "Yoga"]] as const) await publish(id, title);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("course bundles", () => {
  it("give and take away the included courses with the bundle, keeping access the student has another way", async () => {
    const scope = { agencyId, subAccountId };
    await as(owner, (tx) => setBundleCourses(tx, scope, bundle, [a, b, c, bundle]));
    const course = (await as(owner, (tx) => getCourse(tx, subAccountId, bundle)))!;
    expect(course.bundleCourseIds).toEqual([a, b, c]);
    expect((await as(owner, (tx) => getCourse(tx, subAccountId, a)))!.inBundles).toEqual([bundle]);
    expect((await as(owner, (tx) => listCourses(tx, subAccountId))).find((x) => x.id === bundle)?.bundleCourses).toBe(3);
    // Portal: published bundles and their published courses only (Sleep is a draft).
    expect(await server((tx) => studentBundles(tx, subAccountId))).toEqual({ [bundle]: [a, b] });

    // Getting the bundle (any way) gives every included course.
    const priya = await as(owner, (tx) => enrollByEmail(tx, { ...scope, userId: owner }, bundle, { email: "priya@example.com", name: "Priya" }));
    expect(await access(priya)).toEqual({ [bundle]: "active:manual", [a]: "active:bundle", [b]: "active:bundle", [c]: "active:bundle" });
    expect(await server((tx) => studentCourse(tx, subAccountId, priya, a))).not.toBeNull();

    // She buys Yoga on its own, and the team adds Fertility food directly: those stay when the bundle goes.
    await t.admin.execute(sql`select app.grant_course(${b}, ${priya}, 'payment')`);
    await as(owner, (tx) => enrollByEmail(tx, { ...scope, userId: owner }, a, { email: "priya@example.com" }));
    expect(await access(priya)).toMatchObject({ [a]: "active:manual", [b]: "active:payment", [c]: "active:bundle" });

    // A second bundle with Sleep keeps Sleep too.
    await as(owner, (tx) => setBundleCourses(tx, scope, other, [c]));
    await as(owner, (tx) => enrollByEmail(tx, { ...scope, userId: owner }, other, { email: "priya@example.com" }));

    await as(owner, async (tx) => setEnrollmentStatus(tx, subAccountId, await enrollmentId(bundle, priya), "revoked"));
    expect(await access(priya)).toMatchObject({ [bundle]: "revoked:manual", [a]: "active:manual", [b]: "active:payment", [c]: "active:bundle" });

    // Losing the second bundle too takes Sleep away; getting the big bundle back restores it.
    await as(owner, async (tx) => setEnrollmentStatus(tx, subAccountId, await enrollmentId(other, priya), "revoked"));
    expect((await access(priya))[c]).toBe("revoked:bundle");
    await as(owner, async (tx) => setEnrollmentStatus(tx, subAccountId, await enrollmentId(bundle, priya), "active"));
    expect((await access(priya))[c]).toBe("active:bundle");
  });

  it("give added courses to the bundle's students and take removed ones from those who had them only through it", async () => {
    const scope = { agencyId, subAccountId };
    const ravi = await as(owner, (tx) => enrollByEmail(tx, { ...scope, userId: owner }, bundle, { email: "ravi@example.com", name: "Ravi" }));
    expect((await access(ravi))[c]).toBe("active:bundle");

    await as(owner, (tx) => setBundleCourses(tx, scope, bundle, [b, a]));
    expect((await access(ravi))[c]).toBe("revoked:bundle");
    expect((await as(owner, (tx) => getCourse(tx, subAccountId, bundle)))!.bundleCourseIds).toEqual([b, a]);

    await as(owner, (tx) => setBundleCourses(tx, scope, bundle, [b, a, c]));
    expect((await access(ravi))[c]).toBe("active:bundle");

    // Removing everything makes it a normal course again; students keep the bundle course itself.
    await as(owner, (tx) => setBundleCourses(tx, scope, bundle, []));
    expect(await access(ravi)).toEqual({ [bundle]: "active:manual", [a]: "revoked:bundle", [b]: "revoked:bundle", [c]: "revoked:bundle" });
    await as(owner, (tx) => setBundleCourses(tx, scope, bundle, [a, b, c]));
  });

  it("can't be nested", async () => {
    const scope = { agencyId, subAccountId };
    // "Starter pack" is a bundle (with Sleep): it can't go into another bundle, and Sleep can't become one.
    await expect(as(owner, (tx) => setBundleCourses(tx, scope, bundle, [a, other]))).rejects.toThrow(/can't include another bundle/);
    await expect(as(owner, (tx) => setBundleCourses(tx, scope, c, [a]))).rejects.toThrow(/can't include another bundle/);
    expect((await as(owner, (tx) => getCourse(tx, subAccountId, bundle)))!.bundleCourseIds).toEqual([a, b, c]);
  });

  it("deleted outright leave students the courses they have", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const asha = await as(owner, (tx) => enrollByEmail(tx, scope, other, { email: "asha@example.com" }));
    expect((await access(asha))[c]).toBe("active:bundle");
    await as(owner, (tx) => deleteCourse(tx, subAccountId, other));
    expect(await access(asha)).toEqual({ [c]: "active:bundle" });
  });
});
