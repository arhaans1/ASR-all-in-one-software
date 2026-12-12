import { describe, expect, it } from "vitest";
import { brandTones, contrastRatio } from "../src/branding";

describe("brandTones", () => {
  it("keeps colours that read on dark, lightens ones that don't, and picks readable text", () => {
    for (const c of ["#2563eb", "#333333", "#000000", "#facc15", "#16a34a", "#7c3aed"]) {
      const t = brandTones(c);
      expect(contrastRatio(t.dark, "#121318")).toBeGreaterThanOrEqual(3);
      expect(Math.max(contrastRatio(t.onDark, t.dark), 4.5)).toBeGreaterThanOrEqual(4.5);
      expect(t.light).toBe(c);
    }
    expect(brandTones("#facc15").onLight).toBe("#111318");
    expect(brandTones("#2563eb").onLight).toBe("#ffffff");
    const grey = brandTones("#333333");
    expect(grey.dark).not.toBe("#333333");
    expect(grey.onDark).toBe("#111318");
    expect(brandTones("#facc15").dark).toBe("#facc15");
    expect(brandTones("#2563eb")).toEqual({ light: "#2563eb", onLight: "#ffffff", dark: "#2563eb", onDark: "#ffffff" });
    expect(contrastRatio(grey.dark, "#121318")).toBeGreaterThanOrEqual(4.5);
  });
});
