// The page tree contract (content v2; docs/FUNNELS.md "Page builder"), owned by the editor core and shared by the AI
// builder, the funnels and websites screens, forms and pop-ups, and MCP:
//   content v2 = { version: 2, theme, seo, root: Node[], popup?, popups? (page-popups.ts), headCode?, bodyCode? }, plus
//   `sections`, derived.
//   Node = { id, type, props, children?, responsive?: { tablet?, mobile? }, hidden?: { desktop?, tablet?, mobile? }, globalId?, name? }
// Hierarchy: section > row > column > element. Every v1 section type is a "block" element with its v1 props.

export * from "./types";
export { nodeStyleSchema, NATIVE_PROPS, sectionProps, rowProps, columnProps, headingProps, paragraphProps, buttonProps, pictureProps, videoEmbedProps, listProps, iconProps, spacerProps, colorValue, hrefValue } from "./native";
export { canContain, isTreeContent, parseTreeContent, toTreeContent, parsePageContent, readPageContent, type PageContent, type StoredSection, type SectionType, SECTION_TYPES, SECTION_LABELS } from "../page-schema";
export { ELEMENT_CATALOG, CATALOG_CATEGORIES, catalogItem, NODE_TYPE_LABELS, nodeLabel, type CatalogItem, type CatalogCategory, type NodeTemplate } from "./catalog";
export { cleanRichText, textToRichText, richTextToPlain, RICH_TEXT_MAX } from "./rich-text";
export { treeCss, nodeClass, TREE_BASE_CSS } from "./style";
