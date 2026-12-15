// The page builder's drag and drop and clipboard on the page tree (docs/FUNNELS.md "Page builder"). Pure functions
// over @asr/core's tree ops, so they can be tested without a browser.

import { catalogItem } from "@asr/core/page-tree/catalog";
import { canContain, createFromCatalog, createNode, findNode, insertNode, locateNode, moveNodes, removeNode, topmostIds } from "@asr/core/page-tree/ops";
import type { PageNode } from "@asr/core/page-tree/types";

/**
 * What is being dragged: a new element from the library, a saved section, or a node already on the page (`ids`: the
 * whole selection when several parts are selected; `id` is the one grabbed).
 */
export type DragItem =
  | { kind: "new"; key: string; type: string; label: string }
  | { kind: "node"; node: PageNode; label: string }
  | { kind: "move"; id: string; type: string; label: string; ids?: string[] };

/** Where a drop lands: under `parentId` (null: the top of the page) at `index` among its children. */
export type DropTarget = { parentId: string | null; index: number };

export function dragItemFor(key: string): DragItem | null {
  const item = catalogItem(key);
  if (!item) return null;
  return { kind: "new", key, type: item.template().type, label: item.label };
}

export const dragType = (item: DragItem) => (item.kind === "node" ? item.node.type : item.type);

/**
 * Whether a node of `type` can be dropped under a parent of `parentType` (null: the top of the page). More than
 * canContain: an element at the top of the page gets a section around it, and one in a row gets a column.
 */
export function accepts(parentType: string | null, type: string): boolean {
  if (canContain(parentType, type)) return true;
  if (parentType === null) return true;
  if (parentType === "row") return canContain("column", type);
  return false;
}

/** Whether `id` is `ancestorId` or inside it. */
export function isWithin(root: PageNode[], id: string, ancestorId: string): boolean {
  if (id === ancestorId) return true;
  const ancestor = findNode(root, ancestorId);
  return !!ancestor?.children && !!locateNode(ancestor.children, id);
}

/**
 * Drops an item: inserts the new node, or moves the existing one (a section, row or column is put around it when
 * the place needs one). Returns the new tree and the id of the node to select, or null when nothing changes.
 */
export function dropItem(root: PageNode[], item: DragItem, target: DropTarget): { root: PageNode[]; id: string } | null {
  // Columns dropped into the empty single column of a new section take that row's place (Section → 2 columns).
  const parent = target.parentId ? locateNode(root, target.parentId) : null;
  if (dragType(item) === "row" && parent?.node.type === "column" && !parent.node.children?.length && parent.parent?.type === "row" && parent.parent.children?.length === 1 && !(item.kind === "move" && item.id === parent.parent.id)) {
    const row = locateNode(root, parent.parent.id)!;
    root = removeNode(root, row.node.id);
    target = { parentId: row.parent?.id ?? null, index: row.index };
  }
  if (item.kind === "new") {
    const node = createFromCatalog(item.key);
    return insertNode(root, { parentId: target.parentId, index: target.index, node });
  }
  if (item.kind === "node") {
    const node = createNode(item.node, { freshIds: true });
    return insertNode(root, { parentId: target.parentId, index: target.index, node });
  }
  if (item.kind === "move" && item.ids && item.ids.length > 1) return dropGroup(root, item.ids, item.id, target);
  const found = locateNode(root, item.id);
  if (!found) return null;
  if (target.parentId !== null && isWithin(root, target.parentId, item.id)) return null;
  let index = target.index;
  const sameParent = (found.parent?.id ?? null) === target.parentId;
  if (sameParent && found.index < index) index -= 1;
  if (sameParent && index === found.index) return null;
  const without = removeNode(root, item.id);
  return insertNode(without, { parentId: target.parentId, index, node: found.node });
}

/**
 * Drops several selected parts together at the target, in page order (an element at the top of the page or in a row
 * gets a section or column, as one dropped alone does). The target's index counts them where they are now.
 */
function dropGroup(root: PageNode[], ids: string[], grabbed: string, target: DropTarget): { root: PageNode[]; id: string } | null {
  const top = topmostIds(root, ids);
  if (!top.length) return null;
  if (target.parentId !== null && top.some((id) => isWithin(root, target.parentId!, id))) return null;
  const list = target.parentId === null ? root : (findNode(root, target.parentId)?.children ?? []);
  const before = list.slice(0, target.index).filter((n) => top.includes(n.id)).length;
  const next = moveNodes(root, top, { parentId: target.parentId, index: target.index - before }, { wrap: true });
  return { root: next, id: grabbed };
}

/**
 * Pastes a copied node after the selected one (or into it, when it's a container that takes it), with fresh ids. A
 * copy isn't linked to a global section unless `keepGlobal` (a global section added from Saved).
 */
export function pasteNode(root: PageNode[], copied: PageNode, selectedId: string | null, opts: { keepGlobal?: boolean } = {}): { root: PageNode[]; id: string } {
  const node = createNode(copied, { freshIds: true });
  if (!opts.keepGlobal) delete node.globalId;
  const found = selectedId ? locateNode(root, selectedId) : null;
  if (!found) return insertNode(root, { parentId: null, node });
  if (found.node.children && canContain(found.node.type, node.type)) return insertNode(root, { parentId: found.node.id, node });
  const parentType = found.parent?.type ?? null;
  if (accepts(parentType, node.type)) return insertNode(root, { parentId: found.parent?.id ?? null, index: found.index + 1, node });
  // Climb until a place takes it (the top of the page always does).
  const top = found.ancestors[0] ?? found.node;
  return insertNode(root, { parentId: null, index: root.findIndex((n) => n.id === top.id) + 1, node });
}

/** The node's path from the top of the page (for the breadcrumb), itself last. */
export function pathTo(root: PageNode[], id: string): PageNode[] {
  const found = locateNode(root, id);
  return found ? [...found.ancestors, found.node] : [];
}
