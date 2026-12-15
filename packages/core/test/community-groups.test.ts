import { withService, withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addMemberByEmail,
  communityFeed,
  connectPaymentAccount,
  createAgency,
  createCommunity,
  createCourse,
  createCourseGroup,
  createMemberPost,
  createProduct,
  createSubAccount,
  deleteCommunity,
  enrollByEmail,
  ensureGeneralCommunity,
  ensurePortalCommunity,
  getCommunity,
  getCourse,
  linkGroupToCourse,
  listCommunities,
  listStudents,
  portalTarget,
  setEnrollmentStatus,
  studentCommunities,
  studentSpace,
  updateCommunity,
  updateCourse,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const publish = (courseId: string, title: string) => as((tx) => updateCourse(tx, subAccountId, courseId, { title, description: "", coverImageUrl: "", status: "published" }));
const member = async (communityId: string, contactId: string) =>
  (await t.admin.execute<{ status: string; source: string }>(sql`select status, source from community_members where community_id = ${communityId} and contact_id = ${contactId}`))[0];

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  otherSub = await as((tx) => createSubAccount(tx, { agencyId, name: "Other client" }));
  await as((tx) => connectPaymentAccount(tx, scope(), { provider: "razorpay", publicKey: "rzp_test_abc123", secret: "secret_value_1", webhookSecret: "whsec_rzp" }, async () => {}));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("community groups and courses", () => {
  it("a new course gets its own group and the account a general community", async () => {
    const courseId = await as((tx) => createCourse(tx, scope(), "Conceive Naturally"));
    const list = await as((tx) => listCommunities(tx, subAccountId));
    expect(list.map((c) => [c.name, c.kind, c.status, c.courseTitle])).toEqual([
      ["Community", "general", "published", null],
      ["Conceive Naturally", "group", "published", "Conceive Naturally"],
    ]);
    const general = (await as((tx) => getCommunity(tx, subAccountId, list[0]!.id)))!;
    expect(general.channels.map((c) => [c.name, c.teamOnly])).toEqual([["Announcements", true], ["General", false], ["Wins", false]]);
    const group = (await as((tx) => getCommunity(tx, subAccountId, list[1]!.id)))!;
    expect(group.channels.map((c) => c.name)).toEqual(["Discussion"]);
    expect((await as((tx) => getCourse(tx, subAccountId, courseId)))!.group).toMatchObject({ id: group.id, name: "Conceive Naturally" });
    // The group is live but its course is still a draft, so members added to it can't sign in yet: the team is told.
    expect((await as((tx) => portalTarget(tx, subAccountId, { communityId: group.id })))!.problem).toMatch(/group of the course "Conceive Naturally", which is a draft/);
    expect(await as((tx) => portalTarget(tx, subAccountId, { communityId: general.id }))).toEqual({ name: "Community", problem: null, portalId: subAccountId });

    // Renaming the course renames its group (unless the team renamed the group themselves).
    await publish(courseId, "Conceive Naturally 2.0");
    expect((await as((tx) => portalTarget(tx, subAccountId, { communityId: group.id })))!.problem).toBeNull();
    expect((await as((tx) => getCommunity(tx, subAccountId, group.id)))!.name).toBe("Conceive Naturally 2.0");
    await as((tx) => updateCommunity(tx, subAccountId, group.id, { name: "Conceivers' lounge", description: "", status: "published" }));
    await publish(courseId, "Conceive Naturally 3.0");
    expect((await as((tx) => getCommunity(tx, subAccountId, group.id)))!.name).toBe("Conceivers' lounge");

    // Making it again changes nothing; the main community can't be deleted.
    expect(await as((tx) => ensureGeneralCommunity(tx, { agencyId, subAccountId }))).toBe(general.id);
    expect(await server((tx) => ensurePortalCommunity(tx, subAccountId))).toBe(general.id);
    await expect(as((tx) => deleteCommunity(tx, subAccountId, general.id))).rejects.toThrow("can't be deleted");
    await expect(as((tx) => linkGroupToCourse(tx, subAccountId, general.id, courseId))).rejects.toThrow("can't belong to a course");
    await expect(as((tx) => createCourseGroup(tx, scope(), courseId))).rejects.toThrow("already has a group");
  });

  it("enrolling gives the course group and the general community; revoking takes them away", async () => {
    const courseId = await as((tx) => createCourse(tx, scope(), "Fertility diet"));
    await publish(courseId, "Fertility diet");
    const groupId = (await as((tx) => getCourse(tx, subAccountId, courseId)))!.group!.id;
    const generalId = (await as((tx) => ensureGeneralCommunity(tx, { agencyId, subAccountId })))!;
    const product = await as((tx) =>
      createProduct(tx, { agencyId, subAccountId }, { name: "Fertility diet course", description: null, price: 1999, currency: "INR", provider: "razorpay", tags: [], successMessage: null, redirectUrl: null, courseId }),
    );

    // Someone with nothing yet: everything is locked, with the course's product to buy.
    const priya = (await t.admin.execute<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, email, first_name) values (${agencyId}, ${subAccountId}, 'priya@example.com', 'Priya') returning id`))[0]!.id;
    let space = await server((tx) => studentSpace(tx, subAccountId, priya));
    expect(space.general).toMatchObject({ id: generalId, access: false });
    const lockedGroup = space.groups.find((g) => g.id === groupId)!;
    expect(lockedGroup).toMatchObject({ access: false, course_id: courseId });
    expect(lockedGroup.offers).toEqual([expect.objectContaining({ product_id: product, amount: 199900, currency: "INR", billing: "one_time" })]);
    expect(space.courses.find((c) => c.id === courseId)).toMatchObject({ access: false, group_id: groupId, offers: [expect.objectContaining({ product_id: product })] });
    expect(await server((tx) => communityFeed(tx, subAccountId, priya, groupId, null))).toBeNull();
    expect(await server((tx) => communityFeed(tx, subAccountId, priya, generalId, null))).toBeNull();

    // Enrolled by the team: the group and the general community open.
    const asha = await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "asha@example.com", name: "Asha Iyer" }));
    expect(await member(groupId, asha)).toEqual({ status: "active", source: "course" });
    space = await server((tx) => studentSpace(tx, subAccountId, asha));
    expect(space.general).toMatchObject({ access: true });
    expect(space.groups.find((g) => g.id === groupId)).toMatchObject({ access: true, offers: [] });
    expect(space.courses.find((c) => c.id === courseId)).toMatchObject({ access: true, offers: [] });
    expect((await server((tx) => studentCommunities(tx, subAccountId, asha))).map((c) => c.kind)).toEqual(["general", "group"]);
    const feed = (await server((tx) => communityFeed(tx, subAccountId, asha, generalId, null)))!;
    const generalChannel = feed.channels.find((c) => c.name === "General")!;
    await server((tx) => createMemberPost(tx, subAccountId, asha, { channelId: generalChannel.id, title: "", body: "Hello from week 1" }));
    expect((await server((tx) => communityFeed(tx, subAccountId, asha, generalId, null)))!.posts).toHaveLength(1);

    // Paying for the product does the same.
    await t.admin.execute(sql`insert into orders (id, agency_id, sub_account_id, product_id, product_name, provider, provider_ref, amount, currency, contact_id)
      values (gen_random_uuid(), ${agencyId}, ${subAccountId}, ${product}, 'Fertility diet course', 'razorpay', 'plink_g1', 199900, 'INR', ${priya})`);
    await t.admin.execute(sql`update orders set status = 'paid' where provider_ref = 'plink_g1'`);
    expect(await member(groupId, priya)).toMatchObject({ status: "active" });
    expect((await server((tx) => studentSpace(tx, subAccountId, priya))).general).toMatchObject({ access: true });

    // Revoking the course takes the group away, and the general community (no other access left).
    const enrollment = (await as((tx) => listStudents(tx, courseId))).find((s) => s.contactId === asha)!;
    await as((tx) => setEnrollmentStatus(tx, subAccountId, enrollment.id, "revoked"));
    expect(await member(groupId, asha)).toEqual({ status: "removed", source: "course" });
    space = await server((tx) => studentSpace(tx, subAccountId, asha));
    expect(space.general).toMatchObject({ access: false });
    expect(space.groups.find((g) => g.id === groupId)).toMatchObject({ access: false });
    expect(await server((tx) => communityFeed(tx, subAccountId, asha, groupId, null))).toBeNull();
    await expect(server((tx) => createMemberPost(tx, subAccountId, asha, { channelId: generalChannel.id, title: "", body: "Still here?" }))).rejects.toThrow("can't post");

    // Re-enrolling brings it back.
    await as((tx) => setEnrollmentStatus(tx, subAccountId, enrollment.id, "active"));
    expect(await member(groupId, asha)).toMatchObject({ status: "active" });
  });

  it("people the team added to a course group by hand keep it when the course is revoked", async () => {
    const courseId = await as((tx) => createCourse(tx, scope(), "Mindset"));
    const groupId = (await as((tx) => getCourse(tx, subAccountId, courseId)))!.group!.id;
    const coach = await as((tx) => addMemberByEmail(tx, scope(), groupId, { email: "coach@example.com", name: "Coach" }));
    await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "coach@example.com" }));
    const enrollment = (await as((tx) => listStudents(tx, courseId))).find((s) => s.contactId === coach)!;
    await as((tx) => setEnrollmentStatus(tx, subAccountId, enrollment.id, "revoked"));
    expect(await member(groupId, coach)).toEqual({ status: "active", source: "manual" });
  });

  it("groups can be linked to a course (its students join) and unlinked; a course can get a new group", async () => {
    const courseId = await as((tx) => createCourse(tx, scope(), "Yoga for fertility"));
    const oldGroup = (await as((tx) => getCourse(tx, subAccountId, courseId)))!.group!.id;
    const student = await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "meera@example.com" }));
    const circle = await as((tx) => createCommunity(tx, scope(), "Yoga circle"));

    await expect(as((tx) => linkGroupToCourse(tx, subAccountId, circle, courseId))).rejects.toThrow("already has a group");
    await as((tx) => linkGroupToCourse(tx, subAccountId, oldGroup, null));
    await as((tx) => linkGroupToCourse(tx, subAccountId, circle, courseId));
    expect(await member(circle, student)).toEqual({ status: "active", source: "course" });
    expect((await as((tx) => getCourse(tx, subAccountId, courseId)))!.group!.id).toBe(circle);
    // The unlinked group keeps its members.
    expect(await member(oldGroup, student)).toMatchObject({ status: "active" });

    await as((tx) => linkGroupToCourse(tx, subAccountId, circle, null));
    const fresh = await as((tx) => createCourseGroup(tx, scope(), courseId));
    expect(await member(fresh, student)).toEqual({ status: "active", source: "course" });

    // Deleting the course keeps its group, unlinked.
    await t.admin.execute(sql`delete from courses where id = ${courseId}`);
    expect((await as((tx) => getCommunity(tx, subAccountId, fresh)))!.courseId).toBeNull();
  });

  it("a course's group opens with the course: nothing shows (or signs in) while the course is a draft", async () => {
    const courseId = await as((tx) => createCourse(tx, scope(), "Coming soon"));
    const groupId = (await as((tx) => getCourse(tx, subAccountId, courseId)))!.group!.id;
    const insider = await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "in@example.com" }));
    expect(await member(groupId, insider)).toMatchObject({ status: "active" });
    let space = await server((tx) => studentSpace(tx, subAccountId, insider));
    expect(space.groups.map((g) => g.id)).not.toContain(groupId);
    expect(space.courses.map((c) => c.id)).not.toContain(courseId);
    expect(space.general).toMatchObject({ access: false });
    expect(await server((tx) => communityFeed(tx, subAccountId, insider, groupId, null))).toBeNull();
    expect(await t.admin.execute(sql`select * from app.student_lookup(${subAccountId}, 'in@example.com')`)).toHaveLength(0);

    await publish(courseId, "Coming soon");
    space = await server((tx) => studentSpace(tx, subAccountId, insider));
    expect(space.groups.find((g) => g.id === groupId)).toMatchObject({ access: true });
    expect(space.general).toMatchObject({ access: true });
    expect(await t.admin.execute(sql`select * from app.student_lookup(${subAccountId}, 'in@example.com')`)).toHaveLength(1);
  });

  it("row-level security: other accounts and portal-less callers see nothing", async () => {
    const stranger = await t.createUser("stranger@example.com");
    const strangerAgency = await withUser(t.admin, { sub: stranger }, (tx) => createAgency(tx, { name: "Else", slug: "else" }));
    expect(strangerAgency).toBeTruthy();
    expect(await withUser(t.admin, { sub: stranger }, (tx) => listCommunities(tx, subAccountId))).toEqual([]);
    const groupId = (await as((tx) => listCommunities(tx, subAccountId))).find((c) => c.kind === "group")!.id;
    await expect(withUser(t.admin, { sub: stranger }, (tx) => linkGroupToCourse(tx, subAccountId, groupId, null))).rejects.toThrow("Group not found");
    expect(await withUser(t.admin, { sub: stranger }, (tx) => ensureGeneralCommunity(tx, { agencyId, subAccountId: otherSub }))).toBeNull();
    // The portal functions are for the server only.
    for (const fn of ["app.student_space", "app.ensure_general_community"]) {
      const call = fn === "app.student_space" ? sql`select ${sql.raw(fn)}(${subAccountId}::uuid, ${subAccountId}::uuid)` : sql`select ${sql.raw(fn)}(${subAccountId}::uuid)`;
      const error = await withUser(t.admin, { sub: owner }, (tx) => tx.execute(call)).catch((e: unknown) => e);
      expect((error as { cause?: { code?: string } }).cause?.code).toBe("42501");
    }
  });
});
