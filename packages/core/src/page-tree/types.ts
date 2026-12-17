// The page tree (content v2; docs/FUNNELS.md "Page builder"): types only, so the browser's renderer can import them
// without zod. A page is a list of root nodes: layout sections (section > row > column > element) and ready-made blocks
// (every v1 section type: hero, features, pricing, form, booking, checkout…), which render exactly as before.

import type { SectionType } from "../page-schema";
import type { PagePopupEntry } from "../page-popups";

export type Device = "desktop" | "tablet" | "mobile";
export const DEVICES: readonly Device[] = ["desktop", "tablet", "mobile"];
/** Widths (px) the editor previews at and the live page's breakpoints: tablet ≤ 1023, mobile ≤ 767. */
export const DEVICE_WIDTH: Record<Device, number> = { desktop: 1280, tablet: 820, mobile: 390 };
export const TABLET_MAX = 1023;
export const MOBILE_MAX = 767;

/**
 * Layout containers. A tab group (the Tabs element) holds tabs (at most MAX_TABS); a tab is one panel. An accordion
 * holds items (at most MAX_ACCORDION_ITEMS); an item is a title and a panel that opens under it.
 */
export const LAYOUT_TYPES = ["section", "row", "column", "tab_group", "tab", "accordion", "accordion_item"] as const;
export type LayoutType = (typeof LAYOUT_TYPES)[number];

/** Native elements (GHL's Headline, Paragraph, Button, Image…), placed in columns or straight in a section. */
export const ELEMENT_TYPES = ["heading", "paragraph", "button", "picture", "video_embed", "list", "icon", "spacer"] as const;
export type ElementType = (typeof ELEMENT_TYPES)[number];

export type NativeType = LayoutType | ElementType;
/** A node's type: a layout container, a native element or a block (a v1 section type). */
export type NodeType = NativeType | SectionType;

export type NodeProps = Record<string, unknown>;

export type PageNode = {
  /** Stable id: letters, numbers, - and _ (1–64). Unique in the page. */
  id: string;
  type: NodeType | string;
  props: NodeProps;
  /** Layout containers only. */
  children?: PageNode[];
  /** Per-device changes on top of `props` (tablet applies to phones too, unless the phone changes it again). */
  responsive?: { tablet?: NodeProps; mobile?: NodeProps };
  /** Left out of the live page on these devices. */
  hidden?: { desktop?: boolean; tablet?: boolean; mobile?: boolean };
  /**
   * "Hide until video unlocks" (docs/FUNNELS.md "Hide until the video unlocks"): on a page with a locked video (paid VSL),
   * the server leaves this part (and everything in it) out of the page until the visitor's watch time unlocks the video's
   * button, then /api/vsl/watch sends it and it appears in place. Ignored on the locked video itself.
   */
  hideUntilVideoUnlocks?: boolean;
  /** The saved global section this is a copy of (kept in step across pages). */
  globalId?: string;
  /** Its name in Layers (shown instead of the type). */
  name?: string;
  /**
   * Its own CSS (docs/FUNNELS.md "Element CSS"), scoped to its class: declarations apply to the part itself, nested rules
   * (`& .x {…}`, `&:hover {…}`, `&::-webkit-scrollbar {…}`, `@media … {…}`) to what's inside it. Loads nothing
   * (page-tree/custom-css.ts).
   */
  css?: string;
};

/** Spacing in px: top, right, bottom, left. */
export type Box = [number, number, number, number];

/** Style props every native node can have (the right panel's Style tab); each can differ per device. */
export type NodeStyle = {
  color?: string;
  background?: string;
  backgroundImage?: string;
  backgroundSize?: "cover" | "contain" | "auto";
  backgroundPosition?: "center" | "top" | "bottom" | "left" | "right";
  backgroundFixed?: boolean;
  /** A gradient over the background colour: from → to at an angle (deg). */
  gradient?: { from: string; to: string; angle: number };
  /** A colour over a background image (#rrggbbaa for see-through). */
  overlay?: string;
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: number;
  lineHeight?: number;
  letterSpacing?: number;
  textAlign?: "left" | "center" | "right" | "justify";
  textTransform?: "none" | "uppercase" | "lowercase" | "capitalize";
  fontStyle?: "normal" | "italic";
  textShadow?: "none" | "soft" | "strong" | "glow";
  padding?: Box;
  margin?: Box;
  borderWidth?: number;
  borderColor?: string;
  borderStyle?: "solid" | "dashed" | "dotted" | "none";
  radius?: number;
  shadow?: "none" | "sm" | "md" | "lg" | "xl";
  /** "100%", "320px", "auto". */
  width?: string;
  maxWidth?: number;
  minHeight?: number;
  gap?: number;
  opacity?: number;
  /** Degrees, clockwise (the CSS rotate property). */
  rotate?: number;
  /** Slant in degrees (CSS skew), kept by animations through --asr-tf. */
  skewX?: number;
  skewY?: number;
};

/** The Advanced tab's props (any native node). */
export type NodeAdvanced = {
  /** The node's id on the page, for "#anchor" links. */
  anchor?: string;
  /** Extra CSS classes (letters, numbers, - and _). */
  className?: string;
  /** Custom attributes: data-* and aria-* only. */
  attrs?: Record<string, string>;
};

/**
 * Stored content v2. `sections` is derived on save: every block in the tree, in page order, as v1 sections (with their
 * ids), so the database's functions and every v1 reader (forms and calendars on the page, checkouts, A/B tests, the
 * paid VSL, global sections) keep working. Changing `sections` (a v1 editor or MCP tool) is applied back to the tree.
 */
export type PageTreeFields = {
  version: 2;
  root: PageNode[];
  /**
   * Pop-ups, as W4's `pagePopupsSchema` (page-popups.ts; docs/FUNNELS.md "Pop-ups"). The first one ("#popup") may still
   * be in the older `popup` field, as `applyPagePopups` writes it; `pagePopups(content)` reads both as one list.
   */
  popups?: PagePopupEntry[];
};

/** At most this many nodes in a page, and this deep. */
export const MAX_TREE_NODES = 1500;
export const MAX_TREE_DEPTH = 8;
/** The most tabs one Tabs element can hold. */
export const MAX_TABS = 8;
/** The most items one Accordion can hold. */
export const MAX_ACCORDION_ITEMS = 20;
/** Groups (Tabs, Accordion) and the one kind of panel each holds, with the most it can hold. */
export const PANEL_GROUPS: Record<string, { panel: string; max: number; label: string }> = {
  tab_group: { panel: "tab", max: MAX_TABS, label: `A Tabs element can have at most ${MAX_TABS} tabs` },
  accordion: { panel: "accordion_item", max: MAX_ACCORDION_ITEMS, label: `An Accordion can have at most ${MAX_ACCORDION_ITEMS} items` },
};
/** The most blocks (v1 sections) a v2 page can hold. */
export const MAX_TREE_BLOCKS = 200;
