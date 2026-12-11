import { describe, expect, it } from "vitest";
import { countryFromHeader, countryOptions, formatPhone, normalizePhone, normalizeStoredPhone } from "../src/phone";

describe("phone numbers", () => {
  it("reads Indian numbers the way people type or paste them", () => {
    for (const raw of ["9876543210", "98765 43210", "098765 43210", "+91 98765 43210", "+91-98765-43210", "919876543210", "0091 98765 43210", " (+91) 98765-43210 "]) {
      expect(normalizePhone(raw, "IN"), raw).toEqual({ ok: true, e164: "+919876543210", country: "IN" });
    }
  });

  it("refuses numbers that can't be Indian mobiles, with clear messages", () => {
    expect(normalizePhone("", "IN")).toEqual({ ok: false, error: "Enter your phone number." });
    expect(normalizePhone("5876543210", "IN")).toMatchObject({ ok: false, error: expect.stringContaining("starts with 6, 7, 8 or 9") });
    expect(normalizePhone("98765 4321", "IN")).toMatchObject({ ok: false });
    expect(normalizePhone("98765432101", "IN")).toMatchObject({ ok: false });
    expect(normalizePhone("abc", "IN")).toMatchObject({ ok: false });
  });

  it("handles other countries, and a +code overrides the chosen country", () => {
    expect(normalizePhone("(201) 555-0123", "US")).toEqual({ ok: true, e164: "+12015550123", country: "US" });
    expect(normalizePhone("+44 7911 123456", "IN")).toMatchObject({ ok: true, e164: "+447911123456" }); // +44 is shared (GB, GG…)
    expect(normalizePhone("050 123 4567", "AE")).toEqual({ ok: true, e164: "+971501234567", country: "AE" });
    expect(normalizePhone("12345", "US")).toMatchObject({ ok: false });
  });

  it("normalises saved contact numbers without touching ones that already have a country code", () => {
    expect(normalizeStoredPhone("098765 43210")).toBe("+919876543210");
    expect(normalizeStoredPhone("9876543210")).toBe("+919876543210");
    // Has a +code: digits kept as typed, only the spacing goes.
    expect(normalizeStoredPhone("+1 201 555 0123")).toBe("+12015550123");
    expect(normalizeStoredPhone("+91 98765-43210")).toBe("+919876543210");
    expect(normalizeStoredPhone("+44 (20) 7946.0958")).toBe("+442079460958");
    expect(normalizeStoredPhone("+919876543210")).toBeNull(); // already clean
    expect(normalizeStoredPhone("+91 ext 12")).toBeNull(); // not just a number: leave as is
    expect(normalizeStoredPhone("12345")).toBeNull(); // not valid: leave as is
    expect(normalizeStoredPhone(null)).toBeNull();
    expect(normalizeStoredPhone("(201) 555-0123", "US")).toBe("+12015550123");
  });

  it("defaults to India and lists India first", () => {
    expect(countryFromHeader("ae")).toBe("AE");
    expect(countryFromHeader("XX")).toBe("IN");
    expect(countryFromHeader(null)).toBe("IN");
    const opts = countryOptions();
    expect(opts[0]).toMatchObject({ code: "IN", dial: "+91" });
    expect(opts[0]!.label).toContain("India");
    expect(opts.length).toBeGreaterThan(200);
  });

  it("shows saved numbers grouped the way people read them", () => {
    expect(formatPhone("+919876543210")).toBe("+91 98765 43210");
    expect(formatPhone("+12015550123")).toBe("+1 201 555 0123");
    expect(formatPhone("+442079460958")).toBe("+44 20 7946 0958");
    expect(formatPhone("98765 43210")).toBe("98765 43210"); // no country code: as saved
    expect(formatPhone("+91 ext 12")).toBe("+91 ext 12");
    expect(formatPhone(null)).toBe("");
  });
});
