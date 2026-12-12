import { describe, expect, it } from "vitest";
import { readAppBrandCookie } from "../src/lib/app-brand-cookie";

// The sign-in page reads back the installed app's branding remembered by the agency's screens.
describe("app brand cookie", () => {
  it("reads the stored manifest query, encoded or not", () => {
    const q = "n=Acme+Growth&c=ff6600&p=branding%2Fag%2Flogo-1.png&v=1";
    expect(readAppBrandCookie(q)).toBe(q);
    expect(readAppBrandCookie(encodeURIComponent(q))).toBe(q);
    expect(new URLSearchParams(readAppBrandCookie(encodeURIComponent(q))).get("n")).toBe("Acme Growth");
    expect(readAppBrandCookie(undefined)).toBe("");
    expect(readAppBrandCookie("%E0%A4%A")).toBe("");
  });
});
