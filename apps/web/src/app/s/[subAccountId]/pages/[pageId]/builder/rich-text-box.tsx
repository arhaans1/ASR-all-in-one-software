"use client";

import Highlight from "@tiptap/extension-highlight";
import { EditorContent, Mark, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Baseline, Bold, Highlighter, Italic, Link2, List, ListOrdered, Strikethrough, Underline, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { LibraryLinkPicker } from "@/components/library-link-picker";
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
export function RichTextBox({
  value,
  onChange,
  label,
  swatches = [],
  inline = false,
  canvas = false,
  at,
  onDone,
}: {
  value: string;
  onChange: (html: string) => void;
  label: string;
  swatches?: string[];
  inline?: boolean;
  /** On the canvas, in place of the part (docs/FUNNELS.md "The builder (editor)"): the page's own look, a floating toolbar, focused; Escape ends. */
  canvas?: boolean;
  /** On the canvas: where it was clicked (the frame's own coordinates), for the cursor; else it goes to the end. */
  at?: { x: number; y: number };
  onDone?: () => void;
}) {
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
    autofocus: canvas && !at ? "end" : false,
    editorProps: {
      attributes: {
        class: canvas
          ? "outline-2 outline-offset-4 outline-solid outline-current/40 rounded-sm" + (inline ? " [&_p]:m-0" : "")
          : (inline ? "min-h-12 " : "min-h-24 ") + "prose-sm px-2 py-1.5 text-sm text-ink outline-none [&_a]:text-brand [&_a]:underline [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-1 [&_ul]:list-disc [&_ul]:pl-5",
        "aria-label": label,
      },
      handleKeyDown: (_view, e) => {
        if (canvas && e.key === "Escape") {
          onDone?.();
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: e }) => onChange(e.isEmpty ? "" : e.getHTML()),
  });
  // On the canvas, the cursor goes where the part was clicked.
  useEffect(() => {
    if (!editor || !canvas || !at) return;
    const frame = requestAnimationFrame(() => {
      const hit = editor.view.posAtCoords({ left: at.x, top: at.y });
      if (hit) editor.chain().focus().setTextSelection(hit.pos).run();
      else editor.commands.focus("end");
    });
    return () => cancelAnimationFrame(frame);
    // Only once the editor exists: later clicks inside it move the cursor themselves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);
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
  if (!editor) return canvas ? <div dangerouslySetInnerHTML={{ __html: value }} /> : <div className="min-h-24 rounded-md border border-line bg-surface" />;
  const chain = () => editor.chain().focus();
  const btn = (active: boolean | undefined, title: string, icon: ReactNode, run: () => void) => (
    <button type="button" title={title} aria-label={title} aria-pressed={!!active} onMouseDown={(e) => e.preventDefault()} onClick={run} className={cn("inline-flex size-7 items-center justify-center rounded text-muted hover:bg-surface-muted hover:text-ink [&_svg]:size-3.5", active && "bg-brand-soft text-brand")}>
      {icon}
    </button>
  );
  return (
    <div
      data-builder-ui={canvas ? "" : undefined}
      className={canvas ? "relative" : "rounded-md border border-line bg-surface focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/20"}
    >
      <div
        role="toolbar"
        aria-label="Text formatting"
        className={cn(
          "flex flex-wrap gap-0.5 p-0.5",
          canvas ? "absolute top-full left-0 z-50 mt-3 rounded-md border border-line bg-surface font-sans text-ink shadow-lg [font-size:14px] [font-weight:400] [letter-spacing:0] [line-height:1.25] [text-align:left] [text-transform:none]" : "border-b border-line",
        )}
      >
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
        {inline || canvas ? null : (
          <LibraryLinkPicker
            className="order-last ml-auto h-7 text-xs"
            ariaLabel="Link the text to a Library file"
            onLink={(href, file) =>
              // The selected text becomes the link; with nothing selected, the file's name goes in as one.
              editor.state.selection.empty && !editor.isActive("link")
                ? chain().insertContent({ type: "text", text: file.name, marks: [{ type: "link", attrs: { href } }] }).run()
                : chain().extendMarkRange("link").setLink({ href }).run()
            }
          />
        )}
        {btn(state?.color || palette === "color", "Text colour", <Baseline />, () => setPalette(palette === "color" ? null : "color"))}
        {btn(state?.highlight || palette === "highlight", "Highlight", <Highlighter />, () => setPalette(palette === "highlight" ? null : "highlight"))}
        {inline ? null : btn(state?.ul, "Bulleted list", <List />, () => chain().toggleBulletList().run())}
        {inline ? null : btn(state?.ol, "Numbered list", <ListOrdered />, () => chain().toggleOrderedList().run())}
      </div>
      {palette ? (
        <div
          role="group"
          aria-label={palette === "color" ? "Text colours" : "Highlight colours"}
          className={cn("flex flex-wrap items-center gap-1 p-1.5", canvas ? "absolute top-full left-0 z-50 mt-14 rounded-md border border-line bg-surface font-sans text-ink shadow-lg [font-size:14px] [font-weight:400] [letter-spacing:0] [line-height:1.25] [text-align:left] [text-transform:none]" : "border-b border-line")}
        >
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
