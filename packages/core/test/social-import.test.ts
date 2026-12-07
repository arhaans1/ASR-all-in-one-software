import { mediaAssets, socialAccounts, socialPosts, socialPostTargets, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, encryptSecret, importSocialPosts, parseImportDate, parseImportTime } from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let inboxUser: string;
let agencyId: string;
let subAccountId: string;
let fb: string;
let otherFb: string;
let otherSub: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = (userId = owner) => ({ agencyId, subAccountId, userId });
const NOW = new Date("2026-12-07T06:00:00Z");

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  inboxUser = await t.createUser("inbox@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR Media", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other" }));
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId: inboxUser, role: "user", modules: ["conversations", "contacts"] });
  const token = encryptSecret("page-token-111");
  const [a, b] = await t.admin
    .insert(socialAccounts)
    .values([
      { agencyId, subAccountId, platform: "facebook", externalId: "111", pageId: "111", name: "Smile Dental", encryptedToken: token, connectedBy: owner },
      { agencyId, subAccountId: otherSub, platform: "facebook", externalId: "222", pageId: "222", name: "Other", encryptedToken: token, connectedBy: owner },
    ])
    .returning({ id: socialAccounts.id });
  fb = a!.id;
  otherFb = b!.id;
});
afterAll(async () => {
  await t?.cleanup();
});

describe("Social planner bulk upload (CSV)", () => {
  it("reads Indian and ISO dates and 12- or 24-hour times", () => {
    expect(parseImportDate("2026-12-25")).toBe("2026-12-25");
    expect(parseImportDate("25/12/2026")).toBe("2026-12-25");
    expect(parseImportDate("5-1-2027")).toBe("2027-01-05");
    expect(parseImportDate("31/02/2027")).toBeNull();
    expect(parseImportDate("Dec 25")).toBeNull();
    expect(parseImportTime("18:30")).toBe("18:30");
    expect(parseImportTime("6:30 pm")).toBe("18:30");
    expect(parseImportTime("12 AM")).toBe("00:00");
    expect(parseImportTime("12:15 p.m.")).toBe("12:15");
    expect(parseImportTime("09:05:00")).toBe("09:05");
    expect(parseImportTime("25:00")).toBeNull();
    expect(parseImportTime("6")).toBeNull();
  });

  it("schedules one post per row in the account's time zone and reports the rows it skipped", async () => {
    const result = await as(owner, (tx) =>
      importSocialPosts(
        tx,
        scope(),
        {
          rows: [
            { date: "25/12/2026", time: "10:00", text: "Merry Christmas!", firstComment: "Book: example.com" },
            { date: "2026-12-26", time: "6:30 pm", text: "Year-end offer" },
            { date: "", time: "", text: "No date" },
            { date: "31/02/2027", time: "10:00", text: "Bad date" },
            { date: "2026-12-27", time: "10:00", text: "   " },
            { date: "2026-12-01", time: "10:00", text: "In the past" },
          ],
          accountIds: [fb],
          action: "schedule",
        },
        "Asia/Kolkata",
        NOW,
      ),
    );
    expect(result.created).toBe(2);
    expect(result.problems).toEqual([
      { row: 4, message: "Add a date and time to schedule it." },
      { row: 5, message: '"31/02/2027" isn\'t a date (use 2026-12-25 or 25/12/2026).' },
      { row: 6, message: "No text." },
      { row: 7, message: "That time has passed. Pick a later time, or use Post now." },
    ]);
    const posts = await t.admin.select().from(socialPosts).where(eq(socialPosts.subAccountId, subAccountId));
    const byBody = new Map(posts.map((p) => [p.body, p]));
    expect(byBody.get("Merry Christmas!")).toMatchObject({ status: "scheduled", firstComment: "Book: example.com", createdBy: owner });
    expect(byBody.get("Merry Christmas!")!.scheduledAt!.toISOString()).toBe("2026-12-25T04:30:00.000Z");
    expect(byBody.get("Year-end offer")!.scheduledAt!.toISOString()).toBe("2026-12-26T13:00:00.000Z");
    const targets = await t.admin.select({ accountId: socialPostTargets.accountId }).from(socialPostTargets).where(eq(socialPostTargets.postId, byBody.get("Year-end offer")!.id));
    expect(targets).toEqual([{ accountId: fb }]);
  });

  it("saves drafts (dates optional), refuses another account's Page and people without the planner", async () => {
    const drafts = await as(owner, (tx) => importSocialPosts(tx, scope(), { rows: [{ date: "", time: "", text: "Idea one" }, { date: "1/1/2027", time: "9 am", text: "Idea two" }], accountIds: [], action: "draft" }, "Asia/Kolkata", NOW));
    expect(drafts).toEqual({ created: 2, problems: [] });
    const [two] = await t.admin.select().from(socialPosts).where(eq(socialPosts.body, "Idea two"));
    expect(two).toMatchObject({ status: "draft" });
    expect(two!.scheduledAt!.toISOString()).toBe("2027-01-01T03:30:00.000Z");

    const theirs = await as(owner, (tx) => importSocialPosts(tx, scope(), { rows: [{ date: "1/1/2027", time: "9 am", text: "Wrong page" }], accountIds: [otherFb], action: "schedule" }, "Asia/Kolkata", NOW));
    expect(theirs).toEqual({ created: 0, problems: [{ row: 2, message: "One of those accounts isn't connected here." }] });
    await expect(as(owner, (tx) => importSocialPosts(tx, scope(), { rows: [{ date: "1/1/2027", time: "9 am", text: "x" }], accountIds: [], action: "schedule" }, "Asia/Kolkata", NOW))).rejects.toThrow("Pick the accounts to post to.");

    const blocked = await as(inboxUser, (tx) => importSocialPosts(tx, scope(inboxUser), { rows: [{ date: "", time: "", text: "Sneaky" }], accountIds: [], action: "draft" }, "Asia/Kolkata", NOW));
    expect(blocked.created).toBe(0);
    expect(await t.admin.select().from(socialPosts).where(eq(socialPosts.body, "Sneaky"))).toEqual([]);
  });

  it("attaches pictures from the account's media library by file name or link", async () => {
    const file = (sub: string, name: string, n: number) => ({ agencyId, subAccountId: sub, folder: "social", name, path: `${sub}/social/${n}-${name}`, mime: name.endsWith(".mp4") ? "video/mp4" : "image/jpeg" });
    await t.admin.insert(mediaAssets).values([file(subAccountId, "christmas.jpg", 1), file(subAccountId, "offer.jpg", 2), file(subAccountId, "logo.jpg", 3), file(subAccountId, "logo.jpg", 4), file(otherSub, "theirs.jpg", 5)]);
    const link = (path: string) => `https://abc.supabase.co/storage/v1/object/public/media/${path.split("/").map(encodeURIComponent).join("/")}`;
    const result = await as(owner, (tx) =>
      importSocialPosts(
        tx,
        scope(),
        {
          rows: [
            { date: "", time: "", text: "With a picture", media: "christmas.jpg" },
            { date: "", time: "", text: "Two pictures", media: ` christmas.jpg ; ${link(`${subAccountId}/social/2-offer.jpg`)}` },
            { date: "", time: "", text: "Same name twice", media: "logo.jpg" },
            { date: "", time: "", text: "Not there", media: "missing.jpg" },
            { date: "", time: "", text: "Their file", media: link(`${otherSub}/social/5-theirs.jpg`) },
          ],
          accountIds: [fb],
          action: "draft",
        },
        "Asia/Kolkata",
        NOW,
      ),
    );
    expect(result.created).toBe(2);
    expect(result.problems).toEqual([
      { row: 4, message: 'Several files in the media library are named "logo.jpg". Use the file\'s link instead.' },
      { row: 5, message: 'No file named "missing.jpg" in the media library.' },
      { row: 6, message: `"${link(`${otherSub}/social/5-theirs.jpg`)}" isn't in this account's media library.` },
    ]);
    const [one] = await t.admin.select().from(socialPosts).where(eq(socialPosts.body, "With a picture"));
    expect(one!.media.map((m) => m.path)).toEqual([`${subAccountId}/social/1-christmas.jpg`]);
    const [two] = await t.admin.select().from(socialPosts).where(eq(socialPosts.body, "Two pictures"));
    expect(two!.media.map((m) => [m.path, m.kind])).toEqual([
      [`${subAccountId}/social/1-christmas.jpg`, "image"],
      [`${subAccountId}/social/2-offer.jpg`, "image"],
    ]);
  });
});
