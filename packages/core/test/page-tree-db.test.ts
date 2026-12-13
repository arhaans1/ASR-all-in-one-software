import { pages, withAnon, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  blankSection,
  changePageTree,
  createAgency,
  createGlobalNode,
  createGlobalSection,
  createPage,
  createSubAccount,
  deleteGlobalSection,
  deleteSectionTemplate,
  emptyPage,
  getPage,
  getPageTree,
  getPublishedPage,
  listGlobalNodes,
  listGlobalSections,
  listSectionTemplates,
  publishPage,
  renameGlobalSection,
  renameSectionTemplate,
  saveSectionTemplate,
  sectionTemplateCopy,
  savePageContent,
  savePageTree,
  type StoredSection,
} from "../src";
import { createFromCatalog, createNode, findNode, insertNode, updateNodeProps } from "../src/page-tree/ops";
import type { PageNode } from "../src/page-tree/types";

/** docs/FUNNELS.md "Page builder": content v2 stored, published and read, as the signed-in person (RLS). */
describe("page tree in the database", () => {
  let t: TestDb;
  let owner: string;
  let stranger: string;
  let agencyId: string;
  let subAccountId: string;
  const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);
  const hero = { ...blankSection("hero"), id: "hero1" } as StoredSection;

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    stranger = await t.createUser("stranger@example.com");
    agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("opens a v1 page as a tree, saves v2 with derived sections, publishes and serves it", async () => {
    const { id, slug } = await as((tx) => createPage(tx, { agencyId, subAccountId, userId: owner }, { title: "Tree", content: { ...emptyPage(), sections: [hero] } }));
    const tree = await as((tx) => getPageTree(tx, subAccountId, id));
    expect(tree!.upgraded).toBe(true);
    expect(tree!.content.root.map((n) => n.type)).toEqual(["hero"]);

    const { root } = await as((tx) =>
      changePageTree(tx, subAccountId, id, (r) => {
        const section = createFromCatalog("section");
        let next = insertNode(r, { parentId: null, node: section }).root;
        const column = section.children![0]!.children![0]!.id;
        next = insertNode(next, { parentId: column, node: { ...createFromCatalog("headline"), id: "head1" } }).root;
        next = insertNode(next, { parentId: column, node: { id: "form9", type: "form", props: { heading: null, subheading: null, formId: null } } }).root;
        return updateNodeProps(next, "head1", { style: { fontSize: 20 } }, { device: "mobile" });
      }),
    );
    expect(root.map((n) => n.type)).toEqual(["hero", "section"]);
    const [row] = await t.admin.select({ content: pages.content }).from(pages).where(eq(pages.id, id));
    const stored = row!.content as { version: number; sections: { id: string }[] };
    expect(stored.version).toBe(2);
    expect(stored.sections.map((s) => s.id)).toEqual(["hero1", "form9"]);

    // v1 readers see the derived sections; a v1 save of a changed section goes to its block.
    const page = await as((tx) => getPage(tx, subAccountId, id));
    expect(page!.content.sections.map((s) => s.type)).toEqual(["hero", "form"]);
    await as((tx) => savePageContent(tx, subAccountId, id, { ...page!.content, sections: page!.content.sections.map((s) => (s.id === "hero1" ? { ...s, heading: "From v1" } : s)) }));
    const again = await as((tx) => getPageTree(tx, subAccountId, id));
    expect(again!.upgraded).toBe(false);
    expect(findNode(again!.content.root, "hero1")!.props.heading).toBe("From v1");
    expect(findNode(again!.content.root, "head1")!.responsive).toEqual({ mobile: { style: { fontSize: 20 } } });

    await as((tx) => publishPage(tx, subAccountId, id));
    const live = await withAnon(t.admin, (tx) => getPublishedPage(tx, subAccountId, slug));
    expect(live!.content.version).toBe(2);
    expect(findNode(live!.content.root!, "head1")).not.toBeNull();
  });

  it("keeps global sections in step inside a tree", async () => {
    const make = () => as((tx) => createPage(tx, { agencyId, subAccountId, userId: owner }, { title: "G", content: { ...emptyPage(), sections: [{ ...blankSection("cta"), id: "cta1" } as StoredSection] } }));
    const a = await make();
    const b = await make();
    const globalId = await as((tx) => createGlobalSection(tx, { agencyId, subAccountId, userId: owner }, a.id, "cta1", "Shared CTA"));
    // Page b links the same global section, then is turned into a tree with the block inside a column.
    const pb = await as((tx) => getPage(tx, subAccountId, b.id));
    await as((tx) => savePageContent(tx, subAccountId, b.id, { ...pb!.content, sections: [{ ...pb!.content.sections[0]!, globalId }] }));
    await as((tx) =>
      changePageTree(tx, subAccountId, b.id, (r) => {
        const section = createFromCatalog("section");
        const block = r[0]!;
        const withSection = insertNode(r.slice(1), { parentId: null, node: section }).root;
        return insertNode(withSection, { parentId: section.children![0]!.children![0]!.id, node: block }).root;
      }),
    );
    // Editing it on page a changes page b's copy, inside its column.
    const pa = await as((tx) => getPage(tx, subAccountId, a.id));
    await as((tx) => savePageContent(tx, subAccountId, a.id, { ...pa!.content, sections: pa!.content.sections.map((s) => ({ ...s, heading: "Synced" })) }, { editedGlobals: [globalId] }));
    const tb = await as((tx) => getPageTree(tx, subAccountId, b.id));
    const block = findNode(tb!.content.root, "cta1")!;
    expect(block.props.heading).toBe("Synced");
    expect(tb!.content.root[0]!.type).toBe("section");
  });

  it("makes the builder's own parts global and keeps their copies in step across pages", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    // Page a: a section with a headline, made a global section.
    const a = await as((tx) => createPage(tx, scope, { title: "Na", content: emptyPage() }));
    const { root: ra } = await as((tx) =>
      changePageTree(tx, subAccountId, a.id, (r) => {
        const section = createFromCatalog("section");
        const next = insertNode([], { parentId: null, node: section }).root;
        void r;
        return insertNode(next, { parentId: section.children![0]!.children![0]!.id, node: { ...createFromCatalog("headline"), props: { text: "Hello" } } }).root;
      }),
    );
    const sectionA = ra[0]!;
    const headA = sectionA.children![0]!.children![0]!.children![0]!;
    const globalId = await as((tx) => createGlobalNode(tx, scope, a.id, sectionA.id, "Header"));
    expect(findNode((await as((tx) => getPageTree(tx, subAccountId, a.id)))!.content.root, sectionA.id)!.globalId).toBe(globalId);
    const listed = await as((tx) => listGlobalNodes(tx, subAccountId));
    expect(listed.map((g) => [g.name, g.type, g.pageCount])).toEqual([["Header", "section", 1]]);
    expect((await as((tx) => listGlobalSections(tx, subAccountId))).some((g) => g.id === globalId)).toBe(false);
    await expect(as((tx) => createGlobalNode(tx, scope, a.id, headA.id, "Inner"))).rejects.toThrow(/already part of a global section/);

    // Page b gets a linked copy (its own ids), hidden on phones, and is published.
    const b = await as((tx) => createPage(tx, scope, { title: "Nb", content: emptyPage() }));
    const copy = { ...createNode(listed[0]!.node, { freshIds: true }), globalId, hidden: { mobile: true } };
    await as((tx) => changePageTree(tx, subAccountId, b.id, () => [copy]));
    await as((tx) => publishPage(tx, subAccountId, b.id));
    const headB = copy.children![0]!.children![0]!.children![0]!.id;

    // Editing the headline on page a changes page b's draft, keeping b's ids and its own visibility; b's live
    // version changes once page a is published.
    await as((tx) => changePageTree(tx, subAccountId, a.id, (r) => updateNodeProps(r, headA.id, { text: "Hello everyone" })));
    const tb = (await as((tx) => getPageTree(tx, subAccountId, b.id)))!.content.root;
    expect(findNode(tb, headB)!.props.text).toBe("Hello everyone");
    expect(tb[0]!.id).toBe(copy.id);
    expect(tb[0]!.hidden).toEqual({ mobile: true });
    const liveBefore = await t.admin.select({ c: pages.publishedContent }).from(pages).where(eq(pages.id, b.id));
    expect(JSON.stringify(liveBefore[0]!.c)).not.toContain("Hello everyone");
    await as((tx) => publishPage(tx, subAccountId, a.id));
    const liveAfter = await t.admin.select({ c: pages.publishedContent }).from(pages).where(eq(pages.id, b.id));
    expect(findNode((liveAfter[0]!.c as { root: PageNode[] }).root, headB)!.props.text).toBe("Hello everyone");
    // Page a's own visibility didn't change.
    expect((await as((tx) => getPageTree(tx, subAccountId, a.id)))!.content.root[0]!.hidden).toBeUndefined();

    // Deleting it leaves every copy as the page's own.
    expect(await as((tx) => deleteGlobalSection(tx, subAccountId, globalId))).toBe(2);
    for (const id of [a.id, b.id]) {
      const [row] = await t.admin.select({ c: pages.content, l: pages.publishedContent }).from(pages).where(eq(pages.id, id));
      expect(JSON.stringify(row!.c)).not.toContain(globalId);
      expect(JSON.stringify(row!.l)).not.toContain(globalId);
    }
    expect(findNode((await as((tx) => getPageTree(tx, subAccountId, b.id)))!.content.root, headB)!.props.text).toBe("Hello everyone");
    // Strangers can't make one.
    await expect(as((tx) => createGlobalNode(tx, { ...scope, userId: stranger }, a.id, sectionA.id, "Nope"), stranger)).rejects.toThrow();
  });

  it("refuses invalid trees with a message, and strangers can't read or save", async () => {
    const { id } = await as((tx) => createPage(tx, { agencyId, subAccountId, userId: owner }, { title: "Bad", content: emptyPage() }));
    await expect(as((tx) => savePageTree(tx, subAccountId, id, [{ id: "x", type: "heading", props: {} }]))).rejects.toThrow(/can't go at the top/);
    expect(await as((tx) => getPageTree(tx, subAccountId, id), stranger)).toBeNull();
    await expect(as((tx) => savePageTree(tx, subAccountId, id, []), stranger)).rejects.toThrow();
  });

  it("saves parts of a page as templates, copied with new ids and kept apart from global sections", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const row = createFromCatalog("columns-2");
    const heading = createFromCatalog("headline");
    row.children![0]!.children = [{ ...heading, globalId: "8f0b6f8e-0000-4000-8000-000000000000" }];
    const saved = await as((tx) => saveSectionTemplate(tx, scope, "Two columns", row));
    expect(saved.type).toBe("row");
    const list = await as((tx) => listSectionTemplates(tx, subAccountId));
    expect(list.map((x) => x.name)).toContain("Two columns");
    // Not a global section (those sync to pages).
    expect((await as((tx) => listGlobalSections(tx, subAccountId))).map((g) => g.name)).not.toContain("Two columns");
    const copy = await as((tx) => sectionTemplateCopy(tx, subAccountId, saved.id));
    expect(copy.type).toBe("row");
    expect(copy.id).not.toBe(saved.node.id);
    expect(copy.children![0]!.children![0]!.type).toBe("heading");
    expect(copy.children![0]!.children![0]!.globalId).toBeUndefined();
    // Invalid parts are refused; strangers see none.
    await expect(as((tx) => saveSectionTemplate(tx, scope, "Bad", { id: "z", type: "nope", props: {} }))).rejects.toThrow();
    expect(await as((tx) => listSectionTemplates(tx, subAccountId), stranger)).toEqual([]);
    await expect(as((tx) => saveSectionTemplate(tx, { ...scope, userId: stranger }, "Nope", row), stranger)).rejects.toThrow();

    // Renamed and deleted as templates only: the global section tools don't touch them, nor strangers.
    await as((tx) => renameSectionTemplate(tx, subAccountId, saved.id, "Two cols"));
    expect((await as((tx) => listSectionTemplates(tx, subAccountId))).find((x) => x.id === saved.id)?.name).toBe("Two cols");
    await expect(as((tx) => renameGlobalSection(tx, subAccountId, saved.id, "X"))).rejects.toThrow(/no longer exists/);
    await expect(as((tx) => deleteGlobalSection(tx, subAccountId, saved.id))).rejects.toThrow(/no longer exists/);
    await expect(as((tx) => deleteSectionTemplate(tx, subAccountId, saved.id), stranger)).rejects.toThrow(/no longer exists/);
    await as((tx) => deleteSectionTemplate(tx, subAccountId, saved.id));
    expect((await as((tx) => listSectionTemplates(tx, subAccountId))).some((x) => x.id === saved.id)).toBe(false);
    await expect(as((tx) => deleteSectionTemplate(tx, subAccountId, saved.id))).rejects.toThrow(/no longer exists/);
  });
});
