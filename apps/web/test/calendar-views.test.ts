import { writeFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AppointmentSearchRow } from "@asr/core";
import { gridOpenMinute, hourLabel, parseCalendarViewParams, parseListParams, withKnownPerson } from "@asr/core/appointment-view";

// The Calendars page's Calendar view and Appointment list, rendered as the server sends them (no database).
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }), usePathname: () => "/s/s1/calendars", useSearchParams: () => new URLSearchParams("view=week") }));
vi.mock("@/app/zoom-actions", () => ({ startZoomAction: async () => undefined }));
vi.mock("../src/app/s/[subAccountId]/calendars/actions", () => ({ setAppointmentStatusAction: async () => ({ ok: true }), rescheduleAppointmentAction: async () => ({ ok: true }) }));
const { CalendarGrid } = await import("../src/app/s/[subAccountId]/calendars/calendar-grid");
const { AppointmentTable } = await import("../src/app/s/[subAccountId]/calendars/appointment-table");

const tz = "Asia/Kolkata";
const cals = [
  { id: "11111111-1111-4111-8111-111111111111", name: "Consultation" },
  { id: "22222222-2222-4222-8222-222222222222", name: "Demo" },
];
const users = [{ userId: "33333333-3333-4333-8333-333333333333", name: "Asha Rao" }];
const row = (id: string, start: string, minutes: number, extra: Partial<AppointmentSearchRow> = {}): AppointmentSearchRow => {
  const startsAt = new Date(`${start}+05:30`);
  return {
    id,
    startsAt,
    endsAt: new Date(startsAt.getTime() + minutes * 60_000),
    status: "booked",
    notes: null,
    answers: [],
    source: "booking page",
    createdAt: new Date("2026-12-01T10:00:00Z"),
    rescheduledAt: null,
    calendarId: cals[0]!.id,
    calendarName: "Consultation",
    timezone: tz,
    location: null,
    contactId: `c-${id}`,
    contactName: `Person ${id}`,
    contactEmail: `${id}@example.com`,
    contactPhone: null,
    assignedUserId: null,
    assignedName: null,
    meetingUrl: null,
    meetingProvider: null,
    meetingHostUserId: null,
    ...extra,
  };
};
const rows = [
  row("a", "2026-12-08T10:00:00", 30, { meetingUrl: "https://meet.google.com/abc" }),
  row("b", "2026-12-08T10:15:00", 60, { calendarId: cals[1]!.id, calendarName: "Demo", assignedUserId: users[0]!.userId, assignedName: "Asha Rao" }),
  row("c", "2026-12-08T10:30:00", 30, { status: "cancelled" }),
  row("d", "2026-12-09T15:00:00", 45, { status: "no_show" }),
  row("e", "2026-12-08T18:00:00", 30),
];
const grid = (sp: Record<string, string>) =>
  renderToStaticMarkup(createElement(CalendarGrid, { subAccountId: "s1", tz, viewerId: "u1", rows, params: parseCalendarViewParams(sp, tz), calendars: cals, users, truncated: false }));

describe("person filter", () => {
  const agencyAdmin = "44444444-4444-4444-8444-444444444444";
  it("starts on Everyone, also for a viewer who isn't in the menu", () => {
    expect(parseCalendarViewParams({}, tz).user).toBe("");
    const html = renderToStaticMarkup(createElement(CalendarGrid, { subAccountId: "s1", tz, viewerId: agencyAdmin, rows, params: withKnownPerson(parseCalendarViewParams({ date: "2026-12-08" }, tz), users), calendars: cals, users, truncated: false }));
    expect(html).toContain('<option value="" selected="">Everyone</option>');
    expect(html).not.toContain(agencyAdmin);
  });
  it("drops someone the menu doesn't offer, and keeps people it does and no one assigned", () => {
    expect(withKnownPerson(parseCalendarViewParams({ user: agencyAdmin, view: "day" }, tz), users)).toMatchObject({ user: "", view: "day" });
    expect(withKnownPerson(parseListParams({ user: agencyAdmin }), users).user).toBe("");
    expect(withKnownPerson(parseCalendarViewParams({ user: users[0]!.userId }, tz), users).user).toBe(users[0]!.userId);
    expect(withKnownPerson(parseCalendarViewParams({ user: "none" }, tz), users).user).toBe("none");
  });
});

describe("calendar view", () => {
  it("week view: one column per day, overlapping bookings side by side, filters kept in links", () => {
    const html = grid({ view: "week", date: "2026-12-08", user: users[0]!.userId });
    if (process.env.CAL_VIEW_HTML) writeFileSync(`${process.env.CAL_VIEW_HTML}/week.html`, html);
    expect(html).toContain("7 Dec – 13 Dec 2026");
    expect((html.match(/Person a/g) ?? []).length).toBeGreaterThan(0);
    // b overlaps a and c; c starts when a ends, so they share a column: two columns.
    expect(html).toContain("width:calc(50% - 4px)");
    expect(html).toContain(`/s/s1/calendars?tab=calendar&amp;view=week&amp;date=2026-12-01&amp;color=calendar&amp;user=${users[0]!.userId}`);
    expect(html).toContain("line-through");
    expect(html).toContain("Times are in Asia/Kolkata.");
    // The time column starts at midnight: 12 AM to 11 PM, one label an hour, in a grid that scrolls inside itself
    // (the day headers stick to its top) rather than inside the page's scroll.
    const labels = [...html.matchAll(/tabular-nums" style="top:(\d+)(?:px)?">([^<]+)</g)].map((m) => [Number(m[1]), m[2]]);
    expect(labels).toHaveLength(24);
    expect(labels[0]).toEqual([0, "12 AM"]);
    expect(labels[1]).toEqual([48, "1 AM"]);
    expect(labels[12]).toEqual([576, "12 PM"]);
    expect(labels[23]).toEqual([1104, "11 PM"]);
    expect(html).toContain('data-testid="calendar-time-grid"');
    expect(html).toContain("sticky top-0");
    expect(html).not.toContain("max-h-[38rem]");
  });

  it("hour labels and where the grid opens", () => {
    expect([0, 1, 11, 12, 13, 23].map(hourLabel)).toEqual(["12 AM", "1 AM", "11 AM", "12 PM", "1 PM", "11 PM"]);
    // 8:00 by default, earlier when something starts before then.
    expect(gridOpenMinute([], null)).toBe(480);
    expect(gridOpenMinute([600, 900], null)).toBe(480);
    expect(gridOpenMinute([390, 900], null)).toBe(390);
    expect(gridOpenMinute([0], null)).toBe(0);
    // Today shown: an hour before now, but not before 8:00 (or the first booking) early in the morning.
    expect(gridOpenMinute([600], 15 * 60)).toBe(14 * 60);
    expect(gridOpenMinute([600], 2 * 60)).toBe(480);
    expect(gridOpenMinute([300], 5 * 60 + 30)).toBe(300);
    expect(gridOpenMinute([], 23 * 60 + 50)).toBe(23 * 60 - 10);
  });

  it("month view shows at most three a day with a link to the rest; day view; colour by user", () => {
    const month = grid({ view: "month", date: "2026-12-08" });
    if (process.env.CAL_VIEW_HTML) writeFileSync(`${process.env.CAL_VIEW_HTML}/month.html`, month);
    expect(month).toContain("December 2026");
    expect(month).toContain("+1 more");
    const day = grid({ view: "day", date: "2026-12-09", color: "user" });
    expect(day).toContain("Wednesday, 9 December 2026");
    expect(day).toContain("Person d");
    expect(day).not.toContain("Person a");
    expect(day).toContain("No one assigned");
  });
});

describe("appointment list", () => {
  it("shows the columns, sort links, paging and the CSV link with the same filters", () => {
    const params = parseListParams({ tab: "list", range: "custom", from: "2026-12-01", to: "2026-12-31", sort: "contact", page: "2" });
    const html = renderToStaticMarkup(createElement(AppointmentTable, { subAccountId: "s1", tz, viewerId: "u1", rows, total: 120, params, calendars: cals, users }));
    if (process.env.CAL_VIEW_HTML) writeFileSync(`${process.env.CAL_VIEW_HTML}/list.html`, html);
    for (const h of ["Date &amp; time", "Contact", "Calendar", "Assigned to", "Meeting", "Status", "Created"]) expect(html).toContain(h);
    expect(html).toContain("51–100 of 120");
    expect(html).toContain('aria-label="Date range: 1 Dec – 31 Dec 2026"');
    expect(html).toContain('href="/s/s1/calendars/export?tab=list&amp;range=custom&amp;from=2026-12-01&amp;to=2026-12-31&amp;sort=contact&amp;dir=asc"');
    expect(html).toContain("sort=contact&amp;dir=desc"); // clicking the active column flips it
    expect(html).toContain('href="/s/s1/contacts/c-a"');
    expect(html).toContain('href="https://meet.google.com/abc"');
    expect(html).toContain("Awaiting payment"); // status filter options
    expect(html).toContain("page=3");
  });
});
