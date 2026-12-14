// The page builder's element library (docs/FUNNELS.md "Page builder"): what the editor's Add panel and MCP's
// list_element_types offer, with each one's starting props. Browser-safe.

import { blankSection, SECTION_LABELS, SECTION_TYPES, type SectionType } from "../page-schema";
import type { NodeProps, PageNode } from "./types";

export type CatalogCategory = "layout" | "basic" | "forms" | "advanced" | "blocks";
export const CATALOG_CATEGORIES: { key: CatalogCategory; label: string }[] = [
  { key: "layout", label: "Layout" },
  { key: "basic", label: "Basic" },
  { key: "forms", label: "Forms & booking" },
  { key: "advanced", label: "Advanced" },
  { key: "blocks", label: "Blocks" },
];

/** A node without ids yet (createNode gives them). */
export type NodeTemplate = { type: string; props?: NodeProps; children?: NodeTemplate[]; name?: string };

export type CatalogItem = {
  /** The library key (list_element_types; insert_node's `element`). */
  key: string;
  label: string;
  category: CatalogCategory;
  description: string;
  /** lucide icon name for the Add panel. */
  icon: string;
  template: () => NodeTemplate;
};

const column = (width?: number): NodeTemplate => ({ type: "column", props: width ? { width } : {}, children: [] });
const row = (n: number): NodeTemplate => ({ type: "row", props: {}, children: Array.from({ length: n }, () => column()) });
const block = (type: SectionType): NodeTemplate => {
  const { type: _t, ...props } = blankSection(type) as Record<string, unknown>;
  return { type, props };
};

const NATIVE_ITEMS: CatalogItem[] = [
  { key: "section", label: "Section", category: "layout", icon: "rectangle-horizontal", description: "A full-width band of the page with one row and column inside", template: () => ({ type: "section", props: { style: { padding: [64, 0, 64, 0] } }, children: [row(1)] }) },
  { key: "row", label: "Row", category: "layout", icon: "rows-3", description: "A row with one column", template: () => row(1) },
  { key: "columns-2", label: "2 columns", category: "layout", icon: "columns-2", description: "A row with two columns", template: () => row(2) },
  { key: "columns-3", label: "3 columns", category: "layout", icon: "columns-3", description: "A row with three columns", template: () => row(3) },
  { key: "columns-4", label: "4 columns", category: "layout", icon: "columns-4", description: "A row with four columns", template: () => row(4) },
  {
    key: "tabs",
    label: "Tabs",
    category: "layout",
    icon: "folder-kanban",
    description: "Tabs whose panels hold any elements: rows, images, buttons, forms…",
    template: () => ({
      type: "tab_group",
      props: { variant: "underline" },
      children: ["First tab", "Second tab", "Third tab"].map((label, i) => ({
        type: "tab",
        props: { label, style: { padding: [20, 0, 0, 0] } },
        children: [{ type: "paragraph", props: { html: `<p>What visitors see on the ${["first", "second", "third"][i]} tab. Drop any element here.</p>` } }],
      })),
    }),
  },
  {
    key: "accordion",
    label: "Accordion",
    category: "layout",
    icon: "list-collapse",
    description: "Titles that open to show any elements: questions and answers, steps, details",
    template: () => ({
      type: "accordion",
      props: { variant: "boxed", exclusive: true },
      children: ["First question", "Second question", "Third question"].map((title, i) => ({
        type: "accordion_item",
        props: i === 0 ? { title, open: true } : { title },
        children: [{ type: "paragraph", props: { html: "<p>The answer. Drop any element here: images, buttons, videos…</p>" } }],
      })),
    }),
  },
  { key: "spacer", label: "Spacer", category: "layout", icon: "move-vertical", description: "Empty space", template: () => ({ type: "spacer", props: { height: 40 } }) },
  { key: "headline", label: "Headline", category: "basic", icon: "heading-1", description: "A big heading", template: () => ({ type: "heading", props: { text: "Your headline", level: 2, style: { fontSize: 40, fontWeight: 800, lineHeight: 1.1 } } }) },
  { key: "subheadline", label: "Sub-headline", category: "basic", icon: "heading-2", description: "A smaller heading", template: () => ({ type: "heading", props: { text: "A sub-headline that says a little more", level: 3, style: { fontSize: 22, fontWeight: 500, lineHeight: 1.35 } } }) },
  { key: "paragraph", label: "Paragraph", category: "basic", icon: "pilcrow", description: "Rich text", template: () => ({ type: "paragraph", props: { html: "<p>Write a few sentences here. Click to edit.</p>" } }) },
  { key: "button", label: "Button", category: "basic", icon: "mouse-pointer-click", description: "A link or pop-up button", template: () => ({ type: "button", props: { label: "Get started", href: "#popup", variant: "primary", size: "md" } }) },
  { key: "image", label: "Image", category: "basic", icon: "image", description: "A picture", template: () => ({ type: "picture", props: { src: "", alt: "", aspect: "auto", style: { radius: 16 } } }) },
  { key: "video", label: "Video", category: "basic", icon: "youtube", description: "YouTube, Vimeo, Loom or .mp4", template: () => ({ type: "video_embed", props: { url: "", aspect: "16/9" } }) },
  { key: "list", label: "Bullet list", category: "basic", icon: "list-checks", description: "Ticked points", template: () => ({ type: "list", props: { items: ["First point", "Second point", "Third point"], marker: "check" } }) },
  { key: "icon", label: "Icon", category: "basic", icon: "star", description: "An icon", template: () => ({ type: "icon", props: { icon: "star", size: 40, style: { color: "brand" } } }) },
  { key: "divider", label: "Divider", category: "basic", icon: "minus", description: "A line, dots or space", template: () => block("divider") },
  { key: "form", label: "Form", category: "forms", icon: "clipboard-list", description: "One of the account's forms", template: () => ({ ...block("form"), props: { heading: null, subheading: null, formId: null } }) },
  { key: "calendar", label: "Calendar", category: "forms", icon: "calendar-days", description: "A booking calendar", template: () => ({ ...block("booking"), props: { heading: null, subheading: null, calendarId: null } }) },
  { key: "order-form", label: "Order form", category: "forms", icon: "shopping-cart", description: "A product's checkout on the page", template: () => ({ ...block("checkout"), props: { heading: null, subheading: null, productId: null } }) },
  { key: "countdown", label: "Countdown", category: "advanced", icon: "timer", description: "A timer to a date or from the first visit", template: () => block("countdown") },
  { key: "testimonial", label: "Testimonial", category: "advanced", icon: "quote", description: "Quotes from customers", template: () => block("testimonials") },
  { key: "faq", label: "FAQ", category: "advanced", icon: "circle-help", description: "Questions and answers", template: () => block("faq") },
  { key: "pricing", label: "Pricing", category: "advanced", icon: "badge-indian-rupee", description: "Plans and prices", template: () => block("pricing") },
  { key: "progress", label: "Progress bar", category: "advanced", icon: "loader", description: '"Step 2 of 2" bar', template: () => block("progress") },
  { key: "custom-code", label: "Custom code", category: "advanced", icon: "code", description: "Your own HTML, CSS and JavaScript", template: () => block("code") },
];

const BLOCK_ICONS: Partial<Record<SectionType, string>> = {
  hero: "panel-top", features: "layout-grid", stats: "chart-column", testimonials: "quote", pricing: "badge-indian-rupee", faq: "circle-help",
  text: "align-left", image: "image", split: "panels-left-bottom", cta: "megaphone", form: "clipboard-list", booking: "calendar-days",
  checkout: "shopping-cart", video: "youtube", countdown: "timer", gallery: "images", slider: "gallery-horizontal", tabs: "folder-kanban",
  reviews: "star", orderConfirmation: "receipt", logos: "building-2", steps: "list-ordered", team: "users", social: "share-2", map: "map-pin",
  header: "panel-top-open", footer: "panel-bottom", bar: "megaphone", progress: "loader", audio: "audio-lines", divider: "minus", code: "code",
  vsl_watch: "lock",
};

/** Every element the library offers: native elements first, then every v1 section type as a ready-made block. */
export const ELEMENT_CATALOG: CatalogItem[] = [
  ...NATIVE_ITEMS,
  ...SECTION_TYPES.map(
    (type): CatalogItem => ({
      key: `block:${type}`,
      label: SECTION_LABELS[type],
      category: "blocks",
      icon: BLOCK_ICONS[type] ?? "square",
      description: `Ready-made ${SECTION_LABELS[type].toLowerCase()} section`,
      template: () => block(type),
    }),
  ),
];

export const catalogItem = (key: string) => ELEMENT_CATALOG.find((c) => c.key === key) ?? null;

/** Labels for node types (Layers, breadcrumbs, the right panel). */
export const NODE_TYPE_LABELS: Record<string, string> = {
  section: "Section",
  row: "Row",
  column: "Column",
  tab_group: "Tabs",
  tab: "Tab",
  accordion: "Accordion",
  accordion_item: "Item",
  heading: "Headline",
  paragraph: "Paragraph",
  button: "Button",
  picture: "Image",
  video_embed: "Video",
  list: "Bullet list",
  icon: "Icon",
  spacer: "Spacer",
  ...SECTION_LABELS,
};

export const nodeLabel = (node: Pick<PageNode, "type" | "name"> & { props?: PageNode["props"] }) =>
  node.name ||
  (node.type === "tab" && typeof node.props?.label === "string" && node.props.label
    ? `Tab: ${node.props.label}`
    : node.type === "accordion_item" && typeof node.props?.title === "string" && node.props.title
      ? `Item: ${node.props.title.slice(0, 40)}`
      : NODE_TYPE_LABELS[node.type] || node.type);
