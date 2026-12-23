import { describe, expect, it } from "vitest";
import { TICK_SCHEDULE, tickJobDue, type TickJob } from "../src/tick-schedule";

const jobs = Object.keys(TICK_SCHEDULE) as TickJob[];
const minute = (n: number) => new Date(Date.UTC(2026, 11, 23, 0, n));

// docs/ARCHITECTURE.md "The tick's schedule"
describe("the tick's schedule", () => {
  it("runs each job as often as it says over a day", () => {
    for (const job of jobs) {
      const runs = Array.from({ length: 1440 }, (_, n) => n).filter((n) => tickJobDue(job, minute(n)));
      expect(runs.length, job).toBe(1440 / TICK_SCHEDULE[job].every);
      expect(runs[0], job).toBe(TICK_SCHEDULE[job].at);
    }
  });

  it("every slot exists (at < every)", () => {
    for (const job of jobs) expect(TICK_SCHEDULE[job].at, job).toBeLessThan(TICK_SCHEDULE[job].every);
  });

  it("spreads the work: no minute gets more than a third of the jobs", () => {
    for (let n = 0; n < 60; n++) expect(jobs.filter((j) => tickJobDue(j, minute(n))).length, `minute ${n}`).toBeLessThanOrEqual(Math.floor(jobs.length / 3));
  });

  it("the three ad and analytics syncs, which take the time that's left, never share a minute", () => {
    for (let n = 0; n < 60; n++) expect((["metaInsights", "gaSync", "googleAdsInsights"] as const).filter((j) => tickJobDue(j, minute(n))).length).toBeLessThanOrEqual(1);
  });

  it("seconds don't matter, and `all` runs everything", () => {
    expect(tickJobDue("dateTriggers", new Date("2026-12-23T10:05:59.999Z"))).toBe(true);
    expect(tickJobDue("dateTriggers", new Date("2026-12-23T10:06:00Z"))).toBe(false);
    expect(jobs.every((j) => tickJobDue(j, minute(1), true))).toBe(true);
  });
});
