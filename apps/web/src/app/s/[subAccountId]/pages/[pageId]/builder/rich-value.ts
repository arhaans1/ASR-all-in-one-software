import { cleanInlineRichText, hasInlineFormatting, richTextToPlain } from "@asr/core/page-tree/rich-text";
import type { PageNode } from "@asr/core/page-tree/types";

// The rich text of paragraphs and headlines, for the Inspector's box and the canvas (docs/FUNNELS.md "Page builder").

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Whether the canvas edits this part as rich text (a paragraph, or a headline with formatting). */
export const richOnCanvas = (node: PageNode) => node.type === "paragraph" || (node.type === "heading" && typeof node.props.html === "string" && node.props.html !== "");

/** What the editor shows: a paragraph's html; a headline's html, or its plain text with its line breaks. */
export function richValue(node: PageNode): string {
  const p = node.props;
  if (node.type === "paragraph") return typeof p.html === "string" ? p.html : "";
  if (typeof p.html === "string" && p.html) return `<p>${p.html}</p>`;
  const text = typeof p.text === "string" ? p.text : "";
  return text ? `<p>${esc(text).replace(/\n/g, "<br>")}</p>` : "";
}

/** The props an edit sets: a paragraph's html; a headline's html and plain words, or just its text without formatting. */
export function richPatch(node: PageNode, html: string): { patch: Record<string, unknown>; key: string } {
  if (node.type === "paragraph") return { patch: { html }, key: "html" };
  const inline = cleanInlineRichText(html);
  const text = richTextToPlain(inline);
  return hasInlineFormatting(inline) ? { patch: { html: inline, text }, key: "html" } : { patch: { text, html: null }, key: "text" };
}
