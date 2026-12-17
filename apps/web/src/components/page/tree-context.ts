import { createContext, type CSSProperties, type ReactNode } from "react";
import type { PageNode } from "@asr/core/page-tree/types";

/** What the page tree's nodes (tree-nodes.tsx, loaded only on pages that have them) get from PageRenderer. */
export type TreeRender = {
  /** A block (a v1 section) inside a section or column. */
  block: (node: PageNode) => ReactNode;
  /** A section's background preset (tone), as blocks have it. */
  toned: (tone: string | undefined, children: ReactNode) => ReactNode;
  /** An image with the page's stored copies and loading priority. */
  image: (props: { src: string; alt: string; style?: CSSProperties }) => ReactNode;
  /**
   * Parts hidden until the video unlocks (docs/FUNNELS.md "Hide until the video unlocks"): the node to draw (the part
   * itself, or what /api/vsl/watch sent for its marker), or null for an empty slot. Only on pages that have such parts.
   */
  gate?: (node: PageNode) => PageNode | null;
  /** The editor: data-node-* attributes on every node, empty containers shown, sticky off. */
  editor?: {
    /** A paragraph or formatted headline being edited in place (the editor's rich text box), or null to draw it. */
    richText?: (node: PageNode) => ReactNode | null;
  };
};

export const TreeRenderContext = createContext<TreeRender | null>(null);
