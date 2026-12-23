import { describe, expect, it } from "vitest";
import { dateRangeQuery, dateRangeValue, dayBounds, FILTER_DATE_OPTIONS, isDay, keepDates, datePreset, daysLabel, presetDays, REPORT_DATE_OPTIONS, resolveDateFilter, resolveDateRange, todayIn } from "../src/date-range";
import { LIST_RANGE_OPTIONS, listRangeBounds, parseListParams } from "../src/appointment-view";
import { customReportFromParams, customReportParams, describeReport } from "../src/custom-reports";
import { cleanSubmissionFilter } from "../src/form-submission-list";
import { parseTransactionFilter, transactionQuery } from "../src/transactions";

const IST = "Asia/Kolkata";
// Wednesday 23 Dec 2026, 1:30 am in India (still 22 Dec in UTC).
const now = new Date("2026-12-22T20:00:00Z");
const range = (q: Parameters<typeof resolveDateRange>[0], tz = IST, at = now) => resolveDateRange(q, { tz, now: at });
const days = (q: Parameters<typeof resolveDateRange>[0], tz = IST, at = now) => {
  const r = range(q, tz, at);
  return [r.fromDay, r.toDay];
};

describe("presets", () => {
  it("work out the days in the account's time zone, not UTC", () => {
    expect(todayIn(IST, now)).toBe("2026-12-23");
    expect(days({ range: "today" })).toEqual(["2026-12-23", "2026-12-23"]);
    expect(days({ range: "today" }, "UTC")).toEqual(["2026-12-22", "2026-12-22"]);
    expect(days({ range: "today" }, "America/New_York")).toEqual(["2026-12-22", "2026-12-22"]);
    expect(days({ range: "yesterday" })).toEqual(["2026-12-22", "2026-12-22"]);
    const today = range({ range: "today" });
    expect([today.from.toISOString(), today.to.toISOString()]).toEqual(["2026-12-22T18:30:00.000Z", "2026-12-23T18:30:00.000Z"]);
  });

  it("change day exactly at midnight in India (18:30 UTC)", () => {
    expect(days({ range: "today" }, IST, new Date("2026-12-22T18:29:59.999Z"))[0]).toBe("2026-12-22");
    expect(days({ range: "today" }, IST, new Date("2026-12-22T18:30:00.000Z"))[0]).toBe("2026-12-23");
  });

  it("this week is Monday to today", () => {
    expect(days({ range: "this_week" })).toEqual(["2026-12-21", "2026-12-23"]);
    expect(days({ range: "this_week" }, IST, new Date("2026-12-21T06:00:00Z"))).toEqual(["2026-12-21", "2026-12-21"]); // a Monday
    expect(days({ range: "this_week" }, IST, new Date("2026-12-27T06:00:00Z"))).toEqual(["2026-12-21", "2026-12-27"]); // a Sunday
    expect(days({ range: "this_week" }, IST, new Date("2027-01-01T06:00:00Z"))).toEqual(["2026-12-28", "2027-01-01"]); // over new year
  });

  it("last N days end today and count it", () => {
    expect(days({ range: "7d" })).toEqual(["2026-12-17", "2026-12-23"]);
    expect(days({ range: "30d" })).toEqual(["2026-11-24", "2026-12-23"]);
    expect(range({ range: "90d" }).days).toBe(90);
    expect(range({ range: "365d" }).days).toBe(365);
    expect(presetDays("7d", "2026-12-23", { lastNDaysEnd: "yesterday" })).toEqual({ fromDay: "2026-12-16", toDay: "2026-12-22" }); // ads
  });

  it("this month and last month, over the year's end and in a leap year", () => {
    expect(days({ range: "this_month" })).toEqual(["2026-12-01", "2026-12-23"]);
    expect(days({ range: "last_month" })).toEqual(["2026-11-01", "2026-11-30"]);
    expect(days({ range: "last_month" }, IST, new Date("2026-12-31T19:00:00Z"))).toEqual(["2026-12-01", "2026-12-31"]); // 1 Jan in India
    expect(days({ range: "last_month" }, IST, new Date("2028-03-10T06:00:00Z"))).toEqual(["2028-02-01", "2028-02-29"]);
  });

  it("12 months and the Indian financial years", () => {
    expect(days({ range: "12m" })).toEqual(["2026-01-01", "2026-12-23"]);
    expect(days({ range: "this_fy" })).toEqual(["2026-04-01", "2026-12-23"]);
    expect(days({ range: "last_fy" })).toEqual(["2025-04-01", "2026-03-31"]);
    expect(days({ range: "this_fy" }, IST, new Date("2027-02-01T06:00:00Z"))[0]).toBe("2026-04-01");
  });

  it("offer the whole set, with Any time only on filters", () => {
    const ids = ["today", "yesterday", "this_week", "7d", "this_month", "last_month", "30d", "90d", "365d"];
    expect(REPORT_DATE_OPTIONS.map((o) => o.id)).toEqual(ids);
    expect(FILTER_DATE_OPTIONS.map((o) => o.id)).toEqual(["all", ...ids]);
  });
});

describe("custom ranges", () => {
  it("include the whole last day", () => {
    const r = range({ range: "custom", from: "2026-12-01", to: "2026-12-15" });
    expect(r).toMatchObject({ preset: "custom", fromDay: "2026-12-01", toDay: "2026-12-15", days: 15, label: "1 Dec – 15 Dec 2026" });
    expect(r.from.toISOString()).toBe("2026-11-30T18:30:00.000Z");
    expect(r.to.toISOString()).toBe("2026-12-15T18:30:00.000Z"); // 23:59:59.999 on the 15th is in, midnight isn't
    expect(range({ from: "2026-12-05", to: "2026-12-05" }).days).toBe(1);
  });

  it("put swapped dates right, stop at today and refuse days that don't exist", () => {
    expect(days({ from: "2026-12-15", to: "2026-12-01" })).toEqual(["2026-12-01", "2026-12-15"]);
    expect(days({ from: "2026-12-20", to: "2027-01-10" })).toEqual(["2026-12-20", "2026-12-23"]);
    expect(days({ from: "2027-01-05", to: "2027-01-10" })).toEqual(["2026-12-23", "2026-12-23"]);
    expect(isDay("2026-02-30")).toBe(false);
    expect(range({ range: "custom", from: "2026-02-30", to: "2026-03-01" }).preset).toBe("30d");
    expect(range({ range: "custom" }).preset).toBe("30d");
    expect(range({ from: "2000-01-01", to: "2026-12-01" }).days).toBe(366 * 3 + 1);
  });

  it("follow clock changes: a day in New York can have 23 or 25 hours", () => {
    const hours = (day: string) => {
      const b = dayBounds({ from: day, to: day }, "America/New_York");
      return (b.to!.getTime() - b.from!.getTime()) / 3_600_000;
    };
    expect([hours("2026-03-08"), hours("2026-11-01"), hours("2026-12-01")]).toEqual([23, 25, 24]);
  });

  it("compare with the same number of days just before", () => {
    expect(range({ range: "7d" }).previous).toMatchObject({ fromDay: "2026-12-10", toDay: "2026-12-16" });
    expect(range({ range: "yesterday" }).previous.to).toEqual(range({ range: "yesterday" }).from);
  });
});

describe("older values", () => {
  it("still read the same", () => {
    for (const v of ["7d", "7", 7, "last_7d", " 7D "]) expect(datePreset(v), String(v)).toBe("7d");
    for (const v of ["365d", "365", "last_year"]) expect(datePreset(v), v).toBe("365d");
    for (const v of ["all", "any", "all_time", "maximum"]) expect(datePreset(v), v).toBe("all");
    for (const v of ["", "8d", "constructor", "custom", null, undefined, {}]) expect(datePreset(v)).toBeNull();
    expect(range({ days: "7" }).preset).toBe("7d");
    expect(range({ days: "90" }).preset).toBe("90d");
    expect(range({ days: "365" }).preset).toBe("365d");
    expect(range({ range: "30d", days: "7" }).preset).toBe("30d");
    expect(range({ from: "2026-12-01", to: "2026-12-02", days: "7" }).preset).toBe("custom");
    expect(range({}).preset).toBe("30d");
    expect(range({ range: "all" }).preset).toBe("30d"); // a report always has a range
  });

  it("an unknown time zone falls back to India's", () => {
    expect(days({ range: "today" }, "Mars/Base")).toEqual(["2026-12-23", "2026-12-23"]);
    expect(days({ range: "today" }, "")).toEqual(["2026-12-23", "2026-12-23"]);
  });
});

describe("filters", () => {
  const filter = (q: Parameters<typeof resolveDateFilter>[0]) => resolveDateFilter(q, { tz: IST, now });
  it("start at any time, and may be open on one side or in the future", () => {
    expect(filter({})).toEqual({ preset: "all", label: "Any time" });
    expect(filter({ range: "7d" })).toMatchObject({ preset: "7d", from: "2026-12-17", to: "2026-12-23" });
    expect(filter({ from: "2026-12-01" })).toEqual({ preset: "custom", from: "2026-12-01", label: "From 1 Dec 2026" });
    expect(filter({ range: "custom", to: "2027-01-31" })).toEqual({ preset: "custom", to: "2027-01-31", label: "Until 31 Jan 2027" });
    expect(filter({ from: "2026-12-09", to: "2026-12-01" })).toMatchObject({ from: "2026-12-01", to: "2026-12-09" });
    expect(filter({ range: "today", from: "2020-01-01" })).toMatchObject({ preset: "today", from: "2026-12-23" });
  });

  it("go back into an address", () => {
    expect(dateRangeQuery(filter({}))).toBe("");
    expect(dateRangeQuery(range({ days: "7" }))).toBe("range=7d");
    expect(dateRangeQuery(range({ from: "2026-12-01", to: "2026-12-15" }))).toBe("range=custom&from=2026-12-01&to=2026-12-15");
    expect(dateRangeValue(filter({ to: "2026-12-15" }))).toEqual({ range: "custom", to: "2026-12-15" });
    expect(daysLabel("2025-12-30", "2026-01-02")).toBe("30 Dec 2025 – 2 Jan 2026");
    expect(daysLabel("2026-01-02", "2026-01-02")).toBe("2 Jan 2026");
  });
});

describe("the screens' own filters", () => {
  const iso = (b: { from?: Date; to?: Date }) => [b.from?.toISOString(), b.to?.toISOString()];

  it("appointments: Upcoming and Past, then the presets in the account's time zone", () => {
    expect(LIST_RANGE_OPTIONS.map((o) => o.id)).toEqual(["upcoming", "past", ...FILTER_DATE_OPTIONS.map((o) => o.id)]);
    expect(parseListParams({}).range).toBe("upcoming");
    const at = (range: string, more = {}) => iso(listRangeBounds(parseListParams({ range, ...more }), IST, now));
    expect(at("today")).toEqual(["2026-12-22T18:30:00.000Z", "2026-12-23T18:30:00.000Z"]);
    expect(at("last_month")).toEqual(["2026-10-31T18:30:00.000Z", "2026-11-30T18:30:00.000Z"]);
    expect(at("custom", { from: "2026-12-30", to: "2026-12-31" })).toEqual(["2026-12-29T18:30:00.000Z", "2026-12-31T18:30:00.000Z"]);
    expect(at("all")).toEqual([undefined, undefined]);
  });

  it("transactions and form submissions: a preset, or the from and to of older links", () => {
    expect(parseTransactionFilter({ range: "this_week" })).toMatchObject({ range: "this_week" });
    expect(transactionQuery(parseTransactionFilter({ range: "this_week" }))).toContain("range=this_week");
    expect(parseTransactionFilter({ from: "2026-12-01", to: "2026-12-05" })).toMatchObject({ from: "2026-12-01", to: "2026-12-05" });
    expect(cleanSubmissionFilter({ range: "yesterday" })).toMatchObject({ range: "yesterday" });
    const old = cleanSubmissionFilter({ range: "nonsense", from: "2026-12-01" });
    expect(old).toMatchObject({ from: "2026-12-01" });
    expect(old.range).toBeFalsy();
  });

  it("custom reports: saved days, a preset that stays up to date, or custom dates", () => {
    expect(customReportFromParams({ days: "90" })).toMatchObject({ days: 90 });
    const preset = customReportFromParams({ range: "last_month" });
    expect(preset.range).toBe("last_month");
    expect(customReportFromParams(customReportParams(preset))).toEqual(preset);
    const custom = customReportFromParams({ range: "custom", from: "2026-01-01", to: "2026-01-31" });
    expect(custom).toMatchObject({ range: "custom", from: "2026-01-01", to: "2026-01-31" });
    expect(describeReport(custom)).toContain("31 Jan 2026");
  });

  it("a list that keeps its own search in the address leaves the dates", () => {
    expect(keepDates(new URLSearchParams("q=x&range=custom&from=2026-01-01&to=2026-01-02&sort=name")).toString()).toBe("range=custom&from=2026-01-01&to=2026-01-02");
  });
});
