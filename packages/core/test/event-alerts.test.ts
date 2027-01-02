import { calendars, calendarMembers, memberships, roles, subAccountMembers, subAccounts, teamNotifications, withUser, type UserTx } from "@asr/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createCalendar, createContact, createSubAccount, listTeamNotifications, setAppointmentStatus } from "../src";

// Alerts about what happens in an account (1548; docs/PUSH.md "Appointments and forms").
let t: TestDb;
let agencyId: string;
let sub: string;
let cal: string;
let contact: string;
const u = {} as Record<"agencyOwner" | "client" | "closer" | "staff" | "outsider", string>;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const names = (ids: string[]) => ids.map((id) => Object.entries(u).find(([, v]) => v === id)?.[0]).sort();

/** Who was told, and what (one line each), since the last call. */
async function told() {
  const rows = await t.admin.select().from(teamNotifications).orderBy(asc(teamNotifications.createdAt));
  await t.admin.delete(teamNotifications);
  return { who: names(rows.map((r) => r.userId)), kinds: [...new Set(rows.map((r) => r.kind))], one: rows[0] };
}
async function book(over: { status?: string; starts?: string; host?: string | null; contactId?: string | null } = {}) {
  const starts = over.starts ?? "2030-01-08T11:00:00Z";
  const [row] = await t.admin.execute<{ id: string }>(sql`insert into appointments (agency_id, sub_account_id, calendar_id, contact_id, starts_at, ends_at, status, source, assigned_user_id)
    values (${agencyId}, ${sub}, ${cal}, ${over.contactId === undefined ? contact : over.contactId}, ${starts}::timestamptz, ${starts}::timestamptz + interval '30 minutes', ${over.status ?? "booked"}, 'booking page', ${over.host ?? null}) returning id`);
  return row!.id;
}

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["agencyOwner", "client", "closer", "staff", "outsider"] as const) u[k] = await t.createUser(`${k.toLowerCase()}@example.com`);
  agencyId = await as(u.agencyOwner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  sub = await as(u.agencyOwner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values([
    { subAccountId: sub, agencyId, userId: u.client, role: "admin", modules: [] },
    { subAccountId: sub, agencyId, userId: u.closer, role: "user", modules: ["contacts", "calendars"] },
    { subAccountId: sub, agencyId, userId: u.staff, role: "user", modules: ["contacts", "calendars"] },
  ]);
  const [owner] = await t.admin.select({ id: roles.id }).from(roles).where(and(eq(roles.key, "sub_owner"), eq(roles.isSystem, true)));
  await t.admin.update(memberships).set({ roleId: owner!.id }).where(and(eq(memberships.userId, u.client), eq(memberships.subAccountId, sub)));
  cal = await as(u.agencyOwner, (tx) => createCalendar(tx, { agencyId, subAccountId: sub, userId: u.agencyOwner }, "Discovery call"));
  await t.admin.update(calendars).set({ ownerUserId: u.closer }).where(eq(calendars.id, cal));
  contact = (await as(u.agencyOwner, (tx) => createContact(tx, { agencyId, subAccountId: sub, userId: u.agencyOwner }, { firstName: "Asha", lastName: "Rao", phone: "+919800001234" }))).id;
  await t.admin.execute(sql`update contacts set owner_user_id = ${u.staff} where id = ${contact}`);
});
afterAll(() => t?.cleanup());
beforeEach(async () => {
  await t.admin.execute(sql`delete from appointments`);
  await t.admin.delete(teamNotifications);
  await t.admin.execute(sql`delete from notification_preferences`);
});

describe("appointments", () => {
  it("booked: the calendar's host and the contact's owner, with the name, time and calendar; tapping opens the contact", async () => {
    const id = await book();
    const r = await told();
    expect(r).toMatchObject({ who: ["closer", "staff"], kinds: ["appointment_booked"] });
    expect(r.one).toMatchObject({ title: "New appointment: Asha Rao", body: "Tue 8 Jan, 4:30 pm · Discovery call", link: `/s/${sub}/contacts/${contact}?appointment=${id}`, email: false, inApp: true, pushedAt: null });
  });

  it("the closer it's assigned to, in place of the calendar's owner; the agency's person too when they host it", async () => {
    await book({ host: u.client });
    expect((await told()).who).toEqual(["client", "staff"]);
    await book({ host: u.agencyOwner, starts: "2030-01-09T11:00:00Z" });
    expect((await told()).who).toEqual(["agencyOwner", "staff"]);
  });

  it("everyone on a collective calendar", async () => {
    await t.admin.update(calendars).set({ kind: "collective" }).where(eq(calendars.id, cal));
    await t.admin.insert(calendarMembers).values([{ agencyId, subAccountId: sub, calendarId: cal, userId: u.closer }, { agencyId, subAccountId: sub, calendarId: cal, userId: u.client }]);
    await book();
    expect((await told()).who).toEqual(["client", "closer", "staff"]);
    await t.admin.delete(calendarMembers);
    await t.admin.update(calendars).set({ kind: "single" }).where(eq(calendars.id, cal));
  });

  it("moved, cancelled with the reason, no-show; not to the person who did it", async () => {
    const id = await book();
    await told();
    await t.admin.execute(sql`update appointments set starts_at = '2030-01-10T05:00:00Z', ends_at = '2030-01-10T05:30:00Z' where id = ${id}`);
    expect(await told()).toMatchObject({ who: ["closer", "staff"], kinds: ["appointment_rescheduled"], one: { title: "Appointment moved: Asha Rao", body: "Now Thu 10 Jan, 10:30 am (was Tue 8 Jan, 4:30 pm) · Discovery call" } });
    await as(u.closer, (tx) => setAppointmentStatus(tx, sub, id, "cancelled", "Travelling"));
    expect(await told()).toMatchObject({ who: ["staff"], kinds: ["appointment_cancelled"], one: { body: "Thu 10 Jan, 10:30 am · Discovery call. Reason: Travelling" } });
    const other = await book();
    await told();
    await t.admin.execute(sql`update appointments set status = 'no_show' where id = ${other}`);
    expect(await told()).toMatchObject({ who: ["closer", "staff"], kinds: ["appointment_no_show"], one: { title: "No-show: Asha Rao" } });
  });

  it("a paid booking is news once it's paid, not while it waits or when the hold runs out", async () => {
    const id = await book({ status: "pending_payment" });
    expect((await told()).who).toEqual([]);
    await t.admin.execute(sql`update appointments set status = 'booked' where id = ${id}`);
    expect((await told()).kinds).toEqual(["appointment_booked"]);
    const held = await book({ status: "pending_payment", starts: "2030-01-09T11:00:00Z" });
    await t.admin.execute(sql`update appointments set status = 'cancelled' where id = ${held}`);
    expect((await told()).who).toEqual([]);
  });

  it("past bookings added later aren't news; with nobody to tell, the account's owner hears", async () => {
    await book({ starts: "2020-01-08T11:00:00Z" });
    expect((await told()).who).toEqual([]);
    await t.admin.update(calendars).set({ ownerUserId: null }).where(eq(calendars.id, cal));
    await book({ contactId: null });
    expect(await told()).toMatchObject({ who: ["client"], one: { title: "New appointment: Someone", link: `/s/${sub}/calendars` } });
    await t.admin.update(calendars).set({ ownerUserId: u.closer }).where(eq(calendars.id, cal));
  });

  it("not while the client account is paused", async () => {
    await t.admin.update(subAccounts).set({ billingPausedAt: new Date() }).where(eq(subAccounts.id, sub));
    await book();
    expect((await told()).who).toEqual([]);
    await t.admin.update(subAccounts).set({ billingPausedAt: null }).where(eq(subAccounts.id, sub));
  });

  it("someone's own switch is followed, and updates don't push out alerts that need fixing", async () => {
    await t.admin.execute(sql`insert into notification_preferences (user_id, type, push, in_app) values (${u.staff}, 'appointment_booked', false, false)`);
    for (let day = 10; day < 22; day++) await book({ starts: `2030-01-${day}T11:00:00Z` });
    expect(await as(u.staff, (tx) => listTeamNotifications(tx, sub, u.staff))).toEqual([]);
    await t.admin.insert(teamNotifications).values({ agencyId, subAccountId: sub, userId: u.closer, kind: "whatsapp_qr_unlinked", title: "Number unlinked", body: "B", createdAt: new Date(Date.now() - 3_600_000) });
    const list = await as(u.closer, (tx) => listTeamNotifications(tx, sub, u.closer));
    expect(list[0]!.kind).toBe("whatsapp_qr_unlinked");
    expect(list).toHaveLength(11);
  });
});

describe("form submissions", () => {
  let form: string;
  const submit = async (contactId: string | null, disqualified = false) => {
    const [row] = await t.admin.execute<{ id: string }>(sql`insert into form_submissions (agency_id, sub_account_id, form_id, contact_id, answers, meta, disqualified)
      values (${agencyId}, ${sub}, ${form}, ${contactId}, '[]'::jsonb, '{}'::jsonb, ${disqualified}) returning id`);
    return row!.id;
  };
  beforeAll(async () => {
    const [row] = await t.admin.execute<{ id: string }>(sql`insert into forms (agency_id, sub_account_id, name, status) values (${agencyId}, ${sub}, 'Free check-up', 'active') returning id`);
    form = row!.id;
  });

  it("the contact's owner and the account's owner; tapping opens the contact with their answers", async () => {
    const id = await submit(contact);
    const r = await told();
    expect(r).toMatchObject({ who: ["client", "staff"], kinds: ["form_submitted"] });
    expect(r.one).toMatchObject({ title: "New form submission: Asha Rao", body: "Free check-up", link: `/s/${sub}/contacts/${contact}?submission=${id}` });
    await submit(contact, true);
    expect((await told()).one!.body).toBe("Free check-up · Disqualified by an answer");
  });

  it("without a contact: the owner, and it opens the response", async () => {
    const id = await submit(null);
    expect(await told()).toMatchObject({ who: ["client"], one: { title: "New form submission: Someone", link: `/s/${sub}/forms/${form}/submissions/${id}` } });
  });

  it("with the AI answer check: told once the lead is let through, not while it's checked or when it's turned down", async () => {
    const add = async (check: string) => (await t.admin.execute<{ id: string }>(sql`insert into form_submissions (agency_id, sub_account_id, form_id, contact_id, answers, meta, ai_check)
      values (${agencyId}, ${sub}, ${form}, ${contact}, '[]'::jsonb, '{}'::jsonb, ${check}) returning id`))[0]!.id;
    const set = (id: string, check: string) => t.admin.execute(sql`update form_submissions set ai_check = ${check}, ai_checked_at = now() where id = ${id}`);
    await told();
    const id = await add("pending");
    await set(id, "rejected");
    await set(id, "pending");
    expect((await told()).who).toEqual([]);
    await set(id, "approved");
    expect(await told()).toMatchObject({ kinds: ["form_submitted"], one: { link: `/s/${sub}/contacts/${contact}?submission=${id}` } });
    await set(id, "approved");
    expect((await told()).who).toEqual([]);
    await set(await add("pending"), "skipped");
    expect((await told()).kinds).toEqual(["form_submitted"]);
  });
});
