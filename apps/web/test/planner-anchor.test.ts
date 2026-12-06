import { describe, expect, it } from "vitest";
import { plannerAnchor } from "../src/lib/planner-anchor";

describe("plannerAnchor", () => {
  it("opens on today in India time, not the server's UTC date", () => {
    // 28 Feb 2027, 8 pm UTC = 1 March, 1:30 am in India: the planner opens on March.
    expect(plannerAnchor(undefined, new Date("2027-02-28T20:00:00Z")).toISOString()).toBe("2027-03-01T12:00:00.000Z");
    expect(plannerAnchor("", new Date("2027-03-01T10:00:00Z")).toISOString()).toBe("2027-03-01T12:00:00.000Z");
  });
  it("uses the day in the address when it's a real day", () => {
    expect(plannerAnchor("2027-01-15", new Date("2027-03-01T10:00:00Z")).toISOString()).toBe("2027-01-15T12:00:00.000Z");
    expect(plannerAnchor("2027-13-45", new Date("2027-03-01T10:00:00Z")).toISOString()).toBe("2027-03-01T12:00:00.000Z");
    expect(plannerAnchor("next week", new Date("2027-03-01T10:00:00Z")).toISOString()).toBe("2027-03-01T12:00:00.000Z");
  });
});
