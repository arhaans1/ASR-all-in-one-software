import { globalSections, pages, type UserTx } from "@asr/db";
import { and, asc, eq, inArray, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";
import { parsePageContent, parseTreeNodes, SECTION_LABELS, SECTION_TONES, sectionSchema, type Section, type SectionType, type StoredSection } from "./page-schema";
import { copyBody, copyFrom, createNode, globalCopies, sectionAround, walkTree } from "./page-tree/ops";
import { isBlockType, isNativeType, locateNode, sectionsOf } from "./page-tree/walk";
import { ELEMENT_TYPES, LAYOUT_TYPES } from "./page-tree/types";
import { nodeLabel } from "./page-tree/catalog";
import type { PageNode } from "./page-tree/types";

/**
 * Global sections (docs/FUNNELS.md "Global sections"; GHL's global sections): a page section (a header menu, footer,
 * testimonials…) saved once and used on several pages. Each page keeps a copy with `globalId` set, so publishing and
 * the public pages work as before. Changing the copy on one page and saving changes the global section and the drafts
 * of every other page using it; publishing a page also puts it on the live version of every other published page that
 * uses it. "Detach" makes a page's copy its own again. Everyone with the Funnels module can use them (as pages).
 */

export type GlobalSection = { id: string; name: string; type: SectionType; label: string; section: Section; pageCount: number; updatedAt: Date };

const nameInput = z.string().trim().min(1, "Give the global section a name.").max(80, "Names can be up to 80 characters.");
const uuid = z.string().uuid();

/** The part of a page's section that the global section holds: everything but its per-page id, link and device visibility. */
function body(s: StoredSection): Record<string, unknown> {
  const { id: _id, globalId: _g, hideOn: _h, ...rest } = s;
  return rest;
}

/** A page's copy of a global section: the global section's content with the copy's own id, link and visibility. */
function copyOf(section: Record<string, unknown>, s: StoredSection): StoredSection {
  return { ...(section as Section), id: s.id, globalId: s.globalId, ...(s.hideOn ? { hideOn: s.hideOn } : {}) } as StoredSection;
}

/** JSON with sorted keys, to compare sections whatever order their keys are in. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v);
}
const same = (a: unknown, b: unknown) => stable(a) === stable(b);

const usesGlobal = (column: typeof pages.content | typeof pages.publishedContent, id: string) =>
  sql`coalesce(${column} -> 'sections', '[]'::jsonb) @> ${JSON.stringify([{ globalId: id }])}::jsonb`;

/** A page tree holding a copy of the global section (anywhere in it). */
const usesGlobalNode = (column: typeof pages.content | typeof pages.publishedContent, id: string) =>
  sql`coalesce((${column} -> 'root')::text, '') like ${`%"globalId": "${id}"%`}`;

export async function listGlobalSections(tx: UserTx, subAccountId: string): Promise<GlobalSection[]> {
  const rows = await tx
    .select({
      id: globalSections.id,
      name: globalSections.name,
      section: globalSections.section,
      updatedAt: globalSections.updatedAt,
      // Written out: inside the subquery, drizzle's bare column names would resolve to the pages table.
      pageCount: sql<number>`(select count(*)::int from public.pages p where p.sub_account_id = global_sections.sub_account_id
        and coalesce(p.content -> 'sections', '[]'::jsonb) @> jsonb_build_array(jsonb_build_object('globalId', global_sections.id::text)))`,
    })
    .from(globalSections)
    .where(and(eq(globalSections.subAccountId, subAccountId), eq(globalSections.kind, "global")))
    .orderBy(asc(globalSections.name), asc(globalSections.createdAt));
  return rows.flatMap((r) => {
    const parsed = sectionSchema.safeParse(r.section);
    if (!parsed.success) return [];
    // The background goes with the global section (the section schema alone would drop it).
    const tone = (r.section as { tone?: unknown }).tone;
    const section = (SECTION_TONES as readonly unknown[]).includes(tone) ? ({ ...parsed.data, tone } as unknown as Section) : parsed.data;
    return [{ id: r.id, name: r.name, type: parsed.data.type, label: SECTION_LABELS[parsed.data.type], section, pageCount: Number(r.pageCount), updatedAt: r.updatedAt }];
  });
}

/** Saves one of a page's sections as a global section and links the page's copy to it. Returns its id. */
export async function createGlobalSection(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  pageId: string,
  sectionId: string,
  name: string,
): Promise<string> {
  const label = nameInput.parse(name);
  const [page] = await tx.select({ content: pages.content }).from(pages).where(and(eq(pages.subAccountId, scope.subAccountId), eq(pages.id, pageId)));
  if (!page) throw new UserFacingError("That page no longer exists.");
  const sections = ((page.content as { sections?: StoredSection[] }).sections ?? []) as StoredSection[];
  const s = sections.find((x) => x.id === sectionId);
  if (!s) throw new UserFacingError("Save the page first, then make the section global.");
  if (s.globalId) throw new UserFacingError("This section is already a global section.");
  try {
    const [row] = await tx
      .insert(globalSections)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, name: label, section: body(s), createdBy: scope.userId })
      .returning({ id: globalSections.id });
    const next = sections.map((x) => (x.id === sectionId ? { ...x, globalId: row!.id } : x));
    await tx
      .update(pages)
      .set({ content: sql`jsonb_set(${pages.content}, '{sections}', ${JSON.stringify(next)}::jsonb)` })
      .where(and(eq(pages.subAccountId, scope.subAccountId), eq(pages.id, pageId)));
    return row!.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You don't have access to pages here.");
    throw error;
  }
}

export async function renameGlobalSection(tx: UserTx, subAccountId: string, id: string, name: string): Promise<void> {
  if (!uuid.safeParse(id).success) throw new UserFacingError("That global section no longer exists.");
  const rows = await tx
    .update(globalSections)
    .set({ name: nameInput.parse(name) })
    .where(and(eq(globalSections.subAccountId, subAccountId), eq(globalSections.kind, "global"), eq(globalSections.id, id)))
    .returning({ id: globalSections.id });
  if (!rows.length) throw new UserFacingError("That global section no longer exists.");
}

/** Deletes a global section. Pages keep their copies (draft and live), now their own. Returns how many pages used it. */
export async function deleteGlobalSection(tx: UserTx, subAccountId: string, id: string): Promise<number> {
  if (!uuid.safeParse(id).success) throw new UserFacingError("That global section no longer exists.");
  const rows = await tx
    .delete(globalSections)
    .where(and(eq(globalSections.subAccountId, subAccountId), eq(globalSections.kind, "global"), eq(globalSections.id, id)))
    .returning({ id: globalSections.id });
  if (!rows.length) throw new UserFacingError("That global section no longer exists.");
  const using = await tx
    .select({ id: pages.id, content: pages.content, publishedContent: pages.publishedContent })
    .from(pages)
    .where(
      and(
        eq(pages.subAccountId, subAccountId),
        or(usesGlobal(pages.content, id), usesGlobal(pages.publishedContent, id), usesGlobalNode(pages.content, id), usesGlobalNode(pages.publishedContent, id)),
      ),
    );
  const strip = (c: unknown) => {
    const content = c as { sections?: StoredSection[]; root?: PageNode[] } | null;
    let hit = false;
    // A page tree: its copies (the builder's own parts, or blocks) are unlinked; the sections index follows.
    if (content?.root) {
      const root = structuredClone(content.root);
      walkTree(root, (n) => {
        if (n.globalId !== id) return;
        delete n.globalId;
        hit = true;
      });
      return hit ? { ...content, root, sections: sectionsOf(root) } : null;
    }
    if (!content?.sections?.some((s) => s.globalId === id)) return null;
    return { ...content, sections: content.sections.map((s) => (s.globalId === id ? ({ ...body(s), id: s.id, ...(s.hideOn ? { hideOn: s.hideOn } : {}) } as StoredSection) : s)) };
  };
  let count = 0;
  for (const p of using) {
    const draft = strip(p.content);
    const live = strip(p.publishedContent);
    if (draft) count++;
    if (!draft && !live) continue;
    await tx
      .update(pages)
      .set({ ...(draft ? { content: draft as Record<string, unknown> } : {}), ...(live ? { publishedContent: live as Record<string, unknown> } : {}) })
      .where(eq(pages.id, p.id));
  }
  return count;
}

/**
 * Keeps global sections and the pages using them in step, after a page's draft was saved (savePageContent) or
 * published (publishPage). Returns the content the page should hold.
 *
 * - `edited`: the global sections the person changed on this page in the editor. Their copy becomes the global
 *   section, and the drafts of the other pages using it change too. When `edited` is left out (the AI connector,
 *   which sends the whole page), every copy that differs from its global section counts as changed.
 * - Copies the person didn't change are put back to the global section as it is now, so an editor that was open while
 *   someone changed it on another page doesn't undo that change.
 * - `publish`: also puts this page's global sections on the live version of the other published pages using them.
 * Links to global sections that aren't in this account (pages copied from a template) are left as they are.
 */
export async function syncGlobalSections(
  tx: UserTx,
  subAccountId: string,
  pageId: string,
  sections: StoredSection[],
  opts: { edited?: string[]; publish?: boolean } = {},
): Promise<{ sections: StoredSection[]; changed: boolean }> {
  const ids = [...new Set(sections.map((s) => s.globalId).filter((g): g is string => !!g && uuid.safeParse(g).success))];
  if (!ids.length) return { sections, changed: false };
  const rows = await tx.select({ id: globalSections.id, section: globalSections.section }).from(globalSections).where(and(eq(globalSections.subAccountId, subAccountId), eq(globalSections.kind, "global"), inArray(globalSections.id, ids)));
  const current = new Map(rows.map((r) => [r.id, r.section as Record<string, unknown>]));
  const edited = opts.edited ? new Set(opts.edited) : null;
  const updated = new Map<string, Record<string, unknown>>();
  // An edit on this page wins (the first copy, if the page has the section twice).
  for (const s of sections) {
    const g = s.globalId;
    if (!g || !current.has(g) || updated.has(g)) continue;
    if (edited && !edited.has(g)) continue;
    if (!same(body(s), current.get(g))) updated.set(g, body(s));
  }
  for (const [g, section] of updated) {
    await tx.update(globalSections).set({ section }).where(and(eq(globalSections.subAccountId, subAccountId), eq(globalSections.id, g)));
    current.set(g, section);
  }
  let changed = false;
  const next = sections.map((s) => {
    const g = s.globalId;
    if (!g || !current.has(g)) return s;
    const want = current.get(g)!;
    if (same(body(s), want)) return s;
    changed = true;
    return copyOf(want, s);
  });

  // Other pages: drafts get the changed global sections; with publish, live versions get all of this page's.
  const toDrafts = [...updated.keys()];
  const toLive = opts.publish ? [...current.keys()] : [];
  const wanted = [...new Set([...toDrafts, ...toLive])];
  if (wanted.length) {
    const others = await tx
      .select({ id: pages.id, content: pages.content, publishedContent: pages.publishedContent })
      .from(pages)
      .where(
        and(
          eq(pages.subAccountId, subAccountId),
          ne(pages.id, pageId),
          or(...toDrafts.map((g) => usesGlobal(pages.content, g)), ...toLive.map((g) => usesGlobal(pages.publishedContent, g))),
        ),
      );
    const apply = (c: unknown, which: string[]) => {
      const content = c as { sections?: StoredSection[] } | null;
      if (!content?.sections || !which.length) return null;
      let hit = false;
      const out = content.sections.map((s) => {
        if (!s.globalId || !which.includes(s.globalId) || same(body(s), current.get(s.globalId))) return s;
        hit = true;
        return copyOf(current.get(s.globalId)!, s);
      });
      return hit ? { ...content, sections: out } : null;
    };
    for (const p of others) {
      const draft = apply(p.content, toDrafts);
      const live = p.publishedContent ? apply(p.publishedContent, toLive) : null;
      if (!draft && !live) continue;
      await tx
        .update(pages)
        .set({ ...(draft ? { content: draft as Record<string, unknown> } : {}), ...(live ? { publishedContent: live as Record<string, unknown> } : {}) })
        .where(eq(pages.id, p.id));
    }
  }
  return { sections: next, changed };
}

/*
 * Saved sections (docs/FUNNELS.md "Saved sections"): rows of kind "template". Any part of a page-tree page (a section,
 * row, column, element or ready-made block) saved under a name to copy onto pages. A copy is the page's own (new ids,
 * no link), so nothing syncs. Renamed and deleted like global sections.
 */

export type SectionTemplate = { id: string; name: string; type: string; label: string; node: PageNode; updatedAt: Date };

/** A part of a page as a template holds it: checked like a page's tree, without links to global sections. */
export function templateNode(input: unknown): PageNode {
  if (!input || typeof input !== "object" || typeof (input as { type?: unknown }).type !== "string") throw new UserFacingError("That part of the page can't be saved.");
  const fresh = createNode(input as PageNode, { freshIds: true });
  walkTree([fresh], (n) => void delete n.globalId);
  const { root, issues } = parseTreeNodes([sectionAround(fresh)]);
  let found: PageNode | undefined;
  walkTree(root, (n) => void (n.id === fresh.id && (found = n)));
  if (!found || issues.length) throw new UserFacingError(issues[0] ?? "That part of the page can't be saved.");
  return found;
}

export async function listSectionTemplates(tx: UserTx, subAccountId: string): Promise<SectionTemplate[]> {
  const rows = await tx
    .select({ id: globalSections.id, name: globalSections.name, section: globalSections.section, updatedAt: globalSections.updatedAt })
    .from(globalSections)
    .where(and(eq(globalSections.subAccountId, subAccountId), eq(globalSections.kind, "template")))
    .orderBy(asc(globalSections.name), asc(globalSections.createdAt));
  return rows.flatMap((r) => {
    try {
      const node = templateNode(r.section);
      return [{ id: r.id, name: r.name, type: node.type, label: nodeLabel(node), node, updatedAt: r.updatedAt }];
    } catch {
      return [];
    }
  });
}

/** Saves a part of a page as a template. Returns it. */
export async function saveSectionTemplate(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  name: string,
  node: unknown,
): Promise<SectionTemplate> {
  const label = nameInput.parse(name);
  const clean = templateNode(node);
  if (JSON.stringify(clean).length > 190_000) throw new UserFacingError("That part of the page is too big to save.");
  try {
    const [row] = await tx
      .insert(globalSections)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, kind: "template", name: label, section: clean as unknown as Record<string, unknown>, createdBy: scope.userId })
      .returning({ id: globalSections.id, updatedAt: globalSections.updatedAt });
    return { id: row!.id, name: label, type: clean.type, label: nodeLabel(clean), node: clean, updatedAt: row!.updatedAt };
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You don't have access to pages here.");
    throw error;
  }
}

/** A template's node with new ids, ready to insert on a page. */
export async function sectionTemplateCopy(tx: UserTx, subAccountId: string, id: string): Promise<PageNode> {
  if (!uuid.safeParse(id).success) throw new UserFacingError("That saved section no longer exists.");
  const [row] = await tx
    .select({ section: globalSections.section })
    .from(globalSections)
    .where(and(eq(globalSections.subAccountId, subAccountId), eq(globalSections.kind, "template"), eq(globalSections.id, id)));
  if (!row) throw new UserFacingError("That saved section no longer exists.");
  return createNode(templateNode(row.section), { freshIds: true });
}

/** Renames a saved section (template). */
export async function renameSectionTemplate(tx: UserTx, subAccountId: string, id: string, name: string): Promise<void> {
  if (!uuid.safeParse(id).success) throw new UserFacingError("That saved section no longer exists.");
  const rows = await tx
    .update(globalSections)
    .set({ name: nameInput.parse(name) })
    .where(and(eq(globalSections.subAccountId, subAccountId), eq(globalSections.kind, "template"), eq(globalSections.id, id)))
    .returning({ id: globalSections.id });
  if (!rows.length) throw new UserFacingError("That saved section no longer exists.");
}

/** Deletes a saved section (template). Pages that used it keep their copies: they were never linked. */
export async function deleteSectionTemplate(tx: UserTx, subAccountId: string, id: string): Promise<void> {
  if (!uuid.safeParse(id).success) throw new UserFacingError("That saved section no longer exists.");
  const rows = await tx
    .delete(globalSections)
    .where(and(eq(globalSections.subAccountId, subAccountId), eq(globalSections.kind, "template"), eq(globalSections.id, id)))
    .returning({ id: globalSections.id });
  if (!rows.length) throw new UserFacingError("That saved section no longer exists.");
}

/*
 * Global sections made from the page builder's own parts (docs/FUNNELS.md "Saved sections"): a section, row, column or
 * element (not a ready-made block, which is a global section as above) kept as the node itself in a `kind = 'global'`
 * row (its native `type` tells it from a block's).
 * Each page holds a copy in its tree with `globalId` and its own node ids; copies are compared without ids, and a copy
 * brought up to date keeps its ids where the parts line up. Name, visibility per device and id stay the page's own.
 */

export type GlobalNode = { id: string; name: string; type: string; label: string; node: PageNode; pageCount: number; updatedAt: Date };

/** The node a tree global section holds (a native type), or null for a block global section or a row that can't be read. */
function storedNode(section: unknown): PageNode | null {
  const type = (section as { type?: unknown } | null)?.type;
  if (typeof type !== "string" || !isNativeType(type)) return null;
  try {
    return templateNode(section);
  } catch {
    return null;
  }
}

/** The account's global sections made from the builder's own parts (the block ones are listGlobalSections). */
export async function listGlobalNodes(tx: UserTx, subAccountId: string): Promise<GlobalNode[]> {
  const rows = await tx
    .select({
      id: globalSections.id,
      name: globalSections.name,
      section: globalSections.section,
      updatedAt: globalSections.updatedAt,
      pageCount: sql<number>`(select count(*)::int from public.pages p where p.sub_account_id = global_sections.sub_account_id
        and coalesce((p.content -> 'root')::text, '') like '%"globalId": "' || global_sections.id::text || '"%')`,
    })
    .from(globalSections)
    .where(and(eq(globalSections.subAccountId, subAccountId), eq(globalSections.kind, "global"), inArray(sql`${globalSections.section} ->> 'type'`, [...LAYOUT_TYPES, ...ELEMENT_TYPES])))
    .orderBy(asc(globalSections.name), asc(globalSections.createdAt));
  return rows.flatMap((r) => {
    const node = storedNode(r.section);
    return node ? [{ id: r.id, name: r.name, type: node.type, label: nodeLabel(node), node, pageCount: Number(r.pageCount), updatedAt: r.updatedAt }] : [];
  });
}

/**
 * Makes one part of a page-tree page (a section, row, column or element; `createGlobalSection` for ready-made blocks)
 * a global section and links the page's copy to it. Returns its id.
 */
export async function createGlobalNode(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, pageId: string, nodeId: string, name: string): Promise<string> {
  const label = nameInput.parse(name);
  const [page] = await tx.select({ content: pages.content }).from(pages).where(and(eq(pages.subAccountId, scope.subAccountId), eq(pages.id, pageId)));
  if (!page) throw new UserFacingError("That page no longer exists.");
  const content = parsePageContent(page.content);
  if (content.version !== 2 || !content.root) throw new UserFacingError("Open the page in the page builder first, then make the part global.");
  const root = structuredClone(content.root);
  const found = locateNode(root, nodeId);
  if (!found) throw new UserFacingError("Save the page first, then make the part global.");
  if (found.ancestors.some((a) => a.globalId)) throw new UserFacingError("This is already part of a global section.");
  if (isBlockType(found.node.type)) return createGlobalSection(tx, scope, pageId, nodeId, name);
  if (found.node.globalId) throw new UserFacingError("This is already part of a global section.");
  // Global sections inside it become this one's own parts.
  walkTree([found.node], (n) => void delete n.globalId);
  const node = templateNode(found.node);
  if (JSON.stringify(node).length > 190_000) throw new UserFacingError("That part of the page is too big to save.");
  try {
    const [row] = await tx
      .insert(globalSections)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, kind: "global", name: label, section: node as unknown as Record<string, unknown>, createdBy: scope.userId })
      .returning({ id: globalSections.id });
    found.node.globalId = row!.id;
    await tx
      .update(pages)
      .set({ content: sql`${pages.content} || ${JSON.stringify({ root, sections: sectionsOf(root) })}::jsonb` })
      .where(and(eq(pages.subAccountId, scope.subAccountId), eq(pages.id, pageId)));
    return row!.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You don't have access to pages here.");
    throw error;
  }
}

/** A tree with each copy of these global sections brought up to date; null when nothing changed. */
function refreshCopies(root: readonly PageNode[], current: Map<string, PageNode>, which?: readonly string[]): PageNode[] | null {
  let hit = false;
  const walk = (nodes: readonly PageNode[]): PageNode[] =>
    nodes.map((n) => {
      const g = n.globalId && !isBlockType(n.type) ? current.get(n.globalId) : undefined;
      if (g && (!which || which.includes(n.globalId!))) {
        if (same(copyBody(n), copyBody(g))) return n;
        hit = true;
        return copyFrom(g, n);
      }
      return n.children ? { ...n, children: walk(n.children) } : n;
    });
  const next = walk(root);
  return hit ? next : null;
}

/**
 * syncGlobalSections for the page builder's own parts: after a page-tree page's draft was saved or published, its copies
 * that were edited (`edited`; all differing ones when left out) become the global section and go to the other pages'
 * drafts; the rest are brought up to date; with `publish`, the live versions of the other published pages get them.
 */
export async function syncGlobalNodes(
  tx: UserTx,
  subAccountId: string,
  pageId: string,
  root: PageNode[],
  opts: { edited?: string[]; publish?: boolean } = {},
): Promise<{ root: PageNode[]; changed: boolean }> {
  const copies = globalCopies(root);
  const ids = [...new Set(copies.map((n) => n.globalId!).filter((g) => uuid.safeParse(g).success))];
  if (!ids.length) return { root, changed: false };
  const rows = await tx
    .select({ id: globalSections.id, section: globalSections.section })
    .from(globalSections)
    .where(and(eq(globalSections.subAccountId, subAccountId), eq(globalSections.kind, "global"), inArray(globalSections.id, ids)));
  const current = new Map<string, PageNode>();
  for (const r of rows) {
    const n = storedNode(r.section);
    if (n) current.set(r.id, n);
  }
  const edited = opts.edited ? new Set(opts.edited) : null;
  const updated = new Set<string>();
  for (const c of copies) {
    const g = c.globalId!;
    if (!current.has(g) || updated.has(g) || (edited && !edited.has(g))) continue;
    if (same(copyBody(c), copyBody(current.get(g)!))) continue;
    let node: PageNode;
    try {
      node = templateNode(c);
    } catch {
      continue;
    }
    delete node.name;
    delete node.hidden;
    await tx
      .update(globalSections)
      .set({ section: node as unknown as Record<string, unknown> })
      .where(and(eq(globalSections.subAccountId, subAccountId), eq(globalSections.id, g)));
    current.set(g, node);
    updated.add(g);
  }
  const next = refreshCopies(root, current);

  const toDrafts = [...updated];
  const toLive = opts.publish ? [...current.keys()] : [];
  if (toDrafts.length || toLive.length) {
    const others = await tx
      .select({ id: pages.id, content: pages.content, publishedContent: pages.publishedContent })
      .from(pages)
      .where(
        and(
          eq(pages.subAccountId, subAccountId),
          ne(pages.id, pageId),
          or(...toDrafts.map((g) => usesGlobalNode(pages.content, g)), ...toLive.map((g) => usesGlobalNode(pages.publishedContent, g))),
        ),
      );
    const apply = (c: unknown, which: string[]) => {
      const content = c as { root?: PageNode[] } | null;
      if (!content?.root || !which.length) return null;
      const r = refreshCopies(content.root, current, which);
      return r ? { ...content, root: r, sections: sectionsOf(r) } : null;
    };
    for (const p of others) {
      const draft = apply(p.content, toDrafts);
      const live = p.publishedContent ? apply(p.publishedContent, toLive) : null;
      if (!draft && !live) continue;
      await tx
        .update(pages)
        .set({ ...(draft ? { content: draft as Record<string, unknown> } : {}), ...(live ? { publishedContent: live as Record<string, unknown> } : {}) })
        .where(eq(pages.id, p.id));
    }
  }
  return { root: next ?? root, changed: !!next };
}

/** A new copy of a global section made from the builder's own parts, linked to it (new ids), to add to a page. */
export async function globalNodeCopy(tx: UserTx, subAccountId: string, id: string): Promise<PageNode> {
  if (!uuid.safeParse(id).success) throw new UserFacingError("No global section with that id (see list_global_sections).");
  const [row] = await tx
    .select({ section: globalSections.section })
    .from(globalSections)
    .where(and(eq(globalSections.subAccountId, subAccountId), eq(globalSections.kind, "global"), eq(globalSections.id, id)));
  const node = row ? storedNode(row.section) : null;
  if (!node) throw new UserFacingError("No global section with that id (see list_global_sections). Global sections made from ready-made blocks go in with update_section's global_section_id.");
  return { ...createNode(node, { freshIds: true }), globalId: id };
}
