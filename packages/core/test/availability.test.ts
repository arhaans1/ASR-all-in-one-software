import { describe, expect, it } from "vitest";
import { availableSlots, isSlotOpen, teamAvailableSlots, weekdayOf, ymdInZone, zonedTimeToUtc, type AvailabilitySettings } from "../src/availability";

const cal: AvailabilitySettings = {
  durationMinutes: 30,
  slotIntervalMinutes: 30,
  bufferMinutes: 15,
  minNoticeMinutes: 60,
  maxDaysAhead: 7,
  timezone: "Asia/Kolkata",
  weeklyHours: { mon: [{ start: "10:00", end: "12:00" }], tue: [{ start: "10:00", end: "11:00" }, { start: "15:00", end: "16:00" }] },
  blockedDates: [],
};

describe("availability", () => {
  it("converts wall-clock times in a zone (incl. DST zones)", () => {
    expect(zonedTimeToUtc("2026-12-07", "10:00", "Asia/Kolkata").toISOString()).toBe("2026-12-07T04:30:00.000Z");
    expect(zonedTimeToUtc("2026-07-06", "10:00", "Europe/London").toISOString()).toBe("2026-07-06T09:00:00.000Z");
    expect(zonedTimeToUtc("2026-12-07", "10:00", "Europe/London").toISOString()).toBe("2026-12-07T10:00:00.000Z");
    expect(ymdInZone(new Date("2026-12-06T20:00:00Z"), "Asia/Kolkata")).toBe("2026-12-07");
    expect(weekdayOf("2026-12-07")).toBe("mon");
  });

  it("builds slots from weekly hours, minus notice, busy times with buffer and blocked dates", () => {
    const now = new Date("2026-12-07T04:00:00Z"); // Mon 09:30 IST
    const busy = [{ start: new Date("2026-12-07T05:30:00Z"), end: new Date("2026-12-07T06:00:00Z") }]; // 11:00–11:30 IST
    const slots = availableSlots(cal, busy, now);
    // Mon: 10:00 is under 1h notice; 10:30 ends at 11:00 but buffer → taken; 11:00 busy; 11:30 starts within buffer.
    expect(slots.get("2026-12-07")).toBeUndefined();
    expect(slots.get("2026-12-08")!.map((d) => d.toISOString())).toEqual([
      "2026-12-08T04:30:00.000Z", "2026-12-08T05:00:00.000Z", "2026-12-08T09:30:00.000Z", "2026-12-08T10:00:00.000Z",
    ]);
    expect(availableSlots({ ...cal, blockedDates: ["2026-12-08"] }, [], now).get("2026-12-08")).toBeUndefined();
    expect(isSlotOpen(cal, busy, new Date("2026-12-08T05:00:00Z"), now)).toBe(true);
    expect(isSlotOpen(cal, busy, new Date("2026-12-08T05:10:00Z"), now)).toBe(false);
    expect(isSlotOpen(cal, busy, new Date("2026-12-09T05:00:00Z"), now)).toBe(false); // Wednesday: closed
  });

  it("date-specific hours replace the weekly hours on that date only; [] closes the day", () => {
    const now = new Date("2026-12-07T04:00:00Z"); // Mon 09:30 IST
    const withDates: AvailabilitySettings = {
      ...cal,
      dateHours: {
        "2026-12-08": [{ start: "18:00", end: "19:00" }], // Tuesday: evening only
        "2026-12-09": [{ start: "11:00", end: "12:00" }], // Wednesday: usually closed
        "2026-12-14": [], // Monday: closed
      },
    };
    const slots = availableSlots(withDates, [], now);
    expect(slots.get("2026-12-08")!.map((d) => d.toISOString())).toEqual(["2026-12-08T12:30:00.000Z", "2026-12-08T13:00:00.000Z"]);
    expect(slots.get("2026-12-09")!.map((d) => d.toISOString())).toEqual(["2026-12-09T05:30:00.000Z", "2026-12-09T06:00:00.000Z"]);
    expect(slots.get("2026-12-14")).toBeUndefined();
    expect(slots.get("2026-12-07")).toBeDefined(); // other days keep their weekly hours
    expect(isSlotOpen(withDates, [], new Date("2026-12-08T04:30:00Z"), now)).toBe(false); // Tue 10:00 IST: not that day
    // Days off still win.
    expect(availableSlots({ ...withDates, blockedDates: ["2026-12-09"] }, [], now).get("2026-12-09")).toBeUndefined();
    // Team calendars: every member gets the date's hours.
    const team = teamAvailableSlots(withDates, [{ id: "a", weeklyHours: { wed: [{ start: "09:00", end: "17:00" }] }, busy: [] }], [], now);
    expect(team.get("2026-12-09")!.map((d) => d.toISOString())).toEqual(["2026-12-09T05:30:00.000Z", "2026-12-09T06:00:00.000Z"]);
  });
});
