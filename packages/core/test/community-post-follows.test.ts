import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addMemberComment,
  addTeamComment,
  communityPost,
  createAgency,
  createCourse,
  createMemberPost,
  createSubAccount,
  enrollByEmail,
  followPost,
  getCommunity,
  getCourse,
  mergeContacts,
  notificationHref,
  postFollowerCount,
  replyMemberComment,
  studentNotifications,
  updateCourse,
} from "../src";

// Following community posts (docs/COMMUNITY.md "Following posts").
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let groupId: string;
let channelId: string;
let priya: string;
let ravi: string;
let asha: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const contactId = async (email: string) => (await t.admin.execute<{ id: string }>(sql`select id from contacts where email = ${email} and sub_account_id = ${subAccountId}`))[0]!.id;
const following = async (viewer: string, postId: string) => (await server((tx) => communityPost(tx, subAccountId, viewer, postId)))!.following;
const follows = async (contact: string, postId: string) => (await server((tx) => studentNotifications(tx, subAccountId, contact))).items.filter((n) => n.kind === "follow" && n.post_id === postId);
const newPost = (body: string) => server((tx) => createMemberPost(tx, subAccountId, priya, { channelId, title: "", body }));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  const courseId = await as((tx) => createCourse(tx, scope(), "Bootcamp"));
  await as((tx) => updateCourse(tx, subAccountId, courseId, { title: "Bootcamp", description: "", coverImageUrl: "", status: "published" }));
  groupId = (await as((tx) => getCourse(tx, subAccountId, courseId)))!.group!.id;
  await t.admin.execute(sql`update communities set status = 'published' where id = ${groupId}`);
  channelId = (await as((tx) => getCommunity(tx, subAccountId, groupId)))!.channels.find((c) => !c.teamOnly)!.id;
  for (const [email, name] of [["priya@example.com", "Priya Sharma"], ["ravi@example.com", "Ravi Kumar"], ["asha@example.com", "Asha Iyer"]]) {
    await as((tx) => enrollByEmail(tx, scope(), courseId, { email: email!, name: name! }));
  }
  priya = await contactId("priya@example.com");
  ravi = await contactId("ravi@example.com");
  asha = await contactId("asha@example.com");
});

afterAll(async () => {
  await t?.cleanup();
});

describe("following posts", () => {
  it("a member follows a post and gets one bell item for its new comments", async () => {
    const postId = await newPost("Who's doing the morning session?");
    expect(await following(ravi, postId)).toBe(false);
    // The author always follows their own post (comments come as "commented on your post").
    expect(await following(priya, postId)).toBe(true);
    expect(await server((tx) => followPost(tx, subAccountId, ravi, postId, true))).toBe(true);
    expect(await following(ravi, postId)).toBe(true);
    await server((tx) => addMemberComment(tx, subAccountId, asha, postId, "Me!"));
    await as((tx) => addTeamComment(tx, scope(), postId, "It starts at 7"));
    const items = await follows(ravi, postId);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ by: expect.any(String), count: 2, text: "It starts at 7", community_id: groupId });
    expect(notificationHref("", items[0]!)).toBe(`/community/${groupId}/p/${postId}`);
    // The author hears about it as comments on their post, not as a follow.
    expect(await follows(priya, postId)).toEqual([]);
    // The team sees who follows: the author, Ravi (chose Follow) and Asha (commented).
    expect(await as((tx) => postFollowerCount(tx, postId))).toBe(3);
    await server((tx) => followPost(tx, subAccountId, asha, postId, false));
    expect(await as((tx) => postFollowerCount(tx, postId))).toBe(2);
  });

  it("commenting follows the post from then on; unfollowing stops it", async () => {
    const postId = await newPost("Share your wins");
    await server((tx) => addMemberComment(tx, subAccountId, asha, postId, "Before Ravi"));
    await server((tx) => addMemberComment(tx, subAccountId, ravi, postId, "Lost 2 kg"));
    expect(await following(ravi, postId)).toBe(true);
    // Only what came after his own comment, and not his own.
    expect(await follows(ravi, postId)).toEqual([]);
    await server((tx) => addMemberComment(tx, subAccountId, asha, postId, "Well done Ravi"));
    expect((await follows(ravi, postId))[0]).toMatchObject({ count: 1, by: "Asha I", text: "Well done Ravi" });
    expect(await server((tx) => followPost(tx, subAccountId, ravi, postId, false))).toBe(false);
    expect(await following(ravi, postId)).toBe(false);
    expect(await follows(ravi, postId)).toEqual([]);
    // Commenting again doesn't override the choice.
    await server((tx) => addMemberComment(tx, subAccountId, ravi, postId, "Thanks"));
    expect(await following(ravi, postId)).toBe(false);
  });

  it("doesn't repeat replies or mentions", async () => {
    const postId = await newPost("Questions thread");
    const mine = await server((tx) => addMemberComment(tx, subAccountId, ravi, postId, "When is the next call?"));
    const reply = await server((tx) => replyMemberComment(tx, subAccountId, asha, mine, "Friday"));
    const mention = await server((tx) => addMemberComment(tx, subAccountId, asha, postId, "@Ravi K see the calendar"));
    const bell = (await server((tx) => studentNotifications(tx, subAccountId, ravi))).items;
    expect(bell.filter((n) => n.id === reply).map((n) => n.kind)).toEqual(["reply"]);
    expect(bell.filter((n) => n.id === mention).map((n) => n.kind)).toEqual(["mention"]);
    expect(await follows(ravi, postId)).toEqual([]);
  });

  it("isn't possible outside the community; follows move when contacts are merged", async () => {
    const postId = await newPost("Merge test");
    const [outsider] = await t.admin.execute<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'Out', 'out@example.com') returning id`);
    expect(await server((tx) => followPost(tx, subAccountId, outsider!.id, postId, true))).toBeNull();
    expect(await server((tx) => followPost(tx, subAccountId, ravi, "not-a-uuid", true))).toBeNull();
    // A second record for Ravi that followed the post: the follow moves to the kept one.
    const [dup] = await t.admin.execute<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'Ravi', 'ravi.k@example.com') returning id`);
    await t.admin.execute(sql`insert into community_post_follows (agency_id, sub_account_id, post_id, contact_id, following) values (${agencyId}, ${subAccountId}, ${postId}, ${dup!.id}, true)`);
    await as((tx) => mergeContacts(tx, ravi, [dup!.id]));
    expect(await following(ravi, postId)).toBe(true);
    // Follows go with the post.
    await t.admin.execute(sql`delete from community_posts where id = ${postId}`);
    expect(Number((await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from community_post_follows where post_id = ${postId}`))[0]!.n)).toBe(0);
  });
});
