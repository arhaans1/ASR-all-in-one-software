import { subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  approvePendingPost,
  communityFeed,
  createAgency,
  createCourse,
  createMemberPost,
  createSubAccount,
  declinePendingPost,
  deleteOwnPendingPost,
  enrollByEmail,
  getCommunity,
  getCourse,
  listPendingPosts,
  setPostApproval,
  studentPendingPosts,
  submitMemberPost,
  updateCourse,
} from "../src";

// Post approval (docs/COMMUNITY.md "Post approval").
let t: TestDb;
let owner: string;
let helper: string;
let stranger: string;
let agencyId: string;
let subAccountId: string;
let groupId: string;
let channelId: string;
let priya: string;
let ravi: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, user = owner) => withUser(t.admin, { sub: user }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const contactId = async (email: string) => (await t.admin.execute<{ id: string }>(sql`select id from contacts where email = ${email} and sub_account_id = ${subAccountId}`))[0]!.id;
const postCount = async () => Number((await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from community_posts where community_id = ${groupId}`))[0]!.n);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  helper = await t.createUser("helper@example.com");
  stranger = await t.createUser("stranger@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId: helper, role: "user", modules: ["community"] });
  const otherAgency = await as((tx) => createAgency(tx, { name: "Other", slug: "other" }), stranger);
  await as((tx) => createSubAccount(tx, { agencyId: otherAgency, name: "Elsewhere" }), stranger);
  const courseId = await as((tx) => createCourse(tx, scope(), "Bootcamp"));
  await as((tx) => updateCourse(tx, subAccountId, courseId, { title: "Bootcamp", description: "", coverImageUrl: "", status: "published" }));
  groupId = (await as((tx) => getCourse(tx, subAccountId, courseId)))!.group!.id;
  await t.admin.execute(sql`update communities set status = 'published' where id = ${groupId}`);
  channelId = (await as((tx) => getCommunity(tx, subAccountId, groupId)))!.channels.find((c) => !c.teamOnly)!.id;
  await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "priya@example.com", name: "Priya Sharma" }));
  await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "ravi@example.com", name: "Ravi Kumar" }));
  priya = await contactId("priya@example.com");
  ravi = await contactId("ravi@example.com");
});

afterAll(async () => {
  await t?.cleanup();
});

describe("community post approval", () => {
  it("is off by default: members' posts go up straight away", async () => {
    const r = await server((tx) => submitMemberPost(tx, subAccountId, priya, { channelId, title: "", body: "Hello all" }));
    expect(r.pending).toBe(false);
    expect(await postCount()).toBe(1);
    expect((await server((tx) => studentPendingPosts(tx, subAccountId, priya, groupId))).approval).toBe(false);
  });

  it("only admins turn it on", async () => {
    await expect(as((tx) => setPostApproval(tx, subAccountId, groupId, true), helper)).rejects.toThrow("Only admins");
    await expect(as((tx) => setPostApproval(tx, subAccountId, groupId, true), stranger)).rejects.toThrow("Only admins");
    await as((tx) => setPostApproval(tx, subAccountId, groupId, true));
    expect((await as((tx) => getCommunity(tx, subAccountId, groupId)))!.postApproval).toBe(true);
  });

  it("then a member's post waits: only they and the team see it, and the old function can't skip the queue", async () => {
    const r = await server((tx) => submitMemberPost(tx, subAccountId, priya, { channelId, title: "Day 3", body: "Week 3 update" }));
    expect(r.pending).toBe(true);
    expect(await postCount()).toBe(1);
    const mine = await server((tx) => studentPendingPosts(tx, subAccountId, priya, groupId));
    expect(mine.approval).toBe(true);
    expect(mine.posts.map((p) => p.title)).toEqual(["Day 3"]);
    expect((await server((tx) => studentPendingPosts(tx, subAccountId, ravi, groupId))).posts).toEqual([]);
    const feed = await server((tx) => communityFeed(tx, subAccountId, ravi, groupId, null));
    expect(feed!.posts.some((p) => p.title === "Day 3")).toBe(false);
    await expect(server((tx) => createMemberPost(tx, subAccountId, priya, { channelId, title: "", body: "sneaky" }))).rejects.toThrow("can't post");

    const queue = await as((tx) => listPendingPosts(tx, subAccountId, groupId));
    expect(queue.map((q) => [q.authorName, q.body])).toEqual([["Priya Sharma", "Week 3 update"]]);
    // A teammate without Contacts sees the post but not the name (as on the feed's posts).
    expect((await as((tx) => listPendingPosts(tx, subAccountId, groupId), helper)).map((q) => q.body)).toEqual(["Week 3 update"]);
    expect(await as((tx) => listPendingPosts(tx, subAccountId, groupId), stranger)).toEqual([]);
  });

  it("approving puts it in the feed as the member's post; nobody outside the account can", async () => {
    const [q] = await as((tx) => listPendingPosts(tx, subAccountId, groupId));
    await expect(as((tx) => approvePendingPost(tx, subAccountId, q!.id), stranger)).rejects.toThrow("Only admins and moderators");
    const postId = await as((tx) => approvePendingPost(tx, subAccountId, q!.id), helper);
    const [row] = await t.admin.execute<{ author_contact_id: string; title: string; body: string }>(sql`select author_contact_id, title, body from community_posts where id = ${postId}`);
    expect(row).toEqual({ author_contact_id: priya, title: "Day 3", body: "Week 3 update" });
    const feed = await server((tx) => communityFeed(tx, subAccountId, ravi, groupId, null));
    expect(feed!.posts[0]!.title).toBe("Day 3");
    expect(await as((tx) => listPendingPosts(tx, subAccountId, groupId))).toEqual([]);
    await expect(as((tx) => approvePendingPost(tx, subAccountId, q!.id))).rejects.toThrow("isn't waiting any more");
  });

  it("declining deletes it; members delete their own waiting posts only", async () => {
    await server((tx) => submitMemberPost(tx, subAccountId, priya, { channelId, title: "", body: "Buy my stuff" }));
    const [q] = await as((tx) => listPendingPosts(tx, subAccountId, groupId));
    await expect(as((tx) => declinePendingPost(tx, subAccountId, q!.id), stranger)).rejects.toThrow("isn't waiting any more");
    expect(await as((tx) => declinePendingPost(tx, subAccountId, q!.id))).toBe("");
    await expect(as((tx) => declinePendingPost(tx, subAccountId, q!.id))).rejects.toThrow("isn't waiting any more");

    await server((tx) => submitMemberPost(tx, subAccountId, priya, { channelId, title: "", body: "Oops, typo" }));
    const [mine] = await as((tx) => listPendingPosts(tx, subAccountId, groupId));
    expect(await server((tx) => deleteOwnPendingPost(tx, subAccountId, ravi, mine!.id))).toBeNull();
    expect(await server((tx) => deleteOwnPendingPost(tx, subAccountId, priya, mine!.id))).toBe("");
    expect(await as((tx) => listPendingPosts(tx, subAccountId, groupId))).toEqual([]);
  });

  it("a post can't go up where the member can no longer post, and at most 20 posts wait per member", async () => {
    await server((tx) => submitMemberPost(tx, subAccountId, ravi, { channelId, title: "", body: "Before the change" }));
    const [q] = await as((tx) => listPendingPosts(tx, subAccountId, groupId));
    await t.admin.execute(sql`update community_channels set team_only = true where id = ${channelId}`);
    await expect(as((tx) => approvePendingPost(tx, subAccountId, q!.id))).rejects.toThrow("can't post there any more");
    expect((await as((tx) => listPendingPosts(tx, subAccountId, groupId))).length).toBe(1);
    await t.admin.execute(sql`update community_channels set team_only = false where id = ${channelId}`);
    expect(await as((tx) => declinePendingPost(tx, subAccountId, q!.id))).toBe("");

    for (let i = 0; i < 20; i++) await server((tx) => submitMemberPost(tx, subAccountId, priya, { channelId, title: "", body: `Post ${i}` }));
    await expect(server((tx) => submitMemberPost(tx, subAccountId, priya, { channelId, title: "", body: "One more" }))).rejects.toThrow("20 posts waiting");
  });

  it("turning it off lets new posts through; waiting ones stay for a decision", async () => {
    await as((tx) => setPostApproval(tx, subAccountId, groupId, false));
    const r = await server((tx) => submitMemberPost(tx, subAccountId, priya, { channelId, title: "", body: "Straight in" }));
    expect(r.pending).toBe(false);
    expect((await as((tx) => listPendingPosts(tx, subAccountId, groupId))).length).toBe(20);
  });
});
