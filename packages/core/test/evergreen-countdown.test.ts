import { describe, expect, it } from "vitest";
import { evergreenEnd } from "../src/page-links";
import { rewriteSection, type AiClient } from "../src";
import { aiSectionSchema, blankSection, parsePageContent, sectionSchema } from "../src/page-schema";

// docs/FUNNELS.md "Evergreen countdown".
describe("evergreen countdown", () => {
  const now = Date.parse("2026-12-07T10:00:00Z");

  it("starts a visitor's timer on their first visit and keeps it when they come back", () => {
    expect(evergreenEnd(null, 15, now)).toEqual({ startedAt: now, endsAt: "2026-12-07T10:15:00.000Z" });
    const earlier = String(now - 10 * 60_000);
    expect(evergreenEnd(earlier, 15, now)).toEqual({ startedAt: now - 600_000, endsAt: "2026-12-07T10:05:00.000Z" });
    // Broken or future values start over.
    expect(evergreenEnd("abc", 60, now).startedAt).toBe(now);
    expect(evergreenEnd(String(now + 60_000), 60, now).startedAt).toBe(now);
    expect(evergreenEnd("0", 60, now).startedAt).toBe(now);
  });

  it("is stored on the section (up to 30 days) with an optional link to send visitors to", () => {
    const base = blankSection("countdown");
    expect(sectionSchema.parse({ ...base, evergreenMinutes: 20, expiredHref: "/p/x/offer-closed" })).toMatchObject({ evergreenMinutes: 20, expiredHref: "/p/x/offer-closed" });
    expect(sectionSchema.safeParse({ ...base, evergreenMinutes: 43_201 }).success).toBe(false);
    expect(sectionSchema.safeParse({ ...base, evergreenMinutes: 0 }).success).toBe(false);
    // Countdowns saved before this keep working.
    expect(sectionSchema.parse(base)).not.toHaveProperty("evergreenMinutes");
  });

  it("isn't written by the AI, and survives an AI rewrite of the section", async () => {
    const parsed = aiSectionSchema.parse({ section: { ...blankSection("countdown"), evergreenMinutes: 20 } });
    expect(parsed.section).not.toHaveProperty("evergreenMinutes");

    const content = parsePageContent({
      title: "P",
      theme: { primaryColor: "#123456", style: "light", font: "sans" },
      seo: { title: "", description: "" },
      sections: [{ id: "c1", ...blankSection("countdown"), evergreenMinutes: 20, expiredHref: "https://example.com/closed" }],
    });
    const ai: AiClient = {
      provider: "anthropic",
      model: "fake",
      async generate({ schema }) {
        return { data: schema.parse({ section: { ...blankSection("countdown"), heading: "Offer ends soon" } }), inputTokens: 1, outputTokens: 1 };
      },
    };
    const { section } = await rewriteSection(ai, { businessName: "Smile", primaryColor: null, facts: [] }, content, "c1", "make it urgent");
    expect(section).toMatchObject({ id: "c1", type: "countdown", heading: "Offer ends soon", evergreenMinutes: 20, expiredHref: "https://example.com/closed" });
  });
});
