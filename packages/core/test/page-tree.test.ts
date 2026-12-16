import { describe, expect, it } from "vitest";
import { asBuilderContent, blankSection, emptyPage, parsePageContent, readPageContent, VSL_UNLOCK_NOTE, vslUnlockNote, type PageContent, type StoredSection } from "../src";
import {
  clearNodeOverride,
  createFromCatalog,
  createNode,
  duplicateNode,
  findNode,
  insertNode,
  moveNode,
  readContentV2,
  removeNode,
  renameNode,
  resolveProps,
  sectionsOf,
  setNodeCss,
  setNodeHidden,
  TreeOpError,
  updateNodeProps,
  withTree,
  wrapInSection,
} from "../src/page-tree/ops";
import { duplicateNodes, moveNodes, nudgeNodes, nodeLook, pasteNodeLook, removeNodes, topmostIds } from "../src/page-tree/ops";
import { cleanInlineRichText, cleanRichText } from "../src/page-tree/rich-text";
import { ELEMENT_CATALOG } from "../src/page-tree/catalog";
import { treeCss } from "../src/page-tree/style";
import { ANIMATION_SCRIPT, treeHasAnimation } from "../src/page-tree/animation";
import { TOGGLE_SCRIPT, treeHasToggle } from "../src/page-tree/toggle";
import { customCssProblem, nodeCssProblem, safeCustomCss, safeNodeCss } from "../src/page-tree/custom-css";
import { BOOKING_BASE_CSS, bookingLookRules } from "../src/page-tree/booking-look";
import { diffPages } from "../src/page-tree/diff";
import { videoFrameShadow, videoOptions, videoPlayerSrc } from "../src/page-tree/video";
import { ELEMENT_ICONS, iconMaskRule, treeSetIcons } from "../src/page-tree/icon-mask";
import { videoEmbed } from "../src/course-video";
import type { PageNode } from "../src/page-tree/types";

/** docs/FUNNELS.md "Page builder" (content v2). */
const hero = { ...blankSection("hero"), id: "hero1", tone: "soft" as const, events: { ctaLabel: "Lead" } } as StoredSection;
const form = { ...blankSection("form"), id: "form1", formId: "11111111-1111-4111-8111-111111111111", hideOn: "mobile" as const } as StoredSection;
const v1: PageContent = { ...emptyPage(), sections: [hero, form], popup: null, headCode: "<meta name=a>" };

const layout = (): PageNode[] => [
  {
    id: "sec",
    type: "section",
    props: { style: { padding: [40, 0, 40, 0] } },
    children: [
      {
        id: "row",
        type: "row",
        props: {},
        children: [
          { id: "c1", type: "column", props: {}, children: [{ id: "h", type: "heading", props: { text: "Hello", level: 1 } }, { id: "b", type: "button", props: { label: "Go", href: "#popup" } }] },
          { id: "c2", type: "column", props: {}, children: [{ id: "img", type: "picture", props: { src: "https://example.com/a.png", alt: "A" } }] },
        ],
      },
    ],
  },
];

describe("content v2: upgrade from v1", () => {
  it("turns each v1 section into a block, losing nothing", () => {
    const v2 = readContentV2(v1);
    expect(v2.version).toBe(2);
    expect(v2.root.map((n) => [n.id, n.type])).toEqual([["hero1", "hero"], ["form1", "form"]]);
    expect(v2.root[0]!.props.tone).toBe("soft");
    expect(v2.root[0]!.props.events).toEqual({ ctaLabel: "Lead" });
    expect(v2.root[1]!.hidden).toEqual({ mobile: true });
    // Back to sections: the same as before.
    expect(sectionsOf(v2.root)).toEqual(parsePageContent(v1).sections);
    expect(v2.headCode).toBe("<meta name=a>");
  });

  it("stores v2 with the derived sections, and reads it back the same", () => {
    const stored = withTree(readContentV2(v1), readContentV2(v1).root);
    expect(stored.version).toBe(2);
    expect(stored.sections.map((s) => s.id)).toEqual(["hero1", "form1"]);
    const again = parsePageContent(JSON.parse(JSON.stringify(stored)));
    expect(again).toEqual(stored);
    expect(readPageContent(JSON.parse(JSON.stringify(stored))).issues).toEqual([]);
  });

  it("derives sections from blocks anywhere in the tree, in page order", () => {
    const root = layout();
    const withBlock = insertNode(root, { parentId: "c2", node: { id: "f2", type: "form", props: { heading: null, subheading: null, formId: null } } }).root;
    const content = withTree({ ...emptyPage(), sections: [] }, [...withBlock, { id: "cta9", type: "cta", props: { heading: "Go", subheading: null, ctaLabel: "Now", ctaHref: "#popup" } }]);
    expect(content.sections.map((s) => [s.id, s.type])).toEqual([["f2", "form"], ["cta9", "cta"]]);
  });
});

describe("content v2: checks", () => {
  const base = { ...emptyPage(), sections: undefined };
  it("refuses unknown types, bad nesting, duplicate ids and bad props", () => {
    expect(() => parsePageContent({ ...base, version: 2, root: [{ id: "x", type: "nope", props: {} }] })).toThrow();
    expect(() => parsePageContent({ ...base, version: 2, root: [{ id: "x", type: "heading", props: {} }] })).toThrow(/can't go at the top/);
    expect(() => parsePageContent({ ...base, version: 2, root: [{ id: "r", type: "row", props: {} }] })).toThrow();
    expect(() => parsePageContent({ ...base, version: 2, root: [...layout(), ...layout()] })).toThrow(/Two nodes/);
    expect(() => parsePageContent({ ...base, version: 2, root: [{ id: "s", type: "section", props: { style: { color: "red;}" } } }] })).toThrow();
    expect(() => parsePageContent({ ...base, version: 2, root: [{ id: "s", type: "section", props: { style: { backgroundImage: "javascript:alert(1)" } } }] })).toThrow();
  });

  it("opens a broken tree leaving out only the broken parts", () => {
    const { content, issues } = readPageContent({ ...base, version: 2, root: [...layout(), { id: "bad", type: "heading", props: {} }, { id: "h2", type: "hero", props: { heading: 5 } }] });
    expect(content.root!.map((n) => n.id)).toEqual(["sec"]);
    expect(issues.length).toBeGreaterThan(0);
  });

  it("keeps only valid per-device changes, as what differs", () => {
    const content = parsePageContent({
      ...base,
      version: 2,
      root: [{ id: "s", type: "section", props: { style: { fontSize: 20, color: "#111111" } }, responsive: { tablet: { style: { fontSize: 20 } }, mobile: { style: { fontSize: 14 }, junk: 1 } }, hidden: { mobile: true, tablet: false } }],
    });
    const s = content.root![0]!;
    expect(s.responsive).toEqual({ mobile: { style: { fontSize: 14 } } });
    expect(s.hidden).toEqual({ mobile: true });
    expect(resolveProps(s, "mobile")).toEqual({ style: { fontSize: 14, color: "#111111" } });
    expect(resolveProps(s, "tablet")).toEqual({ style: { fontSize: 20, color: "#111111" } });
  });

  it("cleans paragraph HTML when stored", () => {
    const content = parsePageContent({
      ...base,
      version: 2,
      root: [{ id: "s", type: "section", props: {}, children: [{ id: "p", type: "paragraph", props: { html: '<p onclick="x()">Hi <script>alert(1)</script><a href="javascript:x">a</a><b>bold' } }] }],
    });
    expect(content.root![0]!.children![0]!.props.html).toBe("<p>Hi <a>a</a><b>bold</b></p>");
  });
});

describe("v1 editors on a v2 page", () => {
  it("applies changes to sections back to their blocks, keeping the rest of the tree", () => {
    const root = [...layout(), { id: "cta9", type: "cta", props: { heading: "Go", subheading: null, ctaLabel: "Now", ctaHref: "#popup" } }];
    const stored = withTree({ ...emptyPage(), sections: [] }, root);
    // A v1 tool edits the derived section and adds a new one after it.
    const sections = stored.sections.map((s) => (s.id === "cta9" ? { ...s, heading: "Changed" } : s));
    const next = parsePageContent({ ...stored, sections: [...sections, { ...blankSection("faq"), id: "faq1" }] });
    expect(findNode(next.root!, "cta9")!.props.heading).toBe("Changed");
    expect(next.root!.map((n) => n.id)).toEqual(["sec", "cta9", "faq1"]);
    // Removing a section removes its block; the layout stays.
    const removed = parsePageContent({ ...next, sections: next.sections.filter((s) => s.id !== "cta9") });
    expect(removed.root!.map((n) => n.id)).toEqual(["sec", "faq1"]);
  });

  it("follows a new order on a page of blocks only", () => {
    const stored = withTree(readContentV2(v1), readContentV2(v1).root);
    const next = parsePageContent({ ...stored, sections: [...stored.sections].reverse() });
    expect(next.root!.map((n) => n.id)).toEqual(["form1", "hero1"]);
  });
});

describe("ops", () => {
  it("inserts, wrapping an element put at the top of the page", () => {
    const { root, id } = insertNode([], { parentId: null, node: createFromCatalog("headline") });
    expect(root[0]!.type).toBe("section");
    expect(findNode(root, id)!.type).toBe("heading");
    expect(() => insertNode([], { parentId: null, node: createFromCatalog("headline"), wrap: false })).toThrow(TreeOpError);
    const into = insertNode(layout(), { parentId: "c1", index: 0, node: { id: "sp", type: "spacer", props: {} } }).root;
    expect(findNode(into, "c1")!.children!.map((c) => c.id)).toEqual(["sp", "h", "b"]);
    expect(() => insertNode(layout(), { parentId: "c1", node: { id: "h", type: "spacer", props: {} } })).toThrow(/already used/);
  });

  it("moves within and across parents, never into itself", () => {
    let root = moveNode(layout(), "b", { parentId: "c1", index: 0 });
    expect(findNode(root, "c1")!.children!.map((c) => c.id)).toEqual(["b", "h"]);
    root = moveNode(root, "img", { parentId: "c1", index: 1 });
    expect(findNode(root, "c1")!.children!.map((c) => c.id)).toEqual(["b", "img", "h"]);
    expect(() => moveNode(root, "sec", { parentId: "c1" })).toThrow(/inside itself/);
    expect(() => moveNode(root, "h", { parentId: "row" })).toThrow(/can't go in a row/);
  });

  it("duplicates with new ids and removes", () => {
    const { root, id } = duplicateNode(layout(), "row");
    const rows = findNode(root, "sec")!.children!;
    expect(rows.map((r) => r.id)[0]).toBe("row");
    expect(id).not.toBe("row");
    expect(rows[1]!.children![0]!.id).not.toBe("c1");
    expect(findNode(removeNode(root, id), id)).toBeNull();
  });

  it("sets per-device props, hiding and names, without changing the input", () => {
    const start = layout();
    let root = updateNodeProps(start, "h", { style: { fontSize: 48, color: "#ff0000" } });
    root = updateNodeProps(root, "h", { style: { fontSize: 28 } }, { device: "mobile" });
    root = setNodeHidden(root, "img", "mobile", true);
    root = renameNode(root, "row", "Hero row");
    const h = findNode(root, "h")!;
    expect(resolveProps(h, "desktop")).toMatchObject({ style: { fontSize: 48, color: "#ff0000" } });
    expect(resolveProps(h, "mobile")).toMatchObject({ style: { fontSize: 28, color: "#ff0000" } });
    expect(findNode(root, "img")!.hidden).toEqual({ mobile: true });
    expect(findNode(root, "row")!.name).toBe("Hero row");
    expect(findNode(start, "h")!.props.style).toBeUndefined();
    root = updateNodeProps(root, "h", { style: { color: null } });
    expect(findNode(root, "h")!.props.style).toEqual({ fontSize: 48 });
    root = clearNodeOverride(root, "h", "mobile", "style.fontSize");
    expect(findNode(root, "h")!.responsive).toBeUndefined();
    expect(findNode(setNodeHidden(root, "img", "mobile", false), "img")!.hidden).toBeUndefined();
  });

  it("wraps a top-level block in a section", () => {
    const { root, id } = wrapInSection(readContentV2(v1).root, "hero1");
    expect(root[0]!.id).toBe(id);
    expect(findNode(root, "hero1")).not.toBeNull();
    expect(withTree(emptyPage(), root).sections.map((s) => s.id)).toEqual(["hero1", "form1"]);
  });

  it("every library element makes a valid node", () => {
    for (const item of ELEMENT_CATALOG) {
      const node = createFromCatalog(item.key);
      const { root } = insertNode([], { parentId: null, node });
      expect(() => withTree(emptyPage(), root), item.key).not.toThrow();
    }
    expect(createNode({ type: "row", children: [{ type: "column" }] }).children![0]!.id).toMatch(/^[a-z0-9]{10}$/);
  });
});

describe("Several parts selected", () => {
  const tree = (): PageNode[] => [
    {
      id: "s",
      type: "section",
      props: {},
      children: [
        {
          id: "c",
          type: "column",
          props: {},
          children: [
            { id: "h", type: "heading", props: { text: "Hi", level: 2 } },
            { id: "p", type: "paragraph", props: { html: "<p>A</p>" } },
            { id: "b", type: "button", props: { label: "Go", href: "" } },
          ],
        },
      ],
    },
  ];

  it("acts on the topmost parts, in page order", () => {
    expect(topmostIds(tree(), ["b", "h", "nope"])).toEqual(["h", "b"]);
    // A part inside another selected part goes with it.
    expect(topmostIds(tree(), ["p", "c", "s"])).toEqual(["s"]);
  });

  it("removes several parts in one change", () => {
    const r = removeNodes(tree(), ["h", "b", "c-missing"]);
    expect(r[0]!.children![0]!.children!.map((n) => n.id)).toEqual(["p"]);
    expect(removeNodes(tree(), ["c", "h"])[0]!.children).toEqual([]);
    expect(() => removeNodes(tree(), ["nope"])).toThrow(/None of those parts/);
  });

  it("duplicates several parts, each right after itself", () => {
    const { root, ids } = duplicateNodes(tree(), ["b", "h"]);
    const kids = root[0]!.children![0]!.children!.map((n) => n.id);
    expect(kids).toEqual(["h", ids.h, "p", "b", ids.b]);
    expect(new Set(kids).size).toBe(5);
  });

  it("moves several parts together, in page order", () => {
    // To the front of their column (index counted without them).
    let r = moveNodes(tree(), ["b", "p"], { parentId: "c", index: 0 });
    expect(r[0]!.children![0]!.children!.map((n) => n.id)).toEqual(["p", "b", "h"]);
    // To the end, the default.
    r = moveNodes(tree(), ["h", "p"], { parentId: "c" });
    expect(r[0]!.children![0]!.children!.map((n) => n.id)).toEqual(["b", "h", "p"]);
    // A part inside another moved one goes with it; the parts can't go inside themselves.
    expect(() => moveNodes(tree(), ["s", "h"], { parentId: "c" })).toThrow(/inside itself/);
    // At the top of the page: refused, unless wrapped like a builder drop.
    expect(() => moveNodes(tree(), ["h", "b"], { parentId: null })).toThrow(/can't go at the top/);
    r = moveNodes(tree(), ["h", "b"], { parentId: null, index: 1 }, { wrap: true });
    expect(r.map((n) => n.type)).toEqual(["section", "section", "section"]);
    expect(findNode(r, "h")).toBeTruthy();
    expect(r[0]!.children![0]!.children!.map((n) => n.id)).toEqual(["p"]);
    expect(() => moveNodes(tree(), ["nope"], { parentId: "c" })).toThrow(/None of those parts/);
  });

  it("nudges several parts one place, selected neighbours as a block", () => {
    const ids = (r: PageNode[] | null) => r![0]!.children![0]!.children!.map((n) => n.id);
    expect(ids(nudgeNodes(tree(), ["p", "b"], -1))).toEqual(["p", "b", "h"]);
    expect(ids(nudgeNodes(tree(), ["h", "p"], 1))).toEqual(["b", "h", "p"]);
    // The first stays where it is; the other still moves.
    expect(ids(nudgeNodes(tree(), ["h", "b"], -1))).toEqual(["h", "b", "p"]);
    // Nothing can move: null.
    expect(nudgeNodes(tree(), ["h", "p", "b"], -1)).toBeNull();
    expect(nudgeNodes(tree(), ["s"], 1)).toBeNull();
    expect(() => nudgeNodes(tree(), ["nope"], 1)).toThrow(/None of those parts/);
  });
});

describe("Copy style / Paste style", () => {
  const tree = (): PageNode[] => [
    {
      id: "c",
      type: "column",
      props: {},
      children: [
        { id: "a", type: "heading", props: { text: "A", level: 2, style: { color: "#ef4444", fontSize: 40 } }, responsive: { mobile: { style: { fontSize: 28 } } } },
        { id: "b", type: "paragraph", props: { html: "<p>B</p>", style: { padding: [8, 8, 8, 8] }, anchor: "intro" }, responsive: { tablet: { style: { margin: [0, 0, 0, 0] }, hidden: true } } },
      ],
    },
  ];
  it("takes the look on every device and keeps the content and other settings", () => {
    const root = tree();
    const look = nodeLook(findNode(root, "a")!);
    expect(look).toEqual({ style: { color: "#ef4444", fontSize: 40 }, mobile: { fontSize: 28 } });
    const next = pasteNodeLook(root, "b", look);
    const b = findNode(next, "b")!;
    expect(b.props).toEqual({ html: "<p>B</p>", anchor: "intro", style: { color: "#ef4444", fontSize: 40 } });
    expect(b.responsive).toEqual({ tablet: { hidden: true }, mobile: { style: { fontSize: 28 } } });
    expect(findNode(root, "b")!.props.style).toEqual({ padding: [8, 8, 8, 8] });
  });
  it("a part without a look clears the style; values that aren't valid are dropped", () => {
    const cleared = findNode(pasteNodeLook(tree(), "a", {}), "a")!;
    expect(cleared.props.style).toBeUndefined();
    expect(cleared.responsive).toBeUndefined();
    const next = pasteNodeLook(tree(), "b", { style: { color: "red; background:url(x)", fontSize: 30, nope: 1 } as Record<string, unknown> });
    expect(findNode(next, "b")!.props.style).toEqual({ fontSize: 30 });
  });
});

describe("Tabs (tab_group > tab)", () => {
  const base = { ...emptyPage(), sections: undefined };
  const tab = (id: string, children: PageNode[] = []): PageNode => ({ id, type: "tab", props: { label: id }, children });
  const group = (tabs: PageNode[]): PageNode[] => [
    { id: "sec", type: "section", props: {}, children: [{ id: "tg", type: "tab_group", props: { variant: "pills", align: "center" }, children: tabs }] },
  ];

  it("holds tabs only, whose panels hold rows, elements and blocks", () => {
    const ok = group([tab("t1", [{ id: "r", type: "row", props: {}, children: [{ id: "c", type: "column", props: {}, children: [{ id: "h", type: "heading", props: { text: "Hi" } }] }] }]), tab("t2", [createFromCatalog("faq")].map((n) => ({ ...n, id: "f" })))]);
    const parsed = parsePageContent({ ...base, version: 2, root: ok });
    expect(findNode(parsed.root!, "tg")!.children!.map((t) => t.id)).toEqual(["t1", "t2"]);
    expect(findNode(parsed.root!, "h")).toBeTruthy();
    expect(parsed.sections!.map((x) => x.id)).toEqual(["f"]);
    expect(() => parsePageContent({ ...base, version: 2, root: group([{ id: "h", type: "heading", props: {} } as PageNode]) })).toThrow(/can't go in a tab_group/);
    expect(() => parsePageContent({ ...base, version: 2, root: [{ id: "s", type: "section", props: {}, children: [tab("t1")] }] })).toThrow(/can't go in a section/);
    expect(() => parsePageContent({ ...base, version: 2, root: group([tab("t1", [{ id: "tg2", type: "tab_group", props: {}, children: [tab("t2")] }])]) })).toThrow(/can't go in a tab/);
    expect(() => parsePageContent({ ...base, version: 2, root: group([tab("t1")]).map((s) => ({ ...s, children: [{ id: "x", type: "tab_group", props: { variant: "zigzag" } }] })) })).toThrow();
  });

  it("keeps at most 8 tabs", () => {
    const nine = group(Array.from({ length: 9 }, (_, i) => tab(`t${i}`)));
    expect(() => parsePageContent({ ...base, version: 2, root: nine })).toThrow(/at most 8 tabs/);
    expect(readPageContent({ ...base, version: 2, root: nine }).content.root![0]!.children![0]!.children).toHaveLength(8);
    let root = group(Array.from({ length: 7 }, (_, i) => tab(`t${i}`)));
    root = insertNode(root, { parentId: "tg", node: createNode({ type: "tab", props: { label: "8" } }) }).root;
    expect(() => insertNode(root, { parentId: "tg", node: createNode({ type: "tab" }) })).toThrow(/at most 8 tabs/);
    expect(() => duplicateNode(root, "t0")).toThrow(/at most 8 tabs/);
    const other = [...root, ...group([tab("x1")]).map((s) => ({ ...s, id: "sec2", children: [{ ...s.children![0]!, id: "tg2" }] }))];
    expect(() => moveNode(other, "x1", { parentId: "tg" })).toThrow(/at most 8 tabs/);
    expect(moveNode(root, "t0", { parentId: "tg", index: 8 })[0]!.children![0]!.children!.at(-1)!.id).toBe("t0");
  });

  it("puts an element dropped straight in the group into a new tab, and a lone tab into tabs in a section", () => {
    const { root } = insertNode(group([tab("t1")]), { parentId: "tg", node: createNode({ id: "b", type: "button", props: { label: "Go" } }) });
    const added = findNode(root, "tg")!.children![1]!;
    expect(added).toMatchObject({ type: "tab", props: { label: "New tab" }, children: [{ id: "b" }] });
    const top = insertNode([], { parentId: null, node: tab("lone") }).root;
    expect(top[0]!.children![0]!.children![0]!.children![0]).toMatchObject({ type: "tab_group", children: [{ id: "lone" }] });
    expect(() => withTree(emptyPage(), top)).not.toThrow();
  });

  it("styles panels and names with CSS only", () => {
    const css = treeCss(group([tab("t1"), tab("t2")]));
    expect(css).toContain(".asr-tabs>.asr-tab{display:none;");
    expect(css).toContain(".asr-tabs>.asr-tab-r:nth-of-type(2):checked~.asr-tab:nth-of-type(3){display:flex}");
    expect(css).toContain(".asr-tabs>.asr-tab-r:nth-of-type(8):checked~.asr-tabs-bar>.asr-tab-l:nth-of-type(8)");
    expect(css).toContain(".n-tg>.asr-tabs-bar{justify-content:center}");
  });
});

describe("Accordion (accordion > accordion_item)", () => {
  const base = { ...emptyPage(), sections: undefined };
  const item = (id: string, children: PageNode[] = [], props: Record<string, unknown> = {}): PageNode => ({ id, type: "accordion_item", props: { title: id, ...props }, children });
  const acc = (items: PageNode[]): PageNode[] => [{ id: "sec", type: "section", props: {}, children: [{ id: "ac", type: "accordion", props: { variant: "lines", exclusive: true }, children: items }] }];

  it("holds items only, which hold rows, elements and blocks but no group", () => {
    const parsed = parsePageContent({ ...base, version: 2, root: acc([item("i1", [{ id: "h", type: "heading", props: { text: "Hi" } }], { open: true }), item("i2")]) });
    expect(findNode(parsed.root!, "i1")!.props).toEqual({ title: "i1", open: true });
    expect(() => parsePageContent({ ...base, version: 2, root: acc([{ id: "h", type: "heading", props: {} } as PageNode]) })).toThrow(/can't go in a accordion/);
    expect(() => parsePageContent({ ...base, version: 2, root: [{ id: "s", type: "section", props: {}, children: [item("i1")] }] })).toThrow(/can't go in a section/);
    expect(() => parsePageContent({ ...base, version: 2, root: acc([item("i1", [{ id: "tg", type: "tab_group", props: {}, children: [] }])]) })).toThrow(/can't go in a accordion_item/);
    expect(() => parsePageContent({ ...base, version: 2, root: acc([item("i1", [{ id: "a2", type: "accordion", props: {}, children: [] }])]) })).toThrow(/can't go in a accordion_item/);
    expect(() => parsePageContent({ ...base, version: 2, root: acc([item("i1", [], { title: "x".repeat(161) })]) })).toThrow();
  });

  it("keeps at most 20 items, and wraps an element put straight in it in a new item", () => {
    const many = acc(Array.from({ length: 21 }, (_, i) => item(`i${i}`)));
    expect(() => parsePageContent({ ...base, version: 2, root: many })).toThrow(/at most 20 items/);
    expect(readPageContent({ ...base, version: 2, root: many }).content.root![0]!.children![0]!.children).toHaveLength(20);
    const full = acc(Array.from({ length: 20 }, (_, i) => item(`i${i}`)));
    expect(() => insertNode(full, { parentId: "ac", node: createNode({ type: "accordion_item" }) })).toThrow(/at most 20 items/);
    const { root } = insertNode(acc([item("i1")]), { parentId: "ac", node: createNode({ id: "b", type: "button", props: { label: "Go" } }) });
    expect(findNode(root, "ac")!.children![1]).toMatchObject({ type: "accordion_item", props: { title: "New item" }, children: [{ id: "b" }] });
    const top = insertNode([], { parentId: null, node: item("lone") }).root;
    expect(findNode(top, "lone")).toBeTruthy();
    expect(() => withTree(emptyPage(), top)).not.toThrow();
  });

  it("styles items without script", () => {
    const css = treeCss(acc([item("i1")]));
    expect(css).toContain("div.asr-acc-i:not([data-open])>.asr-acc-b{display:none}");
    expect(css).toContain(".asr-acc-s::-webkit-details-marker{display:none}");
  });
});

describe("Animations", () => {
  const base = { ...emptyPage(), sections: undefined };
  it("keeps a valid entrance and loop, and refuses unknown ones", () => {
    const root = updateNodeProps(layout(), "h", { animation: { entrance: "fade-up", duration: 1.2, delay: 0.3, easing: "ease-in", loop: "pulse" } });
    expect(findNode(parsePageContent({ ...base, version: 2, root }).root!, "h")!.props.animation).toEqual({ entrance: "fade-up", duration: 1.2, delay: 0.3, easing: "ease-in", loop: "pulse" });
    expect(() => parsePageContent({ ...base, version: 2, root: updateNodeProps(layout(), "h", { animation: { entrance: "explode" } }) })).toThrow();
    expect(() => parsePageContent({ ...base, version: 2, root: updateNodeProps(layout(), "h", { animation: { entrance: "fade-in", duration: 9 } }) })).toThrow();
    expect(treeHasAnimation(root)).toBe(true);
    expect(treeHasAnimation(layout())).toBe(false);
  });

  it("writes the animation, only the keyframes the page uses, and a loop that starts after the entrance", () => {
    let root = updateNodeProps(layout(), "h", { animation: { entrance: "fade-up", delay: 0.2, loop: "glow" } });
    root = updateNodeProps(root, "sec", { animation: { entrance: "zoom-in", scale: 0.8, duration: 0.5 } });
    const css = treeCss(root);
    expect(css).toContain(".n-h{animation:asr-in-fade-up 0.8s ease-out 0.2s backwards,asr-loop-glow 2s ease-in-out 1s infinite}");
    expect(css).toContain(".n-sec{animation:asr-in-zoom-in 0.5s ease-out 0s backwards;--asr-zoom:0.8}");
    expect(css).toContain("@keyframes asr-in-fade-up{");
    expect(css).toContain("@keyframes asr-loop-glow{");
    expect(css).not.toContain("asr-in-fade-in");
    expect(css).toContain("@media (prefers-reduced-motion:reduce){.asr-anim{animation:none!important}}");
    expect(css).not.toContain("overflow-x:clip");
    expect(treeCss(updateNodeProps(layout(), "b", { animation: { entrance: "slide-left" } }))).toContain("body{overflow-x:clip}");
    expect(treeCss(layout())).not.toContain("@keyframes");
  });

  it("holds animated parts until they're on screen, and never hides them without the script", () => {
    expect(ANIMATION_SCRIPT).toContain("IntersectionObserver");
    expect(ANIMATION_SCRIPT).toContain(".asr-anim:not(.asr-on){animation-play-state:paused!important}");
    expect(treeCss(updateNodeProps(layout(), "h", { animation: { entrance: "fade-in" } }))).not.toContain("paused");
  });
});

describe("Button hover effects", () => {
  const base = { ...emptyPage(), sections: undefined };
  it("keeps a valid effect, and writes it for devices that hover only", () => {
    const root = updateNodeProps(layout(), "b", { hover: { effect: "sweep-right", duration: 0.5, color: "#16a34a" } });
    expect(findNode(parsePageContent({ ...base, version: 2, root }).root!, "b")!.props.hover).toEqual({ effect: "sweep-right", duration: 0.5, color: "#16a34a" });
    expect(() => parsePageContent({ ...base, version: 2, root: updateNodeProps(layout(), "b", { hover: { effect: "melt" } }) })).toThrow();
    const css = treeCss(root);
    expect(css).toContain(".n-b>.asr-btn{transition:transform 0.5s,");
    expect(css).toContain("background-image:linear-gradient(#16a34a,#16a34a)");
    expect(css).toContain("@media (hover:hover) and (min-width:1024px){.n-b>.asr-btn:hover,.n-b>.asr-btn:focus-visible{transform:none;background-size:100% 100%}}");
    expect(treeCss(updateNodeProps(layout(), "b", { hover: { effect: "pulse" } }))).toContain("@keyframes asr-h-pulse");
    expect(treeCss(updateNodeProps(layout(), "b", { hover: { effect: "glow" } }))).toContain("color-mix(in srgb,var(--p) 60%,transparent)");
    expect(treeCss(layout())).not.toContain("hover:hover");
    // Only buttons hover.
    expect(treeCss(updateNodeProps(layout(), "h", { hover: { effect: "grow" } }))).not.toContain("hover:hover");
  });
});

describe("Background video", () => {
  const base = { ...emptyPage(), sections: undefined };
  it("takes an https .mp4 or .webm link on sections, rows and columns, and puts the overlay over it", () => {
    const root = updateNodeProps(layout(), "sec", { backgroundVideo: "https://cdn.example.com/loop.mp4?v=2", style: { overlay: "#00000080", backgroundImage: "https://cdn.example.com/poster.jpg" } });
    expect(findNode(parsePageContent({ ...base, version: 2, root }).root!, "sec")!.props.backgroundVideo).toBe("https://cdn.example.com/loop.mp4?v=2");
    expect(() => parsePageContent({ ...base, version: 2, root: updateNodeProps(layout(), "row", { backgroundVideo: "http://example.com/a.mp4" }) })).toThrow();
    expect(() => parsePageContent({ ...base, version: 2, root: updateNodeProps(layout(), "c1", { backgroundVideo: "https://example.com/a.mov" }) })).toThrow();
    expect(() => parsePageContent({ ...base, version: 2, root: updateNodeProps(layout(), "c1", { backgroundVideo: "https://example.com/a.webm" }) })).not.toThrow();
    const css = treeCss(root);
    expect(css).toContain(".n-sec>.asr-bgv::after{background-color:#00000080}");
    expect(css).toContain(".asr-has-bgv{position:relative;isolation:isolate}");
    expect(treeCss(updateNodeProps(layout(), "sec", { style: { overlay: "#00000080" } }))).not.toContain(".asr-bgv::after{background-color");
  });
});

describe("Show and hide on click", () => {
  const base = { ...emptyPage(), sections: undefined };
  it("keeps the parts a button shows and hides, and lets a shown part's hiding give way", () => {
    let root = updateNodeProps(layout(), "b", { toggle: { show: ["img"], hide: ["h"] } });
    root = setNodeHidden(root, "img", "desktop", true);
    root = setNodeHidden(root, "h", "mobile", true);
    expect(findNode(parsePageContent({ ...base, version: 2, root }).root!, "b")!.props.toggle).toEqual({ show: ["img"], hide: ["h"] });
    expect(() => parsePageContent({ ...base, version: 2, root: updateNodeProps(layout(), "b", { toggle: { show: ["bad id!"] } }) })).toThrow();
    const css = treeCss(root);
    expect(css).toContain("{.n-img:not(.asr-shown){display:none!important}}");
    expect(css).toContain("{.n-h{display:none!important}}");
    expect(css).toContain(".asr-hid{display:none!important}");
    expect(treeCss(root, { showHidden: true })).not.toContain(":not(.asr-shown)");
    expect(treeHasToggle(root)).toBe(true);
    expect(treeHasToggle(layout())).toBe(false);
    expect(TOGGLE_SCRIPT).toContain("data-asr-show");
  });
});

describe("Text shadow and rotate", () => {
  it("writes a text shadow preset on the text and rotates with the rotate property, per device", () => {
    let root = updateNodeProps(layout(), "h", { style: { textShadow: "glow", rotate: -4 } });
    root = updateNodeProps(root, "h", { style: { rotate: 0 } }, { device: "mobile" });
    const css = treeCss(root);
    expect(css).toContain("text-shadow:0 0 14px color-mix(in srgb,var(--p) 70%,transparent)");
    expect(css).toMatch(/\.n-h\{[^}]*rotate:-4deg/);
    expect(css).toMatch(/@media \(max-width:767px\)\{[^@]*\.n-h\{[^}]*rotate:0deg/);
    expect(() => parsePageContent({ ...emptyPage(), sections: undefined, version: 2, root: updateNodeProps(layout(), "h", { style: { rotate: 270 } }) })).toThrow();
  });
});

describe("Skew", () => {
  it("slants with a transform kept in --asr-tf, which animations add to theirs, and resets it for animated parts inside", () => {
    let root = updateNodeProps(layout(), "h", { style: { skewX: -8 }, animation: { entrance: "fade-up", loop: "pulse" } });
    root = updateNodeProps(root, "h", { style: { skewY: 3 } }, { device: "mobile" });
    const css = treeCss(root);
    expect(css).toMatch(/\.n-h\{[^}]*--asr-tf:skew\(-8deg,0deg\);transform:var\(--asr-tf\)/);
    expect(css).toMatch(/@media \(max-width:767px\)\{[^@]*\.n-h\{[^}]*--asr-tf:skew\(-8deg,3deg\)/);
    expect(css).toContain("@keyframes asr-in-fade-up{from{opacity:0;transform:translateY(40px) var(--asr-tf,)}}");
    expect(css).toContain("@keyframes asr-loop-pulse{50%{transform:scale(1.05) var(--asr-tf,)}}");
    expect(css).toContain(".asr-anim{--asr-tf:initial}");
    expect(treeCss(updateNodeProps(layout(), "h", { animation: { loop: "bounce" } }))).toContain("0%,100%{transform:var(--asr-tf,none)}");
    expect(() => parsePageContent({ ...emptyPage(), sections: undefined, version: 2, root: updateNodeProps(layout(), "h", { style: { skewX: 60 } }) })).toThrow();
  });
});

describe("Fixed background and click to enlarge", () => {
  it("fixes a background image while scrolling, except on touch screens, and lets images open full screen", () => {
    const root = updateNodeProps(layout(), "sec", { style: { backgroundImage: "https://example.com/bg.jpg", backgroundFixed: true } });
    const css = treeCss(root);
    expect(css).toMatch(/\.n-sec[^{]*\{[^}]*background-attachment:var\(--asr-bga,fixed\)/);
    expect(css).toContain("@media (hover:none){:root{--asr-bga:scroll}}");
    // Only with an image: a colour alone has nothing to fix.
    expect(treeCss(updateNodeProps(layout(), "sec", { style: { background: "#000", backgroundFixed: true } }))).not.toContain("background-attachment");
    const zoomed = updateNodeProps(root, "img", { zoom: true });
    expect(parsePageContent({ ...emptyPage(), sections: undefined, version: 2, root: zoomed }).root).toBeTruthy();
    expect(() => parsePageContent({ ...emptyPage(), sections: undefined, version: 2, root: updateNodeProps(layout(), "img", { zoom: "yes" }) })).toThrow();
  });
});

describe("Video options", () => {
  const yt = videoEmbed("https://youtu.be/dQw4w9WgXcQ") as { kind: "iframe"; src: string; provider: string };
  const vimeo = videoEmbed("https://vimeo.com/123456789") as { kind: "iframe"; src: string; provider: string };
  it("reads the options with defaults and builds each provider's player address", () => {
    expect(videoOptions({ props: {} })).toEqual({ autoplay: false, loop: false, controls: true, cover: null, sticky: false });
    expect(videoOptions({ props: { cover: "javascript:alert(1)" } }).cover).toBeNull();
    const o = videoOptions({ props: { autoplay: true, loop: true, controls: false } });
    const y = new URL(videoPlayerSrc(yt, o));
    expect(Object.fromEntries(y.searchParams)).toMatchObject({ autoplay: "1", mute: "1", loop: "1", playlist: "dQw4w9WgXcQ", controls: "0", playsinline: "1" });
    // A click on the cover starts it with sound.
    const clicked = new URL(videoPlayerSrc(yt, videoOptions({ props: { cover: "https://x.test/c.jpg" } }), true));
    expect(clicked.searchParams.get("autoplay")).toBe("1");
    expect(clicked.searchParams.get("mute")).toBeNull();
    expect(Object.fromEntries(new URL(videoPlayerSrc(vimeo, o)).searchParams)).toMatchObject({ autoplay: "1", muted: "1", loop: "1", controls: "0" });
    expect(new URL(videoPlayerSrc(yt, videoOptions({ props: {} }))).searchParams.get("autoplay")).toBeNull();
  });
  it("keeps the options in the page and refuses a cover that isn't an https link", () => {
    const root = updateNodeProps(layout(), "c1", {});
    const withVideo = [{ ...root[0]!, children: [{ ...root[0]!.children![0]!, children: [{ id: "c9", type: "column", props: {}, children: [{ id: "v", type: "video_embed", props: { url: "https://youtu.be/dQw4w9WgXcQ", autoplay: true, loop: true, controls: false, sticky: true, cover: "https://x.test/c.jpg" } }] }] }] }] as PageNode[];
    const base = { ...emptyPage(), sections: undefined, version: 2 as const };
    expect(findNode(parsePageContent({ ...base, root: withVideo }).root!, "v")!.props).toMatchObject({ autoplay: true, loop: true, controls: false, sticky: true });
    const bad = JSON.parse(JSON.stringify(withVideo).replace("https://x.test/c.jpg", "http://x.test/c.jpg"));
    expect(() => parsePageContent({ ...base, root: bad })).toThrow();
  });
  it("draws a border and glow in the brand colour unless another colour is set", () => {
    expect(videoFrameShadow({})).toBeNull();
    expect(videoFrameShadow({ border: false, glow: false, borderColor: "#f97316" })).toBeNull();
    expect(videoFrameShadow({ border: true })).toBe("0 0 0 2px var(--p)");
    expect(videoFrameShadow({ border: true, borderColor: "#f97316", borderWidth: 4 })).toBe("0 0 0 4px #f97316");
    expect(videoFrameShadow({ glow: true })).toBe("0 0 28px 4px color-mix(in srgb,var(--p) 55%,transparent)");
    expect(videoFrameShadow({ border: true, glow: true, borderColor: "#123456" })).toBe("0 0 0 2px #123456,0 0 28px 4px color-mix(in srgb,#123456 55%,transparent)");
    // Anything odd falls back to the defaults instead of reaching the CSS.
    expect(videoFrameShadow({ border: true, borderColor: "red;}body{x:y", borderWidth: 400 })).toBe("0 0 0 2px var(--p)");
    expect(videoFrameShadow({ border: "yes" })).toBeNull();

    const root = updateNodeProps(layout(), "c1", {});
    const page = (props: Record<string, unknown>) =>
      [{ ...root[0]!, children: [{ ...root[0]!.children![0]!, children: [{ id: "c9", type: "column", props: {}, children: [{ id: "v", type: "video_embed", props: { url: "https://youtu.be/dQw4w9WgXcQ", ...props } }] }] }] }] as PageNode[];
    expect(treeCss(page({}))).not.toContain("0 0 0 2px");
    const css = treeCss(page({ border: true, glow: true }));
    expect(css).toMatch(/\.n-v \.asr-vid-in\{[^}]*box-shadow:0 0 0 2px var\(--p\),0 0 28px 4px color-mix\(in srgb,var\(--p\) 55%,transparent\)/);
    // The corner radius stays on the same box, so the ring follows it.
    expect(treeCss(page({ border: true, style: { radius: 24 } }))).toMatch(/\.n-v \.asr-vid-in\{[^}]*(border-radius:24px[^}]*box-shadow:0 0 0 2px|box-shadow:0 0 0 2px[^}]*border-radius:24px)/);
    // Stored and read back through the page schema.
    const base = { ...emptyPage(), sections: undefined, version: 2 as const };
    const kept = parsePageContent({ ...base, root: page({ border: true, glow: true, borderColor: "brand", borderWidth: 3 }) });
    expect(findNode(kept.root!, "v")!.props).toMatchObject({ border: true, glow: true, borderColor: "brand", borderWidth: 3 });
    expect(() => parsePageContent({ ...base, root: page({ border: true, borderWidth: 40 }) })).toThrow();
  });
});

describe("Icons", () => {
  it("offers the larger set, writes masks only for the set icons a page uses, and refuses unknown names", () => {
    expect(ELEMENT_ICONS.length).toBeGreaterThan(200);
    expect(ELEMENT_ICONS.slice(0, 3)).toEqual(["check", "star", "zap"]);
    expect(new Set(ELEMENT_ICONS).size).toBe(ELEMENT_ICONS.length);
    let root = updateNodeProps(layout(), "b", { icon: "rocket" });
    expect(treeSetIcons(root)).toEqual([]);
    root = updateNodeProps(root, "b", { icon: "gift" });
    const css = treeCss(root);
    expect(treeSetIcons(root)).toEqual(["gift"]);
    expect(css).toContain(".asr-svg{");
    expect(css).toContain('.asr-i-gift{--asr-i:url("data:image/svg+xml,%3Csvg ');
    expect(css).not.toContain(".asr-i-rocket");
    const data = iconMaskRule("gift").split("svg+xml,")[1]!.slice(0, -3);
    expect(data).not.toMatch(/[<>"#]/);
    expect(iconMaskRule("gift").endsWith('")}')).toBe(true);
    expect(iconMaskRule("not-an-icon")).toBe("");
    const base = { ...emptyPage(), sections: undefined, version: 2 as const };
    expect(findNode(parsePageContent({ ...base, root }).root!, "b")!.props.icon).toBe("gift");
    expect(() => parsePageContent({ ...base, root: updateNodeProps(layout(), "b", { icon: "not-an-icon" }) })).toThrow();
    // A phone-only icon is written too.
    expect(treeSetIcons(updateNodeProps(layout(), "b", { icon: "coffee" }, { device: "mobile" }))).toEqual(["coffee"]);
  });
});

describe("Custom CSS", () => {
  const base = { ...emptyPage(), sections: undefined, version: 2 as const, root: layout() };
  it("keeps a page's CSS and refuses CSS that loads files or leaves its <style>", () => {
    const css = ".n-h .asr-h{letter-spacing:.1em}\n@media (max-width:767px){.n-b{display:none}}";
    expect(parsePageContent({ ...base, customCss: css }).customCss).toBe(css);
    for (const bad of ["body{background:url(https://x.test/a.png)}", "@import 'x.css';", "a{b:c}</style><script>", "a{background:u\\72l(x)}", "@font-face{font-family:x}", "a{background-image:-webkit-image-set(x 1x)}", "x".repeat(20_001)]) {
      expect(customCssProblem(bad), bad.slice(0, 30)).not.toBeNull();
      expect(() => parsePageContent({ ...base, customCss: bad })).toThrow();
      expect(safeCustomCss(bad)).toBe("");
    }
    // A page read leniently loses only the CSS that can't be used.
    const read = readPageContent({ ...base, customCss: "a{b:url(x)}" });
    expect(read.content.customCss).toBeUndefined();
    expect(read.content.root).toHaveLength(base.root.length);
    expect(read.issues.join(" ")).toContain("custom CSS");
    expect(safeCustomCss(css)).toBe(css);
    expect(safeCustomCss(42)).toBe("");
  });
});

describe("treeCss", () => {
  it("writes desktop rules, then tablet and phone changes, and hiding per device", () => {
    let root = updateNodeProps(layout(), "h", { style: { fontSize: 48, color: "brand" } });
    root = updateNodeProps(root, "h", { style: { fontSize: 28 } }, { device: "mobile" });
    root = setNodeHidden(root, "img", "mobile", true);
    root = updateNodeProps(root, "c1", { width: 60 });
    const css = treeCss(root);
    expect(css).toContain(".n-h .asr-h{color:var(--p);font-size:48px}");
    expect(css).toContain("@media (max-width:767px){");
    expect(css).toMatch(/@media \(max-width:767px\)\{[^@]*\.n-h \.asr-h\{font-size:28px\}/);
    expect(css).toContain("@media (max-width:767px){.n-img{display:none!important}}");
    expect(css).toContain(".n-c1{justify-content:flex-start;flex:60 1 0%}");
    expect(css).toContain(".n-c2{justify-content:flex-start;flex:40 1 0%}");
    // Rows stack on phones.
    expect(css).toMatch(/@media \(max-width:767px\)\{[^@]*\.n-row\{flex-direction:column\}/);
    expect(treeCss(root, { showHidden: true })).toContain("opacity:.35");
  });

  it("only hides blocks on a page of blocks", () => {
    expect(treeCss(readContentV2(v1).root)).toBe("@media (max-width:767px){.n-form1{display:none!important}}");
    expect(treeCss(readContentV2({ ...v1, sections: [hero] }).root)).toBe("");
  });
});

describe("cleanRichText", () => {
  it("keeps only allowed tags and safe links, and closes what's open", () => {
    expect(cleanRichText('<p style="text-align:center;position:fixed">Hi</p>')).toBe('<p style="text-align:center">Hi</p>');
    expect(cleanRichText('<a href="https://x.com/a?b=1&c=2" target="_blank">x</a>')).toBe('<a href="https://x.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">x</a>');
    expect(cleanRichText("<img src=x onerror=alert(1)>text")).toBe("text");
    expect(cleanRichText("<svg><script>alert(1)</script></svg>ok")).toBe("ok");
    expect(cleanRichText("1 < 2 > 0")).toBe("1 &lt; 2 &gt; 0");
    expect(cleanRichText("<ul><li>a<li>b</ul>")).toBe("<ul><li>a<li>b</li></li></ul>");
    expect(cleanRichText('<a href="&#106;avascript:x">a</a>')).toBe("<a>a</a>");
    expect(cleanRichText("<b>x</i></b>")).toBe("<b>x</b>");
  });
  it("keeps word colours and highlights as hex, also when an editor wrote them as rgb()", () => {
    expect(cleanRichText('<p>Get <span style="color: rgb(239, 68, 68)">results</span> fast</p>')).toBe('<p>Get <span style="color:#ef4444">results</span> fast</p>');
    expect(cleanRichText('<mark data-color="#fef08a" style="background-color: #fef08a; color: inherit">key</mark>')).toBe('<mark style="background-color:#fef08a">key</mark>');
    expect(cleanRichText('<mark style="background-color: rgba(254, 240, 138, 0.5)">x</mark>')).toBe('<mark style="background-color:#fef08a80">x</mark>');
    expect(cleanRichText('<span style="color: rgb(1,2,3,4,5)">x</span>')).toBe("<span>x</span>");
    expect(cleanRichText('<span style="color: rgb(0 0 0 / 50%); background-color: url(x)">x</span>')).toBe("<span>x</span>");
  });
});

describe("Formatted headlines", () => {
  const parse = (root: PageNode[]) => parsePageContent({ ...emptyPage(), sections: undefined, version: 2, root }).root!;
  const h = (root: PageNode[]) => findNode(root, "h")!.props;
  it("keeps inline formatting only, lines as line breaks", () => {
    expect(cleanInlineRichText('<p>Get <span style="color: rgb(239, 68, 68)">paid</span> clients</p><p><a href="https://x.com">now</a></p><ul><li>x</li></ul>')).toBe('Get <span style="color:#ef4444">paid</span> clients<br>nowx');
    expect(cleanInlineRichText("<p></p>")).toBe("");
    expect(cleanInlineRichText('<p>A <mark style="background-color:#fef08a">B</mark><script>x</script></p>')).toBe('A <mark style="background-color:#fef08a">B</mark>');
  });
  it("keeps text as the headline's plain words, drops html without formatting, and a plain text edit drops the formatting", () => {
    const formatted = parse(updateNodeProps(layout(), "h", { html: '<p>Get <strong>paid</strong> clients</p>' }));
    expect(h(formatted)).toMatchObject({ html: "Get <strong>paid</strong> clients", text: "Get paid clients" });
    const plain = parse(updateNodeProps(layout(), "h", { html: "<p>Just words</p>" }));
    expect(h(plain).html).toBeUndefined();
    expect(h(plain).text).toBe("Just words");
    // An empty html leaves the text alone.
    expect(h(parse(updateNodeProps(layout(), "h", { html: "" }))).text).toBe("Hello");
    const edited = updateNodeProps(formatted, "h", { text: "New words" });
    expect(h(edited).html).toBeUndefined();
    expect(h(edited).text).toBe("New words");
  });
});

describe("treeStamp", async () => {
  const { treeStamp } = await import("../src/page-tree/ops");
  const tree = () =>
    [
      createNode({ id: "s1", type: "section", props: {}, children: [{ id: "r1", type: "row", props: {}, children: [{ id: "c1", type: "column", props: {}, children: [{ id: "h1", type: "heading", props: { text: "Hi", level: 2 } }] }] }] }),
      { ...createNode({ id: "g1", type: "section", props: { tone: "soft" }, children: [] }), globalId: "00000000-0000-4000-8000-000000000001" },
    ] as PageNode[];

  it("changes with the page, whatever order its keys are in", () => {
    const a = tree();
    expect(treeStamp(tree())).toBe(treeStamp(a));
    const reordered = structuredClone(a);
    reordered[0]!.children![0]!.children![0]!.children![0]!.props = { level: 2, text: "Hi" };
    expect(treeStamp(reordered)).toBe(treeStamp(a));
    expect(treeStamp(updateNodeProps(a, "h1", { text: "Hello" }))).not.toBe(treeStamp(a));
    expect(treeStamp([...a].reverse())).not.toBe(treeStamp(a));
  });

  it("counts copies of global sections by their place only", () => {
    const a = tree();
    const synced = structuredClone(a);
    synced[1]!.props = { tone: "dark" };
    expect(treeStamp(synced)).toBe(treeStamp(a));
    const unlinked = structuredClone(a);
    delete unlinked[1]!.globalId;
    expect(treeStamp(unlinked)).not.toBe(treeStamp(a));
  });
});

describe("Element CSS", () => {
  it("is kept per part, drawn nested in its class after the tree's styles, and refused when it could load or break out", () => {
    let root = setNodeCss(layout(), "h", "  color: #b2f64d; &:hover { opacity: .8 } @media (max-width: 767px) { font-size: 20px }  ");
    expect(findNode(root, "h")!.css).toBe("color: #b2f64d; &:hover { opacity: .8 } @media (max-width: 767px) { font-size: 20px }");
    const css = treeCss(root);
    expect(css.endsWith(".n-h{color: #b2f64d; &:hover { opacity: .8 } @media (max-width: 767px) { font-size: 20px }}")).toBe(true);
    for (const bad of ["background:url(x.png)", "@import 'x.css'", "} body { color: red", "a{b:c", "color: red</style>", "x".repeat(5_001)]) {
      expect(nodeCssProblem(bad), bad.slice(0, 30)).not.toBeNull();
      expect(() => setNodeCss(root, "h", bad)).toThrow(TreeOpError);
      expect(safeNodeCss(bad)).toBe("");
    }
    // Braces in strings and comments don't count.
    expect(nodeCssProblem('&::after { content: "}" } /* { */')).toBeNull();
    root = setNodeCss(root, "h", "");
    expect(findNode(root, "h")!.css).toBeUndefined();
    expect(treeCss(root)).not.toContain(".n-h{color: #b2f64d");
  });

  it("is saved with the page, reported as a change, and dropped (alone) when a stored page holds CSS that can't be used", () => {
    const root = setNodeCss(layout(), "b", "border-radius: 0");
    const saved = parsePageContent({ ...emptyPage(), sections: undefined, version: 2, root });
    expect(findNode(saved.root!, "b")!.css).toBe("border-radius: 0");
    expect(diffPages({ ...emptyPage(), version: 2, root: layout() }, saved).changed.some((c) => c.keys.includes("CSS"))).toBe(true);
    const bad = layout();
    findNode(bad, "b")!.css = "background: url(https://x.test/a.png)";
    const read = readPageContent({ ...emptyPage(), sections: undefined, version: 2, root: bad });
    expect(findNode(read.content.root!, "b")!.css).toBeUndefined();
    expect(findNode(read.content.root!, "b")!.props.label).toBe("Go");
    expect(read.issues.join(" ")).toContain("CSS");
  });
});

describe("Booking calendar look", () => {
  const page = (look?: Record<string, unknown>): PageNode[] => [{ id: "bk", type: "booking", props: { heading: "Book", subheading: null, calendarId: null, ...(look ? { look } : {}) } }];

  it("has a modern, theme-matched scrollbar by default: thin, rounded, the calendar's colour on a clear track", () => {
    expect(BOOKING_BASE_CSS.startsWith("@layer asr-bk{")).toBe(true);
    expect(BOOKING_BASE_CSS).toContain(".asr-bk-scroll::-webkit-scrollbar{width:var(--bk-sb-w,6px)");
    expect(BOOKING_BASE_CSS).toContain(".asr-bk-scroll::-webkit-scrollbar-track{background:var(--bk-sb-track,transparent)");
    expect(BOOKING_BASE_CSS).toContain(".asr-bk-scroll::-webkit-scrollbar-thumb{background-color:var(--bk-sb-thumb,color-mix(in srgb,var(--bp) 55%,transparent));border-radius:var(--bk-sb-r,999px)}");
    expect(BOOKING_BASE_CSS).toContain(".asr-bk-scroll::-webkit-scrollbar-thumb:hover{background-color:var(--bk-sb-thumb-h,var(--bp))}");
    // Firefox: the standard properties, only where ::-webkit-scrollbar isn't supported (Chrome 121+ would drop the webkit rules).
    expect(BOOKING_BASE_CSS).toContain("@supports not selector(::-webkit-scrollbar){.asr-bk-scroll{scrollbar-width:var(--bk-sb-fx,thin);scrollbar-color:");
    expect(BOOKING_BASE_CSS).not.toMatch(/#(ccc|ddd|999|888)|grey|gray/i);
    // A page with no look adds nothing: the defaults above apply.
    expect(treeCss(page())).toBe("");
  });

  it("turns a block's look into variables and rules on its class, per device, and ignores values that aren't valid", () => {
    let root = updateNodeProps(page(), "bk", {
      look: { accent: "#b2f64d", scrollbarWidth: 4, scrollbarThumb: "#b2f64d55", scrollbarThumbHover: "brand", scrollbarTrack: "transparent", scrollbarRadius: 999, slotRadius: 8, selectedDayBackground: "#ffffff", cardBackground: "#141a22", cardBorderWidth: 2, cardBorderColor: "#b2f64d", cardShadow: "lg", fontFamily: "DM Sans", showSteps: false },
    });
    root = updateNodeProps(root, "bk", { look: { scrollbarWidth: 0 } }, { device: "mobile" });
    const css = treeCss(root);
    expect(css).toContain(".n-bk{--bk-accent:#b2f64d;");
    expect(css).toContain("--bk-sb-w:4px;--bk-sb-fx:thin;--bk-sb-thumb:#b2f64d55;--bk-sb-thumb-h:var(--p);--bk-sb-track:transparent;--bk-sb-r:999px");
    expect(css).toContain("--bk-day-on-bg:#ffffff;--bk-day-on-img:none");
    expect(css).toContain(".n-bk .asr-bk{font-family:\"DM Sans\", var(--page-font, inherit)}");
    expect(css).toContain(".n-bk .asr-bk-steps{display:none}");
    expect(css).toContain(".n-bk .asr-bk-card{background:#141a22;border:2px solid #b2f64d;box-shadow:0 12px 28px rgba(0,0,0,.14)}");
    expect(css).toMatch(/@media \(max-width:767px\)\{[^@]*\.n-bk\{[^}]*--bk-sb-w:0px;--bk-sb-fx:none/);
    expect(bookingLookRules({ accent: "red", scrollbarWidth: 99, cardShadow: "huge", fontFamily: "x;}body{", slotText: "url(x)" })).toEqual({});
    expect(bookingLookRules(null)).toEqual({});
  });

  it("is checked when saved, like the builder and MCP save it", () => {
    const ok = parsePageContent({ ...emptyPage(), sections: undefined, version: 2, root: page({ accent: "#b2f64d", scrollbarWidth: 6 }) });
    expect(ok.root![0]!.props.look).toEqual({ accent: "#b2f64d", scrollbarWidth: 6 });
    expect(() => parsePageContent({ ...emptyPage(), sections: undefined, version: 2, root: page({ accent: "lime" }) })).toThrow();
    expect(() => parsePageContent({ ...emptyPage(), sections: undefined, version: 2, root: page({ scrollbarWidth: 100 }) })).toThrow();
    // A v1 booking section takes it too (update_section).
    const v1Booking = { ...blankSection("booking"), id: "b1", look: { scrollbarThumb: "#b2f64d" } } as StoredSection;
    expect((parsePageContent({ ...emptyPage(), sections: [v1Booking] }).sections[0] as { look?: unknown }).look).toEqual({ scrollbarThumb: "#b2f64d" });
  });
});

describe("Live page and previews draw what the builder draws", () => {
  it("a v1 page (sections only) is drawn as the builder's tree, keeping its custom CSS", () => {
    const booking = { ...blankSection("booking"), id: "bk1" } as StoredSection;
    const content: PageContent = { ...emptyPage(), sections: [hero, booking], customCss: ".asr-bk-times::-webkit-scrollbar-thumb{background:#b2f64d}" };
    const drawn = asBuilderContent(content);
    expect(drawn.version).toBe(2);
    expect(drawn.root!.map((n) => [n.id, n.type])).toEqual([["hero1", "hero"], ["bk1", "booking"]]);
    // The live page reads the stored content (getPublishedPage), the builder reads it as v2 (getPageTree): the same tree.
    expect(asBuilderContent(readPageContent(content).content).root).toEqual(readContentV2(content).root);
    expect(drawn.customCss).toBe(content.customCss);
    expect(drawn.sections).toEqual(content.sections);
    // A v2 page is drawn as it is.
    const v2 = { ...emptyPage(), sections: undefined, version: 2 as const, root: layout() };
    const parsed = parsePageContent(v2);
    expect(asBuilderContent(parsed)).toBe(parsed);
  });
});

describe("Paid VSL watch page's countdown line", () => {
  it("is the default, the page's own words with {time}, or hidden", () => {
    expect(vslUnlockNote(undefined, "9:41")).toBe("Keep watching: the button to book your call appears in 9:41.");
    expect(vslUnlockNote(null, "0:05")).toBe(VSL_UNLOCK_NOTE.replace("{time}", "0:05"));
    expect(vslUnlockNote("Your call button unlocks in {time} ({time})", "1:00")).toBe("Your call button unlocks in 1:00 (1:00)");
    expect(vslUnlockNote("   ", "1:00")).toBe(VSL_UNLOCK_NOTE.replace("{time}", "1:00"));
    expect(vslUnlockNote("", "1:00")).toBeNull();
    const watch = { ...blankSection("vsl_watch"), id: "w1", unlockNote: "" } as StoredSection;
    expect((parsePageContent({ ...emptyPage(), sections: [watch] }).sections[0] as { unlockNote?: string }).unlockNote).toBe("");
  });
});
