import { describe, expect, it } from "vitest";
import { AI_SECTION_TYPES, aiSectionSchema, blankSection, mapLinks, parsePageContent, safeImageUrl, SECTION_LABELS, sectionSchema } from "../src/page-schema";

describe("gallery and logos sections", () => {
  it("have blank versions the editor can add, which pass the schema", () => {
    const gallery = blankSection("gallery");
    const logos = blankSection("logos");
    expect(sectionSchema.parse(gallery)).toMatchObject({ type: "gallery", items: [{ imageUrl: "" }, {}, {}] });
    expect(sectionSchema.parse(logos)).toMatchObject({ type: "logos", heading: "As featured in" });
    expect(logos.type === "logos" && logos.items.map((i) => i.alt)).toEqual(["Company 1", "Company 2", "Company 3", "Company 4"]);
    expect(SECTION_LABELS.gallery).toBe("Gallery");
    expect(SECTION_LABELS.logos).toBe("Logos");
  });

  it("keep https pictures and captions; unsafe links are never shown", () => {
    const content = parsePageContent({
      title: "P",
      theme: { primaryColor: "#123456", style: "light", font: "sans" },
      seo: { title: "", description: "" },
      sections: [
        { id: "g", type: "gallery", heading: "Results", subheading: null, items: [
          { imageUrl: "https://example.com/a.jpg", alt: "Before", caption: "Week 1" },
          { imageUrl: "javascript:alert(1)", alt: "Bad", caption: null },
        ] },
        { id: "l", type: "logos", heading: null, items: [{ imageUrl: "https://example.com/l.png", alt: "Acme" }] },
      ],
    });
    const [g, l] = content.sections;
    expect(g).toMatchObject({ type: "gallery", items: [{ imageUrl: "https://example.com/a.jpg", caption: "Week 1" }, { alt: "Bad" }] });
    // Like every image field, the renderer only shows links that pass safeImageUrl.
    expect(safeImageUrl(g?.type === "gallery" ? g.items[1]!.imageUrl : null)).toBeNull();
    expect(safeImageUrl(g?.type === "gallery" ? g.items[0]!.imageUrl : null)).toBe("https://example.com/a.jpg");
    expect(l).toMatchObject({ type: "logos", items: [{ alt: "Acme" }] });
  });

  it("aren't offered to the AI page builder", () => {
    expect(aiSectionSchema.safeParse({ section: blankSection("gallery") }).success).toBe(false);
    expect(aiSectionSchema.safeParse({ section: blankSection("logos") }).success).toBe(false);
    expect(aiSectionSchema.safeParse({ section: blankSection("faq") }).success).toBe(true);
  });

  it("header menu and footer: blank versions pass and aren't offered to the AI", () => {
    const header = blankSection("header");
    const footer = blankSection("footer");
    expect(sectionSchema.parse(header)).toMatchObject({ type: "header", sticky: true, imageUrl: null, ctaHref: "#contact" });
    expect(sectionSchema.parse(footer)).toMatchObject({ type: "footer", links: [{ label: "Privacy policy" }, { label: "Terms" }] });
    expect(AI_SECTION_TYPES).not.toContain("header");
    expect(AI_SECTION_TYPES).not.toContain("footer");
    expect(AI_SECTION_TYPES).not.toContain("code");
    expect(AI_SECTION_TYPES).toContain("hero");
    expect(SECTION_LABELS.header).toBe("Header menu");
    // At most 8 menu links.
    const many = { ...header, links: Array.from({ length: 9 }, (_, i) => ({ label: `L${i}`, href: "#faq" })) };
    expect(sectionSchema.safeParse(many).success).toBe(false);
  });

  it("map: Google's public embed and a directions link from the address, nothing without one", () => {
    expect(sectionSchema.parse(blankSection("map"))).toMatchObject({ type: "map", address: "", zoom: 15 });
    expect(mapLinks("  ", 15)).toBeNull();
    expect(mapLinks("12 MG Road, Bengaluru & Co", 17)).toEqual({
      embed: "https://www.google.com/maps?q=12%20MG%20Road%2C%20Bengaluru%20%26%20Co&z=17&output=embed",
      directions: "https://www.google.com/maps/dir/?api=1&destination=12%20MG%20Road%2C%20Bengaluru%20%26%20Co",
    });
    expect(mapLinks("Pune", 99)?.embed).toContain("&z=20&");
    expect(sectionSchema.safeParse({ type: "map", heading: null, address: "x".repeat(301), zoom: 15 }).success).toBe(false);
    expect(AI_SECTION_TYPES).not.toContain("map");
  });
});
