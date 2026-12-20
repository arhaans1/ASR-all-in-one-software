import { memberships, platformAdmins, roles, studioItems, subAccountMembers, withAnon, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  approvedContent,
  createAgency,
  createReviewLink,
  createStudioItem,
  createSubAccount,
  deleteStudioItem,
  getStudioItem,
  importStudioDocuments,
  longTextToContent,
  guestComment,
  guestDecide,
  guestOpenReview,
  listStudioItems,
  reviewComment,
  reviewDecide,
  reviewEditCopy,
  revokeReviewLink,
  sendForReview,
  setAgencySuperadminKey,
  setMembershipOverride,
  textToContent,
  updateStudioItem,
} from "../src";

let t: TestDb;
const u: Record<"owner" | "reviewer" | "member" | "platform", string> = {} as never;
let agencyId: string;
let subA: string;
let subB: string;
let itemId: string;
let reviewId: string;
let token: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const guest = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => e.cause?.message ?? e.message);
const draft = textToContent("Headline: Smile brighter in 30 days\n\nBook your free consultation today.\n\nhttps://cdn.example.com/hero.png");

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "reviewer", "member", "platform"] as const) u[k] = await t.createUser(`${k}@example.com`);
  agencyId = await as(u.owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  await t.admin.execute(sql`update agencies set plan = 'unlimited' where id = ${agencyId}`);
  subA = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  subB = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Fit Gym" }));
  await t.admin.insert(platformAdmins).values({ userId: u.platform, role: "owner" });
  await t.admin.insert(subAccountMembers).values([
    { agencyId, subAccountId: subA, userId: u.reviewer, role: "user", modules: [] },
    { agencyId, subAccountId: subA, userId: u.member, role: "user", modules: ["contacts"] },
  ]);
  // The client's reviewer: Client reviewer role (Project Studio view, comment, approve).
  const [reviewerRole] = await t.admin.select().from(roles).where(eq(roles.key, "client_reviewer"));
  await t.admin.update(memberships).set({ roleId: reviewerRole!.id }).where(and(eq(memberships.userId, u.reviewer), eq(memberships.subAccountId, subA)));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("Project Studio items", () => {
  it("staff draft inside the client account; reviewers see it; others don't", async () => {
    itemId = await as(u.owner, (tx) => createStudioItem(tx, { agencyId, subAccountId: subA, userId: u.owner }, "Landing page copy"));
    await as(u.owner, (tx) => updateStudioItem(tx, itemId, { title: "Landing page copy", content: draft }));
    expect((await as(u.reviewer, (tx) => listStudioItems(tx, subA))).map((i) => i.title)).toEqual(["Landing page copy"]);
    expect(await as(u.member, (tx) => listStudioItems(tx, subA))).toEqual([]);
    expect(await as(u.owner, (tx) => listStudioItems(tx, subB))).toEqual([]);
    // Reviewers can't create, edit, or insert an already-approved item.
    expect(await errorOf(as(u.reviewer, (tx) => createStudioItem(tx, { agencyId, subAccountId: subA, userId: u.reviewer }, "Mine")))).toMatch(/can't create/);
    expect(await errorOf(as(u.reviewer, (tx) => updateStudioItem(tx, itemId, { title: "Hacked", content: draft })))).toMatch(/can't edit/);
    expect(await errorOf(as(u.owner, (tx) => tx.insert(studioItems).values({ agencyId, subAccountId: subA, title: "Sneaky", status: "approved" })))).toMatch(/row-level security/);
    expect(await errorOf(as(u.owner, (tx) => tx.update(studioItems).set({ status: "approved" }).where(eq(studioItems.id, itemId))))).toMatch(/permission denied/);
  });
});

describe("review", () => {
  it("send for review freezes the content; a reviewer without edit_copy can comment but not change the copy", async () => {
    expect(await errorOf(as(u.reviewer, (tx) => sendForReview(tx, itemId)))).toMatch(/permission/);
    reviewId = await as(u.owner, (tx) => sendForReview(tx, itemId, "Please check the headline"));
    // Later draft edits don't touch the copy under review.
    await as(u.owner, (tx) => updateStudioItem(tx, itemId, { title: "Landing page copy", content: textToContent("Draft v2") }));
    const view = await as(u.reviewer, (tx) => getStudioItem(tx, subA, itemId));
    expect(view!.item.status).toBe("in_review");
    expect(view!.current!.content).toEqual(draft);

    await as(u.reviewer, (tx) => reviewComment(tx, reviewId, "Shorter headline?", { type: "text", block: 0, start: 10, end: 35, quote: "Smile brighter in 30 days" }));
    await as(u.reviewer, (tx) => reviewComment(tx, reviewId, "Use a brighter photo", { type: "region", block: 2, x: 10, y: 20, w: 30, h: 15 }));
    // A general comment (nothing selected) has no anchor.
    await as(u.reviewer, (tx) => reviewComment(tx, reviewId, "Overall looks good"));
    expect(await errorOf(as(u.reviewer, (tx) => reviewEditCopy(tx, reviewId, textToContent("My own copy"))))).toMatch(/comment, but not change the copy/);
    expect(await errorOf(as(u.member, (tx) => reviewComment(tx, reviewId, "hi")))).toMatch(/permission/);

    // edit_copy is super-admin-only: the platform owner switches it on, then it's given to one person.
    const [m] = await t.admin.select().from(memberships).where(and(eq(memberships.userId, u.reviewer), eq(memberships.subAccountId, subA)));
    expect(await errorOf(as(u.owner, (tx) => setMembershipOverride(tx, m!.id, "project_studio.edit_copy", "allow")))).toMatch(/platform owner/);
    await as(u.platform, (tx) => setAgencySuperadminKey(tx, agencyId, "project_studio.edit_copy", true));
    await as(u.owner, (tx) => setMembershipOverride(tx, m!.id, "project_studio.edit_copy", "allow"));
    const edited = { blocks: [{ type: "text" as const, text: "Headline: Brighter smiles, fast" }, ...draft.blocks.slice(1)] };
    await as(u.reviewer, (tx) => reviewEditCopy(tx, reviewId, edited));
    expect((await as(u.owner, (tx) => getStudioItem(tx, subA, itemId)))!.current!.content).toEqual(edited);
    await as(u.owner, (tx) => setMembershipOverride(tx, m!.id, "project_studio.edit_copy", null));
  });

  it("guests use a no-login link (optional password): view, comment, decide; expired and revoked links say so", async () => {
    token = await as(u.owner, (tx) => createReviewLink(tx, reviewId, { password: "smile123" }));
    expect(await guest((tx) => guestOpenReview(tx, token, null))).toEqual({ ok: false, error: "password_required" });
    expect(await guest((tx) => guestOpenReview(tx, token, "nope"))).toEqual({ ok: false, error: "wrong_password" });
    expect(await guest((tx) => guestOpenReview(tx, "made-up-token", null))).toEqual({ ok: false, error: "not_found" });
    const open = await guest((tx) => guestOpenReview(tx, token, "smile123"));
    expect(open).toMatchObject({ ok: true, value: { title: "Landing page copy", status: "in_review", account: "Smile Dental" } });
    expect(open.ok && open.value.comments.map((c) => c.body)).toContain("Shorter headline?");
    expect(await guest((tx) => guestComment(tx, token, "smile123", { name: "Dr Mehta", body: "Love it", anchor: { type: "text", block: 1, start: 0, end: 4, quote: "Book" } }))).toEqual({ ok: true, value: undefined });
    expect(await guest((tx) => guestComment(tx, token, "smile123", { name: "Dr Mehta", body: "One general note" }))).toEqual({ ok: true, value: undefined });
    // Staff see guest comments in Project Studio.
    expect((await as(u.owner, (tx) => getStudioItem(tx, subA, itemId)))!.comments.map((c) => c.author)).toContain("Dr Mehta (guest)");

    // Revoked and expired links stop working with a clear reason.
    const extra = await as(u.owner, (tx) => createReviewLink(tx, reviewId));
    const links = (await as(u.owner, (tx) => getStudioItem(tx, subA, itemId)))!.links;
    await as(u.owner, (tx) => revokeReviewLink(tx, links[0]!.id));
    expect(await guest((tx) => guestOpenReview(tx, extra, null))).toEqual({ ok: false, error: "revoked" });
    const short = await as(u.owner, (tx) => createReviewLink(tx, reviewId, { days: 1 }));
    await t.admin.execute(sql`update review_links set expires_at = now() - interval '1 minute' where token_hash = encode(sha256(convert_to(${short}, 'UTF8')), 'hex')`);
    expect(await guest((tx) => guestOpenReview(tx, short, null))).toEqual({ ok: false, error: "expired" });
    expect(await errorOf(as(u.owner, (tx) => createReviewLink(tx, reviewId, { days: 30 })))).toMatch(/1 to 14 days/);
    // Visitors can't read review tables directly.
    expect(await guest((tx) => tx.select().from(studioItems))).toEqual([]);
  });

  it("a guest token reaches only its own review (never another client account)", async () => {
    const other = await as(u.owner, (tx) => createStudioItem(tx, { agencyId, subAccountId: subB, userId: u.owner }, "Gym flyer"));
    await as(u.owner, (tx) => updateStudioItem(tx, other, { title: "Gym flyer", content: textToContent("Join now") }));
    const otherReview = await as(u.owner, (tx) => sendForReview(tx, other));
    await guest((tx) => guestDecide(tx, token, "smile123", { name: "Dr Mehta", decision: "changes_requested", note: "Tweak the CTA" }));
    const b = await as(u.owner, (tx) => getStudioItem(tx, subB, other));
    expect(b!.current!.id).toBe(otherReview);
    expect(b!.current!.status).toBe("in_review");
    expect(b!.comments).toEqual([]);
    const a = await as(u.owner, (tx) => getStudioItem(tx, subA, itemId));
    expect(a!.item.status).toBe("changes_requested");
    expect(a!.current).toMatchObject({ status: "changes_requested", decidedByGuest: "Dr Mehta", decisionNote: "Tweak the CTA" });
    // A closed review can't be decided again, by guests or in the app.
    expect(await errorOf(guest((tx) => guestDecide(tx, token, "smile123", { name: "Dr Mehta", decision: "approved" })))).toMatch(/already closed/);
    expect(await errorOf(as(u.reviewer, (tx) => reviewDecide(tx, reviewId, "approved")))).toMatch(/already closed/);
  });

  it("an in-app reviewer approves; downstream reads only the approved copy", async () => {
    expect(await as(u.owner, (tx) => approvedContent(tx, "doc", itemId))).toBeNull();
    await as(u.owner, (tx) => updateStudioItem(tx, itemId, { title: "Landing page copy", content: textToContent("Headline: Final\n\nBook today.") }));
    const round2 = await as(u.owner, (tx) => sendForReview(tx, itemId));
    expect(await errorOf(as(u.member, (tx) => reviewDecide(tx, round2, "approved")))).toMatch(/permission/);
    await as(u.reviewer, (tx) => reviewDecide(tx, round2, "approved", "Good to go"));
    const view = await as(u.owner, (tx) => getStudioItem(tx, subA, itemId));
    expect(view!.item).toMatchObject({ status: "approved", approvedReviewId: round2 });
    expect(await as(u.owner, (tx) => approvedContent(tx, "doc", itemId))).toEqual(textToContent("Headline: Final\n\nBook today."));
    // Editing the draft afterwards doesn't change what's approved.
    await as(u.owner, (tx) => updateStudioItem(tx, itemId, { title: "Landing page copy", content: textToContent("Unreviewed change") }));
    expect(await as(u.owner, (tx) => approvedContent(tx, "doc", itemId))).toEqual(textToContent("Headline: Final\n\nBook today."));
    // Someone without the module gets nothing.
    expect(await as(u.member, (tx) => approvedContent(tx, "doc", itemId))).toBeNull();
    // The first guest link belonged to the closed round.
    expect(await errorOf(as(u.owner, (tx) => createReviewLink(tx, reviewId)))).toMatch(/closed/);
    // Links to the earlier round are still listed (marked older), so the team can turn them off.
    const listed = view!.links;
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.every((l) => l.older)).toBe(true);
    const live = listed.find((l) => !l.revokedAt)!;
    await as(u.owner, (tx) => revokeReviewLink(tx, live.id));
    expect((await as(u.owner, (tx) => getStudioItem(tx, subA, itemId)))!.links.find((l) => l.id === live.id)!.revokedAt).not.toBeNull();
  });
});

describe("import from Google Drive", () => {
  it("long text: paragraphs become blocks, huge paragraphs split, too many paragraphs packed", () => {
    expect(longTextToContent("Title\r\n\r\nFirst line\nsecond line  \n\n\n\u00a0\n\nLast")).toEqual({
      blocks: [{ type: "text", text: "Title" }, { type: "text", text: "First line\nsecond line" }, { type: "text", text: "Last" }],
    });
    const huge = longTextToContent("word ".repeat(9000));
    expect(huge.blocks.length).toBe(3);
    expect(huge.blocks.every((b) => b.type === "text" && b.text.length <= 20_000)).toBe(true);
    const many = longTextToContent(Array.from({ length: 1200 }, (_, i) => `Paragraph ${i}`).join("\n\n"));
    expect(many.blocks.length).toBeLessThanOrEqual(500);
    const all = many.blocks.map((b) => (b.type === "text" ? b.text : "")).join("\n\n");
    expect(all).toContain("Paragraph 0");
    expect(all).toContain("Paragraph 1199");
    expect(longTextToContent(" \n \n").blocks).toEqual([]);
  });

  it("each picked document becomes a draft; empty ones and too many are refused; reviewers can't import", async () => {
    const scope = { agencyId, subAccountId: subA, userId: u.owner };
    const ids = await as(u.owner, (tx) => importStudioDocuments(tx, scope, [{ title: "Webinar script", text: "Hook\n\nBody" }, { title: "", text: "Untitled text" }]));
    expect(ids).toHaveLength(2);
    const first = await as(u.owner, (tx) => getStudioItem(tx, subA, ids[0]!));
    expect(first!.item).toMatchObject({ title: "Webinar script", status: "draft" });
    expect(first!.item.content).toEqual({ blocks: [{ type: "text", text: "Hook" }, { type: "text", text: "Body" }] });
    expect((await as(u.owner, (tx) => getStudioItem(tx, subA, ids[1]!)))!.item.title).toBe("Imported document");
    expect(await errorOf(as(u.owner, (tx) => importStudioDocuments(tx, scope, [{ title: "Blank", text: "  " }])))).toMatch(/"Blank" is empty/);
    expect(await errorOf(as(u.owner, (tx) => importStudioDocuments(tx, scope, Array.from({ length: 11 }, () => ({ title: "x", text: "y" })))))).toMatch(/up to 10/);
    expect(await errorOf(as(u.reviewer, (tx) => importStudioDocuments(tx, { ...scope, userId: u.reviewer }, [{ title: "Mine", text: "x" }])))).toMatch(/can't create/);
  });

  it("drafts can be deleted by editors; review links of a deleted draft stop working", async () => {
    const scope = { agencyId, subAccountId: subA, userId: u.owner };
    const plain = await as(u.owner, (tx) => createStudioItem(tx, scope, "Scratch draft"));
    expect(await errorOf(as(u.reviewer, (tx) => deleteStudioItem(tx, subA, plain)))).toMatch(/Only people who can edit/);
    expect(await errorOf(as(u.owner, (tx) => deleteStudioItem(tx, subB, plain)))).toMatch(/not found/);
    await as(u.owner, (tx) => deleteStudioItem(tx, subA, plain));
    expect(await as(u.owner, (tx) => getStudioItem(tx, subA, plain))).toBeNull();

    const reviewed = await as(u.owner, (tx) => createStudioItem(tx, scope, "Sent draft"));
    await as(u.owner, (tx) => updateStudioItem(tx, reviewed, { title: "Sent draft", content: draft }));
    const review = await as(u.owner, (tx) => sendForReview(tx, reviewed));
    const link = await as(u.owner, (tx) => createReviewLink(tx, review));
    expect(await guest((tx) => guestOpenReview(tx, link, null))).toMatchObject({ ok: true });
    await as(u.owner, (tx) => deleteStudioItem(tx, subA, reviewed));
    expect(await guest((tx) => guestOpenReview(tx, link, null))).toEqual({ ok: false, error: "revoked" });
  });
});
