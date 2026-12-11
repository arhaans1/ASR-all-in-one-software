import { formatMoney as corePaise } from "@asr/core";
import { describe, expect, it } from "vitest";
import { formatDate, formatMoney } from "../src/components/ui/display";
import { listTime, SHORT_TIME, zoneTime } from "../src/lib/zone-time";

// The formatters are now made once and reused; each must print exactly what a fresh Intl formatter printed before.
const values = [0, 1, 999.5, 4999, 123456.78, -2500, 10_000_000];
const dates = ["2026-01-01T00:00:00Z", "2026-12-05T11:07:00Z", "2026-12-05T19:00:00Z", "2025-06-30T23:59:59Z"].map((d) => new Date(d));
const zones = ["Asia/Kolkata", "UTC", "America/New_York", "Asia/Dubai"];

describe("reused formatters print the same as fresh ones", () => {
  it("formatMoney (rupees), including a code Intl doesn't know", () => {
    for (let round = 0; round < 2; round++) {
      for (const currency of ["INR", "USD", "EUR", "AED"]) {
        for (const v of values) expect(formatMoney(v, currency)).toBe(new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 0 }).format(v));
      }
      expect(formatMoney(1234, "XYZ1")).toBe(`XYZ1 ${(1234).toLocaleString("en-IN")}`);
      expect(formatMoney(1234, "")).toBe(` ${(1234).toLocaleString("en-IN")}`);
    }
  });

  it("@asr/core formatMoney (paise) still throws for an unknown code", () => {
    for (let round = 0; round < 2; round++) {
      for (const currency of ["INR", "USD", "GBP"]) {
        for (const v of [0, 499900, 12345, -100]) expect(corePaise(v, currency)).toBe(new Intl.NumberFormat("en-IN", { style: "currency", currency }).format(v / 100));
      }
      expect(() => corePaise(100, "XYZ1")).toThrow(RangeError);
    }
  });

  it("formatDate", () => {
    for (const d of dates) {
      expect(formatDate(d)).toBe(d.toLocaleDateString("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" }));
      // "short" is for timestamps: "1 Jan, 5:30 am", never the ambiguous 01/01/26.
      expect(formatDate(d, "short")).toBe(d.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }));
    }
    // In India time, not the server's UTC: 8:30 pm UTC on 5 Dec is 2 am on 6 Dec in India.
    expect(formatDate(new Date("2026-12-05T20:30:00Z"))).toBe("6 Dec 2026");
  });

  it("zoneTime and listTime in several time zones", () => {
    for (const tz of zones) {
      for (const d of dates) {
        expect(zoneTime(d, tz)).toBe(d.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: tz }));
        expect(zoneTime(d.toISOString(), tz, SHORT_TIME)).toBe(d.toLocaleString("en-IN", { ...SHORT_TIME, timeZone: tz }));
        expect(zoneTime(d.getTime(), tz, { day: "numeric", month: "short" })).toBe(d.toLocaleString("en-IN", { day: "numeric", month: "short", timeZone: tz }));
        for (const now of dates) {
          const day = (x: Date) => x.toLocaleDateString("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: tz });
          const want = d.toLocaleString("en-IN", day(d) === day(now) ? { hour: "numeric", minute: "2-digit", timeZone: tz } : { day: "numeric", month: "short", timeZone: tz });
          expect(listTime(d, tz, now)).toBe(want);
        }
      }
    }
    // No account time zone falls back to India.
    expect(zoneTime(dates[1]!, null)).toBe(zoneTime(dates[1]!, "Asia/Kolkata"));
    expect(zoneTime(dates[1]!, "")).toBe(zoneTime(dates[1]!, "Asia/Kolkata"));
  });

  it("an unknown time zone still throws, every time", () => {
    for (let round = 0; round < 2; round++) expect(() => zoneTime(dates[0]!, "Mars/Base")).toThrow(RangeError);
  });

});
