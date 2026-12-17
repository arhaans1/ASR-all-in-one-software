// Page tree operations (docs/FUNNELS.md "Page builder"): pure functions the editor, the AI builder and MCP share. Each
// returns a new tree and leaves the one given unchanged. Browser-safe. Problems throw TreeOpError, whose message is
// meant for people.

import { canContain, isTreeContent, parsePageContent, readPageContent, type PageContent } from "../page-schema";
import { catalogItem, type NodeTemplate } from "./catalog";
import { nodeCssProblem } from "./custom-css";
import { nodeStyleSchema } from "./native";
import { MAX_TREE_NODES, PANEL_GROUPS, type Device, type NodeProps, type PageNode } from "./types";
import { countNodes, findNode, isBlockType, isLayoutType, locateNode, mergeProps, nodeFromSection, walkTree } from "./walk";

export { findNode, locateNode, resolveProps, walkTree, blocksOf, sectionsOf, nodeFromSection, sectionFromNode, isBlockType, isNativeType, isLayoutType } from "./walk";
export { canContain };

export class TreeOpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TreeOpError";
  }
}

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
/** A new node id: 10 random letters and digits. */
export function newNodeId(): string {
  const bytes = new Uint8Array(10);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
}

const clone = <T,>(v: T): T => structuredClone(v);

/** A node as given by a person, an AI or a template: every part but the type optional. */
export type NodeInput = {
  id?: string;
  type: string;
  props?: NodeProps;
  children?: NodeInput[];
  responsive?: PageNode["responsive"];
  hidden?: PageNode["hidden"];
  hideUntilVideoUnlocks?: boolean;
  globalId?: string;
  name?: string;
};

/** A node (and its children) from a template or a partial node: missing ids are made, existing ones replaced when `freshIds`. */
export function createNode(input: NodeInput | NodeTemplate, opts: { freshIds?: boolean } = {}): PageNode {
  const make = (t: NodeInput): PageNode => {
    const n = t;
    const node: PageNode = { id: !opts.freshIds && n.id ? n.id : newNodeId(), type: n.type, props: clone(n.props ?? {}) };
    if (n.responsive) node.responsive = clone(n.responsive);
    if (n.hidden) node.hidden = clone(n.hidden);
    if (n.hideUntilVideoUnlocks === true) node.hideUntilVideoUnlocks = true;
    if (n.globalId) node.globalId = n.globalId;
    if (n.name) node.name = n.name;
    if (isLayoutType(n.type)) node.children = (n.children ?? []).map(make);
    return node;
  };
  return make(input);
}

/** A node from the library (list_element_types' keys, e.g. "headline", "columns-2", "block:hero"). */
export function createFromCatalog(key: string): PageNode {
  const item = catalogItem(key);
  if (!item) throw new TreeOpError(`There's no element "${key}" in the library.`);
  return createNode(item.template(), { freshIds: true });
}

/** The node inside a new section (with a row and a column when it's an element). */
export function sectionAround(node: PageNode): PageNode {
  if (node.type === "section") return node;
  const column: PageNode = { id: newNodeId(), type: "column", props: {}, children: [] };
  const row: PageNode = { id: newNodeId(), type: "row", props: {}, children: [column] };
  if (node.type === "row") return { id: newNodeId(), type: "section", props: { style: { padding: [48, 0, 48, 0] } }, children: [node] };
  if (node.type === "tab" || node.type === "accordion_item") {
    column.children = [{ id: newNodeId(), type: node.type === "tab" ? "tab_group" : "accordion", props: {}, children: [node] }];
    return { id: newNodeId(), type: "section", props: { style: { padding: [48, 0, 48, 0] } }, children: [row] };
  }
  if (node.type === "column") {
    row.children = [node];
    return { id: newNodeId(), type: "section", props: { style: { padding: [48, 0, 48, 0] } }, children: [row] };
  }
  column.children = [node];
  return { id: newNodeId(), type: "section", props: { style: { padding: [48, 0, 48, 0] } }, children: [row] };
}

function childrenOf(root: PageNode[], parentId: string | null): { list: PageNode[]; parentType: string | null } {
  if (parentId === null) return { list: root, parentType: null };
  const parent = findNode(root, parentId);
  if (!parent) throw new TreeOpError(`There's no node "${parentId}" on the page.`);
  if (!isLayoutType(parent.type)) throw new TreeOpError(`A ${parent.type} can't hold other parts.`);
  parent.children ??= [];
  return { list: parent.children, parentType: parent.type };
}

/** A group (Tabs, Accordion) holds at most so many panels. */
function assertRoom(parentType: string | null, list: PageNode[]) {
  const group = parentType ? PANEL_GROUPS[parentType] : undefined;
  if (group && list.length >= group.max) throw new TreeOpError(`${group.label}.`);
}

function assertIdsFree(root: PageNode[], node: PageNode) {
  const used = new Set<string>();
  walkTree(root, (n) => void used.add(n.id));
  walkTree([node], (n) => {
    if (used.has(n.id)) throw new TreeOpError(`The id "${n.id}" is already used on the page.`);
    used.add(n.id);
  });
}

/**
 * Inserts a node under `parentId` (null: the top of the page) at `index` (default: the end). An element put at the
 * top of the page is wrapped in a section, row and column (`wrap: false` refuses instead).
 */
export function insertNode(root: PageNode[], input: { parentId: string | null; index?: number; node: PageNode; wrap?: boolean }): { root: PageNode[]; id: string } {
  const next = clone(root);
  let node = clone(input.node);
  const { list, parentType } = childrenOf(next, input.parentId);
  if (!canContain(parentType, node.type)) {
    if (parentType === null && input.wrap !== false) node = sectionAround(node);
    else if (parentType === "row" && node.type !== "column" && input.wrap !== false && canContain("column", node.type)) node = { id: newNodeId(), type: "column", props: {}, children: [node] };
    else if (parentType === "tab_group" && input.wrap !== false && canContain("tab", node.type)) node = { id: newNodeId(), type: "tab", props: { label: "New tab" }, children: [node] };
    else if (parentType === "accordion" && input.wrap !== false && canContain("accordion_item", node.type)) node = { id: newNodeId(), type: "accordion_item", props: { title: "New item" }, children: [node] };
    else throw new TreeOpError(`A ${node.type} can't go ${parentType ? `in a ${parentType}` : "at the top of the page"}.`);
  }
  assertRoom(parentType, list);
  assertIdsFree(next, node);
  if (countNodes(next) + countNodes([node]) > MAX_TREE_NODES) throw new TreeOpError(`A page can have at most ${MAX_TREE_NODES} parts.`);
  const at = input.index === undefined ? list.length : Math.max(0, Math.min(list.length, Math.trunc(input.index)));
  list.splice(at, 0, node);
  return { root: next, id: input.node.id };
}

/**
 * Changes a node's props. `patch` keys set values (style and attrs merge key by key); null removes a key. With
 * `device` "tablet" or "mobile" the change applies on that device only (and phones, for tablet). `replace` sets the
 * desktop props to `patch` exactly.
 */
export function updateNodeProps(root: PageNode[], id: string, patch: NodeProps, opts: { device?: Device; replace?: boolean } = {}): PageNode[] {
  const next = clone(root);
  const node = findNode(next, id);
  if (!node) throw new TreeOpError(`There's no node "${id}" on the page.`);
  const apply = (base: NodeProps): NodeProps => {
    const out = mergeProps(base, patch);
    // A headline's new plain text replaces its formatted version (docs/FUNNELS.md "Page builder").
    if (node.type === "heading" && "text" in patch && !("html" in patch)) delete out.html;
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete out[k];
      else if (v && typeof v === "object" && !Array.isArray(v)) {
        const inner = { ...(out[k] as Record<string, unknown>) };
        for (const [ik, iv] of Object.entries(v)) if (iv === null) delete inner[ik];
        out[k] = inner;
      }
    }
    return out;
  };
  if (!opts.device || opts.device === "desktop") node.props = opts.replace ? clone(patch) : apply(node.props);
  else {
    node.responsive ??= {};
    node.responsive[opts.device] = apply(node.responsive[opts.device] ?? {});
    if (!Object.keys(node.responsive[opts.device]!).length) delete node.responsive[opts.device];
    if (!Object.keys(node.responsive).length) delete node.responsive;
  }
  return next;
}

/** A part's look: its style, and each device's style change (the builder's Copy style / Paste style). */
export type NodeLook = { style?: Record<string, unknown>; tablet?: Record<string, unknown>; mobile?: Record<string, unknown> };

const styleOf = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length ? clone(v as Record<string, unknown>) : undefined;

/** A node's look, for Copy style. */
export function nodeLook(node: PageNode): NodeLook {
  const look: NodeLook = {};
  const style = styleOf(node.props.style);
  if (style) look.style = style;
  for (const d of ["tablet", "mobile"] as const) {
    const s = styleOf(node.responsive?.[d]?.style);
    if (s) look[d] = s;
  }
  return look;
}

/**
 * Paste style: the node takes another part's look. Its style and each device's style change become the copied ones
 * (none where the copy has none); its content and other settings stay. Style values that aren't valid are dropped.
 */
export function pasteNodeLook(root: PageNode[], id: string, look: NodeLook): PageNode[] {
  const next = clone(root);
  const node = findNode(next, id);
  if (!node) throw new TreeOpError(`There's no node "${id}" on the page.`);
  const valid = (v: unknown) => {
    const s = styleOf(v);
    if (!s) return undefined;
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(s)) if (k in nodeStyleSchema.shape && nodeStyleSchema.safeParse({ [k]: val }).success) out[k] = val;
    return Object.keys(out).length ? out : undefined;
  };
  const style = valid(look.style);
  if (style) node.props = { ...node.props, style };
  else {
    const rest = { ...node.props };
    delete rest.style;
    node.props = rest;
  }
  for (const d of ["tablet", "mobile"] as const) {
    const s = valid(look[d]);
    const over = { ...(node.responsive?.[d] ?? {}) };
    if (s) over.style = s;
    else delete over.style;
    if (Object.keys(over).length) (node.responsive ??= {})[d] = over;
    else if (node.responsive) delete node.responsive[d];
  }
  if (node.responsive && !Object.keys(node.responsive).length) delete node.responsive;
  return next;
}

/** Removes a device's change to one prop (or one style key: "style.fontSize"), so it shows the bigger screen's value again. */
export function clearNodeOverride(root: PageNode[], id: string, device: "tablet" | "mobile", key: string): PageNode[] {
  const next = clone(root);
  const node = findNode(next, id);
  const over = node?.responsive?.[device];
  if (!node || !over) return next;
  const [k, sub] = key.split(".");
  if (sub && over[k!] && typeof over[k!] === "object") {
    delete (over[k!] as Record<string, unknown>)[sub];
    if (!Object.keys(over[k!] as object).length) delete over[k!];
  } else delete over[k!];
  if (!Object.keys(over).length) delete node.responsive![device];
  if (!Object.keys(node.responsive!).length) delete node.responsive;
  return next;
}

/** Shows or hides a node on a device. */
export function setNodeHidden(root: PageNode[], id: string, device: Device, hidden: boolean): PageNode[] {
  const next = clone(root);
  const node = findNode(next, id);
  if (!node) throw new TreeOpError(`There's no node "${id}" on the page.`);
  const h = { ...node.hidden, [device]: hidden || undefined };
  for (const d of Object.keys(h) as Device[]) if (!h[d]) delete h[d];
  if (Object.keys(h).length) node.hidden = h;
  else delete node.hidden;
  return next;
}

/** "Hide until video unlocks" on or off for a node (docs/FUNNELS.md "Hide until the video unlocks"). */
export function setNodeGate(root: PageNode[], id: string, on: boolean): PageNode[] {
  const next = clone(root);
  const node = findNode(next, id);
  if (!node) throw new TreeOpError(`There's no node "${id}" on the page.`);
  if (on) node.hideUntilVideoUnlocks = true;
  else delete node.hideUntilVideoUnlocks;
  return next;
}

/** Names a node in Layers ("" goes back to its type). */
export function renameNode(root: PageNode[], id: string, name: string): PageNode[] {
  const next = clone(root);
  const node = findNode(next, id);
  if (!node) throw new TreeOpError(`There's no node "${id}" on the page.`);
  const clean = name.trim().slice(0, 80);
  if (clean) node.name = clean;
  else delete node.name;
  return next;
}

/**
 * Sets a part's own CSS (docs/FUNNELS.md "Element CSS"; "" removes it). Throws with the reason when it can't be used:
 * it loads nothing, stays under 5,000 characters and its braces balance (nodeCssProblem).
 */
export function setNodeCss(root: PageNode[], id: string, css: string): PageNode[] {
  const next = clone(root);
  const node = findNode(next, id);
  if (!node) throw new TreeOpError(`There's no node "${id}" on the page.`);
  const clean = css.trim();
  if (!clean) {
    delete node.css;
    return next;
  }
  const problem = nodeCssProblem(clean);
  if (problem) throw new TreeOpError(`That CSS can't be used: ${problem}.`);
  node.css = clean;
  return next;
}

/** Moves a node under `parentId` (null: the top of the page) to `index` among its new siblings (counted without it). */
export function moveNode(root: PageNode[], id: string, to: { parentId: string | null; index?: number }): PageNode[] {
  const next = clone(root);
  const found = locateNode(next, id);
  if (!found) throw new TreeOpError(`There's no node "${id}" on the page.`);
  if (to.parentId === id || (to.parentId && found.node.children && locateNode(found.node.children, to.parentId))) throw new TreeOpError("A part can't move inside itself.");
  const { list, parentType } = childrenOf(next, to.parentId);
  if (!canContain(parentType, found.node.type)) throw new TreeOpError(`A ${found.node.type} can't go ${parentType ? `in a ${parentType}` : "at the top of the page"}.`);
  if (found.siblings !== list) assertRoom(parentType, list);
  found.siblings.splice(found.index, 1);
  const at = to.index === undefined ? list.length : Math.max(0, Math.min(list.length, Math.trunc(to.index)));
  list.splice(at, 0, found.node);
  return next;
}

/** A copy of the node (new ids throughout, not linked to a global section) right after it. */
export function duplicateNode(root: PageNode[], id: string): { root: PageNode[]; id: string } {
  const next = clone(root);
  const found = locateNode(next, id);
  if (!found) throw new TreeOpError(`There's no node "${id}" on the page.`);
  assertRoom(found.parent?.type ?? null, found.siblings);
  const copy = createNode(found.node, { freshIds: true });
  delete copy.globalId;
  if (countNodes(next) + countNodes([copy]) > MAX_TREE_NODES) throw new TreeOpError(`A page can have at most ${MAX_TREE_NODES} parts.`);
  found.siblings.splice(found.index + 1, 0, copy);
  return { root: next, id: copy.id };
}

export function removeNode(root: PageNode[], id: string): PageNode[] {
  const next = clone(root);
  const found = locateNode(next, id);
  if (!found) throw new TreeOpError(`There's no node "${id}" on the page.`);
  found.siblings.splice(found.index, 1);
  return next;
}

/**
 * Of several selected parts, those not inside another selected part, in page order: deleting or duplicating a selection
 * acts on these (a part inside one already goes with it). Ids not on the page are left out.
 */
export function topmostIds(root: readonly PageNode[], ids: readonly string[]): string[] {
  const want = new Set(ids);
  const out: string[] = [];
  const visit = (nodes: readonly PageNode[], inside: boolean) => {
    for (const n of nodes) {
      const hit = want.has(n.id);
      if (hit && !inside) out.push(n.id);
      if (n.children?.length) visit(n.children, inside || hit);
    }
  };
  visit(root, false);
  return out;
}

/** Removes several parts at once (one change); a part inside another removed one goes with it. */
export function removeNodes(root: PageNode[], ids: readonly string[]): PageNode[] {
  const top = topmostIds(root, ids);
  if (!top.length) throw new TreeOpError("None of those parts are on the page.");
  return top.reduce((r, id) => removeNode(r, id), root);
}

/** Copies several parts at once, each right after itself; `ids` maps each copied part's id to its copy's. */
export function duplicateNodes(root: PageNode[], ids: readonly string[]): { root: PageNode[]; ids: Record<string, string> } {
  const top = topmostIds(root, ids);
  if (!top.length) throw new TreeOpError("None of those parts are on the page.");
  const map: Record<string, string> = {};
  let next = root;
  for (const id of top) {
    const res = duplicateNode(next, id);
    next = res.root;
    map[id] = res.id;
  }
  return { root: next, ids: map };
}

/**
 * Moves several parts together (the builder's selection), keeping their page order, into `parentId` (null: the top of
 * the page) at `index` among its other children (counted without the moved parts; default the end). A part inside
 * another moved one goes with it. `wrap`: an element put at the top of the page or in a row gets a section or column
 * around it, as a drop in the builder does (default: refused, like moveNode).
 */
export function moveNodes(root: PageNode[], ids: readonly string[], to: { parentId: string | null; index?: number }, opts: { wrap?: boolean } = {}): PageNode[] {
  const top = topmostIds(root, ids);
  if (!top.length) throw new TreeOpError("None of those parts are on the page.");
  const nodes = top.map((id) => findNode(root, id)!);
  if (to.parentId && nodes.some((n) => n.id === to.parentId || (n.children && locateNode(n.children, to.parentId!)))) throw new TreeOpError("A part can't move inside itself.");
  let next = removeNodes(root, top);
  let at = to.index === undefined ? childrenOf(next, to.parentId).list.length : Math.max(0, Math.trunc(to.index));
  for (const node of nodes) {
    next = insertNode(next, { parentId: to.parentId, index: at, node, wrap: opts.wrap === true }).root;
    at += 1;
  }
  return next;
}

/**
 * Moves selected parts one place up (-1) or down (1) among their neighbours, each in its own parent (the builder's
 * Alt+↑ / Alt+↓ with several selected). Selected neighbours move as a block; a part already first (or last) stays where
 * it is. A part inside another selected one goes with it. Null when none of them can move.
 */
export function nudgeNodes(root: PageNode[], ids: readonly string[], dir: -1 | 1): PageNode[] | null {
  const top = new Set(topmostIds(root, ids));
  if (!top.size) throw new TreeOpError("None of those parts are on the page.");
  const next = clone(root);
  let moved = false;
  const visit = (list: PageNode[]) => {
    for (let k = 0; k < list.length; k++) {
      const i = dir < 0 ? k : list.length - 1 - k;
      const j = i + dir;
      if (j < 0 || j >= list.length || !top.has(list[i]!.id) || top.has(list[j]!.id)) continue;
      [list[i], list[j]] = [list[j]!, list[i]!];
      moved = true;
    }
    for (const n of list) if (n.children && !top.has(n.id)) visit(n.children);
  };
  visit(next);
  return moved ? next : null;
}

/** Puts a top-level block or element in a new section (with a row and column), where it was. */
export function wrapInSection(root: PageNode[], id: string): { root: PageNode[]; id: string } {
  const next = clone(root);
  const found = locateNode(next, id);
  if (!found) throw new TreeOpError(`There's no node "${id}" on the page.`);
  if (found.node.type === "section") return { root: next, id };
  const section = sectionAround(found.node);
  if (found.parent === null) {
    found.siblings.splice(found.index, 1, section);
    return { root: next, id: section.id };
  }
  throw new TreeOpError("Only parts at the top of the page can be put in a new section.");
}

/**
 * Any stored page content as content v2 (lossless): v1 pages become a tree of their sections, one block each, and
 * look exactly as before. Content that doesn't match the schema keeps every readable part (readPageContent).
 */
export function readContentV2(value: unknown): PageContent & { version: 2; root: PageNode[] } {
  const { content } = readPageContent(value);
  if (content.version === 2 && content.root) return content as PageContent & { version: 2; root: PageNode[] };
  if (content.html !== undefined) throw new TreeOpError("That's a website (HTML) page: it has no page tree.");
  return { ...content, version: 2, root: content.sections.map((s) => nodeFromSection(s)) };
}

/** Content v2 checked as it will be stored, with `sections` derived from the tree. */
export function withTree(content: PageContent, root: PageNode[]): PageContent {
  const { sections: _old, ...rest } = content;
  return parsePageContent({ ...rest, version: 2, root });
}

export { isTreeContent };

// ---- Copies of global sections made from the builder's own parts (docs/FUNNELS.md "Saved sections") ----------------

/** JSON with sorted keys, to compare parts whatever order their keys are in. */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v);
}

/** What a copy shares with its global section: everything but ids, inner links, and the top's name and visibility. */
export function copyBody(n: PageNode, top = true): Record<string, unknown> {
  const { id: _id, globalId: _g, children, ...rest } = n;
  const out: Record<string, unknown> = { ...rest };
  if (top) {
    delete out.hidden;
    delete out.hideUntilVideoUnlocks;
    delete out.name;
  }
  if (children) out.children = children.map((c) => copyBody(c, false));
  return out;
}

/** Whether two copies (or a copy and its global section's node) hold the same content. */
export const sameCopy = (a: PageNode, b: PageNode) => stableJson(copyBody(a)) === stableJson(copyBody(b));

/** The global section's node as a page's copy: the copy's id, link, name and visibility, and its ids where the parts line up. */
export function copyFrom(global: PageNode, existing: PageNode): PageNode {
  const adopt = (g: PageNode, e: PageNode | undefined, top: boolean): PageNode => {
    const { globalId: _g, ...rest } = structuredClone(g);
    const out: PageNode = { ...rest, id: e?.id ?? newNodeId() };
    if (top) {
      delete out.hidden;
      delete out.hideUntilVideoUnlocks;
      delete out.name;
      if (e?.hidden) out.hidden = e.hidden;
      if (e?.hideUntilVideoUnlocks) out.hideUntilVideoUnlocks = true;
      if (e?.name) out.name = e.name;
      if (existing.globalId) out.globalId = existing.globalId;
    }
    if (g.children) out.children = g.children.map((c, i) => adopt(c, e?.children?.[i]?.type === c.type ? e.children[i] : undefined, false));
    return out;
  };
  return adopt(global, existing, true);
}

/** The copies of global sections made from the builder's own parts in a tree (not blocks), outermost only. */
export function globalCopies(root: readonly PageNode[]): PageNode[] {
  const out: PageNode[] = [];
  const visit = (nodes: readonly PageNode[]) => {
    for (const n of nodes) {
      if (n.globalId && !isBlockType(n.type)) out.push(n);
      else if (n.children) visit(n.children);
    }
  };
  visit(root);
  return out;
}

// ---- Telling whether a page changed elsewhere (docs/FUNNELS.md "The builder (editor)") ------------------------------

/**
 * A short fingerprint of a page's tree, to tell whether it changed since an editor read it. Copies of global sections
 * count only by where they are (their content follows the global section, changed from any page).
 */
export function treeStamp(root: readonly PageNode[]): string {
  const strip = (nodes: readonly PageNode[]): unknown[] =>
    nodes.map((n) => (n.globalId ? { id: n.id, type: n.type, globalId: n.globalId } : n.children ? { ...n, children: strip(n.children) } : n));
  const text = stableJson(strip(root));
  // cyrb53: two 32-bit halves, plenty to tell versions of one page apart.
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${text.length.toString(36)}-${(h2 >>> 0).toString(36)}${(h1 >>> 0).toString(36)}`;
}
