"use client";

import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Bold, Italic, Link2, List, ListOrdered, Strikethrough, Underline } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { cn } from "@/components/ui/cn";

/**
 * A paragraph's rich text (docs/FUNNELS.md "Page builder"): bold, italic, underline, links and lists. What it writes
 * is cleaned again on save (cleanRichText), so only the allowed tags reach the page.
 */
export function RichTextBox({ value, onChange, label }: { value: string; onChange: (html: string) => void; label: string }) {
  const editor = useEditor({
    extensions: [StarterKit.configure({ heading: false, codeBlock: false, code: false, horizontalRule: false, blockquote: false, link: { openOnClick: false, autolink: true, protocols: ["mailto", "tel"] } })],
    content: value,
    immediatelyRender: false,
    editorProps: { attributes: { class: "prose-sm min-h-24 px-2 py-1.5 text-sm text-ink outline-none [&_a]:text-brand [&_a]:underline [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-1 [&_ul]:list-disc [&_ul]:pl-5", "aria-label": label } },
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
        ? { bold: e.isActive("bold"), italic: e.isActive("italic"), underline: e.isActive("underline"), strike: e.isActive("strike"), link: e.isActive("link"), ul: e.isActive("bulletList"), ol: e.isActive("orderedList") }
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
        {btn(state?.link, "Link", <Link2 />, () => {
          if (editor.isActive("link")) return void chain().unsetLink().run();
          const href = window.prompt("Link (https://…, #section, tel:… or mailto:…)", "https://");
          if (href && href !== "https://") chain().extendMarkRange("link").setLink({ href }).run();
        })}
        {btn(state?.ul, "Bulleted list", <List />, () => chain().toggleBulletList().run())}
        {btn(state?.ol, "Numbered list", <ListOrdered />, () => chain().toggleOrderedList().run())}
      </div>
      <EditorContent editor={editor} />
    </div>
  );
}
