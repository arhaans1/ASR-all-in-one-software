import { randomBytes } from "node:crypto";
import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  connectEmailChannel,
  createAgency,
  createCourse,
  createSubAccount,
  enrollByEmail,
  eventInputValue,
  eventReminderEmail,
  getCourse,
  runCommunityEventReminders,
  saveCommunityEvent,
  setEventDateSkipped,
  updateCourse,
  type MailMessage,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let groupId: string;
let priya: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, user = owner) => withUser(t.admin, { sub: user }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const inMinutes = (m: number) => eventInputValue(new Date(Date.now() + m * 60_000), "Asia/Kolkata");
const mails: MailMessage[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<m${mails.length}@test>` }) });
const due = () => server((tx) => tx.execute<{ event_id: string; contact_id: string; kind: string; email: string }>(sql`select * from app.community_event_reminders_due(100)`));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  await as((tx) => connectEmailChannel(tx, scope(), { address: "hi@lc.in", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
  const courseId = await as((tx) => createCourse(tx, scope(), "Bootcamp"));
  await as((tx) => updateCourse(tx, subAccountId, courseId, { title: "Bootcamp", description: "", coverImageUrl: "", status: "published" }));
  groupId = (await as((tx) => getCourse(tx, subAccountId, courseId)))!.group!.id;
  await t.admin.execute(sql`update communities set status = 'published' where id = ${groupId}`);
  priya = await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "priya@example.com", name: "Priya Sharma" }));
  const ravi = await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "ravi@example.com", name: "Ravi" }));
  const meera = await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "meera@example.com", name: "Meera" }));
  // Ravi unsubscribed; Meera turned announcement emails off.
  await t.admin.execute(sql`update contacts set unsubscribed_at = now() where id = ${ravi}`);
  await t.admin.execute(sql`insert into member_profiles (agency_id, sub_account_id, contact_id, notify_announcements) values (${agencyId}, ${subAccountId}, ${meera}, false)`);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("community event reminders", () => {
  it("email each member once, in the right window, and again after the event moves", async () => {
    const soon = await as((tx) => saveCommunityEvent(tx, scope(), groupId, { title: "Live Q&A", startsAt: inMinutes(30), durationMinutes: 60, location: "https://meet.example.com/abc", reminders: ["1h", "1d"], origin: "https://app.example.com" }));
    const tomorrow = await as((tx) => saveCommunityEvent(tx, scope(), groupId, { title: "Office hours", startsAt: inMinutes(20 * 60), durationMinutes: 30, reminders: ["1d", "1h"] }));
    await as((tx) => saveCommunityEvent(tx, scope(), groupId, { title: "No reminders", startsAt: inMinutes(30), durationMinutes: 30 }));
    await as((tx) => saveCommunityEvent(tx, scope(), groupId, { title: "Too far", startsAt: inMinutes(30 * 60), durationMinutes: 30, reminders: ["1d"] }));

    const [stored] = await t.admin.execute<{ reminders: string[]; origin: string | null }>(sql`select reminders, origin from community_events where id = ${soon}`);
    expect(stored).toEqual({ reminders: ["1d", "1h"], origin: "https://app.example.com" });

    // Only Priya: Ravi unsubscribed and Meera turned announcements off. "1d" isn't sent in the last 3 hours.
    const rows = await due();
    expect(rows.map((r) => [r.event_id, r.contact_id, r.kind, r.email])).toEqual([
      [soon, priya, "1h", "priya@example.com"],
      [tomorrow, priya, "1d", "priya@example.com"],
    ]);

    expect(await runCommunityEventReminders(server, { transport })).toEqual({ due: 2, sent: 2 });
    expect(mails.map((m) => [m.to, m.subject])).toEqual([
      ["priya@example.com", "Starting soon: Live Q&A"],
      ["priya@example.com", "Reminder: Office hours is coming up"],
    ]);
    expect(String(mails[0]!.text)).toContain("Join here: https://meet.example.com/abc");
    expect(String(mails[0]!.text)).toContain(`https://app.example.com/learn/${subAccountId}/calendar`);
    const [queued] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from messages m join conversations c on c.id = m.conversation_id where c.contact_id = ${priya} and m.channel = 'email' and m.status = 'sent'`);
    expect(queued!.n).toBe(2);

    // Not twice.
    expect(await runCommunityEventReminders(server, { transport })).toEqual({ due: 0, sent: 0 });
    expect(await server((tx) => tx.execute<{ ok: boolean }>(sql`select app.community_event_mark_reminder(${soon}, ${priya}, '1h') as ok`))).toEqual([{ ok: false }]);

    // Moving the event reminds again for the new time; editing other details doesn't.
    const [cur] = await t.admin.execute<{ starts_at: Date }>(sql`select starts_at from community_events where id = ${soon}`);
    await as((tx) => saveCommunityEvent(tx, scope(), groupId, { id: soon, title: "Live Q&A (new link)", startsAt: eventInputValue(new Date(cur!.starts_at), "Asia/Kolkata"), durationMinutes: 60, reminders: ["1h", "1d"] }));
    const [kept] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from community_event_reminders where event_id = ${soon}`);
    expect(kept!.n).toBe(1);
    await as((tx) => saveCommunityEvent(tx, scope(), groupId, { id: soon, title: "Live Q&A", startsAt: inMinutes(45), durationMinutes: 60, reminders: ["1h"] }));
    const [moved] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from community_event_reminders where event_id = ${soon}`);
    expect(moved!.n).toBe(0);
    expect((await due()).map((r) => [r.event_id, r.kind])).toEqual([[soon, "1h"]]);

    // Turning reminders off stops them.
    await as((tx) => saveCommunityEvent(tx, scope(), groupId, { id: soon, title: "Live Q&A", startsAt: inMinutes(45), durationMinutes: 60, reminders: [] }));
    expect(await due()).toEqual([]);
  });

  it("are for the jobs runner only, and the team can read who was reminded", async () => {
    for (const q of [sql`select * from app.community_event_reminders_due(10)`, sql`select app.community_event_mark_reminder(gen_random_uuid(), gen_random_uuid(), '1h')`, sql`select app.community_event_mark_reminder(gen_random_uuid(), gen_random_uuid(), '1h', now())`]) {
      await expect(as((tx) => tx.execute(q))).rejects.toMatchObject({ cause: { code: "42501" } });
    }
    const seen = await as((tx) => tx.execute<{ kind: string }>(sql`select kind from community_event_reminders order by kind`));
    expect(seen.map((r) => r.kind)).toEqual(["1d"]);
    await expect(as((tx) => tx.execute(sql`delete from community_event_reminders`))).rejects.toMatchObject({ cause: { code: "42501" } });
  });

  it("word the email on the account's clock", () => {
    const base = { sub_account_id: "s1", first_name: " ", title: "Live Q&A", starts_at: "2030-01-15T13:30:00Z", duration_minutes: 60, location: "Taj, Mumbai", origin: null, community_name: "VIP circle", business_name: "Lets Conceive", timezone: "Asia/Kolkata" };
    const day = eventReminderEmail({ ...base, kind: "1d" });
    expect(day.subject).toBe("Reminder: Live Q&A is coming up");
    expect(day.body).toBe("Hi there,\n\nLive Q&A in VIP circle is on Tuesday, 15 January at 7:00 pm.\n\nWhere: Taj, Mumbai\n\nLets Conceive");
    // With the portal's address: a link to the event on its calendar, where "Add to calendar" is (no file-format wording).
    const linked = eventReminderEmail({ ...base, kind: "1h", event_id: "e1" }, "https://learn.example.com");
    expect(linked.body).toContain("Add it to your calendar, or see it on the community calendar: https://learn.example.com/calendar?e=e1");
    expect(linked.body).not.toMatch(/\.ics|ics\b/i);
  });
});

describe("reminders for big accounts (1533)", () => {
  const checks = (event: string) => t.admin.execute<{ kind: string }>(sql`select kind from community_event_reminder_checks where event_id = ${event}`);

  it("leave an event alone once everyone is reminded, look again after 10 minutes, and at once when it moves", async () => {
    const id = await as((tx) => saveCommunityEvent(tx, scope(), groupId, { title: "Big call", startsAt: inMinutes(50), durationMinutes: 60, reminders: ["1h"] }));
    const mine = async () => (await due()).filter((r) => r.event_id === id).map((r) => r.contact_id);
    expect(await mine()).toEqual([priya]);
    // Not sent yet: still due, and not noted as finished.
    expect(await mine()).toEqual([priya]);
    expect(await checks(id)).toEqual([]);
    await runCommunityEventReminders(server, { transport });
    expect(await mine()).toEqual([]);
    expect(await checks(id)).toEqual([{ kind: "1h" }]);

    // Someone who joins now is found at the next look, at most 10 minutes later.
    const [course] = await t.admin.execute<{ id: string }>(sql`select course_id as id from communities where id = ${groupId}`);
    const late = await as((tx) => enrollByEmail(tx, scope(), course!.id, { email: "late@example.com", name: "Late" }));
    expect(await mine()).toEqual([]);
    await t.admin.execute(sql`update community_event_reminder_checks set checked_at = checked_at - interval '11 minutes' where event_id = ${id}`);
    expect(await mine()).toEqual([late]);
    // The limit is on people, across events: the rest come next time.
    await as((tx) => saveCommunityEvent(tx, scope(), groupId, { id, title: "Big call", startsAt: inMinutes(40), durationMinutes: 60, reminders: ["1h"] }));
    expect((await mine()).sort()).toEqual([priya, late].sort());
    expect(await checks(id)).toEqual([]);
    expect(await server((tx) => tx.execute(sql`select contact_id from app.community_event_reminders_due(1)`))).toHaveLength(1);

    await t.admin.execute(sql`delete from community_events where id = ${id}`);
    expect(await checks(id)).toEqual([]);
    await t.admin.execute(sql`update contacts set unsubscribed_at = now() where id = ${late}`);
  });

  it("run one at a time: a second run gets nothing instead of waiting", async () => {
    const id = await as((tx) => saveCommunityEvent(tx, scope(), groupId, { title: "Overlap", startsAt: inMinutes(50), durationMinutes: 60, reminders: ["1h"] }));
    const [first, second] = await server(async (tx) => {
      const a = await tx.execute<{ event_id: string }>(sql`select event_id from app.community_event_reminders_due(100)`);
      return [a.some((r) => r.event_id === id), await due()] as const;
    });
    expect(first).toBe(true);
    expect(second).toEqual([]);
    // The first run is over (its transaction ended): the next one works again.
    expect((await due()).some((r) => r.event_id === id)).toBe(true);
    await t.admin.execute(sql`delete from community_events where id = ${id}`);
  });
});

describe("repeating event reminders", () => {
  it("remind once per date, and not on skipped days", async () => {
    // Every day at this time + 30 minutes, from yesterday: today's date is due for "an hour before".
    const daily = await as((tx) => saveCommunityEvent(tx, scope(), groupId, { title: "Daily standup", startsAt: inMinutes(-1440 + 30), durationMinutes: 15, repeat: "daily", reminders: ["1h"] }));
    const mine = async () => (await due()).filter((r) => r.event_id === daily);
    const [r] = await mine();
    expect([r!.contact_id, r!.kind]).toEqual([priya, "1h"]);
    const at = new Date((r as unknown as { starts_at: string | Date }).starts_at);
    expect(at.getTime() - Date.now()).toBeGreaterThan(25 * 60_000);
    expect(at.getTime() - Date.now()).toBeLessThanOrEqual(30 * 60_000);

    const before = mails.length;
    expect(await runCommunityEventReminders(server, { transport })).toEqual({ due: 1, sent: 1 });
    expect(mails.slice(before).map((m) => m.subject)).toEqual(["Starting soon: Daily standup"]);
    expect(await mine()).toEqual([]);
    const [sent] = await t.admin.execute<{ occurs_at: Date }>(sql`select occurs_at from community_event_reminders where event_id = ${daily}`);
    expect(new Date(sent!.occurs_at).getTime()).toBe(at.getTime());

    // A reminder for an earlier date doesn't count for today's; marking is once per date.
    await t.admin.execute(sql`update community_event_reminders set occurs_at = occurs_at - interval '1 day' where event_id = ${daily}`);
    await t.admin.execute(sql`delete from community_event_reminder_checks where event_id = ${daily}`); // as if today wasn't looked at yet
    expect(await mine()).toHaveLength(1);
    const mark = (when: Date) => server((tx) => tx.execute<{ ok: boolean }>(sql`select app.community_event_mark_reminder(${daily}, ${priya}, '1h', ${when.toISOString()}::timestamptz) as ok`));
    expect(await mark(new Date(at.getTime() - 2 * 86_400_000))).toEqual([{ ok: false }]);
    expect(await mark(at)).toEqual([{ ok: true }]);
    expect(await mark(at)).toEqual([{ ok: false }]);

    // Skipping today: nothing is due for it.
    await t.admin.execute(sql`delete from community_event_reminders where event_id = ${daily}`);
    await as((tx) => setEventDateSkipped(tx, subAccountId, daily, eventInputValue(at, "Asia/Kolkata").slice(0, 10), true));
    expect(await mine()).toEqual([]);
  });
});
