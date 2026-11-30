import { withService, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addMemberByEmail,
  addMemberComment,
  addTeamComment,
  communityFeed,
  communityPost,
  createAgency,
  createCommunity,
  createContact,
  createMemberPost,
  createSubAccount,
  createTeamPost,
  createWorkflow,
  deleteOwn,
  getCommunity,
  listCommunities,
  listComments,
  listMembers,
  listPosts,
  runDueWorkflows,
  saveWorkflow,
  setMemberStatus,
  setPostPinned,
  setWorkflowStatus,
  studentCommunities,
  toggleLike,
  updateCommunity,
} from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("community", () => {
  it("team and members post, comment, like and pin; members only see published communities they belong to", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const id = await as(owner, (tx) => createCommunity(tx, scope, "Mums Circle"));
    const c = (await as(owner, (tx) => getCommunity(tx, subAccountId, id)))!;
    expect(c.channels.map((ch) => [ch.name, ch.teamOnly])).toEqual([["Announcements", true], ["General", false], ["Wins", false]]);
    const [ann, general] = c.channels;
    const memberId = await as(owner, (tx) => addMemberByEmail(tx, scope, id, { email: "Asha@Example.com", name: "Asha Iyer" }));
    expect(await server((tx) => studentCommunities(tx, subAccountId, memberId))).toEqual([]); // still a draft
    await as(owner, (tx) => updateCommunity(tx, subAccountId, id, { name: "Mums Circle", description: "Support for mums-to-be", status: "published" }));
    expect(await server((tx) => studentCommunities(tx, subAccountId, memberId))).toEqual([expect.objectContaining({ name: "Mums Circle", members: 1 })]);

    await as(owner, (tx) => createTeamPost(tx, scope, id, { channelId: ann!.id, title: "Welcome!", body: "Introduce yourself below." }));
    const [teamPost] = await as(owner, (tx) => listPosts(tx, id));
    await as(owner, (tx) => setPostPinned(tx, subAccountId, teamPost!.id, true));
    await expect(server((tx) => createMemberPost(tx, subAccountId, memberId, { channelId: ann!.id, title: "", body: "Hi" }))).rejects.toThrow("can't post");
    const mine = await server((tx) => createMemberPost(tx, subAccountId, memberId, { channelId: general!.id, title: "Hello", body: "Week 8 here!" }));
    await server((tx) => addMemberComment(tx, subAccountId, memberId, teamPost!.id, "Hi everyone, I'm Asha."));
    expect(await server((tx) => toggleLike(tx, subAccountId, memberId, teamPost!.id))).toBe(true);
    await as(owner, (tx) => addTeamComment(tx, scope, teamPost!.id, "Welcome Asha!"));

    const feed = (await server((tx) => communityFeed(tx, subAccountId, memberId, id, null)))!;
    expect(feed.posts.map((p) => [p.title, p.pinned, p.author.team])).toEqual([["Welcome!", true, true], ["Hello", false, false]]);
    expect(feed.posts[0]).toMatchObject({ comment_count: 2, like_count: 1, liked: true });
    const onlyGeneral = (await server((tx) => communityFeed(tx, subAccountId, memberId, id, general!.id)))!;
    expect(onlyGeneral.posts.map((p) => p.title)).toEqual(["Hello"]);
    const post = (await server((tx) => communityPost(tx, subAccountId, memberId, teamPost!.id)))!;
    expect(post.comments.map((x) => [x.author.name, x.author.team, x.mine])).toEqual([["Asha I", false, true], [expect.any(String), true, false]]);
    expect((await as(owner, (tx) => listComments(tx, teamPost!.id))).map((x) => x.authorName)).toEqual(["Asha Iyer", expect.any(String)]);
    expect((await as(owner, (tx) => listCommunities(tx, subAccountId)))[0]).toMatchObject({ members: 1, posts: 2 });

    // Another contact can't delete Asha's post; Asha can.
    const other = await as(owner, (tx) => createContact(tx, scope, { firstName: "Other", email: "other@example.com" }));
    expect(await server((tx) => deleteOwn(tx, subAccountId, other.id, "post", mine))).toBe(false);
    expect(await server((tx) => deleteOwn(tx, subAccountId, memberId, "post", mine))).toBe(true);

    // Removed members lose access.
    const [m] = await as(owner, (tx) => listMembers(tx, id));
    await as(owner, (tx) => setMemberStatus(tx, subAccountId, m!.id, "removed"));
    expect(await server((tx) => communityFeed(tx, subAccountId, memberId, id, null))).toBeNull();
  });

  it("automations can give community access", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const id = await as(owner, (tx) => createCommunity(tx, scope, "VIP"));
    const wf = await as(owner, (tx) => createWorkflow(tx, scope, "VIP access"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, wf, { name: "VIP access", trigger: { type: "tag_added", tag: "vip" }, steps: [{ id: "a", type: "grant_community", communityId: id }] }));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    await as(owner, (tx) => createContact(tx, scope, { firstName: "Vip", email: "vip@example.com", tags: ["vip"] }));
    await runDueWorkflows(server);
    expect(await as(owner, (tx) => listMembers(tx, id))).toEqual([expect.objectContaining({ email: "vip@example.com", source: "automation" })]);
  });
});
