import type { Node as PmNode, Schema } from "@tiptap/pm/model";
import { DOMParser as PmDOMParser } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import { Mark, mergeAttributes } from "@tiptap/react";

/**
 * A comment's highlight (docs/DOCS.md "Comments"): `<span data-comment="<thread id>">` around the text it's on. A mark
 * in the doc's model, so it moves with the text as people type, and overlapping comments are separate marks. Typing at
 * its edges doesn't extend it. Which highlights show (open threads only) is styled by the comments panel.
 */
export const CommentMark = Mark.create({
  name: "comment",
  inclusive: false,
  excludes: "",
  spanning: true,
  addAttributes() {
    return {
      id: {
        default: null,
        parseHTML: (el) => el.getAttribute("data-comment"),
        renderHTML: (attrs) => (attrs.id ? { "data-comment": attrs.id as string } : {}),
      },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-comment]", getAttrs: (el) => (/^[0-9a-f-]{36}$/i.test((el as HTMLElement).getAttribute("data-comment") ?? "") ? null : false) }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["span", mergeAttributes(HTMLAttributes), 0];
  },
});

/** Each comment's highlighted ranges in a doc. */
export function commentRanges(doc: PmNode): Map<string, [number, number][]> {
  const out = new Map<string, [number, number][]>();
  doc.descendants((node, pos) => {
    if (!node.isText) return;
    for (const m of node.marks) {
      if (m.type.name !== "comment" || !m.attrs.id) continue;
      const list = out.get(m.attrs.id as string) ?? [];
      const last = list[list.length - 1];
      if (last && last[1] === pos) last[1] = pos + node.nodeSize;
      else list.push([pos, pos + node.nodeSize]);
      out.set(m.attrs.id as string, list);
    }
  });
  return out;
}

/** The doc without comment highlights (two docs that differ only in highlights are the same doc). */
export function withoutComments(doc: PmNode): PmNode {
  const type = doc.type.schema.marks.comment;
  return type ? new Transform(doc).removeMark(0, doc.content.size, type).doc : doc;
}

/** Stored doc HTML as a document in the editor's schema. */
export function parseDocHtml(schema: Schema, html: string): PmNode {
  const el = document.createElement("div");
  el.innerHTML = html || "<p></p>";
  return PmDOMParser.fromSchema(schema).parse(el);
}

/** Where a piece of text is in a doc (within one block), for re-finding a comment's text after the doc changed. */
export function findText(doc: PmNode, quote: string): [number, number] | null {
  const wanted = quote.split("\n").map((l) => l.trim()).find(Boolean)?.replace(/\s+/g, " ");
  if (!wanted) return null;
  let found: [number, number] | null = null;
  doc.descendants((node, pos) => {
    if (found) return false;
    if (!node.isTextblock) return true;
    // Text offsets → document positions, inline node by inline node.
    let text = "";
    const at: number[] = [];
    node.forEach((child, offset) => {
      if (child.isText) for (let i = 0; i < child.text!.length; i++) (text += child.text![i]!.replace(/\s/, " ")), at.push(pos + 1 + offset + i);
      else (text += "￼"), at.push(pos + 1 + offset);
    });
    const i = text.indexOf(wanted);
    if (i !== -1) found = [at[i]!, at[i + wanted.length - 1]! + 1];
    return false;
  });
  return found;
}
