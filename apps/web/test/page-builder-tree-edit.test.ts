import { createFromCatalog, findNode } from "@asr/core/page-tree/ops";
import type { PageNode } from "@asr/core/page-tree/types";
import { describe, expect, it } from "vitest";
import { accepts, dragItemFor, dropItem, pasteNode, pathTo } from "../src/app/s/[subAccountId]/pages/[pageId]/builder/tree-edit";

// The page builder's drag and drop (docs/FUNNELS.md "Page builder").
const hero: PageNode = { id: "hero1", type: "hero", props: { heading: "Hi", subheading: null, ctaLabel: null, ctaHref: null, image: null } };

function sectionWith(...elements: PageNode[]): PageNode {
  return { id: "sec", type: "section", props: {}, children: [{ id: "row", type: "row", props: {}, children: [{ id: "col", type: "column", props: {}, children: elements }] }] };
}

describe("page builder drops", () => {
  it("knows what goes where, with sections and columns put around elements", () => {
    expect(accepts(null, "heading")).toBe(true);
    expect(accepts("row", "heading")).toBe(true);
    expect(accepts("row", "section")).toBe(false);
    expect(accepts("section", "column")).toBe(false);
    expect(accepts("column", "hero")).toBe(true);
  });

  it("builds a section with two columns from the library", () => {
    let root: PageNode[] = [hero];
    const sec = dropItem(root, dragItemFor("section")!, { parentId: null, index: 1 })!;
    root = sec.root;
    const section = root[1]!;
    const col = section.children![0]!.children![0]!;
    // "2 columns" dropped into the new section's empty column takes its row's place.
    const cols = dropItem(root, dragItemFor("columns-2")!, { parentId: col.id, index: 0 })!;
    root = cols.root;
    const rows = findNode(root, section.id)!.children!;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.children).toHaveLength(2);
    const [c1, c2] = rows[0]!.children!;
    root = dropItem(root, dragItemFor("headline")!, { parentId: c1!.id, index: 0 })!.root;
    const button = dropItem(root, dragItemFor("button")!, { parentId: c1!.id, index: 1 })!;
    root = button.root;
    root = dropItem(root, dragItemFor("image")!, { parentId: c2!.id, index: 0 })!.root;
    expect(findNode(root, c1!.id)!.children!.map((n) => n.type)).toEqual(["heading", "button"]);
    expect(findNode(root, c2!.id)!.children!.map((n) => n.type)).toEqual(["picture"]);
    // Move the button above the headline.
    root = dropItem(root, { kind: "move", id: button.id, type: "button", label: "Button" }, { parentId: c1!.id, index: 0 })!.root;
    expect(findNode(root, c1!.id)!.children!.map((n) => n.type)).toEqual(["button", "heading"]);
    // Dropping where it already is changes nothing; into itself is refused.
    expect(dropItem(root, { kind: "move", id: button.id, type: "button", label: "Button" }, { parentId: c1!.id, index: 1 })).toBeNull();
    expect(dropItem(root, { kind: "move", id: section.id, type: "section", label: "Section" }, { parentId: c1!.id, index: 0 })).toBeNull();
  });

  it("wraps an element moved to the top of the page in a section", () => {
    const root = [hero, sectionWith({ id: "h1", type: "heading", props: { text: "Moved" } })];
    const res = dropItem(root, { kind: "move", id: "h1", type: "heading", label: "Headline" }, { parentId: null, index: 0 })!;
    expect(res.root[0]!.type).toBe("section");
    expect(findNode(res.root, "h1")).toBeTruthy();
    expect(findNode(res.root, "col")!.children).toEqual([]);
  });

  it("moves several selected parts together, keeping their order", () => {
    const root = [
      { id: "s", type: "section", props: {}, children: [{ id: "c", type: "column", props: {}, children: ["a", "b", "x", "d"].map((id) => ({ id, type: "button", props: { label: id } })) }] },
    ] as PageNode[];
    const kids = (r: PageNode[]) => findNode(r, "c")!.children!.map((n) => n.id);
    const group = (ids: string[]) => ({ kind: "move" as const, id: ids[0]!, type: "button", label: `${ids.length} parts`, ids });
    // Dropped after "d" (index 4, counted where they are now): the grabbed one stays the one to select.
    const res = dropItem(root, group(["b", "a"]), { parentId: "c", index: 4 })!;
    expect(kids(res.root)).toEqual(["x", "d", "a", "b"]);
    expect(res.id).toBe("b");
    // Dropped just before "d".
    expect(kids(dropItem(root, group(["a", "x"]), { parentId: "c", index: 3 })!.root)).toEqual(["b", "a", "x", "d"]);
    // At the top of the page each gets a section, like one part dropped there.
    const top = dropItem(root, group(["a", "d"]), { parentId: null, index: 0 })!.root;
    expect(top.map((n) => n.type)).toEqual(["section", "section", "section"]);
    expect(kids(top)).toEqual(["b", "x"]);
    // Not into one of the moved parts.
    expect(dropItem(root, group(["a", "s"]), { parentId: "c", index: 0 })).toBeNull();
  });

  it("pastes after the selected part, or into the selected container, with new ids", () => {
    const root = [sectionWith({ id: "h1", type: "heading", props: { text: "One" } })];
    const copy = findNode(root, "h1")!;
    const after = pasteNode(root, copy, "h1");
    expect(after.id).not.toBe("h1");
    expect(findNode(after.root, "col")!.children!.map((n) => n.id)).toEqual(["h1", after.id]);
    const into = pasteNode(root, createFromCatalog("button"), "col");
    expect(findNode(into.root, "col")!.children!.at(-1)!.type).toBe("button");
    // A section pasted with an element selected goes after the section it's in.
    const sec = pasteNode(root, createFromCatalog("section"), "h1");
    expect(sec.root.map((n) => n.type)).toEqual(["section", "section"]);
    expect(pathTo(root, "h1").map((n) => n.id)).toEqual(["sec", "row", "col", "h1"]);
  });
});
