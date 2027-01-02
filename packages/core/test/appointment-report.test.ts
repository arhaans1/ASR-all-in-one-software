import { subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { appointmentDate, appointmentGroup, appointmentReport, appointmentTable, cancelRate, createAgency, createCalendar, createSubAccount, NOT_ASSIGNED, showRate } from "../src";

let t: TestDb;
let owner: string;
let staff: string;
let noCalendars: string;
let agencyId: string;
let subA: string;
let consult: string;
let demo: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

const HOUR = 3_600_000;
let slot = 0;
/** An appointment `hoursFromNow` (negative: in the past), booked `bookedDaysAgo` days ago. Times never overlap. */
async function appt(calendarId: string, status: string, hoursFromNow: number, opts: { bookedDaysAgo?: number; user?: string; source?: string } = {}) {
  slot++;
  const starts = new Date(Date.now() + hoursFromNow * HOUR + slot * 60_000);
  await t.admin.execute(sql`insert into appointments (agency_id, sub_account_id, calendar_id, starts_at, ends_at, status, source, assigned_user_id, created_at)
    values (${agencyId}, ${subA}, ${calendarId}, ${starts.toISOString()}, ${new Date(starts.getTime() + 30_000).toISOString()}, ${status}, ${opts.source ?? "booking page"},
      ${opts.user ?? null}, now() - make_interval(days => ${opts.bookedDaysAgo ?? 0}))`);
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  noCalendars = await t.createUser("reports@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subA = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic A" }));
  await t.admin.insert(subAccountMembers).values([
    { subAccountId: subA, agencyId, userId: staff, role: "user", modules: ["calendars", "reporting"] },
    { subAccountId: subA, agencyId, userId: noCalendars, role: "user", modules: ["reporting"] },
  ]);
  const scope = { agencyId, subAccountId: subA, userId: owner };
  consult = await as(owner, (tx) => createCalendar(tx, scope, "Consult"));
  demo = await as(owner, (tx) => createCalendar(tx, scope, "Demo call"));
  // Consult: two showed, one no-show, one cancelled, one past and not marked, one later today or tomorrow.
  await appt(consult, "completed", -48, { user: staff, bookedDaysAgo: 5 });
  await appt(consult, "completed", -30, { user: staff, bookedDaysAgo: 3 });
  await appt(consult, "no_show", -26, { user: owner, bookedDaysAgo: 3 });
  await appt(consult, "cancelled", -50, { bookedDaysAgo: 4, source: "team" });
  await appt(consult, "booked", -3, { bookedDaysAgo: 1 });
  // Demo call: one showed, one unpaid hold (not counted), one long ago (outside 30 days), one booked today for next week.
  await appt(demo, "completed", -72, { user: owner, source: "team", bookedDaysAgo: 10 });
  await appt(demo, "pending_payment", -2, {});
  await appt(demo, "completed", -24 * 45, { bookedDaysAgo: 50 });
  await appt(demo, "booked", 24 * 7, { bookedDaysAgo: 0 });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("appointment report", () => {
  it("counts appointments by calendar for the range, by appointment date", async () => {
    const r = await as(owner, (tx) => appointmentReport(tx, subA, 30));
    expect(r.rows.map((x) => x.label)).toEqual(["Consult", "Demo call"]);
    expect(r.rows[0]).toMatchObject({ total: 5, upcoming: 0, unmarked: 1, showed: 2, noShow: 1, cancelled: 1 });
    // Next week's booking isn't in the range by appointment date; the unpaid hold and the old one aren't counted.
    expect(r.rows[1]).toMatchObject({ total: 1, showed: 1, upcoming: 0 });
    expect(r.totals).toEqual({ total: 6, upcoming: 0, unmarked: 1, showed: 3, noShow: 1, cancelled: 1 });
    expect(showRate(r.totals)).toBe(0.75);
    expect(cancelRate(r.rows[0]!)).toBe(0.2);
    expect(showRate({ total: 1, upcoming: 1, unmarked: 0, showed: 0, noShow: 0, cancelled: 0 })).toBeNull();
  });

  it("counts by date booked, so future bookings show as upcoming", async () => {
    const r = await as(owner, (tx) => appointmentReport(tx, subA, 7, { date: "booked" }));
    // Booked in the last 7 days: Consult's five, Demo's booking for next week (the 10-day-old one is outside).
    expect(r.totals).toMatchObject({ total: 6, upcoming: 1 });
    expect(r.rows.find((x) => x.label === "Demo call")).toMatchObject({ total: 1, upcoming: 1 });
  });

  it("groups by team member and by where it was booked", async () => {
    const byUser = await as(owner, (tx) => appointmentReport(tx, subA, 30, { group: "user" }));
    expect(byUser.rows).toEqual([
      // Two of these have no person saved: they're with the calendar's host.
      expect.objectContaining({ label: "owner", total: 4, showed: 1, noShow: 1, cancelled: 1, unmarked: 1 }),
      expect.objectContaining({ label: "staff", total: 2, showed: 2 }),
    ]);
    expect(byUser.rows.map((x) => x.label)).not.toContain(NOT_ASSIGNED);
    const bySource = await as(owner, (tx) => appointmentReport(tx, subA, 30, { group: "source" }));
    expect(bySource.rows.map((x) => [x.label, x.total])).toEqual([["Booking page", 4], ["Booked by the team", 2]]);
    expect(appointmentTable(bySource)).toEqual([
      ["Booked from", "Appointments", "Upcoming", "Not marked", "Showed", "No-show", "Cancelled", "Show rate %", "Cancel rate %"],
      ["Booking page", 4, 0, 1, 2, 1, 0, 66.7, 0],
      ["Booked by the team", 2, 0, 0, 1, 0, 1, 100, 50],
    ]);
  });

  it("reads as the viewer: without Calendars there is nothing to count", async () => {
    expect((await as(staff, (tx) => appointmentReport(tx, subA, 30))).totals.total).toBe(6);
    const none = await as(noCalendars, (tx) => appointmentReport(tx, subA, 30));
    expect(none.rows).toEqual([]);
    expect(none.totals.total).toBe(0);
  });

  it("parses the page's query values", () => {
    expect(appointmentDate("booked")).toBe("booked");
    expect(appointmentDate("x")).toBe("scheduled");
    expect(appointmentGroup("user")).toBe("user");
    expect(appointmentGroup(undefined)).toBe("calendar");
  });
});
