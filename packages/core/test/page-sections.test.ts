import { describe, expect, it } from "vitest";
import { AI_SECTION_TYPES, aiPageSchema, aiSectionSchema, blankSection, evergreenMinutes, timeLeft, mapLinks, parsePageContent, safeImageUrl, SECTION_LABELS, sectionSchema, SOCIAL_NETWORKS } from "../src/page-schema";
import { countdownRedirect } from "../src/page-links";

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

  it("works with strict structured outputs (OpenAI, Grok, OpenRouter): every field required, optional extras left out", async () => {
    const { zodResponseFormat } = await import("openai/helpers/zod");
    expect(() => zodResponseFormat(aiPageSchema, "page")).not.toThrow();
    expect(() => zodResponseFormat(aiSectionSchema, "section")).not.toThrow();
    // A countdown from the AI has no onExpire; the stored one still takes it.
    const countdown = { ...blankSection("countdown") } as Record<string, unknown>;
    expect(aiSectionSchema.parse({ section: { ...countdown, onExpire: "hide" } }).section).not.toHaveProperty("onExpire");
    expect(sectionSchema.parse({ ...countdown, onExpire: "hide" })).toMatchObject({ onExpire: "hide" });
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

  it("announcement bar: blank version passes, sticky, no countdown, and isn't offered to the AI", () => {
    const bar = sectionSchema.parse(blankSection("bar"));
    expect(bar).toMatchObject({ type: "bar", endsAt: "", sticky: true, ctaHref: "#popup" });
    expect(AI_SECTION_TYPES).not.toContain("bar");
    expect(SECTION_LABELS.bar).toBe("Announcement bar");
  });

  it("image and text: blank version passes, the AI can write it, at most 8 lines", () => {
    const split = sectionSchema.parse(blankSection("split"));
    expect(split).toMatchObject({ type: "split", imageSide: "left", imageUrl: null, ctaLabel: null });
    expect(AI_SECTION_TYPES).toContain("split");
    expect(SECTION_LABELS.split).toBe("Image and text");
    expect(aiSectionSchema.safeParse({ section: split }).success).toBe(true);
    expect(sectionSchema.safeParse({ ...split, bullets: Array.from({ length: 9 }, (_, i) => ({ text: `L${i}` })) }).success).toBe(false);
  });

  it("progress bar and audio: blank versions pass, 0 to 100%, not offered to the AI", () => {
    expect(sectionSchema.parse(blankSection("progress"))).toMatchObject({ type: "progress", percent: 50 });
    expect(sectionSchema.parse(blankSection("audio"))).toMatchObject({ type: "audio", audioUrl: "" });
    expect(sectionSchema.safeParse({ ...blankSection("progress"), percent: 101 }).success).toBe(false);
    expect(sectionSchema.safeParse({ ...blankSection("progress"), percent: 33.5 }).success).toBe(false);
    expect(AI_SECTION_TYPES).not.toContain("progress");
    expect(AI_SECTION_TYPES).not.toContain("audio");
    expect([SECTION_LABELS.progress, SECTION_LABELS.audio]).toEqual(["Progress bar", "Audio"]);
  });

  it("tabs, image slider and divider: blank versions pass; only tabs goes to the AI", () => {
    const tabs = blankSection("tabs");
    expect(sectionSchema.parse(tabs)).toMatchObject({ type: "tabs", items: [{ label: "Who it's for" }, { label: "What you get" }, { label: "How it works" }] });
    expect(sectionSchema.safeParse({ ...tabs, items: Array.from({ length: 7 }, () => ({ label: "x", body: "y" })) }).success).toBe(false);
    expect(sectionSchema.parse(blankSection("slider"))).toMatchObject({ type: "slider", autoplay: true, slides: [{ imageUrl: "" }, {}, {}] });
    expect(sectionSchema.parse(blankSection("divider"))).toEqual({ type: "divider", style: "line", size: "md" });
    expect(sectionSchema.safeParse({ type: "divider", style: "zigzag", size: "md" }).success).toBe(false);
    expect(AI_SECTION_TYPES).toContain("tabs");
    expect(AI_SECTION_TYPES).not.toContain("slider");
    expect(AI_SECTION_TYPES).not.toContain("divider");
    expect(aiSectionSchema.safeParse({ section: blankSection("tabs") }).success).toBe(true);
    expect([SECTION_LABELS.tabs, SECTION_LABELS.slider, SECTION_LABELS.divider]).toEqual(["Tabs", "Image slider", "Divider / space"]);
  });

  it("evergreen countdowns: 'evergreen:<minutes>' up to 30 days, not a date", () => {
    expect(evergreenMinutes("evergreen:90")).toBe(90);
    expect(evergreenMinutes(" evergreen:1440 ")).toBe(1440);
    expect(evergreenMinutes("evergreen:0")).toBeNull();
    expect(evergreenMinutes("evergreen:43201")).toBeNull();
    expect(evergreenMinutes("evergreen:-5")).toBeNull();
    expect(evergreenMinutes("2026-03-14T19:00:00+05:30")).toBeNull();
    // Not a date, so nothing counts down to it as one.
    expect(timeLeft("evergreen:90")).toBeNull();
    expect(sectionSchema.parse({ ...blankSection("countdown"), endsAt: "evergreen:90" })).toMatchObject({ endsAt: "evergreen:90" });
  });

  it("countdown 'when time is up': a message by default, hide, or go to a page of the site or an http(s) link", () => {
    // Older countdowns (no onExpire) keep showing their message.
    expect(sectionSchema.parse(blankSection("countdown"))).not.toHaveProperty("onExpire");
    expect(sectionSchema.parse({ ...blankSection("countdown"), onExpire: "redirect", expireHref: "/offer-closed" })).toMatchObject({ onExpire: "redirect", expireHref: "/offer-closed" });
    expect(sectionSchema.safeParse({ ...blankSection("countdown"), onExpire: "explode" }).success).toBe(false);
    expect(countdownRedirect("/offer-closed")).toBe("/offer-closed");
    expect(countdownRedirect("https://example.com/closed?x=1")).toBe("https://example.com/closed?x=1");
    for (const bad of ["", undefined, null, "#popup", "#contact", "javascript:alert(1)", "//evil.example", "mailto:a@b.c", "tel:+911234"]) expect(countdownRedirect(bad)).toBeNull();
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

  it("steps, team and social links: blank versions pass; only steps goes to the AI", () => {
    const steps = blankSection("steps");
    const team = blankSection("team");
    const social = blankSection("social");
    expect(sectionSchema.parse(steps)).toMatchObject({ type: "steps", heading: "How it works", items: [{ title: "Book a call" }, {}, {}] });
    expect(sectionSchema.parse(team)).toMatchObject({ type: "team", items: [{ name: "Name 1", role: "Role", bio: null, imageUrl: "" }, {}, {}] });
    expect(sectionSchema.parse(social)).toMatchObject({ type: "social", links: [{ network: "instagram", href: "" }, { network: "facebook" }, { network: "youtube" }] });
    expect(aiSectionSchema.safeParse({ section: steps }).success).toBe(true);
    expect(AI_SECTION_TYPES).toContain("steps");
    expect(AI_SECTION_TYPES).not.toContain("team");
    expect(AI_SECTION_TYPES).not.toContain("social");
    expect([SECTION_LABELS.steps, SECTION_LABELS.team, SECTION_LABELS.social]).toEqual(["Steps", "Team", "Social links"]);
    // Only the known networks, at most 8 links.
    expect(sectionSchema.safeParse({ ...social, links: [{ network: "myspace", href: "https://myspace.com/x" }] }).success).toBe(false);
    expect(sectionSchema.safeParse({ ...social, links: Array.from({ length: 9 }, () => ({ network: "x", href: "https://x.com/a" })) }).success).toBe(false);
    expect(SOCIAL_NETWORKS.whatsapp.label).toBe("WhatsApp");
  });
});

describe("order form (checkout) section", () => {
  it("starts without a product, passes the schema and is never written by the AI", () => {
    const s = blankSection("checkout");
    expect(sectionSchema.parse(s)).toMatchObject({ type: "checkout", heading: "Get instant access", productId: null });
    expect(SECTION_LABELS.checkout).toBe("Order form");
    expect(AI_SECTION_TYPES).not.toContain("checkout");
    expect(aiSectionSchema.safeParse({ ...s, productId: "p1" }).success).toBe(false);
  });

  it("keeps the chosen product when a page is read back", () => {
    const content = parsePageContent({
      title: "P",
      theme: { primaryColor: "#123456", style: "light", font: "sans" },
      seo: { title: "", description: "" },
      sections: [{ id: "c", type: "checkout", heading: "Join today", subheading: null, productId: "11111111-2222-4333-8444-555555555555" }],
    });
    expect(content.sections[0]).toMatchObject({ type: "checkout", heading: "Join today", productId: "11111111-2222-4333-8444-555555555555" });
  });
});
