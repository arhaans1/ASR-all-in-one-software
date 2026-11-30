import { withAnon, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  availableSlots,
  bookAppointment,
  createAgency,
  createCalendar,
  createSubAccount,
  getBusyTimes,
  getCalendar,
  getPublicCalendar,
  listAppointments,
  listContacts,
  setAppointmentStatus,
  updateCalendar,
} from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let calendarId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const allWeek = { start: "00:00", end: "23:30" };

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  calendarId = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Consultation"));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("calendars", () => {
  it("validates settings", async () => {
    const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!;
    const base = { ...cal, weeklyHours: { mon: [{ start: "10:00", end: "09:00" }] } };
    await expect(as(owner, (tx) => updateCalendar(tx, subAccountId, calendarId, base))).rejects.toThrow("ends before it starts");
    await expect(as(owner, (tx) => updateCalendar(tx, subAccountId, calendarId, { ...cal, timezone: "Mars/Base" }))).rejects.toThrow("time zone");
    await as(owner, (tx) =>
      updateCalendar(tx, subAccountId, calendarId, {
        ...cal,
        minNoticeMinutes: 0,
        bufferMinutes: 0,
        tags: ["booked-call"],
        weeklyHours: { mon: [allWeek], tue: [allWeek], wed: [allWeek], thu: [allWeek], fri: [allWeek], sat: [allWeek], sun: [allWeek] },
      }),
    );
  });

  it("a visitor books an open slot; it then disappears and can't be double-booked", async () => {
    const cal = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    const slots = [...availableSlots(cal, []).values()].flat();
    const slot = slots[3]!;
    await visitor((tx) => bookAppointment(tx, calendarId, { startsAt: slot.toISOString(), name: "Meera Iyer", email: "Meera@Example.com", phone: "", notes: "Sensitive teeth" }));
    await expect(visitor((tx) => bookAppointment(tx, calendarId, { startsAt: slot.toISOString(), name: "Other", email: "o@example.com", phone: "", notes: "" }))).rejects.toThrow("isn't available");
    await expect(visitor((tx) => bookAppointment(tx, calendarId, { startsAt: new Date(slot.getTime() + 60_000).toISOString(), name: "Odd", email: "x@example.com", phone: "", notes: "" }))).rejects.toThrow("isn't available");

    const busy = await visitor((tx) => getBusyTimes(tx, calendarId, new Date(), new Date(Date.now() + 40 * 86_400_000)));
    expect(availableSlots(cal, busy).get([...availableSlots(cal, busy).keys()][0]!)!.some((s) => s.getTime() === slot.getTime())).toBe(false);

    const list = await as(owner, (tx) => listAppointments(tx, subAccountId, { from: new Date(), to: new Date(Date.now() + 40 * 86_400_000) }));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ contactName: "Meera Iyer", contactEmail: "meera@example.com", status: "booked", source: "booking page", calendarName: "Consultation" });
    const { rows } = await as(owner, (tx) => listContacts(tx, subAccountId, { q: "meera" }));
    expect(rows[0]!.tags).toEqual(["booked-call"]);

    // Cancelling frees the slot again.
    await as(owner, (tx) => setAppointmentStatus(tx, subAccountId, list[0]!.id, "cancelled"));
    await visitor((tx) => bookAppointment(tx, calendarId, { startsAt: slot.toISOString(), name: "Other Person", email: "o@example.com", phone: "+91 98000 00000", notes: "" }));
    // ...and restoring the cancelled one now clashes.
    await expect(as(owner, (tx) => setAppointmentStatus(tx, subAccountId, list[0]!.id, "booked"))).rejects.toThrow("taken");
  });
});
