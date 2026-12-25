import { subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addTeamComment,
  announcePost,
  communityFeed,
  connectEmailChannel,
  createAgency,
  createCommunity,
  createCourse,
  createMemberPost,
  createProduct,
  createSubAccount,
  createTeamPost,
  enrollByEmail,
  ensureGeneralCommunity,
  getCourse,
  listPosts,
  productsForCommunity,
  recentCommunityActivity,
  runBroadcasts,
  saveStudentProfile,
  setProductAccess,
  studentSpace,
  updateCommunity,
  updateCourse,
  type MailMessage,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let helper: string;
let agencyId: string;
let subAccountId: string;
let courseId: string;
let groupId: string;
let generalId: string;
let priya: string;
let asha: string;
let ravi: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, user = owner) => withUser(t.admin, { sub: user }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const mails: MailMessage[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<a${mails.length}@test>` }) });
const contactId = async (email: string) => (await t.admin.execute<{ id: string }>(sql`select id from contacts where email = ${email}`))[0]!.id;
const channel = async (communityId: string, name?: string) => {
  const feed = (await server((tx) => communityFeed(tx, subAccountId, priya, communityId, null)))!;
  return (name ? feed.channels.find((c) => c.name === name) : feed.channels[0])!.id;
};
const productInput = (name: string) => ({ name, description: null, price: 999, currency: "INR" as const, provider: "razorpay" as const, tags: [], successMessage: null, redirectUrl: null });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  helper = await t.createUser("helper@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  // A team member who can use Community but isn't an admin.
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId: helper, role: "user", modules: ["community"] });
  courseId = await as((tx) => createCourse(tx, scope(), "Bootcamp"));
  await as((tx) => updateCourse(tx, subAccountId, courseId, { title: "Bootcamp", description: "", coverImageUrl: "", status: "published" }));
  groupId = (await as((tx) => getCourse(tx, subAccountId, courseId)))!.group!.id;
  for (const [email, name] of [["priya@example.com", "Priya Sharma"], ["asha@example.com", "Asha Rao"], ["ravi@example.com", "Ravi Kumar"]] as const) {
    await as((tx) => enrollByEmail(tx, scope(), courseId, { email, name }));
  }
  [priya, asha, ravi] = [await contactId("priya@example.com"), await contactId("asha@example.com"), await contactId("ravi@example.com")];
  generalId = (await as((tx) => ensureGeneralCommunity(tx, { agencyId, subAccountId })))!;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("announcement emails", () => {
  it("emails a team post once to members who want it, through the broadcast sender", async () => {
    const announcements = await channel(generalId, "Announcements");
    const postId = await as((tx) => createTeamPost(tx, scope(), generalId, { channelId: announcements, title: "Live call Friday", body: "Join us at 7pm." }));
    // No email channel yet: a clear message, nothing queued.
    await expect(as((tx) => announcePost(tx, subAccountId, postId, "https://app.test"))).rejects.toThrow("Connect an email account");
    await as((tx) => connectEmailChannel(tx, scope(), { address: "hi@lc.in", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, transport));

    // Asha turned announcements off, Ravi unsubscribed from emails: only Priya gets it.
    await server((tx) => saveStudentProfile(tx, subAccountId, asha, { bio: "", link: "", notifyReplies: true, notifyAnnouncements: false }));
    await t.admin.execute(sql`update contacts set unsubscribed_at = now() where id = ${ravi}`);
    // Only admins can email members.
    await expect(as((tx) => announcePost(tx, subAccountId, postId, "https://app.test"), helper)).rejects.toThrow("Only admins can email members");

    expect(await as((tx) => announcePost(tx, subAccountId, postId, "https://app.test/"))).toBe(1);
    const [b] = await t.admin.execute<{ id: string; status: string; subject: string; body: string; recipients: number }>(
      sql`select b.id, b.status, b.subject, b.body, b.recipients from broadcasts b join community_posts p on p.broadcast_id = b.id where p.id = ${postId}`,
    );
    expect(b).toMatchObject({ status: "sending", subject: "Live call Friday", recipients: 1 });
    expect(b!.body).toContain(`Join us at 7pm.\n\nOpen it in the community: https://app.test/learn/${subAccountId}/community/${generalId}/p/${postId}`);
    expect((await as((tx) => listPosts(tx, generalId))).find((p) => p.id === postId)?.broadcastId).toBe(b!.id);

    // Only once per post.
    await expect(as((tx) => announcePost(tx, subAccountId, postId, "https://app.test"))).rejects.toThrow("already been emailed");

    // The runner sends it like any broadcast, with an unsubscribe link.
    expect(await runBroadcasts(server, { transport })).toMatchObject({ claimed: 1, sent: 1 });
    expect(mails.map((m) => m.to)).toEqual(["priya@example.com"]);
    expect(mails[0]!.text).toContain("/u/");
  });

  it("only team posts in a live community, and only to that group's members", async () => {
    const ch = await channel(generalId, "General");
    const mine = await server((tx) => createMemberPost(tx, subAccountId, priya, { channelId: ch, title: "", body: "Hi all" }));
    await expect(as((tx) => announcePost(tx, subAccountId, mine as string, "https://app.test"))).rejects.toThrow("Only the team's posts can be emailed");

    // A standalone group with nobody in it: nothing to send.
    const empty = await as((tx) => createCommunity(tx, scope(), "Inner circle"));
    await as((tx) => updateCommunity(tx, subAccountId, empty, { name: "Inner circle", description: "", status: "draft" }));
    const [emptyChannel] = await t.admin.execute<{ id: string }>(sql`select id from community_channels where community_id = ${empty} order by position limit 1`);
    const quiet = await as((tx) => createTeamPost(tx, scope(), empty, { channelId: emptyChannel!.id, title: "", body: "Soon" }));
    await expect(as((tx) => announcePost(tx, subAccountId, quiet, "https://app.test"))).rejects.toThrow("Publish the community first");
    await as((tx) => updateCommunity(tx, subAccountId, empty, { name: "Inner circle", description: "", status: "published" }));
    await expect(as((tx) => announcePost(tx, subAccountId, quiet, "https://app.test"))).rejects.toThrow("No members to email yet");

    // The course group reaches the course's students (Priya; Asha opted out, Ravi unsubscribed).
    const [gc] = await t.admin.execute<{ id: string }>(sql`select id from community_channels where community_id = ${groupId} limit 1`);
    const g = await as((tx) => createTeamPost(tx, scope(), groupId, { channelId: gc!.id, title: "", body: "Week 2 is open" }));
    expect(await as((tx) => announcePost(tx, subAccountId, g, "https://app.test"))).toBe(1);
    const [b] = await t.admin.execute<{ subject: string }>(sql`select b.subject from broadcasts b join community_posts p on p.broadcast_id = b.id where p.id = ${g}`);
    expect(b!.subject).toBe("Bootcamp: a new announcement");
  });

  it("other accounts can't email someone else's members", async () => {
    const stranger = await t.createUser("stranger@example.com");
    await withUser(t.admin, { sub: stranger }, (tx) => createAgency(tx, { name: "Else", slug: "else" }));
    const [gc] = await t.admin.execute<{ id: string }>(sql`select id from community_channels where community_id = ${groupId} limit 1`);
    const post = await as((tx) => createTeamPost(tx, scope(), groupId, { channelId: gc!.id, title: "", body: "Another" }));
    const error = await withUser(t.admin, { sub: stranger }, (tx) => tx.execute(sql`select app.community_announce(${post}::uuid, 'https://x.test')`)).catch((e: unknown) => e);
    expect((error as { cause?: { code?: string } }).cause?.code).toBe("42501");
    // The audience helper is internal.
    const inner = await as((tx) => tx.execute(sql`select * from app.community_audience(${groupId}::uuid)`)).catch((e: unknown) => e);
    expect((inner as { cause?: { code?: string } }).cause?.code).toBe("42501");
  });
});

describe("which products give access", () => {
  it("a product set to give a group opens it on purchase, and shows on the group", async () => {
    const vip = await as((tx) => createCommunity(tx, scope(), "VIP lounge"));
    await as((tx) => updateCommunity(tx, subAccountId, vip, { name: "VIP lounge", description: "", status: "published" }));
    const courseProduct = await as((tx) => createProduct(tx, { agencyId, subAccountId }, { ...productInput("Bootcamp"), courseId }));
    const vipProduct = await as((tx) => createProduct(tx, { agencyId, subAccountId }, productInput("VIP pass")));
    expect(await as((tx) => productsForCommunity(tx, subAccountId, vip))).toEqual([]);
    expect(await as((tx) => productsForCommunity(tx, subAccountId, groupId))).toEqual([expect.objectContaining({ id: courseProduct, via: "course" })]);

    // Only people who manage payments, and only this account's communities.
    await expect(as((tx) => setProductAccess(tx, subAccountId, vipProduct, { communityId: vip }), helper)).rejects.toThrow("You need permission to manage payments to change products");
    await expect(as((tx) => setProductAccess(tx, subAccountId, vipProduct, { communityId: "00000000-0000-4000-8000-000000000000" }))).rejects.toThrow("isn't in this account");
    await as((tx) => setProductAccess(tx, subAccountId, vipProduct, { communityId: vip }));
    expect(await as((tx) => productsForCommunity(tx, subAccountId, vip))).toEqual([expect.objectContaining({ id: vipProduct, via: "direct", name: "VIP pass" })]);
    // Leaving a field out keeps it.
    await as((tx) => setProductAccess(tx, subAccountId, courseProduct, { communityId: vip }));
    const [row] = await t.admin.execute<{ course_id: string; community_id: string }>(sql`select course_id, community_id from products where id = ${courseProduct}`);
    expect(row).toEqual({ course_id: courseId, community_id: vip });
    await as((tx) => setProductAccess(tx, subAccountId, courseProduct, { communityId: null }));

    // Locked for a new contact, with the VIP pass on offer; paying opens it.
    const meera = (await t.admin.execute<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, email, first_name) values (${agencyId}, ${subAccountId}, 'meera@example.com', 'Meera') returning id`))[0]!.id;
    const locked = (await server((tx) => studentSpace(tx, subAccountId, meera))).groups.find((g) => g.id === vip)!;
    expect(locked).toMatchObject({ access: false });
    await t.admin.execute(sql`insert into orders (id, agency_id, sub_account_id, product_id, product_name, provider, provider_ref, amount, currency, contact_id)
      values (gen_random_uuid(), ${agencyId}, ${subAccountId}, ${vipProduct}, 'VIP pass', 'razorpay', 'plink_vip1', 99900, 'INR', ${meera})`);
    await t.admin.execute(sql`update orders set status = 'paid' where provider_ref = 'plink_vip1'`);
    const space = await server((tx) => studentSpace(tx, subAccountId, meera));
    expect(space.groups.find((g) => g.id === vip)).toMatchObject({ access: true });
    expect(space.general).toMatchObject({ access: true });
  });
});

describe("recent activity", () => {
  it("lists the latest posts and comments across spaces, newest first", async () => {
    const ch = await channel(generalId, "Wins");
    const post = await server((tx) => createMemberPost(tx, subAccountId, priya, { channelId: ch, title: "", body: "Got my first result!" }));
    await as((tx) => addTeamComment(tx, scope(), post as string, "Amazing, well done"));
    const list = await as((tx) => recentCommunityActivity(tx, subAccountId, 5));
    expect(list).toHaveLength(5);
    expect(list[0]).toMatchObject({ kind: "comment", postId: post, body: "Amazing, well done", team: true, community: "Community" });
    expect(list[1]).toMatchObject({ kind: "post", postId: post, author: "Priya Sharma", team: false });
    for (let i = 1; i < list.length; i++) expect(list[i - 1]!.createdAt.getTime()).toBeGreaterThanOrEqual(list[i]!.createdAt.getTime());
    // Other accounts see nothing.
    const other = await t.createUser("other@example.com");
    expect(await withUser(t.admin, { sub: other }, (tx) => recentCommunityActivity(tx, subAccountId))).toEqual([]);
  });
});
