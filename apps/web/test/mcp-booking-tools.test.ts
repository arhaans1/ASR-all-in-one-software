import { bookingPageSlots, ymdInZone } from "@asr/core/availability";
import { beforeEach, describe, expect, it, vi } from "vitest";

// get_free_slots (the booking page's own data and slot rules) and book_appointment (the public booking path: busy
// times in connected calendars, the booking, then the manage link's site, the calendar event and the Meet link).
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const CAL = "22222222-2222-4333-8444-555555555555";
const calls: { name: string; args: unknown[] }[] = [];
let calendar: Record<string, unknown> | null = null;
let pageData: Record<string, unknown> | null = null;
let price: unknown = null;

vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return { ...real, getCalendar: async (_tx: unknown, _s: string, id: string) => (id === CAL ? calendar : null) };
});
vi.mock("@/lib/page-forms", () => ({ loadBookingCalendar: async (id: string) => (id === CAL ? pageData : null) }));
vi.mock("@/lib/booking-messages", () => ({
  sendBookingMessagesNow: async (...args: unknown[]) => {
    calls.push({ name: "sendBookingMessagesNow", args });
  },
}));
vi.mock("@/lib/booking", () => ({
  bookingContext: async (...args: unknown[]) => {
    calls.push({ name: "bookingContext", args });
    return { extra: [], memberBusy: new Map(), price };
  },
  placeBooking: async (...args: unknown[]) => {
    calls.push({ name: "placeBooking", args });
    return { appointmentId: "appt-1", start: new Date("2026-12-15T05:00:00Z") };
  },
  finishFreeBooking: async (...args: unknown[]) => {
    calls.push({ name: "finishFreeBooking", args });
    return { manageUrl: "https://crm.example.test/book/manage/tok", meetingUrl: "https://meet.google.com/abc-defg-hij", calendarSync: "created" };
  },
}));

const { engageTools } = await import("../src/lib/mcp/tools-engage");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    audience: async () => ({ links: "https://crm.example.test", pages: null, app: "https://crm.example.test", own: false }),
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({ service: true }),
    account: async () => ({ level: "admin", modules: ["calendars"], scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  engageTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

const settings = {
  durationMinutes: 30,
  slotIntervalMinutes: 30,
  bufferMinutes: 0,
  minNoticeMinutes: 0,
  maxDaysAhead: 30,
  timezone: "Asia/Kolkata",
  weeklyHours: { mon: [{ start: "10:00", end: "12:00" }], tue: [{ start: "10:00", end: "12:00" }], wed: [{ start: "10:00", end: "12:00" }], thu: [{ start: "10:00", end: "12:00" }], fri: [{ start: "10:00", end: "12:00" }] },
  blockedDates: [],
  dateHours: {},
};

beforeEach(() => {
  calls.length = 0;
  price = null;
  calendar = { id: CAL, status: "active", timezone: "Asia/Kolkata", productId: null };
  pageData = { ...settings, id: CAL, subAccountId: SUB, status: "active", kind: "single", seatsPerSlot: 1, taken: {}, busy: [], team: [], price: null };
});

describe("MCP get_free_slots", () => {
  it("returns the booking page's slots, grouped by day in the time zone asked for", async () => {
    // A booking at the first open time leaves it out, as on the page.
    const all = bookingPageSlots(settings, [], []);
    const first = all[0]!;
    pageData!.busy = [[first.toISOString(), new Date(first.getTime() + 30 * 60_000).toISOString()]];
    const expected = bookingPageSlots(settings, [{ start: first, end: new Date(first.getTime() + 30 * 60_000) }], []);
    const from = ymdInZone(new Date(), "Asia/Kolkata");
    const out = (await setup()("get_free_slots")({ sub_account_id: SUB, calendar_id: CAL, from, to: ymdInZone(new Date(Date.now() + 20 * 86_400_000), "Asia/Kolkata") })) as {
      days: { date: string; slots: { startsAt: string; time: string }[] }[];
      timezone: string;
      bookingUrl: string;
    };
    const got = out.days.flatMap((d) => d.slots.map((s) => s.startsAt));
    const last = out.days.at(-1)!.date;
    expect(got).toEqual(expected.filter((t) => ymdInZone(t, "Asia/Kolkata") <= last).map((t) => t.toISOString()));
    expect(got).not.toContain(first.toISOString());
    expect(out.timezone).toBe("Asia/Kolkata");
    expect(out.bookingUrl).toBe(`https://crm.example.test/book/${CAL}`);
    for (const d of out.days) for (const s of d.slots) expect(ymdInZone(new Date(s.startsAt), "Asia/Kolkata")).toBe(d.date);
    expect(out.days[0]!.slots[0]!.time).toMatch(/^1[01]:[03]0$/);
  });

  it("groups by the asked time zone and filters to one date", async () => {
    const all = bookingPageSlots(settings, [], []);
    const day = ymdInZone(all.at(-1)!, "America/New_York");
    const out = (await setup()("get_free_slots")({ sub_account_id: SUB, calendar_id: CAL, date: day, timezone: "America/New_York" })) as { days: { date: string; slots: { startsAt: string; time: string }[] }[] };
    expect(out.days.map((d) => d.date)).toEqual([day]);
    expect(out.days[0]!.slots.map((s) => s.startsAt)).toEqual(all.filter((t) => ymdInZone(t, "America/New_York") === day).map((t) => t.toISOString()));
    // 10:00 in India is 23:30 the day before in New York.
    expect(out.days[0]!.slots[0]!.time).toMatch(/^(23|00):[03]0$/);
  });

  it("shows seats left on a group calendar, nothing for a paused one, and refuses bad input", async () => {
    const first = bookingPageSlots(settings, [], [])[0]!;
    pageData = { ...pageData!, seatsPerSlot: 3, taken: { [first.toISOString()]: 2 } };
    const out = (await setup()("get_free_slots")({ sub_account_id: SUB, calendar_id: CAL, date: ymdInZone(first, "Asia/Kolkata") })) as { days: { slots: { startsAt: string; seatsLeft?: number }[] }[] };
    expect(out.days[0]!.slots[0]).toMatchObject({ startsAt: first.toISOString(), seatsLeft: 1 });
    calendar = { ...calendar!, status: "paused" };
    expect(await setup()("get_free_slots")({ sub_account_id: SUB, calendar_id: CAL })).toMatchObject({ days: [], note: expect.stringMatching(/isn't taking bookings/) });
    await expect(setup()("get_free_slots")({ sub_account_id: SUB, calendar_id: SUB })).rejects.toThrow(/No calendar/);
    await expect(setup()("get_free_slots")({ sub_account_id: SUB, calendar_id: CAL, timezone: "Mars/Base" })).rejects.toThrow(/Unknown time zone/);
    await expect(setup()("get_free_slots")({ sub_account_id: SUB, calendar_id: CAL, from: "2026-01-01", to: "2026-03-01" })).rejects.toThrow(/at most 31 days/);
  });
});

describe("MCP get_free_slots: visitors pick who they meet", () => {
  it("lists the team by name and one member's times on request", async () => {
    const A = "aaaaaaaa-1111-4111-8111-111111111111";
    const B = "bbbbbbbb-1111-4111-8111-111111111111";
    const hours = (start: string, end: string) => Object.fromEntries(["mon", "tue", "wed", "thu", "fri"].map((d) => [d, [{ start, end }]]));
    pageData = { ...pageData!, kind: "round_robin", team: [
      { id: A, name: "Asha Rao", weeklyHours: hours("10:00", "11:00"), busy: [] },
      { id: B, name: "Ravi Menon", weeklyHours: hours("11:00", "12:00"), busy: [] },
    ] };
    const range = { sub_account_id: SUB, calendar_id: CAL, from: ymdInZone(new Date(), "Asia/Kolkata"), to: ymdInZone(new Date(Date.now() + 6 * 86_400_000), "Asia/Kolkata") };
    const times = (out: unknown) => [...new Set((out as { days: { slots: { time: string }[] }[] }).days.flatMap((d) => d.slots.map((x) => x.time)))].sort();
    const all = (await setup()("get_free_slots")(range)) as { team?: unknown };
    expect(all.team).toEqual([{ id: A, name: "Asha Rao" }, { id: B, name: "Ravi Menon" }]);
    expect(times(all)).toEqual(["10:00", "10:30", "11:00", "11:30"]);
    const asha = await setup()("get_free_slots")({ ...range, team_member_id: A });
    expect(asha).toMatchObject({ teamMemberId: A });
    expect(times(asha)).toEqual(["10:00", "10:30"]);
    await expect(setup()("get_free_slots")({ ...range, team_member_id: SUB })).rejects.toThrow(/isn't on this calendar/);
    pageData = { ...pageData!, team: pageData!.team.map(({ name: _n, ...m }: { name?: string }) => m) };
    expect((await setup()("get_free_slots")(range)) as object).not.toHaveProperty("team");
    await expect(setup()("get_free_slots")({ ...range, team_member_id: A })).rejects.toThrow(/doesn't let visitors pick/);
  });
});

describe("MCP book_appointment", () => {
  it("books through the public path and returns the manage and Meet links", async () => {
    const input = { sub_account_id: SUB, calendar_id: CAL, starts_at: "2026-12-15T10:30:00+05:30", name: "Asha Rao", email: "asha@example.test", phone: "", notes: "", answers: {} };
    const out = await setup()("book_appointment")(input);
    expect(out).toEqual({ appointmentId: "appt-1", startsAt: "2026-12-15T05:00:00.000Z", manageUrl: "https://crm.example.test/book/manage/tok", meetingUrl: "https://meet.google.com/abc-defg-hij", calendar_sync: "created" });
    expect(calls.map((c) => c.name)).toEqual(["bookingContext", "placeBooking", "finishFreeBooking", "sendBookingMessagesNow"]);
    expect(calls[0]!.args).toEqual([CAL, "2026-12-15T10:30:00+05:30"]);
    expect(calls[1]!.args.slice(0, 2)).toEqual([CAL, { startsAt: "2026-12-15T10:30:00+05:30", name: "Asha Rao", email: "asha@example.test", phone: "", notes: "", answers: {} }]);
    // The manage link (confirmation and reminder emails) points at the app.
    expect(calls[2]!.args).toEqual(["appt-1", "https://crm.example.test"]);
  });

  it("passes the chosen team member on", async () => {
    const A = "aaaaaaaa-1111-4111-8111-111111111111";
    await setup()("book_appointment")({ sub_account_id: SUB, calendar_id: CAL, starts_at: "2026-12-15T10:30:00+05:30", name: "Asha Rao", email: "asha@example.test", phone: "", notes: "", answers: {}, team_member_id: A });
    expect(calls[1]!.args[1]).toMatchObject({ hostId: A });
  });

  it("refuses paid calendars before booking", async () => {
    const input = { sub_account_id: SUB, calendar_id: CAL, starts_at: "2026-12-15T10:30:00+05:30", name: "Asha", email: "asha@example.test", phone: "", notes: "", answers: {} };
    price = { productId: "p", amount: 500, currency: "INR" };
    await expect(setup()("book_appointment")(input)).rejects.toThrow(/takes payment/);
    expect(calls.map((c) => c.name)).toEqual(["bookingContext"]);
  });
});
