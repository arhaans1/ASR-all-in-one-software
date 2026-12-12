import { describe, expect, it } from "vitest";
import { isTimeZone, myProfileInput } from "../src/my-profile";
import { preferencesPatch } from "../src/preferences";

describe("My profile input", () => {
  it("knows real time zones only", () => {
    expect(isTimeZone("Asia/Kolkata")).toBe(true);
    expect(isTimeZone("America/New_York")).toBe(true);
    expect(isTimeZone("Mars/Base")).toBe(false);
    expect(isTimeZone("")).toBe(false);
    expect(isTimeZone("Asia/Kolkata; drop table")).toBe(false);
  });

  it("cleans the name and accepts empty phone and time zone", () => {
    expect(myProfileInput.parse({ fullName: "  Meera   <b>Iyer</b>\n", phone: "", timeZone: "" })).toEqual({ fullName: "Meera bIyer/b", phone: "", timeZone: "" });
    expect(myProfileInput.parse({ fullName: "Asha", phone: " +91 98000  11111 ", timeZone: "Asia/Dubai" })).toEqual({ fullName: "Asha", phone: "+91 98000 11111", timeZone: "Asia/Dubai" });
  });

  it("refuses an empty name, a long name, letters in the phone and unknown time zones", () => {
    const err = (v: Record<string, string>) => myProfileInput.safeParse({ fullName: "Asha", phone: "", timeZone: "", ...v }).error?.issues[0]?.message;
    expect(err({ fullName: "   " })).toBe("Enter your name");
    expect(err({ fullName: "a".repeat(101) })).toMatch(/100 characters/);
    expect(err({ phone: "call me" })).toMatch(/phone number/);
    expect(err({ phone: "12" })).toMatch(/phone number/);
    expect(err({ timeZone: "Mars/Base" })).toMatch(/time zone/);
  });

  it("phone and time zone are saved preferences", () => {
    expect(preferencesPatch.parse({ phone: "+91 98000 11111", timeZone: "Asia/Kolkata" })).toEqual({ phone: "+91 98000 11111", timeZone: "Asia/Kolkata" });
  });
});
