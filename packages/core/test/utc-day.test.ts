import { describe, expect, it } from "vitest";
import { withinOneUtcDay } from "./utc-day";

// A fake database clock that the fake sleep moves forward.
function fakeClock(start: string) {
  let now = new Date(start).getTime();
  const waits: number[] = [];
  return {
    dbNow: async () => new Date(now),
    sleep: async (ms: number) => void (waits.push(ms), (now += ms)),
    waits,
  };
}

describe("withinOneUtcDay", () => {
  it("starts right away, on the database's day, when midnight UTC is far off", async () => {
    const c = fakeClock("2026-12-13T12:00:00Z");
    expect(await withinOneUtcDay(c.dbNow, c)).toBe("2026-12-13");
    expect(c.waits).toEqual([]);
  });

  it("waits for the new day when a run would cross midnight UTC", async () => {
    const c = fakeClock("2026-12-13T23:58:30Z");
    expect(await withinOneUtcDay(c.dbNow, c)).toBe("2026-12-14");
    expect(c.waits).toEqual([91_000]);
  });

  it("also across a month and a year", async () => {
    const c = fakeClock("2026-12-31T23:59:59.500Z");
    expect(await withinOneUtcDay(c.dbNow, c)).toBe("2027-01-01");
    expect(c.waits).toEqual([1_500]);
  });

  it("uses the budget it's given", async () => {
    const c = fakeClock("2026-12-13T23:50:00Z");
    expect(await withinOneUtcDay(c.dbNow, { ...c, budgetMs: 60_000 })).toBe("2026-12-13");
    expect(await withinOneUtcDay(c.dbNow, { ...c, budgetMs: 15 * 60_000 })).toBe("2026-12-14");
  });
});
