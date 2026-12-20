import { courseEnrollments, withService, withServiceRolledBack, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addDomain,
  addLesson,
  addModule,
  connectEmailChannel,
  createAgency,
  createContact,
  createCourse,
  createSubAccount,
  createWorkflow,
  deleteCourse,
  enrollByEmail,
  getCourse,
  listCourses,
  listStudents,
  moveItem,
  portalLinkMessage,
  memberPortalUrl,
  portalUrl,
  portalShareLinks,
  safePortalNext,
  setPortalSlug,
  suggestPortalSlug,
  portalTarget,
  runDueWorkflows,
  saveWorkflow,
  sendStudentLink,
  setEnrollmentStatus,
  setLessonDone,
  setWorkflowStatus,
  PREVIEW_TTL,
  signStudentPreviewToken,
  signStudentToken,
  studentCourse,
  studentHome,
  studentLesson,
  updateCourse,
  updateLesson,
  updateModule,
  verifyStudentPreviewToken,
  verifyStudentToken,
  videoEmbed,
  type MailMessage,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const mails: MailMessage[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<m${mails.length}>` }) });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  await as(owner, (tx) => connectEmailChannel(tx, { agencyId, subAccountId, userId: owner }, { address: "hi@lc.in", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("courses", () => {
  it("embeds videos only from https links we understand", () => {
    expect(videoEmbed("https://youtu.be/dQw4w9WgXcQ")).toMatchObject({ kind: "iframe", src: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0" });
    expect(videoEmbed("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10")).toMatchObject({ provider: "YouTube" });
    expect(videoEmbed("https://vimeo.com/123456789/abcdef1234")).toMatchObject({ src: "https://player.vimeo.com/video/123456789?h=abcdef1234" });
    expect(videoEmbed("https://drive.google.com/file/d/1AbCdEfGhIjK/view")).toEqual({ kind: "video", provider: "Google Drive", src: "https://drive.usercontent.google.com/download?id=1AbCdEfGhIjK&export=download&confirm=t", fallback: "https://drive.google.com/file/d/1AbCdEfGhIjK/preview" });
    expect(videoEmbed("https://cdn.example.com/v.mp4")).toEqual({ kind: "video", src: "https://cdn.example.com/v.mp4" });
    // Library videos (MP4 or MOV, in Supabase Storage or R2) play in the built-in player.
    expect(videoEmbed("https://media.example.com/sub/other/clip.MOV")).toEqual({ kind: "video", src: "https://media.example.com/sub/other/clip.MOV" });
    expect(videoEmbed("https://x.supabase.co/storage/v1/object/public/media/sub/other/a.m4v")).toMatchObject({ kind: "video" });
    expect(videoEmbed("javascript:alert(1)")).toBeNull();
    expect(videoEmbed("http://insecure.example.com/x")).toBeNull();
  });

  it("portal links go to the portal's own address (docs/COURSES.md \"Portal address\")", async () => {
    const scope = { agencyId, subAccountId };
    expect(await as(owner, (tx) => portalUrl(tx, subAccountId, "https://app.test/"))).toBe(`https://app.test/learn/${subAccountId}`);
    expect(suggestPortalSlug("Let's Conceive — Naturally!")).toBe("let-s-conceive-naturally");
    expect(suggestPortalSlug("Zé")).toBe("ze-club");
    await expect(as(owner, (tx) => setPortalSlug(tx, scope, "No Spaces"))).rejects.toThrow("Use 3–32 lowercase letters");
    expect(await as(owner, (tx) => setPortalSlug(tx, scope, "conceive"))).toEqual({ slug: "conceive", old: null });
    expect(await as(owner, (tx) => portalUrl(tx, subAccountId, "https://app.test"))).toBe("https://app.test/learn/conceive");
    expect(await server((tx) => memberPortalUrl(tx, subAccountId, "https://app.test"))).toBe("https://app.test/learn/conceive");
    const d = await as(owner, (tx) => addDomain(tx, scope, "learn.letsconceive.test"));
    expect(await as(owner, (tx) => portalUrl(tx, subAccountId, "https://app.test"))).toBe("https://app.test/learn/conceive"); // pending
    await t.admin.execute(sql`update domains set status = 'active' where id = ${d.id}`);
    expect(await as(owner, (tx) => portalUrl(tx, subAccountId, "https://app.test"))).toBe("https://learn.letsconceive.test/learn/conceive");
    await t.admin.execute(sql`update domains set purpose = 'portal' where id = ${d.id}`);
    expect(await as(owner, (tx) => portalUrl(tx, subAccountId, "https://app.test"))).toBe("https://learn.letsconceive.test");
    await t.admin.execute(sql`delete from domains where id = ${d.id}`);
    expect(await as(owner, (tx) => setPortalSlug(tx, scope, ""))).toEqual({ slug: null, old: "conceive" });
    expect(await as(owner, (tx) => portalUrl(tx, subAccountId, "https://app.test"))).toBe(`https://app.test/learn/${subAccountId}`);
  });

  it("share links: published courses, live groups and upcoming events; sign-in returns only inside the portal", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const live = await as(owner, (tx) => createCourse(tx, scope, "Share me"));
    await as(owner, (tx) => updateCourse(tx, subAccountId, live, { title: "Share me", description: "", coverImageUrl: "", status: "published" }));
    const draft = await as(owner, (tx) => createCourse(tx, scope, "Not yet"));
    const [g] = await t.admin.execute<{ id: string }>(sql`insert into communities (agency_id, sub_account_id, name, kind, status, join_mode)
      values (${agencyId}, ${subAccountId}, 'Open circle', 'group', 'published', 'open') returning id`);
    await t.admin.execute(sql`insert into communities (agency_id, sub_account_id, name, kind, status) values (${agencyId}, ${subAccountId}, 'Draft circle', 'group', 'draft')`);
    const [e] = await t.admin.execute<{ id: string }>(sql`insert into community_events (agency_id, sub_account_id, community_id, title, starts_at)
      values (${agencyId}, ${subAccountId}, ${g!.id}, 'Live Q&A', now() + interval '1 day') returning id`);
    await t.admin.execute(sql`insert into community_events (agency_id, sub_account_id, community_id, title, starts_at)
      values (${agencyId}, ${subAccountId}, ${g!.id}, 'Last week', now() - interval '7 days')`);
    const links = await as(owner, (tx) => portalShareLinks(tx, subAccountId));
    expect(links.map((l) => [l.kind, l.name, l.path])).toEqual(
      expect.arrayContaining([
        ["course", "Share me", `/c/${live}`],
        ["group", "Open circle", `/groups/${g!.id}`],
        ["event", "Live Q&A", `/calendar?e=${e!.id}`],
      ]),
    );
    expect(links.find((l) => l.kind === "group")?.note).toBe("Anyone can join");
    expect(links.some((l) => l.id === draft || l.name === "Draft circle" || l.name === "Last week")).toBe(false);
    // Someone outside the account sees none of it (RLS).
    const stranger = await t.createUser("stranger-share@example.com");
    expect(await as(stranger, (tx) => portalShareLinks(tx, subAccountId))).toEqual([]);

    expect(safePortalNext("/c/abc?l=1")).toBe("/c/abc?l=1");
    expect(safePortalNext(`/calendar?e=${e!.id}`)).toBe(`/calendar?e=${e!.id}`);
    for (const bad of ["//evil.example", "https://evil.example", "/\\evil.example", "/access/tok", "/google", "c/abc", "/a//b", "/x?y=<script>", 42, null]) {
      expect(safePortalNext(bad)).toBeNull();
    }
  });

  it("builds a course, enrolls students, and the portal shows only what's unlocked", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const courseId = await as(owner, (tx) => createCourse(tx, scope, "Conceive Naturally"));
    let course = (await as(owner, (tx) => getCourse(tx, subAccountId, courseId)))!;
    const m1 = course.modules[0]!;
    await as(owner, (tx) => addModule(tx, { agencyId, subAccountId }, courseId, "Week 2"));
    course = (await as(owner, (tx) => getCourse(tx, subAccountId, courseId)))!;
    const m2 = course.modules[1]!;
    await as(owner, (tx) => updateModule(tx, subAccountId, m2.id, { title: "Week 2", dripDays: 7 }));
    const l1 = await as(owner, (tx) => addLesson(tx, { agencyId, subAccountId }, courseId, m1.id, "Welcome"));
    const l0 = await as(owner, (tx) => addLesson(tx, { agencyId, subAccountId }, courseId, m1.id, "Start here"));
    await as(owner, (tx) => moveItem(tx, subAccountId, "lesson", l0, -1));
    await expect(as(owner, (tx) => updateLesson(tx, subAccountId, l1, { title: "Welcome", videoUrl: "javascript:x", body: "", attachments: [] }))).rejects.toThrow("https://");
    await as(owner, (tx) => updateLesson(tx, subAccountId, l1, { title: "Welcome", videoUrl: "https://youtu.be/dQw4w9WgXcQ", body: "Hello!", attachments: [{ name: "Workbook", url: "https://example.com/wb.pdf" }] }));
    const l2 = await as(owner, (tx) => addLesson(tx, { agencyId, subAccountId }, courseId, m2.id, "Nutrition"));
    expect((await as(owner, (tx) => getCourse(tx, subAccountId, courseId)))!.modules[0]!.lessons.map((l) => l.title)).toEqual(["Start here", "Welcome"]);

    const contactId = await as(owner, (tx) => enrollByEmail(tx, scope, courseId, { email: "Priya@Example.com", name: "Priya Shah" }));
    // Draft courses don't show in the portal; the sign-in link isn't sent, and the team is told why.
    expect(await server((tx) => sendStudentLink(tx, subAccountId, "priya@example.com", "https://app.test", { transport }))).toBe("no_access");
    expect(mails).toHaveLength(0);
    expect(await as(owner, (tx) => portalTarget(tx, subAccountId, { courseId }))).toEqual({ name: "Conceive Naturally", portalId: subAccountId, problem: expect.stringMatching(/"Conceive Naturally" is a draft/) });
    expect(portalLinkMessage("no_access", "It's a draft.", true)).toBe("Added, but no email was sent: It's a draft.");
    await as(owner, (tx) => updateCourse(tx, subAccountId, courseId, { title: "Conceive Naturally", description: "", coverImageUrl: "", status: "published" }));
    expect(await as(owner, (tx) => portalTarget(tx, subAccountId, { courseId }))).toEqual({ name: "Conceive Naturally", problem: null, portalId: subAccountId });
    expect(await server((tx) => sendStudentLink(tx, subAccountId, "nobody@example.com", "https://app.test", { transport }))).toBe("no_access");
    expect(await server((tx) => sendStudentLink(tx, subAccountId, "not an email", "https://app.test", { transport }))).toBe("invalid");
    expect(mails).toHaveLength(0); // unknown email: nothing sent
    // The team's invitation: a welcome email whose link works for 7 days.
    expect(await server((tx) => sendStudentLink(tx, subAccountId, "priya@example.com", "https://app.test", { transport }, { invite: "Conceive Naturally" }))).toBe("sent");
    expect(mails.at(-1)).toMatchObject({ to: "priya@example.com", subject: "You now have access to Conceive Naturally" });
    expect(mails.at(-1)!.text).toContain("Lets Conceive has given you access to Conceive Naturally");
    expect(mails.at(-1)!.text).toContain(`sign in any time at https://app.test/learn/${subAccountId}`);
    const inviteToken = mails.at(-1)!.text.match(/\/access\/(\S+)/)![1]!;
    expect(verifyStudentToken(inviteToken, subAccountId)).toBe(contactId);
    expect(await server((tx) => sendStudentLink(tx, subAccountId, "PRIYA@example.com", "https://app.test", { transport }))).toBe("sent");
    expect(mails.at(-1)!.to).toBe("priya@example.com");
    expect(mails.at(-1)!.subject).toBe("Your sign-in link for Lets Conceive");
    const token = mails.at(-1)!.text.match(/\/access\/(\S+)/)![1]!;
    expect(verifyStudentToken(token, subAccountId)).toBe(contactId);
    // The copy in Conversations never carries the link (anyone with the inbox could sign in as the member).
    const kept = await as(owner, (tx) => tx.execute<{ body: string }>(sql`select m.body from public.messages m join public.conversations c on c.id = m.conversation_id where c.contact_id = ${contactId} and m.subject like 'Your sign-in link%' order by m.created_at desc limit 1`));
    expect(kept[0]!.body).toContain("[sign-in link, only in the email]");
    expect(kept[0]!.body).not.toContain("/access/");
    expect(verifyStudentToken(token, "00000000-0000-4000-8000-000000000000")).toBeNull();
    expect(verifyStudentToken(signStudentToken(subAccountId, contactId, -1000), subAccountId)).toBeNull();
    // "Preview as member": its own token, which never works as a session (nor a session as a preview).
    const preview = signStudentPreviewToken(subAccountId, contactId, PREVIEW_TTL);
    expect(verifyStudentPreviewToken(preview, subAccountId)).toBe(contactId);
    expect(verifyStudentToken(preview, subAccountId)).toBeNull();
    expect(verifyStudentPreviewToken(token, subAccountId)).toBeNull();
    expect(verifyStudentPreviewToken(`preview.${token}`, subAccountId)).toBeNull();
    expect(verifyStudentPreviewToken(preview, "00000000-0000-4000-8000-000000000000")).toBeNull();
    expect(verifyStudentPreviewToken(signStudentPreviewToken(subAccountId, contactId, -1000), subAccountId)).toBeNull();
    // A preview's reads leave nothing behind (student_course records last seen).
    const seen = async () => (await t.admin.execute<{ s: string | null }>(sql`select last_seen_at::text as s from course_enrollments where contact_id = ${contactId}`))[0]!.s;
    const before = await seen();
    expect(await withServiceRolledBack(t.admin, (tx) => studentCourse(tx, subAccountId, contactId, courseId))).toMatchObject({ title: "Conceive Naturally" });
    expect(await seen()).toBe(before);

    const home = (await server((tx) => studentHome(tx, subAccountId, contactId)))!;
    expect(home).toMatchObject({ business_name: "Lets Conceive", courses: [{ title: "Conceive Naturally", lessons: 3, completed: 0 }] });
    const outline = (await server((tx) => studentCourse(tx, subAccountId, contactId, courseId)))!;
    expect(outline.modules.map((m) => [m.title, m.unlocked])).toEqual([["Module 1", true], ["Week 2", false]]);
    expect(await server((tx) => studentLesson(tx, subAccountId, contactId, l1))).toMatchObject({ title: "Welcome", body: "Hello!", attachments: [{ name: "Workbook" }] });
    expect(await server((tx) => studentLesson(tx, subAccountId, contactId, l2))).toBeNull();
    expect(await server((tx) => setLessonDone(tx, subAccountId, contactId, l1, true))).toBe(true);
    const students = await as(owner, (tx) => listStudents(tx, courseId));
    expect(students[0]).toMatchObject({ name: "Priya Shah", completed: 1, source: "manual" });
    expect((await as(owner, (tx) => listCourses(tx, subAccountId)))[0]).toMatchObject({ lessons: 3, students: 1 });

    await as(owner, (tx) => setEnrollmentStatus(tx, subAccountId, students[0]!.id, "revoked"));
    expect(await server((tx) => studentCourse(tx, subAccountId, contactId, courseId))).toBeNull();
  });

  it("automations can give course access", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const courseId = await as(owner, (tx) => createCourse(tx, scope, "Free mini course"));
    const wf = await as(owner, (tx) => createWorkflow(tx, scope, "Lead magnet"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, wf, { name: "Lead magnet", trigger: { type: "tag_added", tag: "mini-course" }, steps: [{ id: "a", type: "grant_course", courseId }] }));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    const c = await as(owner, (tx) => createContact(tx, scope, { firstName: "Ravi", email: "ravi@example.com", tags: ["mini-course"] }));
    await runDueWorkflows(server);
    const [enr] = await t.admin.select().from(courseEnrollments).where((await import("drizzle-orm")).eq(courseEnrollments.contactId, c.id));
    expect(enr).toMatchObject({ courseId, source: "automation", status: "active" });
  });

  it("deleting a course keeps its group unless asked to delete it too", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const groupOf = (courseId: string) => as(owner, async (tx) => (await getCourse(tx, subAccountId, courseId))!.group!.id);
    const groupExists = (id: string) => as(owner, (tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from public.communities where id = ${id}`)).then((r) => r[0]!.n === 1);
    const kept = await as(owner, (tx) => createCourse(tx, scope, "Kept group course"));
    const keptGroup = await groupOf(kept);
    await as(owner, (tx) => deleteCourse(tx, subAccountId, kept));
    expect(await groupExists(keptGroup)).toBe(true);
    const gone = await as(owner, (tx) => createCourse(tx, scope, "Gone group course"));
    const goneGroup = await groupOf(gone);
    await as(owner, (tx) => deleteCourse(tx, subAccountId, gone, { withGroup: true }));
    expect(await groupExists(goneGroup)).toBe(false);
    expect(await groupExists(keptGroup)).toBe(true);
  });
});
