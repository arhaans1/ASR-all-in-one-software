import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addMemberComment,
  communityPost,
  createAgency,
  createCourse,
  createMemberPost,
  createSubAccount,
  enrollByEmail,
  getCommunity,
  getCourse,
  listPortalMembers,
  memberLearning,
  mergeContacts,
  toggleCommentLike,
  updateCourse,
} from "../src";

// Likes on comments (docs/COMMUNITY.md "Likes on comments").
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let groupId: string;
let priya: string;
let ravi: string;
let postId: string;
let commentId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const contactId = async (email: string) => (await t.admin.execute<{ id: string }>(sql`select id from contacts where email = ${email} and sub_account_id = ${subAccountId}`))[0]!.id;
const comment = async (viewer: string) => (await server((tx) => communityPost(tx, subAccountId, viewer, postId)))!.comments.find((c) => c.id === commentId)!;
const points = async (contact: string) =>
  Number((await t.admin.execute<{ p: number }>(sql`select coalesce((select points from app.community_points(${subAccountId}, '-infinity') where contact_id = ${contact}), 0) as p`))[0]!.p);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  const courseId = await as((tx) => createCourse(tx, scope(), "Bootcamp"));
  await as((tx) => updateCourse(tx, subAccountId, courseId, { title: "Bootcamp", description: "", coverImageUrl: "", status: "published" }));
  groupId = (await as((tx) => getCourse(tx, subAccountId, courseId)))!.group!.id;
  await t.admin.execute(sql`update communities set status = 'published' where id = ${groupId}`);
  const channelId = (await as((tx) => getCommunity(tx, subAccountId, groupId)))!.channels.find((c) => !c.teamOnly)!.id;
  await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "priya@example.com", name: "Priya Sharma" }));
  await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "ravi@example.com", name: "Ravi Kumar" }));
  priya = await contactId("priya@example.com");
  ravi = await contactId("ravi@example.com");
  postId = await server((tx) => createMemberPost(tx, subAccountId, priya, { channelId, title: "", body: "Day 1 done" }));
  commentId = await server((tx) => addMemberComment(tx, subAccountId, ravi, postId, "Well done!"));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("likes on comments", () => {
  it("a member likes a comment and takes it back; the count follows", async () => {
    expect(await comment(priya)).toMatchObject({ like_count: 0, liked: false });
    const before = await points(ravi);
    expect(await server((tx) => toggleCommentLike(tx, subAccountId, priya, commentId))).toBe(true);
    expect(await comment(priya)).toMatchObject({ like_count: 1, liked: true });
    expect(await comment(ravi)).toMatchObject({ like_count: 1, liked: false });
    // A like on your comment is a point, like one on your post.
    expect(await points(ravi)).toBe(before + 1);
    // The team's Members & access and the member's page count it too, so levels match the leaderboard.
    expect((await as((tx) => memberLearning(tx, subAccountId, ravi)))!.community.likesReceived).toBe(1);
    expect((await as((tx) => listPortalMembers(tx, subAccountId))).members.find((m) => m.contactId === ravi)!.stats.likesReceived).toBe(1);
    expect(await server((tx) => toggleCommentLike(tx, subAccountId, priya, commentId))).toBe(false);
    expect(await comment(priya)).toMatchObject({ like_count: 0, liked: false });
    expect(await points(ravi)).toBe(before);
  });

  it("liking your own comment counts but scores nothing", async () => {
    const before = await points(ravi);
    expect(await server((tx) => toggleCommentLike(tx, subAccountId, ravi, commentId))).toBe(true);
    expect((await comment(ravi)).like_count).toBe(1);
    expect(await points(ravi)).toBe(before);
    await server((tx) => toggleCommentLike(tx, subAccountId, ravi, commentId));
  });

  it("isn't possible for someone who can't see the community", async () => {
    await t.admin.execute(sql`update communities set status = 'draft' where id = ${groupId}`);
    expect(await server((tx) => toggleCommentLike(tx, subAccountId, priya, commentId))).toBeNull();
    await t.admin.execute(sql`update communities set status = 'published' where id = ${groupId}`);
    expect(await server((tx) => toggleCommentLike(tx, subAccountId, priya, "not-a-uuid"))).toBeNull();
    expect((await comment(priya)).like_count).toBe(0);
  });

  it("go with the comment when it's deleted", async () => {
    const other = await server((tx) => addMemberComment(tx, subAccountId, priya, postId, "Thanks"));
    await server((tx) => toggleCommentLike(tx, subAccountId, ravi, other));
    await t.admin.execute(sql`delete from community_comments where id = ${other}`);
    expect(Number((await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from community_comment_likes where comment_id = ${other}`))[0]!.n)).toBe(0);
  });

  it("move to the kept contact when contacts are merged, without doubling up", async () => {
    // Two records for Priya: both liked the comment, and only one like stays.
    const [dup] = await t.admin.execute<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'Priya', 'priya.s@example.com') returning id`);
    await t.admin.execute(sql`insert into community_comment_likes (agency_id, sub_account_id, comment_id, contact_id) values (${agencyId}, ${subAccountId}, ${commentId}, ${dup!.id})`);
    await server((tx) => toggleCommentLike(tx, subAccountId, priya, commentId));
    expect((await comment(priya)).like_count).toBe(2);
    await as((tx) => mergeContacts(tx, priya, [dup!.id]));
    expect(await comment(priya)).toMatchObject({ like_count: 1, liked: true });
    // A like only the merged record gave moves across.
    const [dup2] = await t.admin.execute<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'Ravi', 'ravi.k@example.com') returning id`);
    const mine = await server((tx) => addMemberComment(tx, subAccountId, priya, postId, "See you tomorrow"));
    await t.admin.execute(sql`insert into community_comment_likes (agency_id, sub_account_id, comment_id, contact_id) values (${agencyId}, ${subAccountId}, ${mine}, ${dup2!.id})`);
    await as((tx) => mergeContacts(tx, ravi, [dup2!.id]));
    const liked = await server((tx) => communityPost(tx, subAccountId, ravi, postId));
    expect(liked!.comments.find((c) => c.id === mine)).toMatchObject({ like_count: 1, liked: true });
  });
});
