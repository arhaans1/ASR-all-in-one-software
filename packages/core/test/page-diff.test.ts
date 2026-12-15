import { describe, expect, it } from "vitest";
import { diffPages } from "../src/page-tree/diff";
import type { PageNode } from "../src/page-tree/types";

/** docs/FUNNELS.md "Version history" → "What changed". */
const page = (root: PageNode[], extra: Record<string, unknown> = {}) => ({
  version: 2,
  theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
  seo: { title: "Home", description: "" },
  root,
  sections: [],
  ...extra,
});
const column = (children: PageNode[]): PageNode[] => [
  { id: "s1", type: "section", props: {}, children: [{ id: "r1", type: "row", props: {}, children: [{ id: "c1", type: "column", props: {}, children }] }] },
];
const h = (text: string, extra: Partial<PageNode> = {}): PageNode => ({ id: "hd", type: "heading", props: { text, level: 2 }, ...extra });
const p = (id: string, words: string): PageNode => ({ id, type: "paragraph", props: { html: `<p>${words}</p>` } });

describe("what changed between two versions of a page", () => {
  it("is the same when nothing changed", () => {
    const a = page(column([h("Hi"), p("pa", "A")]));
    expect(diffPages(a, structuredClone(a))).toMatchObject({ kind: "tree", same: true, added: [], removed: [], moved: [], changed: [], page: [] });
  });

  it("lists added and removed parts (the topmost only), with their words", () => {
    const a = page(column([h("Hi"), p("pa", "Old words")]));
    const b = page([...column([h("Hi")]), { id: "s2", type: "section", props: {}, children: [{ id: "r2", type: "row", props: {}, children: [] }] }]);
    const d = diffPages(a, b);
    expect(d.added.map((x) => x.id)).toEqual(["s2"]);
    expect(d.removed).toEqual([{ id: "pa", type: "paragraph", label: "Paragraph", text: "Old words" }]);
    expect(d.same).toBe(false);
  });

  it("names the settings that changed, per device, with the words before and after", () => {
    const a = page(column([h("Hello"), p("pa", "A")]));
    const b = page(column([h("Hello there", { props: { text: "Hello there", level: 2, style: { color: "#ff0000" } }, responsive: { mobile: { style: { fontSize: 24 } } }, hidden: { tablet: true } }), p("pa", "A")]));
    const d = diffPages(a, b);
    expect(d.changed).toEqual([
      { id: "hd", type: "heading", label: "Headline", text: "Hello there", keys: ["style.color", "text", "mobile: style.fontSize", "hidden on tablet"], before: "Hello", after: "Hello there" },
    ]);
  });

  it("finds parts moved to another place, and only the ones out of order among their neighbours", () => {
    const a = page(column([h("Hi"), p("pa", "A"), p("pb", "B"), p("pc", "C")]));
    // pc to the top: the others only shifted.
    const b = page(column([p("pc", "C"), h("Hi"), p("pa", "A"), p("pb", "B")]));
    expect(diffPages(a, b).moved.map((x) => x.id)).toEqual(["pc"]);
    // Into another section.
    const c = page([...column([h("Hi"), p("pa", "A"), p("pb", "B")]), { id: "s2", type: "section", props: {}, children: [p("pc", "C")] }]);
    const d = diffPages(a, c);
    expect(d.moved).toEqual([{ id: "pc", type: "paragraph", label: "Paragraph", text: "C", from: "Column", to: "Section" }]);
    expect(d.added.map((x) => x.id)).toEqual(["s2"]);
  });

  it("lists the page's own settings: title, look, SEO, custom CSS and pop-ups", () => {
    const a = page(column([h("Hi")]));
    const b = page(column([h("Hi")]), { theme: { primaryColor: "#000000", style: "light", font: "sans" }, seo: { title: "Home", description: "New" }, customCss: ".x{}", popups: [] });
    expect(diffPages(a, b, { before: "Home", after: "Homepage" }).page).toEqual(["Title", "Custom CSS", "Pop-ups", "SEO: description", "Look: primaryColor"]);
  });

  it("reads an older section page as a tree, the way the builder opens it", () => {
    const v1 = (heading: string) => ({ version: 1, theme: { primaryColor: "#4f46e5", style: "light", font: "sans" }, seo: { title: "", description: "" }, sections: [{ id: "t1", type: "text", heading, body: "Body" }] });
    const d = diffPages(v1("One"), v1("Two"));
    expect(d.changed).toMatchObject([{ id: "t1", keys: ["heading"], before: "One", after: "Two" }]);
  });

  it("compares website (HTML) pages as a whole", () => {
    const d = diffPages({ html: "<p>a</p>" }, { html: "<p>ab</p>" });
    expect(d).toMatchObject({ kind: "html", same: false, page: ["HTML"], html: { before: 8, after: 9 } });
    expect(diffPages({ html: "<p>a</p>" }, { html: "<p>a</p>" }).same).toBe(true);
  });
});
