import { appointments, contactNotes, subAccountMembers, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  appointmentMeetingUrl,
  bookAppointment,
  createAgency,
  createCalendar,
  createSubAccount,
  getCalendar,
  pushAppointment,
  reassignAppointment,
  saveCalendarTeam,
  saveMyCalendarConnection,
  searchAppointments,
  updateCalendar,
  type WeeklyHours,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.GOOGLE_OAUTH_CLIENT_ID = "gid";
process.env.GOOGLE_OAUTH_CLIENT_SECRET = "gsecret";

let t: TestDb;
let owner: string;
let asha: string;
let ravi: string;
let stranger: string;
let agencyId: string;
let subAccountId: string;
let calendarId: string;
let singleId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const allDay = { start: "00:00", end: "23:45" };
const everyDay: WeeklyHours = { mon: [allDay], tue: [allDay], wed: [allDay], thu: [allDay], fri: [allDay], sat: [allDay], sun: [allDay] };
const day = (offset: number, hhmm: string) => {
  const d = new Date(Date.now() + offset * 86_400_000);
  return new Date(`${d.toISOString().slice(0, 10)}T${hhmm}:00+05:30`);
};
const book = (cal: string, at: Date, name: string) =>
  visitor((tx) => bookAppointment(tx, cal, { startsAt: at.toISOString(), name, email: `${name.toLowerCase().replace(/\W+/g, ".")}@example.com`, phone: "", notes: "" }));
const row = async (id: string) => (await t.admin.select().from(appointments).where(eq(appointments.id, id)))[0]!;
const scope = () => ({ subAccountId, userId: owner });

/** A fake Google that hands out a new event id per insert and remembers deletes. */
function fakeGoogle() {
  const calls: { url: string; method: string }[] = [];
  let n = 0;
  const f = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    if (url.includes("oauth2.googleapis.com/token")) return Response.json({ access_token: "fresh", expires_in: 3600 });
    if (url.includes("/events") && method === "POST") return Response.json({ id: `gevt_${++n}` });
    if (url.includes("/events/") && method === "DELETE") return new Response(null, { status: 204 });
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return { calls, f };
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  asha = await t.createUser("asha@example.com");
  ravi = await t.createUser("ravi@example.com");
  stranger = await t.createUser("stranger@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values([
    { subAccountId, agencyId, userId: asha, role: "user", modules: ["calendars"] },
    { subAccountId, agencyId, userId: ravi, role: "user", modules: ["calendars"] },
    { subAccountId, agencyId, userId: stranger, role: "user", modules: ["calendars"] },
  ]);
  calendarId = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Free consultation"));
  singleId = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Owner's hour"));
  for (const id of [calendarId, singleId]) {
    const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, id)))!;
    await as(owner, (tx) => updateCalendar(tx, subAccountId, id, { ...cal, minNoticeMinutes: 0, bufferMinutes: 0, slotIntervalMinutes: 30, weeklyHours: everyDay }));
  }
  await as(owner, (tx) => saveCalendarTeam(tx, { agencyId, subAccountId }, calendarId, { kind: "round_robin", members: [{ userId: asha }, { userId: ravi }] }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("changing who a round robin booking is with", () => {
  it("moves it to another member, notes it on the contact, and refuses what it can't do", async () => {
    const { appointmentId } = await book(calendarId, day(2, "10:00"), "Neha Joshi");
    const first = (await row(appointmentId)).assignedUserId!;
    const other = first === asha ? ravi : asha;

    const found = await as(owner, (tx) => searchAppointments(tx, subAccountId, {}));
    expect(found.rows.find((r) => r.id === appointmentId)?.calendarKind).toBe("round_robin");

    expect(await as(owner, (tx) => reassignAppointment(tx, scope(), appointmentId, first))).toEqual({ changed: false, meetingUrl: null });
    expect(await as(owner, (tx) => reassignAppointment(tx, scope(), appointmentId, other))).toEqual({ changed: true, meetingUrl: null });
    const after = await row(appointmentId);
    expect(after.assignedUserId).toBe(other);
    expect(after.startsAt).toEqual(day(2, "10:00"));
    const notes = await t.admin.select({ body: contactNotes.body }).from(contactNotes).where(eq(contactNotes.contactId, after.contactId!));
    expect(notes.map((n) => n.body).join("\n")).toContain(`"Free consultation" on`);
    expect(notes.map((n) => n.body).join("\n")).toContain(`is now with ${other === asha ? "asha" : "ravi"}.`);

    // Only people on the calendar's team.
    await expect(as(owner, (tx) => reassignAppointment(tx, scope(), appointmentId, stranger))).rejects.toThrow("isn't on this calendar's team");
    // Not another account's booking, nor one the person can't see.
    await expect(as(owner, (tx) => reassignAppointment(tx, { subAccountId, userId: owner }, "00000000-0000-0000-0000-000000000000", asha))).rejects.toThrow("not found");
    const outsider = await t.createUser("outsider@example.com");
    await expect(as(outsider, (tx) => reassignAppointment(tx, { subAccountId, userId: outsider }, appointmentId, first))).rejects.toThrow("not found");
  });

  it("refuses when the new person is already booked at that time", async () => {
    const at = day(3, "11:00");
    const a = await book(calendarId, at, "Kiran Rao");
    const b = await book(calendarId, at, "Meera Shah");
    const [ra, rb] = [await row(a.appointmentId), await row(b.appointmentId)];
    expect(new Set([ra.assignedUserId, rb.assignedUserId])).toEqual(new Set([asha, ravi]));
    await expect(as(owner, (tx) => reassignAppointment(tx, scope(), a.appointmentId, rb.assignedUserId!))).rejects.toThrow("already has a booking on this calendar at that time");
    expect((await row(a.appointmentId)).assignedUserId).toBe(ra.assignedUserId);
  });

  it("only round robin bookings that are still booked", async () => {
    const single = await book(singleId, day(4, "09:00"), "Single Booker");
    await expect(as(owner, (tx) => reassignAppointment(tx, scope(), single.appointmentId, asha))).rejects.toThrow("round robin calendar");
    const rr = await book(calendarId, day(4, "12:00"), "Cancelled Booker");
    await t.admin.update(appointments).set({ status: "cancelled" }).where(eq(appointments.id, rr.appointmentId));
    await expect(as(owner, (tx) => reassignAppointment(tx, scope(), rr.appointmentId, asha))).rejects.toThrow("Only booked appointments");
  });

  it("moves the event from the old person's own Google calendar to the new person's", async () => {
    const tokens = (email: string) => ({ refreshToken: "r", accessToken: "a", expiresAt: new Date(0), email });
    await as(asha, (tx) => saveMyCalendarConnection(tx, asha, "google", tokens("asha@gmail.com")));
    await as(ravi, (tx) => saveMyCalendarConnection(tx, ravi, "google", tokens("ravi@gmail.com")));
    const { appointmentId } = await book(calendarId, day(5, "15:00"), "Synced Booker");
    const g = fakeGoogle();
    expect(await server((tx) => pushAppointment(tx, appointmentId, g.f))).toBe("created");
    const before = await row(appointmentId);
    const from = before.assignedUserId!;
    const to = from === asha ? ravi : asha;
    expect(before).toMatchObject({ externalEventId: "gevt_1", externalOwnerUserId: from });

    // Nothing to move when the person is the same.
    g.calls.length = 0;
    expect(await server((tx) => pushAppointment(tx, appointmentId, g.f, { rehost: true }))).toBe("unchanged");
    expect(g.calls.some((c) => c.method === "DELETE")).toBe(false);

    await as(owner, (tx) => reassignAppointment(tx, scope(), appointmentId, to));
    g.calls.length = 0;
    expect(await server((tx) => pushAppointment(tx, appointmentId, g.f, { rehost: true }))).toBe("created");
    expect(g.calls.find((c) => c.method === "DELETE")?.url).toContain("/events/gevt_1");
    expect(g.calls.findIndex((c) => c.method === "DELETE")).toBeLessThan(g.calls.findIndex((c) => c.method === "POST"));
    expect(await row(appointmentId)).toMatchObject({ externalEventId: "gevt_2", externalOwnerUserId: to });
    expect(await as(owner, (tx) => appointmentMeetingUrl(tx, subAccountId, appointmentId))).toBeNull();
  });
});
