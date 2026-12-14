import type { UserTx } from "@asr/db";
import { nodeLabel } from "../page-tree/catalog";
import { getPageTree } from "../page-tree/server";
import type { PageNode } from "../page-tree/types";

/** Rows and columns only hold things: the path the person reads skips them ("Section › Headline"). */
const HOLDERS = new Set(["row", "column"]);

function pathTo(nodes: readonly PageNode[], id: string): PageNode[] | null {
  for (const n of nodes) {
    if (n.id === id) return [n];
    const below = n.children ? pathTo(n.children, id) : null;
    if (below) return [n, ...below];
  }
  return null;
}

/**
 * Where a picked block sits on a builder page, as the Layers panel names it: the labels from its section down to it,
 * without rows and columns (docs/AI-BUILDER.md "Select"). Read as the person (RLS); null when the page or block is gone.
 */
export async function pageNodePath(tx: UserTx, subAccountId: string, pageId: string, nodeId: string): Promise<string[] | null> {
  const tree = await getPageTree(tx, subAccountId, pageId);
  const path = tree ? pathTo(tree.content.root, nodeId) : null;
  if (!path) return null;
  return path.filter((n, i) => i === path.length - 1 || !HOLDERS.has(n.type)).map((n) => nodeLabel(n));
}
