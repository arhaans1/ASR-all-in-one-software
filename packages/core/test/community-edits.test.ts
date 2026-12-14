import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addMemberComment,
  communityFeed,
  communityPost,
  createAgency,
  createCourse,
  createMemberPost,
  createSubAccount,
  editOwnComment,
  editOwnPost,
  enrollByEmail,
  getCommunity,
  getCourse,
  updateCourse,
} from "../src";

// Members edit their own posts and comments (docs/COMMUNITY.md "Editing your posts and comments").
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let groupId: string;
let channelId: string;
let priya: string;
let ravi: string;
let postId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const contactId = async (email: string) => (await t.admin.execute<{ id: string }>(sql`select id from contacts where email = ${email} and sub_account_id = ${subAccountId}`))[0]!.id;
const view = (contact: string, id = postId) => server((tx) => communityPost(tx, subAccountId, contact, id));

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
  await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "priya@example.com", name: "Priya Sharma" }));
  await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "ravi@example.com", name: "Ravi Kumar" }));
  priya = await contactId("priya@example.com");
  ravi = await contactId("ravi@example.com");
  postId = await server((tx) => createMemberPost(tx, subAccountId, priya, { channelId, title: "Day 1", body: "Startd today" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("editing your own community posts", () => {
  it("a new post isn't marked edited, and only its author may edit it", async () => {
    const mine = await view(priya);
    expect(mine!.edited_at).toBeNull();
    expect(mine!.can_edit).toBe(true);
    expect((await view(ravi))!.can_edit).toBe(false);
  });

  it("saving the same text doesn't mark it edited", async () => {
    await server((tx) => editOwnPost(tx, subAccountId, priya, postId, { title: "Day 1", body: "Startd today", hasImage: false }));
    expect((await view(priya))!.edited_at).toBeNull();
  });

  it("the author fixes the title and text, and the feed shows it as edited", async () => {
    await server((tx) => editOwnPost(tx, subAccountId, priya, postId, { title: "  Day one ", body: "Started today!", hasImage: false }));
    const post = await view(priya);
    expect(post).toMatchObject({ title: "Day one", body: "Started today!" });
    expect(post!.edited_at).toBeTruthy();
    const feed = await server((tx) => communityFeed(tx, subAccountId, priya, groupId, null));
    expect(feed!.posts.find((p) => p.id === postId)!.edited_at).toBeTruthy();
    // A blank title clears it.
    await server((tx) => editOwnPost(tx, subAccountId, priya, postId, { title: " ", body: "Started today!", hasImage: false }));
    expect((await view(priya))!.title).toBeNull();
  });

  it("someone else can't edit it", async () => {
    await expect(server((tx) => editOwnPost(tx, subAccountId, ravi, postId, { title: "", body: "Hacked", hasImage: false }))).rejects.toThrow("You can't edit this post.");
    expect((await view(priya))!.body).toBe("Started today!");
    await expect(server((tx) => editOwnPost(tx, subAccountId, priya, "not-a-uuid", { title: "", body: "x", hasImage: false }))).rejects.toThrow("You can't edit this post.");
  });

  it("the text can't be emptied unless the post has an image", async () => {
    await expect(server((tx) => editOwnPost(tx, subAccountId, priya, postId, { title: "", body: "   ", hasImage: false }))).rejects.toThrow("Write something");
    // The function checks too, whatever the caller says about the image.
    await expect(server((tx) => editOwnPost(tx, subAccountId, priya, postId, { title: "", body: "", hasImage: true }))).rejects.toThrow();
    const image = `https://x.supabase.co/storage/v1/object/public/media/${subAccountId}/community/a.webp`;
    await t.admin.execute(sql`update community_posts set image_url = ${image} where id = ${postId}`);
    await server((tx) => editOwnPost(tx, subAccountId, priya, postId, { title: "", body: "", hasImage: true }));
    expect((await view(priya))!).toMatchObject({ body: "", image_url: image });
    await server((tx) => editOwnPost(tx, subAccountId, priya, postId, { title: "Day one", body: "Started today!", hasImage: true }));
  });

  it("isn't possible once they're no longer in the community, or the channel is team-only now", async () => {
    await t.admin.execute(sql`update communities set status = 'draft' where id = ${groupId}`);
    await expect(server((tx) => editOwnPost(tx, subAccountId, priya, postId, { title: "", body: "Later", hasImage: false }))).rejects.toThrow("You can't edit this post.");
    await t.admin.execute(sql`update communities set status = 'published' where id = ${groupId}`);
    await t.admin.execute(sql`update community_channels set team_only = true where id = ${channelId}`);
    expect((await view(priya))!.can_edit).toBe(false);
    await expect(server((tx) => editOwnPost(tx, subAccountId, priya, postId, { title: "", body: "Later", hasImage: false }))).rejects.toThrow("You can't edit this post.");
    await t.admin.execute(sql`update community_channels set team_only = false where id = ${channelId}`);
  });

  it("is off where the team checks members' posts first, since an edit would skip that", async () => {
    await t.admin.execute(sql`update communities set post_approval = true where id = ${groupId}`);
    expect((await view(priya))!.can_edit).toBe(false);
    await expect(server((tx) => editOwnPost(tx, subAccountId, priya, postId, { title: "", body: "Sneaky", hasImage: false }))).rejects.toThrow("checked by the team first");
    expect((await view(priya))!.body).toBe("Started today!");
    await t.admin.execute(sql`update communities set post_approval = false where id = ${groupId}`);
  });
});

describe("editing your own comments", () => {
  let commentId: string;
  const comment = async () => (await view(ravi))!.comments.find((c) => c.id === commentId)!;

  it("the author fixes a comment and it shows as edited", async () => {
    commentId = await server((tx) => addMemberComment(tx, subAccountId, ravi, postId, "Grat start"));
    expect((await comment()).edited_at).toBeNull();
    await server((tx) => editOwnComment(tx, subAccountId, ravi, commentId, "Grat start"));
    expect((await comment()).edited_at).toBeNull();
    await server((tx) => editOwnComment(tx, subAccountId, ravi, commentId, " Great start "));
    expect(await comment()).toMatchObject({ body: "Great start", mine: true });
    expect((await comment()).edited_at).toBeTruthy();
  });

  it("someone else can't edit it, and it can't be emptied", async () => {
    await expect(server((tx) => editOwnComment(tx, subAccountId, priya, commentId, "Changed"))).rejects.toThrow("You can't edit this comment.");
    await expect(server((tx) => editOwnComment(tx, subAccountId, ravi, commentId, "  "))).rejects.toThrow("Write something");
    await expect(server((tx) => tx.execute(sql`select app.community_edit_own_comment(${subAccountId}, ${ravi}, ${commentId}::uuid, '  ')`))).rejects.toThrow();
    expect((await comment()).body).toBe("Great start");
  });

  it("isn't possible once they're no longer in the community", async () => {
    await t.admin.execute(sql`update communities set status = 'draft' where id = ${groupId}`);
    await expect(server((tx) => editOwnComment(tx, subAccountId, ravi, commentId, "Later"))).rejects.toThrow("You can't edit this comment.");
    await t.admin.execute(sql`update communities set status = 'published' where id = ${groupId}`);
    expect((await comment()).body).toBe("Great start");
  });
});
