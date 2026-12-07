import { withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addContactToCommunity,
  contactCommunities,
  contactCourses,
  createAgency,
  createCommunity,
  createContact,
  createCourse,
  createSubAccount,
  enrollContact,
  setEnrollmentStatus,
  setMemberStatus,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("contact page: courses and communities", () => {
  it("gives, removes and gives back course and community access for one contact", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const { id: contactId } = await as(owner, (tx) => createContact(tx, scope, { firstName: "Asha", email: "asha@example.com" }));
    const courseId = await as(owner, (tx) => createCourse(tx, scope, "Conceive Naturally"));
    const communityId = await as(owner, (tx) => createCommunity(tx, scope, "Mums Circle"));

    expect(await as(owner, (tx) => contactCourses(tx, subAccountId, contactId))).toEqual([]);
    await as(owner, (tx) => enrollContact(tx, scope, courseId, contactId));
    await as(owner, (tx) => addContactToCommunity(tx, scope, communityId, contactId));

    const [course] = await as(owner, (tx) => contactCourses(tx, subAccountId, contactId));
    expect(course).toMatchObject({ courseId, title: "Conceive Naturally", status: "active", source: "manual", completed: 0, lessons: 0 });
    const [member] = await as(owner, (tx) => contactCommunities(tx, subAccountId, contactId));
    expect(member).toMatchObject({ communityId, name: "Mums Circle", status: "active" });

    await as(owner, (tx) => setEnrollmentStatus(tx, subAccountId, course!.enrollmentId, "revoked"));
    await as(owner, (tx) => setMemberStatus(tx, subAccountId, member!.memberId, "removed"));
    expect((await as(owner, (tx) => contactCourses(tx, subAccountId, contactId)))[0]).toMatchObject({ status: "revoked" });
    expect((await as(owner, (tx) => contactCommunities(tx, subAccountId, contactId)))[0]).toMatchObject({ status: "removed" });

    // Giving it again reuses the same row (progress is kept), and adding back works the same way.
    await as(owner, (tx) => enrollContact(tx, scope, courseId, contactId));
    await as(owner, (tx) => addContactToCommunity(tx, scope, communityId, contactId));
    const again = await as(owner, (tx) => contactCourses(tx, subAccountId, contactId));
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ enrollmentId: course!.enrollmentId, status: "active" });
    expect((await as(owner, (tx) => contactCommunities(tx, subAccountId, contactId)))[0]).toMatchObject({ memberId: member!.memberId, status: "active" });
  });

  it("refuses a course, community or contact from another account", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const otherScope = { agencyId, subAccountId: otherSub, userId: owner };
    const { id: contactId } = await as(owner, (tx) => createContact(tx, scope, { firstName: "Meera" }));
    const { id: strangerId } = await as(owner, (tx) => createContact(tx, otherScope, { firstName: "Stranger" }));
    const otherCourse = await as(owner, (tx) => createCourse(tx, otherScope, "Not here"));
    const otherCommunity = await as(owner, (tx) => createCommunity(tx, otherScope, "Not here"));
    const courseId = await as(owner, (tx) => createCourse(tx, scope, "Here"));

    await expect(as(owner, (tx) => enrollContact(tx, scope, otherCourse, contactId))).rejects.toThrow("Pick a course and contact from this account.");
    await expect(as(owner, (tx) => addContactToCommunity(tx, scope, otherCommunity, contactId))).rejects.toThrow("Pick a community and contact from this account.");
    await expect(as(owner, (tx) => enrollContact(tx, scope, courseId, strangerId))).rejects.toThrow("isn't one of yours");
    await expect(as(owner, (tx) => enrollContact(tx, scope, "nope", contactId))).rejects.toThrow("Pick a course");
  });
});
