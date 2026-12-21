import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addLesson,
  addMemberComment,
  addModule,
  addTeamComment,
  communityFeed,
  connectEmailChannel,
  createAgency,
  createCourse,
  createMemberPost,
  createSubAccount,
  enrollByEmail,
  ensureGeneralCommunity,
  levelFor,
  saveStudentProfile,
  sendReplyNotice,
  setEnrollmentStatus,
  setLessonDone,
  setPointsRules,
  studentLeaderboard,
  studentMembers,
  studentProfile,
  toggleLike,
  updateCourse,
  type MailMessage,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let courseId: string;
let lessons: string[];
let priya: string;
let asha: string;
let ravi: string;
let generalChannel: string;
let generalId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const mails: MailMessage[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<m${mails.length}@test>` }) });
const enrollment = async (contact: string) => (await t.admin.execute<{ id: string }>(sql`select id from course_enrollments where contact_id = ${contact}`))[0]!.id;
const setAccess = async (contact: string, status: "active" | "revoked") => {
  const id = await enrollment(contact);
  await as((tx) => setEnrollmentStatus(tx, subAccountId, id, status));
};
const contactId = async (email: string) => (await t.admin.execute<{ id: string }>(sql`select id from contacts where email = ${email}`))[0]!.id;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  await as((tx) => connectEmailChannel(tx, scope(), { address: "hi@lc.in", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
  courseId = await as((tx) => createCourse(tx, scope(), "Bootcamp"));
  await as((tx) => updateCourse(tx, subAccountId, courseId, { title: "Bootcamp", description: "", coverImageUrl: "", status: "published" }));
  await as((tx) => addModule(tx, { agencyId, subAccountId }, courseId, "Week 1"));
  const mod = (await t.admin.execute<{ id: string }>(sql`select id from course_modules where course_id = ${courseId}`))[0]!.id;
  lessons = [await as((tx) => addLesson(tx, { agencyId, subAccountId }, courseId, mod, "One")), await as((tx) => addLesson(tx, { agencyId, subAccountId }, courseId, mod, "Two"))];
  for (const [email, name] of [["priya@example.com", "Priya Sharma"], ["asha@example.com", "Asha Rao"], ["ravi@example.com", "Ravi Kumar"]] as const) {
    await as((tx) => enrollByEmail(tx, scope(), courseId, { email, name }));
  }
  [priya, asha, ravi] = [await contactId("priya@example.com"), await contactId("asha@example.com"), await contactId("ravi@example.com")];
  generalId = (await as((tx) => ensureGeneralCommunity(tx, { agencyId, subAccountId })))!;
  generalChannel = (await server((tx) => communityFeed(tx, subAccountId, priya, generalId, null)))!.channels.find((c) => c.name === "General")!.id;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("points, levels and the leaderboard", () => {
  it("levels follow the points steps", () => {
    expect(levelFor(0)).toEqual({ level: 1, toNext: 5, nextAt: 5, from: 0 });
    expect(levelFor(5)).toMatchObject({ level: 2, toNext: 15 });
    expect(levelFor(154)).toMatchObject({ level: 4, toNext: 1 });
    expect(levelFor(40_000)).toMatchObject({ level: 9, toNext: null, nextAt: null });
  });

  it("counts posts, comments, likes received and finished lessons", async () => {
    // Only these four here: the introduction, module and course rules are off (they have their own tests).
    await as((tx) => setPointsRules(tx, scope(), ["intro_post", "module_completed", "course_completed"].map((key) => ({ key: key as "intro_post", enabled: false }))));
    // Priya: 2 posts (4) + 2 lessons (2) + 2 likes from others (2) = 8. Asha: 1 comment (1). Ravi: nothing.
    const p1 = await server((tx) => createMemberPost(tx, subAccountId, priya, { channelId: generalChannel, title: "Hi", body: "Hello all" }));
    await server((tx) => createMemberPost(tx, subAccountId, priya, { channelId: generalChannel, title: "", body: "Week 1 done" }));
    for (const l of lessons) await server((tx) => setLessonDone(tx, subAccountId, priya, l, true));
    await server((tx) => toggleLike(tx, subAccountId, asha, p1));
    await server((tx) => toggleLike(tx, subAccountId, ravi, p1));
    await server((tx) => toggleLike(tx, subAccountId, priya, p1)); // her own like doesn't count
    await server((tx) => addMemberComment(tx, subAccountId, asha, p1, "Welcome!"));
    // The team's posts and comments don't score.
    await as((tx) => addTeamComment(tx, scope(), p1, "Great to have you"));

    const board = (await server((tx) => studentLeaderboard(tx, subAccountId, ravi, "all")))!;
    expect(board.members).toBe(3);
    expect(board.top.map((r) => [r.name, r.points, r.level, r.rank])).toEqual([["Priya S", 8, 2, 1], ["Asha R", 1, 1, 2]]);
    expect(board.me).toEqual({ points: 0, level: 1, period_points: 0, rank: null });
    expect(board.levels.slice(0, 2)).toEqual([{ level: 1, members: 2 }, { level: 2, members: 1 }]);
    expect((await server((tx) => studentLeaderboard(tx, subAccountId, priya, "7d")))!.me).toEqual({ points: 8, level: 2, period_points: 8, rank: 1 });

    // Older activity drops out of the 7- and 30-day boards but stays in all time.
    // Points are dated when they were earned (the ledger and its daily rollup), so move those back too.
    await t.admin.execute(sql`update community_posts set created_at = now() - interval '40 days' where author_contact_id = ${priya}`);
    await t.admin.execute(sql`update community_points_ledger set day = day - 40, created_at = created_at - interval '40 days'
      where contact_id = ${priya} and source_type = 'post'`);
    await t.admin.execute(sql`delete from community_points_daily where contact_id = ${priya}`);
    await t.admin.execute(sql`insert into community_points_daily (agency_id, sub_account_id, portal_id, contact_id, day, points)
      select agency_id, sub_account_id, portal_id, contact_id, day, sum(points)::int from community_points_ledger
      where contact_id = ${priya} group by 1, 2, 3, 4, 5`);
    expect((await server((tx) => studentLeaderboard(tx, subAccountId, priya, "30d")))!.me).toMatchObject({ points: 8, period_points: 4 });

    // Taking it back takes the points away.
    await server((tx) => setLessonDone(tx, subAccountId, priya, lessons[0]!, false));
    expect((await server((tx) => studentProfile(tx, subAccountId, priya)))!.points).toBe(7);
  });

  it("shows only current members; people without access can't see the board", async () => {
    await setAccess(ravi, "revoked");
    expect(await server((tx) => studentLeaderboard(tx, subAccountId, ravi, "all"))).toBeNull();
    expect(await server((tx) => studentMembers(tx, subAccountId, ravi, null))).toBeNull();
    const dir = (await server((tx) => studentMembers(tx, subAccountId, priya, null)))!;
    expect(dir.total).toBe(2);
    expect(dir.members.map((m) => [m.name, m.level, m.me])).toEqual([["Priya S", 2, true], ["Asha R", 1, false]]);
    expect(Object.keys(dir.members[0]!)).not.toContain("email");
    // Search only matches the name members see (first name and last initial).
    expect((await server((tx) => studentMembers(tx, subAccountId, priya, "ash")))!.members.map((m) => m.name)).toEqual(["Asha R"]);
    expect((await server((tx) => studentMembers(tx, subAccountId, priya, "sharma")))!.members).toEqual([]);
    await setAccess(ravi, "active");
  });
});

describe("profiles and reply emails", () => {
  it("members save a bio, a link and their email settings", async () => {
    expect(await server((tx) => studentProfile(tx, subAccountId, asha))).toMatchObject({ name: "Asha R", bio: null, notify_replies: true, notify_announcements: true });
    await server((tx) => saveStudentProfile(tx, subAccountId, asha, { bio: "Mum of two, Pune", link: "asha.in", notifyReplies: true, notifyAnnouncements: false }));
    expect(await server((tx) => studentProfile(tx, subAccountId, asha))).toMatchObject({ bio: "Mum of two, Pune", link: "https://asha.in", notify_announcements: false });
    expect((await server((tx) => studentMembers(tx, subAccountId, priya, "asha")))!.members[0]).toMatchObject({ bio: "Mum of two, Pune", link: "https://asha.in" });
    await expect(server((tx) => saveStudentProfile(tx, subAccountId, asha, { bio: "x".repeat(501), link: "", notifyReplies: true, notifyAnnouncements: true }))).rejects.toThrow("500");
    await expect(server((tx) => saveStudentProfile(tx, subAccountId, asha, { bio: "", link: "javascript:alert(1)", notifyReplies: true, notifyAnnouncements: true }))).rejects.toThrow("web address");
    await setAccess(ravi, "revoked");
    await expect(server((tx) => saveStudentProfile(tx, subAccountId, ravi, { bio: "hi", link: "", notifyReplies: true, notifyAnnouncements: true }))).rejects.toThrow("access");
    await setAccess(ravi, "active");
  });

  it("emails the post's author when someone replies, at most every 30 minutes, unless switched off", async () => {
    mails.length = 0;
    const post = await server((tx) => createMemberPost(tx, subAccountId, asha, { channelId: generalChannel, title: "Diet tips?", body: "What do you eat?" }));
    const own = await server((tx) => addMemberComment(tx, subAccountId, asha, post, "Me first"));
    expect(await server((tx) => sendReplyNotice(tx, own, "https://app.test", { transport }))).toBeNull();

    const c1 = await server((tx) => addMemberComment(tx, subAccountId, priya, post, "Lots of greens"));
    expect(await server((tx) => sendReplyNotice(tx, c1, "https://app.test", { transport }))).toBeTruthy();
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: "asha@example.com", subject: "Priya S replied to your post" });
    expect(String(mails[0]!.text)).toContain(`https://app.test/learn/${subAccountId}/community/${generalId}/p/${post}`);
    expect(String(mails[0]!.text)).toContain("Lots of greens");

    // A second reply soon after doesn't email again.
    const c2 = await as((tx) => addTeamComment(tx, scope(), post, "Try millets"));
    expect(await server((tx) => sendReplyNotice(tx, c2, "https://app.test", { transport }))).toBeNull();
    await t.admin.execute(sql`update member_profiles set last_reply_email_at = now() - interval '31 minutes' where contact_id = ${asha}`);
    expect(await server((tx) => sendReplyNotice(tx, c2, "https://app.test", { transport }))).toBeTruthy();
    expect(mails.at(-1)).toMatchObject({ to: "asha@example.com", subject: expect.stringMatching(/ replied to your post$/) });

    // Switched off: no email.
    await t.admin.execute(sql`update member_profiles set last_reply_email_at = null where contact_id = ${asha}`);
    await server((tx) => saveStudentProfile(tx, subAccountId, asha, { bio: "", link: "", notifyReplies: false, notifyAnnouncements: false }));
    const c3 = await server((tx) => addMemberComment(tx, subAccountId, ravi, post, "Same here"));
    expect(await server((tx) => sendReplyNotice(tx, c3, "https://app.test", { transport }))).toBeNull();
    expect(mails).toHaveLength(2);
  });
});
