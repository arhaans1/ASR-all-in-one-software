import { describe, expect, it } from "vitest";
import { listTime } from "../src/lib/zone-time";

describe("Conversations list time", () => {
  it("shows the account's time zone, not the server's UTC", () => {
    const sent = new Date("2026-12-05T11:07:00Z"); // 4:37 pm in India
    const now = new Date("2026-12-05T12:00:00Z");
    expect(listTime(sent, "Asia/Kolkata", now).toLowerCase()).toBe("4:37 pm");
    expect(listTime(sent, "UTC", now).toLowerCase()).toBe("11:07 am");
  });

  it("'today' is the account's day: past midnight in India, a UTC-yesterday message shows its time", () => {
    const sent = new Date("2026-12-05T19:00:00Z"); // 6 Dec, 12:30 am in India
    const now = new Date("2026-12-05T20:00:00Z"); // 6 Dec, 1:30 am in India
    expect(listTime(sent, "Asia/Kolkata", now).toLowerCase()).toBe("12:30 am");
    expect(listTime(new Date("2026-12-05T17:00:00Z"), "Asia/Kolkata", now)).toBe("5 Dec"); // 10:30 pm on the 5th
  });
});
