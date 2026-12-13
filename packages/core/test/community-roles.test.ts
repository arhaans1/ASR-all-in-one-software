import { subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createCommunity,
  createCourse,
  createMemberPost,
  createSubAccount,
  enrollByEmail,
  getCommunity,
  getCourse,
  listCommunityRoles,
  listMembers,
  listPortalMembers,
  moderatorDecideJoin,
  moderatorDecidePost,
  moderatorDeletePost,
  moderatorPin,
  moderatorQueue,
  setCommunityRole,
  setJoinSettings,
  setPostApproval,
  studentCommunityRoles,
  studentJoinGroup,
  submitMemberPost,
  updateCourse,
  UserFacingError,
} from "../src";

// Roles and moderation (docs/COMMUNITY.md "Roles and moderation").
let t: TestDb;
let owner: string;
let helper: string;
let agencyId: string;
let subAccountId: string;
let courseGroupId: string;
let groupId: string;
let priya: string;
let ravi: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, user = owner) => withUser(t.admin, { sub: user }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const contactId = async (email: string) => (await t.admin.execute<{ id: string }>(sql`select id from contacts where email = ${email} and sub_account_id = ${subAccountId}`))[0]!.id;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  helper = await t.createUser("helper@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId: helper, role: "user", modules: ["community"] });
  const courseId = await as((tx) => createCourse(tx, scope(), "Bootcamp"));
  await as((tx) => updateCourse(tx, subAccountId, courseId, { title: "Bootcamp", description: "", coverImageUrl: "", status: "published" }));
  courseGroupId = (await as((tx) => getCourse(tx, subAccountId, courseId)))!.group!.id;
  groupId = await as((tx) => createCommunity(tx, scope(), "Accountability circle"));
  await t.admin.execute(sql`update communities set status = 'published' where id = ${groupId}`);
  await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "priya@example.com", name: "Priya Sharma" }));
  await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "ravi@example.com", name: "Ravi Kumar" }));
  priya = await contactId("priya@example.com");
  ravi = await contactId("ravi@example.com");
});

afterAll(async () => {
  await t?.cleanup();
});

describe("community roles", () => {
  it("the team makes a member a moderator of one group; staff without moderation can't", async () => {
    const helperCanModerate = (await t.admin.execute<{ r: boolean }>(sql`select app.user_can(${subAccountId}, ${helper}, 'community.moderate') as r`))[0]!.r;
    if (!helperCanModerate) {
      await expect(as((tx) => setCommunityRole(tx, scope(), courseGroupId, [ravi], "moderator"), helper)).rejects.toBeInstanceOf(UserFacingError);
    }
    expect(await as((tx) => setCommunityRole(tx, scope(), courseGroupId, [ravi], "moderator"))).toBe(1);
    const roles = await as((tx) => listCommunityRoles(tx, subAccountId, courseGroupId));
    expect(roles).toEqual([expect.objectContaining({ contactId: ravi, role: "moderator", name: "Ravi Kumar", team: false })]);
    expect((await as((tx) => listMembers(tx, courseGroupId))).find((m) => m.contactId === ravi)?.role).toBe("moderator");
    const people = await as((tx) => listPortalMembers(tx, subAccountId, { role: "moderator" }));
    expect(people.members.map((m) => m.contactId)).toEqual([ravi]);
    expect(people.members[0]!.roles).toEqual([{ communityId: courseGroupId, name: expect.any(String), role: "moderator" }]);
  });

  it("the portal shows the role and badges; the moderator pins and deletes members' posts", async () => {
    const r = await server((tx) => studentCommunityRoles(tx, subAccountId, ravi, courseGroupId));
    expect(r.me).toBe("moderator");
    expect(r.roles[ravi]).toBe("moderator");
    expect((await server((tx) => studentCommunityRoles(tx, subAccountId, priya, courseGroupId))).me).toBeNull();

    const channelId = (await as((tx) => getCommunity(tx, subAccountId, courseGroupId)))!.channels[0]!.id;
    const postId = await server((tx) => createMemberPost(tx, subAccountId, priya, { channelId, title: "", body: "Hello all" }));
    await expect(server((tx) => moderatorPin(tx, subAccountId, priya, postId, true))).rejects.toBeInstanceOf(UserFacingError);
    await server((tx) => moderatorPin(tx, subAccountId, ravi, postId, true));
    expect((await t.admin.execute<{ pinned: boolean }>(sql`select pinned from community_posts where id = ${postId}`))[0]!.pinned).toBe(true);
    expect(await server((tx) => moderatorDeletePost(tx, subAccountId, ravi, postId))).toBe("");
    await expect(server((tx) => moderatorDeletePost(tx, subAccountId, ravi, postId))).rejects.toBeInstanceOf(UserFacingError);
  });

  it("the moderator approves waiting posts and join requests in their group only", async () => {
    await as((tx) => setPostApproval(tx, subAccountId, courseGroupId, true));
    const channelId = (await as((tx) => getCommunity(tx, subAccountId, courseGroupId)))!.channels[0]!.id;
    const sent = await server((tx) => submitMemberPost(tx, subAccountId, priya, { channelId, title: "", body: "Please approve" }));
    expect(sent.pending).toBe(true);
    const queue = (await server((tx) => moderatorQueue(tx, subAccountId, ravi, courseGroupId)))!;
    expect(queue.posts.map((p) => p.body)).toEqual(["Please approve"]);
    expect(queue.posts[0]!.author.name).toContain("Priya");
    expect(await server((tx) => moderatorQueue(tx, subAccountId, priya, courseGroupId))).toBeNull();
    const done = await server((tx) => moderatorDecidePost(tx, subAccountId, ravi, queue.posts[0]!.id, true));
    expect(done.postId).toBeTruthy();

    // Not a moderator of the circle: its join requests aren't theirs until the team makes them one (and they're in it).
    await as((tx) => setJoinSettings(tx, subAccountId, groupId, { mode: "request", questions: "" }));
    expect(await server((tx) => studentJoinGroup(tx, subAccountId, priya, groupId, []))).toBe("requested");
    expect(await server((tx) => moderatorQueue(tx, subAccountId, ravi, groupId))).toBeNull();
    await as((tx) => setCommunityRole(tx, scope(), groupId, [ravi], "moderator"));
    expect(await server((tx) => moderatorQueue(tx, subAccountId, ravi, groupId))).toBeNull();
    expect(await server((tx) => studentJoinGroup(tx, subAccountId, ravi, groupId, []))).toBe("requested");
    const asOwner = await as(async (tx) => (await tx.execute<{ id: string }>(sql`select id from community_join_requests where contact_id = ${ravi}`))[0]!.id);
    await t.admin.execute(sql`delete from community_join_requests where id = ${asOwner}`);
    await t.admin.execute(sql`insert into community_members (agency_id, sub_account_id, community_id, contact_id) values (${agencyId}, ${subAccountId}, ${groupId}, ${ravi})`);
    const q = (await server((tx) => moderatorQueue(tx, subAccountId, ravi, groupId)))!;
    expect(q.requests.length).toBe(1);
    await server((tx) => moderatorDecideJoin(tx, subAccountId, ravi, q.requests[0]!.id, true));
    expect(await server((tx) => studentJoinGroup(tx, subAccountId, priya, groupId, []))).toBe("member");

    expect(await as((tx) => setCommunityRole(tx, scope(), groupId, [ravi], null))).toBe(1);
    expect(await server((tx) => moderatorQueue(tx, subAccountId, ravi, groupId))).toBeNull();
  });
});
