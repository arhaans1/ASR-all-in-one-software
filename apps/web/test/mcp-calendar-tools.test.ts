import { beforeEach, describe, expect, it, vi } from "vitest";

// create_calendar / update_calendar / get_calendar with the core functions replaced: the whole settings form is
// saved from what's stored plus the changes, team members by email, messages merged, idempotent create, admin-only.
vi.mock("server-only", () => ({}));
const calls: unknown[][] = [];
const CAL = "11111111-1111-4111-8111-111111111111";
const MENU = "44444444-1111-4111-8111-111111111111";
const row = () => ({
  id: CAL, name: "Strategy call", status: "active", description: null, durationMinutes: 30, slotIntervalMinutes: 30, bufferMinutes: 0, minNoticeMinutes: 120,
  maxDaysAhead: 60, timezone: "Asia/Kolkata", weeklyHours: { mon: [{ start: "10:00", end: "18:00" }] }, blockedDates: [], dateHours: {}, bookingQuestions: [],
  location: null, confirmationMessage: null, redirectUrl: null as string | null, tags: [], blockedTags: [], meetingLink: "none", productId: null, seatsPerSlot: 1, kind: "single",
  distribution: "availability", ownerUserId: "u", notifications: { reminders: [60], confirmBody: "Stored body" },
});
let cals: ReturnType<typeof row>[] = [];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    listCalendars: async () => cals.map((c) => ({ id: c.id, name: c.name })),
    getCalendar: async (_tx: unknown, _s: string, id: string) => cals.find((c) => c.id === id) ?? null,
    createCalendar: async (_tx: unknown, scope: { timezone?: string }, name: string) => {
      calls.push(["create", name, scope.timezone]);
      cals.push({ ...row(), id: "new-cal", name });
      return "new-cal";
    },
    updateCalendar: async (_tx: unknown, _s: string, id: string, input: Record<string, unknown>) => void calls.push(["update", id, input]),
    listCalendarMembers: async () => [],
    listHostCandidates: async () => [{ userId: "u-priya", name: "Priya", email: "priya@example.test" }, { userId: "u-ravi", name: "Ravi", email: "ravi@example.test" }],
    saveCalendarTeam: async (_tx: unknown, _scope: unknown, id: string, input: unknown) => void calls.push(["team", id, input]),
    updateCalendarNotifications: async (_tx: unknown, _s: string, id: string, input: unknown) => void calls.push(["notifications", id, input]),
    setCalendarStatus: async (_tx: unknown, _s: string, id: string, status: string) => void calls.push(["status", id, status]),
    getCalendarConnection: async () => null,
    hostCalendarStatus: async () => [{ userId: "u", provider: "google", connection: "composio_google" }],
    calendarZoomHosts: async () => [],
    listBookingMenus: async () => [{ id: MENU, name: "Services", description: null, calendarIds: [CAL], status: "active" }],
    getBookingMenu: async (_tx: unknown, _s: string, id: string) => ({ id, name: "Services", description: "Pick one", calendarIds: [CAL], status: "active" }),
    saveBookingMenu: async (_tx: unknown, scope: unknown, input: unknown, id?: string) => {
      calls.push(["menu", scope, input, id]);
      return id ?? MENU;
    },
    deleteBookingMenu: async (_tx: unknown, _s: string, id: string) => {
      calls.push(["delete-menu", id]);
      return id === MENU;
    },
  };
});

const { calendarTools } = await import("../src/lib/mcp/tools-calendars");
const SUB = "33333333-2222-4333-8444-555555555555";

function setup(level: string, modules = ["calendars"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, modules, features: {}, subAccount: { timezone: "Asia/Dubai" }, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  calendarTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP calendar tools", () => {
  beforeEach(() => {
    calls.length = 0;
    cals = [row()];
  });

  it("creates a calendar with settings, a round-robin team by email and messages, and returns its links", async () => {
    const out = (await setup("admin")("create_calendar")({
      sub_account_id: SUB,
      name: "Discovery call",
      duration_minutes: 45,
      weekly_hours: { tue: [{ start: "11:00", end: "17:00" }] },
      confirmation_message: "See you soon!",
      redirect_url: "https://coach.example.test/thank-you",
      booking_questions: [{ id: "goal", label: "Your goal?", kind: "text", required: true, options: [] }],
      team: { kind: "round_robin", members: [{ user: "Priya@example.test" }, { user: "u-ravi", priority: 1 }] },
      notifications: { reminders: [1440, 60], allow_cancel: false },
      status: "paused",
    })) as Record<string, unknown>;
    expect(calls[0]).toEqual(["create", "Discovery call", "Asia/Dubai"]);
    expect(calls[1]).toEqual(["update", "new-cal", expect.objectContaining({
      name: "Discovery call", durationMinutes: 45, slotIntervalMinutes: 45, weeklyHours: { tue: [{ start: "11:00", end: "17:00" }] },
      confirmationMessage: "See you soon!", redirectUrl: "https://coach.example.test/thank-you", minNoticeMinutes: 120, bookingQuestions: [{ id: "goal", label: "Your goal?", kind: "text", required: true, options: [] }],
    })]);
    expect(calls[2]).toEqual(["team", "new-cal", expect.objectContaining({ kind: "round_robin", members: [{ userId: "u-priya", priority: 2, weeklyHours: null }, { userId: "u-ravi", priority: 1, weeklyHours: null }] })]);
    // Messages keep what's stored and change only what's passed.
    expect(calls[3]).toEqual(["notifications", "new-cal", expect.objectContaining({ reminders: [1440, 60], allowCancel: false, confirmBody: "Stored body" })]);
    expect(calls[4]).toEqual(["status", "new-cal", "paused"]);
    expect(out).toMatchObject({
      created: true,
      id: "new-cal",
      bookingUrl: "https://crm.example.test/book/new-cal",
      settingsUrl: `https://crm.example.test/s/${SUB}/calendars/new-cal`,
    });
    expect(out.embedCode).toBe('<iframe src="https://crm.example.test/book/new-cal?embed=1" style="width:100%;min-height:640px;border:0" title="Discovery call"></iframe>');
  });

  it("applies the settings to an existing calendar with the same name instead of making a second", async () => {
    const out = await setup("admin")("create_calendar")({ name: "strategy call", duration_minutes: 60 });
    expect(calls).toEqual([["update", CAL, expect.objectContaining({ name: "Strategy call", durationMinutes: 60, slotIntervalMinutes: 30 })]]);
    expect(out).toMatchObject({ created: false, id: CAL });
  });

  it("update_calendar changes only what's passed; nothing passed saves nothing", async () => {
    const update = setup("owner")("update_calendar");
    await update({ calendar_id: CAL, name: "Renamed", timezone: "Europe/London" });
    expect(calls).toEqual([["update", CAL, expect.objectContaining({ name: "Renamed", timezone: "Europe/London", durationMinutes: 30 })]]);
    calls.length = 0;
    expect(await update({ calendar_id: CAL })).toMatchObject({ id: CAL, bookingUrl: `https://crm.example.test/book/${CAL}` });
    expect(calls).toEqual([]);
  });

  it("a single host by email; someone off the team is refused", async () => {
    const update = setup("admin")("update_calendar");
    await update({ calendar_id: CAL, team: { kind: "single", host: "ravi@example.test" } });
    expect(calls[0]).toEqual(["team", CAL, expect.objectContaining({ kind: "single", ownerUserId: "u-ravi", members: [] })]);
    await expect(update({ calendar_id: CAL, team: { kind: "single", host: "stranger@example.test" } })).rejects.toThrow("isn't on this client's team");
  });

  it("is admin-only with Calendars; get_calendar is open to anyone with Calendars", async () => {
    await expect(setup("user")("create_calendar")({ name: "X" })).rejects.toThrow("Only admins can create or change calendars.");
    await expect(setup("admin", ["contacts"])("update_calendar")({ calendar_id: CAL })).rejects.toThrow("Calendars isn't turned on for you");
    expect(await setup("user")("get_calendar")({ calendar_id: CAL })).toMatchObject({
      id: CAL,
      notifications: { reminders: [60], confirmBody: "Stored body" },
      // Which hosts can get a Meet link, and how their Google Calendar is connected.
      connections: { calendar: null, hosts: [{ userId: "u", calendar: "composio_google", zoom: false }], meetReady: true, zoomReady: false },
    });
    await expect(setup("user")("get_calendar")({ calendar_id: "44444444-4444-4444-8444-444444444444" })).rejects.toThrow("No calendar with that id");
    expect(calls).toEqual([]);
  });

  it("booking menus: anyone with Calendars lists them; admins save and delete; links come back", async () => {
    const listed = (await setup("user")("list_booking_menus")({ sub_account_id: SUB })) as { menus: Record<string, unknown>[] };
    expect(listed.menus[0]).toMatchObject({ id: MENU, calendar_ids: [CAL], url: `https://crm.example.test/book/menu/${MENU}` });
    await expect(setup("user")("save_booking_menu")({ sub_account_id: SUB, name: "Mine", calendar_ids: [] })).rejects.toThrow();
    const saved = (await setup("admin")("save_booking_menu")({ sub_account_id: SUB, name: "Services", description: "Pick one", calendar_ids: [CAL], status: "active" })) as Record<string, unknown>;
    expect(calls[0]).toEqual(["menu", { agencyId: "a", subAccountId: SUB }, { name: "Services", description: "Pick one", calendarIds: [CAL], status: "active" }, undefined]);
    expect(saved).toMatchObject({ id: MENU, description: "Pick one", embed_code: expect.stringContaining(`/book/menu/${MENU}?embed=1`) });
    expect(await setup("admin")("delete_booking_menu")({ sub_account_id: SUB, menu_id: MENU })).toEqual({ deleted: true });
    await expect(setup("admin")("delete_booking_menu")({ sub_account_id: SUB, menu_id: CAL })).rejects.toThrow("No booking menu");
  });
});
