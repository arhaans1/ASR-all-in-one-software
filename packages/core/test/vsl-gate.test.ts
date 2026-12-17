import { describe, expect, it } from "vitest";
import { parsePageContent, readPageContent, type PageContent } from "../src/page-schema";
import { setNodeGate } from "../src/page-tree/ops";
import type { PageNode } from "../src/page-tree/types";
import { applySectionsToTree, nodeFromSection, sectionFromNode } from "../src/page-tree/walk";
import { hasVslGated, isVslGateMarker, vslButtonHtml, vslGatedContent, vslGatedNodes, withheldVslContent } from "../src/vsl-gate";

const theme = { primaryColor: "#4f46e5", style: "light", font: "sans" } as const;
const seo = { title: "", description: "" };
const player = { id: "vsl", type: "vsl_watch", heading: "Your training", subheading: null, videoUrl: "https://cdn.test/v.mp4", unlockMinutes: 1, ctaLabel: "Book your call", ctaHref: "https://lp.getpaidclients.in/book-call", unlockTag: null, lockedText: "Buy to watch", unlockButtonHtml: '<a href="{href}" class="b">SECRET BUTTON</a><style>.b{color:red}</style>' };

/** A watch page: the player, a gated code block, a gated layout section (with a button inside) and an open FAQ. */
function watchPage(): PageContent {
  return parsePageContent({
    version: 2,
    theme,
    seo,
    root: [
      { id: "vsl", type: "vsl_watch", props: player },
      { id: "code1", type: "code", props: { html: "<h2>SECRET OFFER STACK</h2>" }, hideUntilVideoUnlocks: true },
      {
        id: "s1",
        type: "section",
        props: {},
        hideUntilVideoUnlocks: true,
        children: [{ id: "h1", type: "heading", props: { text: "SECRET HEADLINE", level: 2 } }],
      },
      { id: "faq", type: "faq", props: { heading: "Questions", items: [{ question: "Open question?", answer: "Open answer." }] } },
    ],
  });
}

describe("Hide until video unlocks: the page schema", () => {
  it("keeps the flag on nodes and v1 sections, both ways", () => {
    const content = watchPage();
    expect(content.root!.find((n) => n.id === "code1")!.hideUntilVideoUnlocks).toBe(true);
    expect(content.root!.find((n) => n.id === "s1")!.hideUntilVideoUnlocks).toBe(true);
    expect(content.root!.find((n) => n.id === "faq")!.hideUntilVideoUnlocks).toBeUndefined();
    // The derived v1 sections carry it, and a v1 section's flag becomes the node's.
    expect(content.sections.find((s) => s.id === "code1")).toMatchObject({ hideUntilVideoUnlocks: true });
    const n = nodeFromSection({ id: "x", type: "cta", heading: "Go", subheading: null, ctaLabel: "Go", ctaHref: "#", hideUntilVideoUnlocks: true } as never);
    expect(n.hideUntilVideoUnlocks).toBe(true);
    expect(n.props).not.toHaveProperty("hideUntilVideoUnlocks");
    expect(sectionFromNode(n)).toMatchObject({ hideUntilVideoUnlocks: true });
    // A v1 editor (or update_section) turning it off or on changes the block.
    const sections = content.sections.map((s) => (s.id === "code1" ? { ...s, hideUntilVideoUnlocks: undefined } : s.id === "faq" ? { ...s, hideUntilVideoUnlocks: true } : s));
    const next = applySectionsToTree(content.root!, sections);
    expect(next.find((x) => x.id === "code1")!.hideUntilVideoUnlocks).toBeUndefined();
    expect(next.find((x) => x.id === "faq")!.hideUntilVideoUnlocks).toBe(true);
  });

  it("v1 pages keep it too, and the player's own button HTML is a player field", () => {
    const v1 = parsePageContent({ theme, seo, sections: [{ ...player }, { id: "c", type: "cta", heading: "Go", subheading: null, ctaLabel: "Go", ctaHref: "#", hideUntilVideoUnlocks: true }] });
    expect(v1.sections[1]).toMatchObject({ hideUntilVideoUnlocks: true });
    expect(v1.sections[0]).toMatchObject({ unlockButtonHtml: player.unlockButtonHtml });
    expect(() => parsePageContent({ theme, seo, sections: [{ ...player, unlockButtonHtml: "x".repeat(20_001) }] })).toThrow();
    // Older pages and AI pages leave it out.
    expect(readPageContent({ theme, seo, sections: [{ ...player, unlockButtonHtml: undefined }] }).issues).toEqual([]);
  });

  it("setNodeGate turns it on and off", () => {
    const root = watchPage().root!;
    const on = setNodeGate(root, "faq", true);
    expect(on.find((n) => n.id === "faq")!.hideUntilVideoUnlocks).toBe(true);
    expect(setNodeGate(on, "faq", false).find((n) => n.id === "faq")).not.toHaveProperty("hideUntilVideoUnlocks");
  });
});

describe("Hide until video unlocks: what the locked page gets", () => {
  it("withholds every gated part, the booking link and the own button HTML", () => {
    const full = watchPage();
    const locked = withheldVslContent(full);
    const json = JSON.stringify(locked);
    for (const secret of ["SECRET OFFER STACK", "SECRET HEADLINE", "SECRET BUTTON", "lp.getpaidclients.in", "unlockButtonHtml", "{href}"]) expect(json).not.toContain(secret);
    // Markers keep each part's place: id and type only.
    expect(locked.root!.map((n) => n.id)).toEqual(["vsl", "code1", "s1", "faq"]);
    const marker = locked.root!.find((n) => n.id === "s1")!;
    expect(marker).toEqual({ id: "s1", type: "section", props: {}, hideUntilVideoUnlocks: true });
    expect(isVslGateMarker(marker)).toBe(true);
    expect(isVslGateMarker(full.root!.find((n) => n.id === "s1")!)).toBe(false);
    // The derived sections leave gated blocks out; the player stays, without its link.
    expect(locked.sections.map((s) => s.id)).toEqual(["vsl", "faq"]);
    expect(locked.sections[0]).toMatchObject({ type: "vsl_watch", ctaHref: "" });
    // Open parts are as they were.
    expect(json).toContain("Open answer.");
  });

  it("the player itself is never gated", () => {
    const content = parsePageContent({ version: 2, theme, seo, root: [{ id: "vsl", type: "vsl_watch", props: player, hideUntilVideoUnlocks: true }] });
    expect(hasVslGated(content)).toBe(false);
    expect(withheldVslContent(content).root![0]!.type).toBe("vsl_watch");
    expect(withheldVslContent(content).root![0]!.props.videoUrl).toBe(player.videoUrl);
  });

  it("works on v1 pages, and leaves website (HTML) pages alone", () => {
    const v1 = parsePageContent({ theme, seo, sections: [{ ...player }, { id: "c", type: "text", heading: "SECRET v1", body: "x", hideUntilVideoUnlocks: true }] });
    expect(hasVslGated(v1)).toBe(true);
    const locked = withheldVslContent(v1);
    expect(JSON.stringify(locked)).not.toContain("SECRET v1");
    expect(locked.root!.map((n) => n.id)).toEqual(["vsl", "c"]);
    const html = { theme, seo, sections: [], html: "<p>hi</p>" } as PageContent;
    expect(withheldVslContent(html)).toBe(html);
    expect(hasVslGated(html)).toBe(false);
  });

  it("the unlock sends the outermost gated parts, whole", () => {
    const full = watchPage();
    const nodes = vslGatedNodes(full.root!);
    expect(nodes.map((n) => n.id)).toEqual(["code1", "s1"]);
    expect(JSON.stringify(nodes)).toContain("SECRET HEADLINE");
    // A gated part inside a gated part comes with its parent.
    const nested: PageNode[] = [{ id: "a", type: "section", props: {}, hideUntilVideoUnlocks: true, children: [{ id: "b", type: "heading", props: { text: "x" }, hideUntilVideoUnlocks: true }] }];
    expect(vslGatedNodes(nested).map((n) => n.id)).toEqual(["a"]);
    const part = vslGatedContent(full, nodes);
    expect(part.sections.map((s) => s.id)).toEqual(["code1"]);
  });
});

describe("The player's own button", () => {
  const book = "https://lp.getpaidclients.in/book-call?asr_c=11111111-1111-4111-8111-111111111111.sig&x=1";

  it("fills {href} with the buyer's booking link, same tab", () => {
    const html = vslButtonHtml('<a href="{href}" target="_blank" class="b">Book now</a><style>.b{background:#f00}</style>', book)!;
    expect(html).toContain(`href="${book.replace(/&/g, "&amp;")}"`);
    expect(html).not.toContain("target");
    expect(html).not.toContain("{href}");
    expect(html).toContain("<style>.b{background:#f00}</style>");
  });

  it("removes scripts, handlers and javascript: links", () => {
    const html = vslButtonHtml('<a href="{href}" onclick="steal()">Go</a><script>steal()</script><img src="x" onerror="steal()"><a href="javascript:steal()">x</a><iframe src="https://evil.test"></iframe>', book)!;
    expect(html).toContain("Go");
    expect(html).not.toMatch(/script|onclick|onerror|javascript:|iframe|steal/);
  });

  it("a <button data-href> counts as the link", () => {
    expect(vslButtonHtml('<button data-href="{href}" class="x">Book</button>', book)).toContain("data-href=");
  });

  it("falls back to the default button (null) when it can't be used", () => {
    expect(vslButtonHtml(null, book)).toBeNull();
    expect(vslButtonHtml("", book)).toBeNull();
    expect(vslButtonHtml("   \n ", book)).toBeNull();
    expect(vslButtonHtml('<a href="https://elsewhere.test">No placeholder</a>', book)).toBeNull();
    expect(vslButtonHtml('<a href="{href}">Book</a>', null)).toBeNull();
    // {href} only in text or a stripped attribute: nothing links to the booking page.
    expect(vslButtonHtml("<p>Go to {href}</p>", book)).toBeNull();
    expect(vslButtonHtml('<script>location="{href}"</script>', book)).toBeNull();
    // Broken markup that still has a link is repaired and used.
    expect(vslButtonHtml('<div><a href="{href}">Book <b>now', book)).toContain("</a>");
  });
});
