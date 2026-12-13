import { describe, expect, it } from "vitest";
import { addToCalendarLinks, readBookedTime, withBookedTime } from "../src/booked-time";

describe("booked time on the page after booking", () => {
  const start = new Date("2026-12-14T09:30:00Z");
  const end = new Date("2026-12-14T10:00:00Z");

  it("adds the time and name to the next step's link and reads them back", () => {
    const url = withBookedTime("https://clinic.example/thank-you?x=1", { start, end, name: "Discovery call" });
    const u = new URL(url);
    expect(u.searchParams.get("x")).toBe("1");
    expect(u.searchParams.get("asr_booked")).toBe(`${start.getTime() / 1000}-${end.getTime() / 1000}`);
    const back = readBookedTime(u.search);
    expect(back).toEqual({ start, end, name: "Discovery call" });
  });

  it("ignores missing or odd times and cleans the name", () => {
    expect(readBookedTime("")).toBeNull();
    expect(readBookedTime("?asr_booked=abc")).toBeNull();
    expect(readBookedTime(`?asr_booked=${start.getTime() / 1000}-${start.getTime() / 1000}`)).toBeNull(); // 0 minutes
    expect(readBookedTime(`?asr_booked=1700000000-1800000000`)).toBeNull(); // years long
    const long = readBookedTime(`?asr_booked=${start.getTime() / 1000}-${end.getTime() / 1000}&asr_bkn=${encodeURIComponent("a\u0000b".padEnd(300, "x"))}`);
    expect(long?.name.length).toBe(100);
    expect(long?.name.startsWith("a b")).toBe(true);
    expect(readBookedTime(`?asr_booked=${start.getTime() / 1000}-${end.getTime() / 1000}`)?.name).toBe("Booking");
  });

  it("leaves other links alone", () => {
    expect(withBookedTime("javascript:alert(1)", { start, end, name: "x" })).toBe("javascript:alert(1)");
    expect(withBookedTime("not a url", { start, end, name: "x" })).toBe("not a url");
  });

  it("makes calendar links with a neutral .ics PRODID", () => {
    const links = addToCalendarLinks({ id: "c1", name: "Call, with you", start, end, location: "Room 1" });
    const ics = decodeURIComponent(links.ics.split(",").slice(1).join(","));
    expect(ics).toContain("PRODID:-//Calendar//Booking//EN");
    expect(ics).not.toContain("ASR");
    expect(ics).toContain("SUMMARY:Call\\, with you");
    expect(ics).toContain("DTSTART:20261214T093000Z");
    expect(links.google).toContain("calendar.google.com");
  });
});
