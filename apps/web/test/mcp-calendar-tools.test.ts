import { beforeEach, describe, expect, it, vi } from "vitest";

// create_calendar / update_calendar / get_calendar with the core functions replaced: the whole settings form is
// saved from what's stored plus the changes, team members by email, messages merged, idempotent create, admin-only.
vi.mock("server-only", () => ({}));
const calls: unknown[][] = [];
const CAL = "11111111-1111-4111-8111-111111111111";
const MENU = "44444444-1111-4111-8111-111111111111";
const BLOCK = "55555555-1111-4111-8111-111111111111";
const ME = "66666666-1111-4111-8111-111111111111";
const block = (userId: string | null, calendarId: string | null) => ({
  id: BLOCK, calendarId, calendarName: calendarId ? "Strategy call" : null, userId, userName: userId ? "Priya" : null, title: "Lunch",
  startsAt: new Date("2031-01-06T07:30:00Z"), endsAt: new Date("2031-01-06T08:30:00Z"),
});
let blocks: ReturnType<typeof block>[] = [];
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
    listCalendarBlocks: async (_tx: unknown, _s: string, from: Date, to: Date) => {
      calls.push(["list-blocks", from.toISOString(), to.toISOString()]);
      return blocks;
    },
    addCalendarBlock: async (_tx: unknown, scope: unknown, input: Record<string, unknown>) => {
      calls.push(["block", scope, input]);
      blocks = [block((input.userId as string) ?? null, (input.calendarId as string) ?? null)];
      return BLOCK;
    },
    deleteCalendarBlock: async (_tx: unknown, _s: string, id: string) => id === BLOCK,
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
    userId: ME,
    origin: "https://crm.example.test",
    audience: async () => ({ links: "https://crm.example.test", pages: null, app: "https://crm.example.test", own: false }),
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
    blocks = [];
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
      team: { kind: "round_robin", visitors_pick_host: true, members: [{ user: "Priya@example.test" }, { user: "u-ravi", priority: 1 }] },
      notifications: { reminders: [1440, 60], allow_cancel: false },
      status: "paused",
    })) as Record<string, unknown>;
    expect(calls[0]).toEqual(["create", "Discovery call", "Asia/Dubai"]);
    expect(calls[1]).toEqual(["update", "new-cal", expect.objectContaining({
      name: "Discovery call", durationMinutes: 45, slotIntervalMinutes: 45, weeklyHours: { tue: [{ start: "11:00", end: "17:00" }] },
      confirmationMessage: "See you soon!", redirectUrl: "https://coach.example.test/thank-you", minNoticeMinutes: 120, bookingQuestions: [{ id: "goal", label: "Your goal?", kind: "text", required: true, options: [] }],
    })]);
    expect(calls[2]).toEqual(["team", "new-cal", expect.objectContaining({ kind: "round_robin", visitorPicksHost: true, members: [{ userId: "u-priya", priority: 2, weeklyHours: null }, { userId: "u-ravi", priority: 1, weeklyHours: null }] })]);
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

  it("invite_booker and extra_invitees: read with get_calendar, changed on their own, [] clears the list", async () => {
    cals = [{ ...row(), inviteBooker: true, extraInvitees: ["boss@example.test"] } as ReturnType<typeof row>];
    expect(await setup("admin")("get_calendar")({ calendar_id: CAL })).toMatchObject({ inviteBooker: true, extraInvitees: ["boss@example.test"] });
    const update = setup("owner")("update_calendar");
    await update({ calendar_id: CAL, invite_booker: false });
    expect(calls).toEqual([["update", CAL, expect.objectContaining({ inviteBooker: false, name: "Strategy call" })]]);
    expect(calls[0]![2]).not.toHaveProperty("extraInvitees"); // left out = unchanged
    calls.length = 0;
    await update({ calendar_id: CAL, extra_invitees: ["boss@example.test", "ops@example.test"] });
    await update({ calendar_id: CAL, extra_invitees: [] });
    expect(calls.map((c) => (c[2] as { extraInvitees: string[] }).extraInvitees)).toEqual([["boss@example.test", "ops@example.test"], []]);
    expect(calls[0]![2]).not.toHaveProperty("inviteBooker");
    await expect(setup("user")("update_calendar")({ calendar_id: CAL, invite_booker: false })).rejects.toThrow();
  });

  it("update_calendar: look_busy_percent sets the share of times the booking page hides (0 to 50)", async () => {
    const update = setup("owner")("update_calendar");
    await update({ calendar_id: CAL, look_busy_percent: 30 });
    expect(calls).toEqual([["update", CAL, expect.objectContaining({ lookBusyPercent: 30, name: expect.any(String) })]]);
  });

  it("a single host by email; someone off the team is refused", async () => {
    const update = setup("admin")("update_calendar");
    await update({ calendar_id: CAL, team: { kind: "single", host: "ravi@example.test" } });
    expect(calls[0]).toEqual(["team", CAL, expect.objectContaining({ kind: "single", ownerUserId: "u-ravi", members: [] })]);
    // Left out, the setting stays as it is.
    expect(calls[0]![2]).not.toHaveProperty("visitorPicksHost");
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

  it("blocked time: lists a range, blocks you by default or a calendar, and removes by id", async () => {
    const out = (await setup("user")("block_off_time")({ sub_account_id: SUB, title: "Lunch", starts_at: "2031-01-06T13:00:00+05:30", ends_at: "2031-01-06T14:00:00+05:30" })) as Record<string, unknown>;
    expect(calls[0]).toEqual(["block", { agencyId: "a", subAccountId: SUB }, { calendarId: null, userId: ME, title: "Lunch", startsAt: "2031-01-06T13:00:00+05:30", endsAt: "2031-01-06T14:00:00+05:30" }]);
    expect(out).toEqual({ id: BLOCK, calendar_id: null, calendar: null, user_id: ME, person: "Priya", title: "Lunch", starts_at: "2031-01-06T07:30:00.000Z", ends_at: "2031-01-06T08:30:00.000Z" });
    await setup("admin")("block_off_time")({ sub_account_id: SUB, calendar_id: CAL, starts_at: "2031-01-06T09:00:00Z", ends_at: "2031-01-06T10:00:00Z" });
    expect(calls.at(-2)).toMatchObject(["block", expect.anything(), { calendarId: CAL, userId: null }]);
    await expect(setup("admin")("block_off_time")({ sub_account_id: SUB, calendar_id: CAL, user_id: ME, starts_at: "2031-01-06T09:00:00Z", ends_at: "2031-01-06T10:00:00Z" })).rejects.toThrow("not both");
    const listed = (await setup("user")("list_blocked_times")({ sub_account_id: SUB, from: "2031-01-01T00:00:00Z", to: "2031-02-01T00:00:00Z" })) as { blocks: unknown[] };
    expect(listed.blocks).toHaveLength(1);
    expect(calls.at(-1)).toEqual(["list-blocks", "2031-01-01T00:00:00.000Z", "2031-02-01T00:00:00.000Z"]);
    await expect(setup("user")("list_blocked_times")({ sub_account_id: SUB, from: "2031-01-01T00:00:00Z", to: "2031-06-01T00:00:00Z" })).rejects.toThrow("92 days");
    await expect(setup("user", [])("list_blocked_times")({ sub_account_id: SUB })).rejects.toThrow();
    expect(await setup("user")("delete_blocked_time")({ sub_account_id: SUB, block_id: BLOCK })).toEqual({ deleted: true });
    await expect(setup("user")("delete_blocked_time")({ sub_account_id: SUB, block_id: MENU })).rejects.toThrow("No blocked time");
  });
});
