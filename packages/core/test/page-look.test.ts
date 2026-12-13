import { describe, expect, it } from "vitest";
import { applyPageLook } from "../src/pages";

// docs/FUNNELS.md "Funnel theme": one page's look (the builder's Theme panel, MCP set_page_look).
const base = { primaryColor: "#4f46e5", style: "light" as const, font: "sans" as const };

describe("applyPageLook", () => {
  it("sets, keeps and clears", () => {
    const a = applyPageLook({ ...base, headingFont: "Poppins" }, { primaryColor: "#0E7490", tokens: { background: "#FAFAF9", buttonRadius: 0 } });
    expect(a).toEqual({ ...base, primaryColor: "#0e7490", headingFont: "Poppins", tokens: { background: "#fafaf9", buttonRadius: 0 } });
    // Omitted fields are kept; null clears one token, "" clears a font.
    const b = applyPageLook(a, { tokens: { background: null, radius: 12 }, headingFont: "" });
    expect(b).toEqual({ ...base, primaryColor: "#0e7490", tokens: { buttonRadius: 0, radius: 12 } });
    // tokens: null clears them all; clearing the last one leaves no tokens at all.
    expect(applyPageLook(b, { tokens: null }).tokens).toBeUndefined();
    expect(applyPageLook({ ...base, tokens: { radius: 4 } }, { tokens: { radius: null } }).tokens).toBeUndefined();
  });

  it("refuses values that aren't colours or fonts", () => {
    expect(() => applyPageLook(base, { primaryColor: "red" })).toThrow();
    expect(() => applyPageLook(base, { tokens: { background: "url(x)" } })).toThrow();
    expect(() => applyPageLook(base, { headingFont: "Bad<font>" })).toThrow();
  });
});
