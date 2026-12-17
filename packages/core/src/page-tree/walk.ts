// Pure helpers over the page tree (no zod: the browser's renderer and editor import them).

import type { StoredSection } from "../page-schema";
import { ELEMENT_TYPES, LAYOUT_TYPES, type Device, type NodeProps, type PageNode } from "./types";

const NATIVE = new Set<string>([...LAYOUT_TYPES, ...ELEMENT_TYPES]);

/** A native node (layout or element); anything else is a block (a v1 section type). */
export const isNativeType = (type: string) => NATIVE.has(type);
export const isBlockType = (type: string) => !NATIVE.has(type);
const LAYOUT = new Set<string>(LAYOUT_TYPES);
export const isLayoutType = (type: string) => LAYOUT.has(type);

/** A CSS-safe class for a node id (ids are letters, digits, - and _): the tree's style sheet addresses nodes by it. */
/** An https link to an .mp4 or .webm file, as the schema allows. */
export const bgVideo = (v: unknown): string | null => (typeof v === "string" && /^https:\/\/[^\s"'<>`]+\.(mp4|webm)(\?[^\s"'<>`]*)?$/i.test(v) ? v : null);

export const nodeClass = (id: string) => `n-${id.replace(/[^A-Za-z0-9_-]/g, "")}`;

/** Calls fn for every node, depth first in page order, with its parent (null at the root) and depth (0 at the root). */
export function walkTree(root: readonly PageNode[], fn: (node: PageNode, parent: PageNode | null, depth: number) => void | false): void {
  const visit = (nodes: readonly PageNode[], parent: PageNode | null, depth: number): boolean => {
    for (const n of nodes) {
      if (fn(n, parent, depth) === false) return false;
      if (n.children?.length && !visit(n.children, n, depth + 1)) return false;
    }
    return true;
  };
  visit(root, null, 0);
}

export function countNodes(root: readonly PageNode[]): number {
  let n = 0;
  walkTree(root, () => void n++);
  return n;
}

/** The node with this id, its parent's children list and its index in it, and its ancestors (outermost first). */
export function locateNode(root: PageNode[], id: string): { node: PageNode; siblings: PageNode[]; index: number; parent: PageNode | null; ancestors: PageNode[] } | null {
  const find = (nodes: PageNode[], parent: PageNode | null, ancestors: PageNode[]): ReturnType<typeof locateNode> => {
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]!;
      if (n.id === id) return { node: n, siblings: nodes, index: i, parent, ancestors };
      if (n.children?.length) {
        const r = find(n.children, n, [...ancestors, n]);
        if (r) return r;
      }
    }
    return null;
  };
  return find(root, null, []);
}

export const findNode = (root: PageNode[], id: string): PageNode | null => locateNode(root, id)?.node ?? null;

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Props with changes on top: plain objects (style, attrs) merge key by key, anything else replaces. */
export function mergeProps(base: NodeProps, over: NodeProps | undefined): NodeProps {
  if (!over) return base;
  const out: NodeProps = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) continue;
    out[k] = isPlainObject(v) && isPlainObject(base[k]) ? { ...(base[k] as Record<string, unknown>), ...v } : v;
  }
  return out;
}

/** A node's props as a device shows them: desktop, then tablet's changes, then the phone's. */
export function resolveProps(node: Pick<PageNode, "props" | "responsive">, device: Device): NodeProps {
  if (device === "desktop" || !node.responsive) return node.props;
  const tablet = mergeProps(node.props, node.responsive.tablet);
  return device === "tablet" ? tablet : mergeProps(tablet, node.responsive.mobile);
}

/** What `over` changes compared with `base` (the same rule as mergeProps, the other way). */
export function diffProps(base: NodeProps, over: NodeProps): NodeProps {
  const out: NodeProps = {};
  for (const [k, v] of Object.entries(over)) {
    const b = base[k];
    if (isPlainObject(v) && isPlainObject(b)) {
      const inner: Record<string, unknown> = {};
      for (const [ik, iv] of Object.entries(v)) if (JSON.stringify(iv) !== JSON.stringify(b[ik])) inner[ik] = iv;
      if (Object.keys(inner).length) out[k] = inner;
    } else if (JSON.stringify(v) !== JSON.stringify(b)) out[k] = v;
  }
  return out;
}

/**
 * "Hide until video unlocks" on a part (docs/FUNNELS.md "Hide until the video unlocks"), never on the locked video itself.
 * Works for a node and for a v1 section.
 */
export const isVslGated = (n: { type: string; hideUntilVideoUnlocks?: boolean }) => n.hideUntilVideoUnlocks === true && n.type !== "vsl_watch";

/** A gated part as the locked page has it: its id and type only (where it goes), never its props or children. */
export const vslGateMarker = (n: Pick<PageNode, "id" | "type">): PageNode => ({ id: n.id, type: n.type, props: {}, hideUntilVideoUnlocks: true });

/** Whether a node is a withheld part's marker (the locked page's) rather than the part itself. */
export const isVslGateMarker = (n: PageNode) => isVslGated(n) && Object.keys(n.props).length === 0 && !n.children?.length;

// ---- v1 sections <-> block nodes ----

const SECTION_EXTRAS = ["id", "type", "events", "globalId", "hideOn", "hideUntilVideoUnlocks", "tone"] as const;

/** v1 "hideOn" as per-device visibility: phones are < 768 px, "desktop" hid it from 768 px up. */
export function hiddenFromHideOn(hideOn: unknown): PageNode["hidden"] | undefined {
  if (hideOn === "mobile") return { mobile: true };
  if (hideOn === "desktop") return { tablet: true, desktop: true };
  return undefined;
}

export function hideOnFromHidden(hidden: PageNode["hidden"]): "mobile" | "desktop" | undefined {
  if (!hidden) return undefined;
  const { desktop = false, tablet = false, mobile = false } = hidden;
  if (mobile && !tablet && !desktop) return "mobile";
  if (!mobile && tablet && desktop) return "desktop";
  return undefined;
}

/** A v1 section as a block node (lossless: its fields become props; tone and events stay in props). */
export function nodeFromSection(section: StoredSection | (Record<string, unknown> & { id: string; type: string })): PageNode {
  const s = section as Record<string, unknown>;
  const props: NodeProps = {};
  for (const [k, v] of Object.entries(s)) if (!(SECTION_EXTRAS as readonly string[]).includes(k)) props[k] = v;
  if (s.tone !== undefined) props.tone = s.tone;
  if (s.events !== undefined) props.events = s.events;
  const node: PageNode = { id: String(s.id), type: String(s.type), props };
  const hidden = hiddenFromHideOn(s.hideOn);
  if (hidden) node.hidden = hidden;
  if (s.hideUntilVideoUnlocks === true) node.hideUntilVideoUnlocks = true;
  if (typeof s.globalId === "string") node.globalId = s.globalId;
  return node;
}

/** A block node as a v1 section (the derived `sections` list). */
export function sectionFromNode(node: PageNode): StoredSection {
  const { tone, events, ...fields } = node.props as Record<string, unknown>;
  const out: Record<string, unknown> = { ...fields, type: node.type, id: node.id };
  if (events !== undefined) out.events = events;
  if (node.globalId) out.globalId = node.globalId;
  const hideOn = hideOnFromHidden(node.hidden);
  if (hideOn) out.hideOn = hideOn;
  if (node.hideUntilVideoUnlocks === true) out.hideUntilVideoUnlocks = true;
  if (tone !== undefined) out.tone = tone;
  return out as StoredSection;
}

/** Every block in the tree, in page order. */
export function blocksOf(root: readonly PageNode[]): PageNode[] {
  const out: PageNode[] = [];
  walkTree(root, (n) => void (isBlockType(n.type) && out.push(n)));
  return out;
}

/** The derived v1 `sections` of a tree. */
export const sectionsOf = (root: readonly PageNode[]): StoredSection[] => blocksOf(root).map(sectionFromNode);

/** A page that is only blocks at the root (what every v1 page upgrades to). */
export const isFlatBlockTree = (root: readonly PageNode[]) => root.every((n) => isBlockType(n.type));

/**
 * Applies changes made to the derived `sections` (by a v1 editor or MCP tool) back to the tree: changed fields update
 * their block, sections left out remove their block, and new ones are added at the root after the section before them.
 * A page of blocks only also follows the new order.
 */
export function applySectionsToTree(root: PageNode[], sections: readonly StoredSection[]): PageNode[] {
  const wanted = new Map(sections.map((s) => [s.id, s]));
  const asNode = (s: StoredSection, old?: PageNode): PageNode => {
    const n = nodeFromSection(s);
    if (!old) return n;
    const out: PageNode = { ...old, props: n.props };
    if (n.globalId) out.globalId = n.globalId;
    else delete out.globalId;
    if (n.hideUntilVideoUnlocks) out.hideUntilVideoUnlocks = true;
    else delete out.hideUntilVideoUnlocks;
    if (hideOnFromHidden(old.hidden) !== (s.hideOn ?? undefined)) {
      if (n.hidden) out.hidden = n.hidden;
      else delete out.hidden;
    }
    return out;
  };
  if (isFlatBlockTree(root)) {
    const old = new Map(root.map((n) => [n.id, n]));
    return sections.map((s) => asNode(s, old.get(s.id)));
  }
  const seen = new Set<string>();
  const prune = (nodes: PageNode[]): PageNode[] =>
    nodes.flatMap((n) => {
      if (isBlockType(n.type)) {
        const s = wanted.get(n.id);
        if (!s) return [];
        seen.add(n.id);
        return [asNode(s, n)];
      }
      return [n.children ? { ...n, children: prune(n.children) } : n];
    });
  const next = prune(root);
  // New sections go after the root node holding the section before them (or at the top).
  sections.forEach((s, i) => {
    if (seen.has(s.id)) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const prev = sections[j]!.id;
      const idx = next.findIndex((n) => n.id === prev || (n.children && locateNode(n.children, prev)));
      if (idx >= 0) {
        at = idx + 1;
        break;
      }
    }
    next.splice(at, 0, nodeFromSection(s));
    seen.add(s.id);
  });
  return next;
}
