import { describe, expect, it } from "vitest";
import { dropMinute, minuteToHhmm } from "../src/appointment-view";

const HOUR = 48;

describe("dragging a booking in the week / day grid", () => {
  it("snaps the new start to 15 minutes, measured from where the booking was picked up", () => {
    // Pointer 10:07 below the top, picked up 12 px (15 minutes) into the booking: starts at 9:52 → 9:45.
    expect(dropMinute(10 * HOUR + (7 / 60) * HOUR, 12, HOUR, 30)).toBe(9 * 60 + 45);
    expect(dropMinute(14 * HOUR, 0, HOUR, 60)).toBe(14 * 60);
    expect(dropMinute(14 * HOUR + 5, 0, HOUR, 60)).toBe(14 * 60);
    expect(dropMinute(14 * HOUR + 9, 0, HOUR, 60)).toBe(14 * 60 + 15);
  });

  it("keeps the booking inside the day", () => {
    expect(dropMinute(-40, 0, HOUR, 30)).toBe(0);
    expect(dropMinute(5, 30, HOUR, 30)).toBe(0);
    // A 60-minute booking dropped at 23:40 starts at 23:00 at the latest.
    expect(dropMinute(23 * HOUR + 32, 0, HOUR, 60)).toBe(23 * 60);
    expect(dropMinute(30 * HOUR, 0, HOUR, 45)).toBe(23 * 60 + 15);
    // Longer than a day: midnight.
    expect(dropMinute(5 * HOUR, 0, HOUR, 25 * 60)).toBe(0);
  });

  it("writes minutes as HH:MM for the move", () => {
    expect(minuteToHhmm(0)).toBe("00:00");
    expect(minuteToHhmm(9 * 60 + 5)).toBe("09:05");
    expect(minuteToHhmm(23 * 60 + 45)).toBe("23:45");
  });
});
