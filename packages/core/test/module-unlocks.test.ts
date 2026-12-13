import { randomBytes } from "node:crypto";
import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addLesson,
  addModule,
  connectEmailChannel,
  createAgency,
  createCourse,
  createSubAccount,
  enrollByEmail,
  getCourse,
  moduleUnlockEmail,
  notificationHref,
  removeMember,
  runModuleUnlockEmails,
  studentNotifications,
  studentProfile,
  studentSaveNotifyUnlocks,
  updateCourse,
  updateModule,
  type MailMessage,
  type TransportFactory,
} from "../src";

// Drip unlock notices (docs/COURSES.md "When a module opens"; Courses & Community 6d).
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.APP_URL = "https://app.example.com";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let courseId: string;
let priya: string;
let meera: string;
const mods: Record<string, string> = {};
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const mails: MailMessage[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<m${mails.length}@test>` }) });
const due = () => server((tx) => tx.execute<{ module_id: string; contact_id: string; module_title: string; lessons: number }>(sql`select * from app.module_unlocks_due(100)`));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clay Studio" }));
  await as((tx) => connectEmailChannel(tx, scope(), { address: "hi@clay.in", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
  courseId = await as((tx) => createCourse(tx, scope(), "Wheel throwing"));
  await as((tx) => updateCourse(tx, subAccountId, courseId, { title: "Wheel throwing", description: "", coverImageUrl: "", status: "published" }));
  const s = { agencyId, subAccountId };
  mods["Basics"] = (await as((tx) => getCourse(tx, subAccountId, courseId)))!.modules[0]!.id;
  for (const title of ["Centering", "Trimming", "Glazing", "Empty"]) mods[title] = await as((tx) => addModule(tx, s, courseId, title));
  for (const title of ["Basics", "Centering", "Trimming", "Glazing"]) await as((tx) => addLesson(tx, s, courseId, mods[title]!, `${title} lesson`));
  // Basics is open from the start; Centering opens 3 days in, Trimming 10 days in; Glazing opened on a date before
  // anyone enrolled; Empty (3 days in) has no lessons.
  await as((tx) => updateModule(tx, subAccountId, mods["Basics"]!, { title: "Basics", dripDays: 0 }));
  await as((tx) => updateModule(tx, subAccountId, mods["Centering"]!, { title: "Centering", dripDays: 3 }));
  await as((tx) => updateModule(tx, subAccountId, mods["Trimming"]!, { title: "Trimming", dripDays: 10 }));
  await as((tx) => updateModule(tx, subAccountId, mods["Glazing"]!, { title: "Glazing", dripDays: 0, dripOn: "2020-01-01" }));
  await as((tx) => updateModule(tx, subAccountId, mods["Empty"]!, { title: "Empty", dripDays: 3 }));

  priya = await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "priya@example.com", name: "Priya Sharma" }));
  const ravi = await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "ravi@example.com", name: "Ravi" }));
  meera = await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "meera@example.com", name: "Meera" }));
  const blocked = await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "sam@example.com", name: "Sam" }));
  await t.admin.execute(sql`update contacts set unsubscribed_at = now() where id = ${ravi}`);
  await as((tx) => removeMember(tx, blocked, { block: true }));
  // Everyone enrolled 3 days and an hour ago, so Centering opened an hour ago.
  await t.admin.execute(sql`update course_enrollments set enrolled_at = now() - interval '3 days 1 hour' where course_id = ${courseId}`);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("module unlock notices", () => {
  it("members can turn the email off in My account", async () => {
    expect(await server((tx) => studentSaveNotifyUnlocks(tx, subAccountId, meera, false))).toBe(true);
    expect(await server((tx) => studentProfile(tx, subAccountId, meera))).toMatchObject({ notify_unlocks: false, notify_announcements: true });
    expect(await server((tx) => studentProfile(tx, subAccountId, priya))).toMatchObject({ notify_unlocks: true });
  });

  it("email each member once when a module with lessons opens by drip", async () => {
    // Only Priya: Ravi unsubscribed, Meera turned it off, Sam is blocked. Only Centering: Basics and Glazing were open
    // from the start, Trimming isn't open yet and Empty has no lessons.
    const rows = await due();
    expect(rows.map((r) => [r.contact_id, r.module_title, r.lessons])).toEqual([[priya, "Centering", 1]]);

    expect(await runModuleUnlockEmails(server, { transport })).toEqual({ due: 1, sent: 1 });
    expect(mails.map((m) => [m.to, m.subject])).toEqual([["priya@example.com", "New in Wheel throwing: Centering"]]);
    expect(String(mails[0]!.text)).toContain("A new module of Wheel throwing is open for you: Centering (1 lesson).");
    expect(String(mails[0]!.text)).toContain(`Start it here: https://app.example.com/learn/${subAccountId}/c/${courseId}`);

    // Not twice.
    expect(await runModuleUnlockEmails(server, { transport })).toEqual({ due: 0, sent: 0 });
    const [enrollment] = await t.admin.execute<{ id: string }>(sql`select id from course_enrollments where contact_id = ${priya}`);
    expect(await server((tx) => tx.execute<{ ok: boolean }>(sql`select app.module_unlock_mark(${enrollment!.id}, ${mods["Centering"]!}) as ok`))).toEqual([{ ok: false }]);
  });

  it("the course can turn the emails off", async () => {
    await t.admin.execute(sql`update course_enrollments set enrolled_at = now() - interval '10 days 1 hour' where contact_id = ${priya}`);
    expect((await due()).map((r) => r.module_title)).toEqual(["Trimming"]);
    await as((tx) => updateCourse(tx, subAccountId, courseId, { title: "Wheel throwing", description: "", coverImageUrl: "", status: "published", unlockEmails: false }));
    expect(await due()).toEqual([]);
    const [c] = await t.admin.execute<{ unlock_emails: boolean }>(sql`select unlock_emails from courses where id = ${courseId}`);
    expect(c!.unlock_emails).toBe(false);
  });

  it("shows under the bell for 30 days, linking to the course, whatever the email setting", async () => {
    const bell = await server((tx) => studentNotifications(tx, subAccountId, meera));
    const unlocks = bell.items.filter((n) => n.kind === "unlock");
    expect(unlocks.map((n) => [n.title, n.course, n.course_id]).sort()).toEqual([["Centering", "Wheel throwing", courseId], ["Empty", "Wheel throwing", courseId]]);
    expect(bell.unread).toBeGreaterThanOrEqual(2);
    expect(notificationHref("/learn/x", unlocks[0]!)).toBe(`/learn/x/c/${courseId}`);
    // Priya, now 10 days in, also has Trimming.
    const hers = (await server((tx) => studentNotifications(tx, subAccountId, priya))).items.filter((n) => n.kind === "unlock").map((n) => n.title);
    expect(hers.sort()).toEqual(["Centering", "Empty", "Trimming"]);
  });

  it("are for the jobs runner only, and the team can read who was emailed", async () => {
    for (const q of [sql`select * from app.module_unlocks_due(10)`, sql`select app.module_unlock_mark(gen_random_uuid(), gen_random_uuid())`, sql`select app.student_save_notify_unlocks(${subAccountId}, ${priya}, false)`]) {
      await expect(as((tx) => tx.execute(q))).rejects.toMatchObject({ cause: { code: "42501" } });
    }
    const seen = await as((tx) => tx.execute<{ module_id: string }>(sql`select module_id from module_unlock_notices`));
    expect(seen.map((r) => r.module_id)).toEqual([mods["Centering"]]);
    await expect(as((tx) => tx.execute(sql`delete from module_unlock_notices`))).rejects.toMatchObject({ cause: { code: "42501" } });
  });

  it("word the email", () => {
    const u = { enrollment_id: "e", module_id: "m", sub_account_id: "s", contact_id: "c", email: "a@b.c", first_name: " ", course_id: "co", course_title: "Bootcamp", module_title: "Week 2", lessons: 3, business_name: "Lets Conceive" };
    expect(moduleUnlockEmail(u, "https://learn.example.com/c/co")).toEqual({
      subject: "New in Bootcamp: Week 2",
      body: "Hi there,\n\nA new module of Bootcamp is open for you: Week 2 (3 lessons).\n\nStart it here: https://learn.example.com/c/co\n\nLets Conceive",
    });
  });
});
