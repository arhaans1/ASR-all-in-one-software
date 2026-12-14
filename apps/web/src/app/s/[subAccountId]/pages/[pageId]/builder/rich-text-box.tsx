"use client";

import Highlight from "@tiptap/extension-highlight";
import { EditorContent, Mark, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Baseline, Bold, Highlighter, Italic, Link2, List, ListOrdered, Strikethrough, Underline, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { cn } from "@/components/ui/cn";

/** A word's colour: `<span style="color:…">` (cleanRichText keeps it as hex). */
const TextColor = Mark.create({
  name: "textColor",
  addAttributes() {
    return { color: { default: null, parseHTML: (el) => el.style.color || null, renderHTML: (a) => (a.color ? { style: `color:${a.color}` } : {}) } };
  },
  parseHTML() {
    return [{ tag: "span", getAttrs: (el) => ((el as HTMLElement).style.color ? {} : false) }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["span", HTMLAttributes, 0];
  },
});

const TEXT_COLORS = ["#ef4444", "#f97316", "#eab308", "#16a34a", "#2563eb", "#7c3aed", "#db2777", "#111827", "#ffffff"];
const HIGHLIGHTS = ["#fef08a", "#bbf7d0", "#bfdbfe", "#fbcfe8", "#fed7aa", "#e5e7eb"];

/**
 * A paragraph's rich text (docs/FUNNELS.md "Page builder"): bold, italic, underline, strikethrough, word colours,
 * highlights, links and lists. What it writes is cleaned again on save (cleanRichText), so only the allowed tags reach
 * the page.
 */
export function RichTextBox({ value, onChange, label, swatches = [], inline = false }: { value: string; onChange: (html: string) => void; label: string; swatches?: string[]; inline?: boolean }) {
  const [palette, setPalette] = useState<"color" | "highlight" | null>(null);
  const editor = useEditor({
    extensions: [
      // Inline (headlines): no lists or links; Enter starts a new line.
      inline
        ? StarterKit.configure({ heading: false, codeBlock: false, code: false, horizontalRule: false, blockquote: false, bulletList: false, orderedList: false, listItem: false, listKeymap: false, link: false })
        : StarterKit.configure({ heading: false, codeBlock: false, code: false, horizontalRule: false, blockquote: false, link: { openOnClick: false, autolink: true, protocols: ["mailto", "tel"] } }),
      TextColor,
      Highlight.configure({ multicolor: true }),
    ],
    content: value,
    immediatelyRender: false,
    editorProps: { attributes: { class: (inline ? "min-h-12 " : "min-h-24 ") + "prose-sm px-2 py-1.5 text-sm text-ink outline-none [&_a]:text-brand [&_a]:underline [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-1 [&_ul]:list-disc [&_ul]:pl-5", "aria-label": label } },
    onUpdate: ({ editor: e }) => onChange(e.isEmpty ? "" : e.getHTML()),
  });
  // A change from elsewhere (undo, the canvas, AI): show it.
  useEffect(() => {
    if (editor && !editor.isFocused && editor.getHTML() !== value) editor.commands.setContent(value || "", { emitUpdate: false });
  }, [editor, value]);
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      e
        ? { bold: e.isActive("bold"), italic: e.isActive("italic"), underline: e.isActive("underline"), strike: e.isActive("strike"), link: e.isActive("link"), ul: e.isActive("bulletList"), ol: e.isActive("orderedList"), color: e.isActive("textColor"), highlight: e.isActive("highlight") }
        : null,
  });
  if (!editor) return <div className="min-h-24 rounded-md border border-line bg-surface" />;
  const chain = () => editor.chain().focus();
  const btn = (active: boolean | undefined, title: string, icon: ReactNode, run: () => void) => (
    <button type="button" title={title} aria-label={title} aria-pressed={!!active} onMouseDown={(e) => e.preventDefault()} onClick={run} className={cn("inline-flex size-7 items-center justify-center rounded text-muted hover:bg-surface-muted hover:text-ink [&_svg]:size-3.5", active && "bg-brand-soft text-brand")}>
      {icon}
    </button>
  );
  return (
    <div className="rounded-md border border-line bg-surface focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/20">
      <div className="flex flex-wrap gap-0.5 border-b border-line p-0.5">
        {btn(state?.bold, "Bold", <Bold />, () => chain().toggleBold().run())}
        {btn(state?.italic, "Italic", <Italic />, () => chain().toggleItalic().run())}
        {btn(state?.underline, "Underline", <Underline />, () => chain().toggleUnderline().run())}
        {btn(state?.strike, "Strikethrough", <Strikethrough />, () => chain().toggleStrike().run())}
        {inline
          ? null
          : btn(state?.link, "Link", <Link2 />, () => {
              if (editor.isActive("link")) return void chain().unsetLink().run();
              const href = window.prompt("Link (https://…, #section, tel:… or mailto:…)", "https://");
              if (href && href !== "https://") chain().extendMarkRange("link").setLink({ href }).run();
            })}
        {btn(state?.color || palette === "color", "Text colour", <Baseline />, () => setPalette(palette === "color" ? null : "color"))}
        {btn(state?.highlight || palette === "highlight", "Highlight", <Highlighter />, () => setPalette(palette === "highlight" ? null : "highlight"))}
        {inline ? null : btn(state?.ul, "Bulleted list", <List />, () => chain().toggleBulletList().run())}
        {inline ? null : btn(state?.ol, "Numbered list", <ListOrdered />, () => chain().toggleOrderedList().run())}
      </div>
      {palette ? (
        <div role="group" aria-label={palette === "color" ? "Text colours" : "Highlight colours"} className="flex flex-wrap items-center gap-1 border-b border-line p-1.5">
          {[...new Set([...swatches.filter((c) => /^#[0-9a-f]{6}$/i.test(c)).map((c) => c.toLowerCase()), ...(palette === "color" ? TEXT_COLORS : HIGHLIGHTS)])].map((c) => (
            <button
              key={c}
              type="button"
              title={c}
              aria-label={`${palette === "color" ? "Colour" : "Highlight"} ${c}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                if (palette === "color") chain().setMark("textColor", { color: c }).run();
                else chain().setHighlight({ color: c }).run();
                setPalette(null);
              }}
              className="size-5 rounded-full border border-line"
              style={{ background: c }}
            />
          ))}
          <input
            type="color"
            aria-label={palette === "color" ? "Any text colour" : "Any highlight colour"}
            className="h-5 w-6 cursor-pointer rounded border border-line bg-transparent"
            onChange={(e) => (palette === "color" ? chain().setMark("textColor", { color: e.target.value }).run() : chain().setHighlight({ color: e.target.value }).run())}
          />
          {btn(false, palette === "color" ? "Remove the colour" : "Remove the highlight", <X />, () => {
            if (palette === "color") chain().unsetMark("textColor").run();
            else chain().unsetHighlight().run();
            setPalette(null);
          })}
        </div>
      ) : null}
      <EditorContent editor={editor} />
    </div>
  );
}
