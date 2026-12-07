import { profiles, subAccountMembers, teamNotifications, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addDocComment,
  createAgency,
  createDoc,
  createSubAccount,
  deleteDocComment,
  DocConflictError,
  editDocComment,
  getDoc,
  listDocComments,
  reanchorDocComments,
  saveDoc,
  saveDocCommentMarks,
  setDocCommenting,
  setDocCommentResolved,
} from "../src";

/** docs/DOCS.md "Comments" */
let t: TestDb;
let owner: string;
let member: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, user = owner) => withUser(t.admin, { sub: user }, fn);
const scope = (userId = owner) => ({ agencyId, subAccountId, userId });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  member = await t.createUser("member@example.com");
  await t.admin.update(profiles).set({ fullName: "Asha Rao" }).where(eq(profiles.id, owner));
  await t.admin.update(profiles).set({ fullName: "Ravi" }).where(eq(profiles.id, member));
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: member, role: "user", modules: ["docs"] });
});
afterAll(async () => {
  await t?.cleanup();
});

describe("doc comments", () => {
  it("comments on text (found and highlighted), replies, mentions, resolves, edits and deletes", async () => {
    const { id: docId } = await as((tx) => createDoc(tx, scope(), { title: "Copy", content: "# Copy\n\nBuy the **₹699 course** today.", format: "markdown" }));
    const before = (await as((tx) => getDoc(tx, subAccountId, docId)))!;
    // An AI app quotes the text: the comment is anchored by a highlight in the doc. Not an edit.
    const c = await as((tx) => addDocComment(tx, scope(member), docId, { body: "Is this the right price, @asha rao?", quote: "₹699 course today", anchor: true }), member);
    expect(c.anchored).toBe(true);
    const doc = (await as((tx) => getDoc(tx, subAccountId, docId)))!;
    expect(doc.html).toBe(`<h1>Copy</h1><p>Buy the <strong><span data-comment="${c.id}">₹699 course</span></strong><span data-comment="${c.id}"> today</span>.</p>`);
    expect([doc.revision, doc.updatedByName, doc.editedAt.getTime()]).toEqual([before.revision + 1, before.updatedByName, before.editedAt.getTime()]);
    await expect(as((tx) => addDocComment(tx, scope(member), docId, { body: "x", quote: "not there", anchor: true }), member)).rejects.toThrow("isn't in the doc");

    // Owner is mentioned (doc_mention) and is the doc's creator: one alert, the mention.
    const alerts = await t.admin.select({ userId: teamNotifications.userId, kind: teamNotifications.kind, title: teamNotifications.title }).from(teamNotifications);
    expect(alerts).toEqual([{ userId: owner, kind: "doc_mention", title: "Ravi mentioned you in a comment" }]);

    // The owner replies on the whole thread and resolves it; the member is told about the reply.
    await as((tx) => addDocComment(tx, scope(), docId, { body: "Yes, ₹699.", parentId: c.id }));
    await as((tx) => setDocCommentResolved(tx, subAccountId, c.id, true));
    const doclevel = await as((tx) => addDocComment(tx, scope(), docId, { body: "Looks good overall" }));
    let threads = await as((tx) => listDocComments(tx, subAccountId, docId), member);
    expect(threads.map((th) => [th.body, th.quote, th.anchored, !!th.resolvedAt, th.resolvedByName, th.replies.map((r) => r.body)])).toEqual([
      ["Is this the right price, @asha rao?", "₹699 course today", true, true, "Asha Rao", ["Yes, ₹699."]],
      ["Looks good overall", null, false, false, null, []],
    ]);
    expect(threads[0]!.mentions).toEqual([{ userId: owner, name: "Asha Rao" }]);
    expect(await t.admin.select({ kind: teamNotifications.kind, title: teamNotifications.title }).from(teamNotifications).where(eq(teamNotifications.userId, member))).toEqual([
      { kind: "doc_comment", title: 'Asha Rao replied to a comment on "Copy"' },
    ]);
    // A reply reopens the thread. Only the writer edits; the member can't delete the owner's comment.
    await as((tx) => addDocComment(tx, scope(member), docId, { body: "Thanks", parentId: c.id }), member);
    expect((await as((tx) => listDocComments(tx, subAccountId, docId)))[0]!.resolvedAt).toBeNull();
    await expect(as((tx) => editDocComment(tx, scope(member), doclevel.id, "Hijack"), member)).rejects.toThrow("only edit your own");
    await as((tx) => editDocComment(tx, scope(), doclevel.id, "Looks good, @Ravi"));
    threads = await as((tx) => listDocComments(tx, subAccountId, docId));
    expect([threads[1]!.body, !!threads[1]!.editedAt, threads[1]!.mentions.map((m) => m.name)]).toEqual(["Looks good, @Ravi", true, ["Ravi"]]);
    expect((await t.admin.select().from(teamNotifications).where(eq(teamNotifications.kind, "doc_mention"))).length).toBe(2);
    await expect(as((tx) => deleteDocComment(tx, subAccountId, doclevel.id), member)).rejects.toThrow("only delete your own");

    // Deleting a thread removes its highlight (not an edit either).
    const del = await as((tx) => deleteDocComment(tx, subAccountId, c.id), member);
    expect(del.threadDeleted).toBe(true);
    expect((await as((tx) => getDoc(tx, subAccountId, docId)))!.html).toBe(before.html);
    expect((await as((tx) => listDocComments(tx, subAccountId, docId))).map((th) => th.id)).toEqual([doclevel.id]);
  });

  it("highlights from viewers, conflicts, re-anchoring after a rewrite, comments off", async () => {
    const { id: docId } = await as((tx) => createDoc(tx, scope(), { title: "Plan", content: "<p>Week one: record videos.</p>" }));
    const doc = (await as((tx) => getDoc(tx, subAccountId, docId)))!;
    const c = await as((tx) => addDocComment(tx, scope(member), docId, { body: "When?", quote: "record videos" }), member);
    expect(c.anchored).toBe(false);
    const marked = `<p>Week one: <span data-comment="${c.id}">record videos</span>.</p>`;
    await expect(as((tx) => saveDocCommentMarks(tx, docId, marked.replace("one", "two"), doc.revision), member)).rejects.toThrow("Only comment highlights");
    const rev = await as((tx) => saveDocCommentMarks(tx, docId, marked, doc.revision), member);
    await expect(as((tx) => saveDocCommentMarks(tx, docId, marked, doc.revision), member)).rejects.toBeInstanceOf(DocConflictError);
    // An AI app rewrites the doc in Markdown (no highlights): the thread finds its text again.
    await as((tx) => saveDoc(tx, scope(), docId, { html: "<h2>Plan</h2><p>Week one: record videos and edit.</p>", baseRevision: rev }));
    expect(await as((tx) => reanchorDocComments(tx, subAccountId, docId))).toBe(1);
    expect((await as((tx) => getDoc(tx, subAccountId, docId)))!.html).toBe(`<h2>Plan</h2><p>Week one: <span data-comment="${c.id}">record videos</span> and edit.</p>`);
    // Text gone: the thread stays, unanchored.
    await as((tx) => saveDoc(tx, scope(), docId, { html: "<p>Done.</p>" }));
    expect((await as((tx) => listDocComments(tx, subAccountId, docId)))[0]!.anchored).toBe(false);
    // Comments off: no new comments or replies; only editors switch it.
    await as((tx) => setDocCommenting(tx, scope(), docId, false));
    expect((await as((tx) => getDoc(tx, subAccountId, docId)))!.allowComments).toBe(false);
    await expect(as((tx) => addDocComment(tx, scope(member), docId, { body: "More" }), member)).rejects.toThrow("Comments are off");
    expect((await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from doc_comments where doc_id = ${docId}`))[0]!.n).toBe(1);
  });
});
