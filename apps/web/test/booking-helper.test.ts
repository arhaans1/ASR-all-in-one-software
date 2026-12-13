import { describe, expect, it, vi } from "vitest";

// The steps after a free booking, shared by the public booking route and the MCP book_appointment tool.
const calls: { name: string; args: unknown[] }[] = [];
vi.mock("@asr/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asr/db")>()),
  getDatabase: () => ({}),
  withService: async (_db: unknown, fn: (tx: unknown) => Promise<unknown>) => fn({ service: true }),
  withAnon: async (_db: unknown, fn: (tx: unknown) => Promise<unknown>) => fn({ anon: true }),
}));
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  const rec = (name: string, out?: unknown) => async (...args: unknown[]) => {
    calls.push({ name, args });
    return out;
  };
  return {
    ...real,
    setAppointmentOrigin: rec("setAppointmentOrigin"),
    saveConversionTracking: rec("saveConversionTracking"),
    pushAppointment: rec("pushAppointment", "created"),
    getManagedAppointment: rec("getManagedAppointment", { meetingUrl: "https://meet.google.com/abc-defg-hij" }),
    externalBusy: rec("externalBusy", [{ start: new Date(1), end: new Date(2) }]),
    memberExternalBusy: rec("memberExternalBusy", new Map()),
    bookingPrice: rec("bookingPrice", null),
    bookAppointment: rec("bookAppointment", { appointmentId: "appt-1" }),
  };
});
process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
const { bookingContext, finishFreeBooking, placeBooking } = await import("../src/lib/booking");

describe("booking helper", () => {
  it("gets busy times around the start, books as a visitor with them, then saves the site, syncs and returns the links", async () => {
    const ctx = await bookingContext("cal-1", "2026-12-15T10:30:00+05:30");
    expect(ctx.extra).toHaveLength(1);
    const [, , from, to] = calls.find((c) => c.name === "externalBusy")!.args as [unknown, string, Date, Date];
    expect(to.getTime() - from.getTime()).toBe(2 * 86_400_000);
    await placeBooking("cal-1", { startsAt: "2026-12-15T10:30:00+05:30", name: "A", email: "a@example.test" }, ctx);
    expect(calls.find((c) => c.name === "bookAppointment")!.args).toEqual([{ anon: true }, "cal-1", { startsAt: "2026-12-15T10:30:00+05:30", name: "A", email: "a@example.test" }, ctx.extra, ctx.memberBusy]);
    calls.length = 0;
    const done = await finishFreeBooking("appt-1", "https://crm.example.test");
    expect(calls.map((c) => c.name)).toEqual(["setAppointmentOrigin", "pushAppointment", "getManagedAppointment"]);
    expect(calls[0]!.args.slice(1)).toEqual(["appt-1", "https://crm.example.test"]);
    expect(done.manageUrl).toMatch(/^https:\/\/crm\.example\.test\/book\/manage\//);
    expect(done).toMatchObject({ meetingUrl: "https://meet.google.com/abc-defg-hij", calendarSync: "created" });
  });

  it("skips busy lookups for a bad start (the booking itself refuses it)", async () => {
    calls.length = 0;
    expect(await bookingContext("cal-1", "not a date")).toEqual({ extra: [], memberBusy: new Map(), price: null });
    expect(calls).toHaveLength(0);
  });
});
