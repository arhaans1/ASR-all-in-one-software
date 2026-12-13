import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addMemberComment,
  communityFeed,
  createAgency,
  createCourse,
  createMemberPost,
  createSubAccount,
  enrollByEmail,
  ensureGeneralCommunity,
  notificationHref,
  studentNotifications,
  updateCourse,
} from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let generalId: string;
let priya: string;
let asha: string;
let ravi: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const mentions = async (contact: string) => (await server((tx) => studentNotifications(tx, subAccountId, contact))).items.filter((n) => n.kind === "mention");

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  const courseId = await as((tx) => createCourse(tx, scope(), "Bootcamp"));
  await as((tx) => updateCourse(tx, subAccountId, courseId, { title: "Bootcamp", description: "", coverImageUrl: "", status: "published" }));
  priya = await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "priya@example.com", name: "Priya Sharma" }));
  asha = await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "asha@example.com", name: "Asha Rao" }));
  ravi = await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "ravi@example.com", name: "Ravi" }));
  generalId = (await as((tx) => ensureGeneralCommunity(tx, { agencyId, subAccountId })))!;
  await t.admin.execute(sql`update communities set status = 'published' where id = ${generalId}`);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("community mentions", () => {
  it("notify the member named with @ in a post or comment, once, and not for their own posts' comments", async () => {
    const feed = (await server((tx) => communityFeed(tx, subAccountId, priya, generalId, null)))!;
    const channelId = feed.channels.find((c) => !c.team_only)!.id;
    // "Priya S" is how Priya's name shows in the community.
    const post = await server((tx) => createMemberPost(tx, subAccountId, asha, { channelId, title: "Day 3", body: "Thanks @priya s for the recipe! cc @Ravi." }));
    const [m] = await mentions(priya);
    expect(m).toMatchObject({ kind: "mention", by: "Asha R", title: "Day 3", post_id: post });
    expect(notificationHref(`/learn/${subAccountId}`, m!)).toBe(`/learn/${subAccountId}/community/${generalId}/p/${post}`);
    expect(await mentions(ravi)).toHaveLength(1);

    // A comment mentioning her counts too; "@Priya Sharma" (not her community name) and "@Priya Sx" don't.
    await server((tx) => addMemberComment(tx, subAccountId, ravi, post, "Agree with @Priya S"));
    await server((tx) => addMemberComment(tx, subAccountId, ravi, post, "@Priya Sx and email@Priya S.com"));
    expect(await mentions(priya)).toHaveLength(2);

    // Comments on her own post come as "comment", not again as "mention"; her own mentions of herself don't count.
    const mine = await server((tx) => createMemberPost(tx, subAccountId, priya, { channelId, title: "My week", body: "Me, @Priya S, again" }));
    await server((tx) => addMemberComment(tx, subAccountId, asha, mine, "Well done @Priya S"));
    const all = (await server((tx) => studentNotifications(tx, subAccountId, priya))).items;
    expect(all.filter((n) => n.kind === "mention")).toHaveLength(2);
    expect(all.filter((n) => n.kind === "comment")).toHaveLength(1);

    // Losing access removes them.
    await t.admin.execute(sql`update course_enrollments set status = 'revoked' where contact_id = ${priya}`);
    expect(await mentions(priya)).toEqual([]);
  });
});
