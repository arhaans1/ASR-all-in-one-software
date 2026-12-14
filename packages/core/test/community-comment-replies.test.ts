import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addMemberComment,
  addTeamComment,
  communityPost,
  createAgency,
  createCourse,
  createMemberPost,
  createSubAccount,
  deleteOwn,
  enrollByEmail,
  getCommunity,
  getCourse,
  listComments,
  notificationHref,
  replyMemberComment,
  studentNotifications,
  updateCourse,
} from "../src";

// Replies to community comments (docs/COMMUNITY.md "Replies to comments").
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let groupId: string;
let channelId: string;
let priya: string;
let ravi: string;
let asha: string;
let postId: string;
let commentId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const contactId = async (email: string) => (await t.admin.execute<{ id: string }>(sql`select id from contacts where email = ${email} and sub_account_id = ${subAccountId}`))[0]!.id;
const post = async (viewer: string) => (await server((tx) => communityPost(tx, subAccountId, viewer, postId)))!;
type Notice = { contact_id: string; kind: string; parent: string | null; comment: string } | null;
const notice = async (id: string) => (await t.admin.execute<{ n: Notice }>(sql`select app.community_reply_notice(${id}::uuid) as n`))[0]!.n;
const bell = async (contact: string) => (await server((tx) => studentNotifications(tx, subAccountId, contact))).items;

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
  postId = await server((tx) => createMemberPost(tx, subAccountId, priya, { channelId, title: "Day 1", body: "Day 1 done" }));
  commentId = await server((tx) => addMemberComment(tx, subAccountId, ravi, postId, "Well done! How long did it take?"));
});

beforeEach(async () => {
  // The reply email waits 30 minutes between emails to one person; each test starts fresh.
  await t.admin.execute(sql`update member_profiles set last_reply_email_at = null where sub_account_id = ${subAccountId}`);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("replies to comments", () => {
  it("a member replies under a comment; a reply to a reply sits under the same comment", async () => {
    const reply = await server((tx) => replyMemberComment(tx, subAccountId, priya, commentId, "About an hour"));
    const again = await server((tx) => replyMemberComment(tx, subAccountId, asha, reply, "@Priya S same for me"));
    const comments = (await post(ravi)).comments;
    expect(comments.find((c) => c.id === commentId)!.parent_id).toBeNull();
    expect(comments.find((c) => c.id === reply)).toMatchObject({ parent_id: commentId, body: "About an hour", mine: false });
    expect(comments.find((c) => c.id === again)!.parent_id).toBe(commentId);
    // The team's list has them too, and replies count as comments.
    expect((await as((tx) => listComments(tx, postId))).find((c) => c.id === again)!.parentId).toBe(commentId);
    expect(Number((await t.admin.execute<{ n: number }>(sql`select comment_count as n from community_posts where id = ${postId}`))[0]!.n)).toBe(3);
  });

  it("emails the person whose comment was answered, else the post's author", async () => {
    const reply = await server((tx) => replyMemberComment(tx, subAccountId, asha, commentId, "Took me two"));
    expect(await notice(reply)).toMatchObject({ contact_id: ravi, kind: "reply", parent: "Well done! How long did it take?", comment: "Took me two" });
    // Ravi answering under his own comment: the post's author hears about it, as for any comment.
    const own = await server((tx) => replyMemberComment(tx, subAccountId, ravi, commentId, "Mine took three"));
    expect(await notice(own)).toMatchObject({ contact_id: priya, kind: "comment", parent: null });
    // The team replies too.
    const team = await as((tx) => addTeamComment(tx, scope(), postId, "Great pace, everyone", commentId));
    expect((await post(ravi)).comments.find((c) => c.id === team)!.parent_id).toBe(commentId);
    await t.admin.execute(sql`update member_profiles set last_reply_email_at = null where sub_account_id = ${subAccountId}`);
    expect(await notice(team)).toMatchObject({ contact_id: ravi, kind: "reply" });
  });

  it("shows in the bell as a reply, without repeating it as a comment or a mention", async () => {
    const reply = await server((tx) => replyMemberComment(tx, subAccountId, asha, commentId, "@Ravi K good question"));
    const ravis = await bell(ravi);
    expect(ravis.filter((n) => n.id === reply).map((n) => n.kind)).toEqual(["reply"]);
    const item = ravis.find((n) => n.id === reply)!;
    expect(item).toMatchObject({ by: "Asha I", title: "Day 1", post_id: postId, community_id: groupId });
    expect(notificationHref("/learn/x", item)).toBe(`/learn/x/community/${groupId}/p/${postId}`);
    // Priya wrote the post: it's a comment on her post for her, not a reply.
    expect((await bell(priya)).filter((n) => n.id === reply).map((n) => n.kind)).toEqual(["comment"]);
    // Nobody hears about their own reply.
    expect((await bell(asha)).some((n) => n.id === reply)).toBe(false);
  });

  it("isn't possible outside the community, or under a comment on another post", async () => {
    const [outsider] = await t.admin.execute<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'Out', 'out@example.com') returning id`);
    await expect(server((tx) => replyMemberComment(tx, subAccountId, outsider!.id, commentId, "Hi"))).rejects.toThrow("You can't reply here.");
    await expect(server((tx) => replyMemberComment(tx, subAccountId, priya, "not-a-uuid", "Hi"))).rejects.toThrow("You can't reply here.");
    const other = await server((tx) => createMemberPost(tx, subAccountId, ravi, { channelId, title: "", body: "Another" }));
    await expect(as((tx) => addTeamComment(tx, scope(), other, "Wrong post", commentId))).rejects.toThrow("That comment isn't there any more.");
    // The database checks it for any writer.
    await expect(
      t.admin.execute(sql`insert into community_comments (agency_id, sub_account_id, post_id, parent_id, author_contact_id, body) values (${agencyId}, ${subAccountId}, ${other}, ${commentId}, ${ravi}, 'x')`),
    ).rejects.toThrow();
  });

  it("go with the comment they answer", async () => {
    const top = await server((tx) => addMemberComment(tx, subAccountId, asha, postId, "Question"));
    const reply = await server((tx) => replyMemberComment(tx, subAccountId, ravi, top, "Answer"));
    const before = Number((await t.admin.execute<{ n: number }>(sql`select comment_count as n from community_posts where id = ${postId}`))[0]!.n);
    expect(await server((tx) => deleteOwn(tx, subAccountId, asha, "comment", top))).toBe(true);
    expect((await post(ravi)).comments.some((c) => c.id === reply)).toBe(false);
    expect(Number((await t.admin.execute<{ n: number }>(sql`select comment_count as n from community_posts where id = ${postId}`))[0]!.n)).toBe(before - 2);
  });
});
