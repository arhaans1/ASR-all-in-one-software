"use client";

import { docToNote, noteToDoc, safeNoteHref, type NoteNode } from "@asr/core/note-format";
import { Placeholder } from "@tiptap/extensions";
import type { EditorView } from "@tiptap/pm/view";
import { EditorContent, Mark, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Bold, ExternalLink, Heading2, Link2, List, Pencil, Unlink } from "lucide-react";
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { Button, cn, Input, Label } from "@/components/ui";

export type NoteEditorHandle = {
  /** Shows another version of the note (a colleague's), keeping the caret where it was. */
  replace: (content: string) => void;
  addLink: () => void;
  /** Puts the caret in the text at once (false: the editor isn't there yet). */
  focus: () => boolean;
};

type Pop = { top: number; left: number } & ({ kind: "link"; href: string; from: number; to: number } | { kind: "edit"; href: string; text: string; from: number; to: number } | { kind: "format" });

const LOOK = [
  "min-h-full outline-none text-sm leading-6 text-ink break-words max-lg:text-base max-lg:leading-7",
  "[&_a]:text-brand [&_a]:underline [&_a]:underline-offset-2 [&_a]:cursor-pointer [&_a]:break-all",
  "[&_h1]:mt-4 [&_h1]:text-lg [&_h1]:font-bold [&_h2]:mt-4 [&_h2]:text-base [&_h2]:font-bold [&_h3]:mt-3 [&_h3]:font-semibold [&>*:first-child]:mt-0",
  // A blank line above a heading is the gap: no margin on top of it.
  "[&>p:has(>br:only-child)+:is(h1,h2,h3)]:mt-0",
  "[&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_li]:my-0.5 [&_li_p]:my-0",
  "[&_p.is-editor-empty:first-child]:before:pointer-events-none [&_p.is-editor-empty:first-child]:before:float-left [&_p.is-editor-empty:first-child]:before:h-0 [&_p.is-editor-empty:first-child]:before:text-subtle [&_p.is-editor-empty:first-child]:before:content-[attr(data-placeholder)]",
].join(" ");

const ADDRESS = /^(https?:\/\/|www\.)/i;

/** An address whose link was removed: it's saved so, and never made a link again by itself (`plain` in note-format). */
const PlainAddress = Mark.create({
  name: "plainAddress",
  inclusive: false,
  excludes: "plainAddress link",
  parseHTML: () => [{ tag: "span[data-plain-address]" }],
  renderHTML: () => ["span", { "data-plain-address": "" }, 0],
});

/** Typing or pasting over such an address is a new text: it links as usual. */
function forgetPlain(view: EditorView) {
  const { from, to, empty } = view.state.selection;
  const mark = view.state.schema.marks.plainAddress!;
  if (!empty && view.state.doc.rangeHasMark(from, to, mark)) view.dispatch(view.state.tr.removeMark(from, to, mark).setMeta("preventAutolink", true));
}

/**
 * A note's text, edited where it's read: click anywhere and type. "- ", "1. " and "# " make lists and headings, Ctrl+B
 * is bold, an address becomes a link. A link opens in a new tab; a small box under it opens, changes or removes it.
 * The content goes in and out as text (`@asr/core/note-format`).
 */
export function NoteEditor({ content, onChange, onReady, ref }: { content: string; onChange: (content: string) => void; onReady?: () => void; ref?: Ref<NoteEditorHandle> }) {
  const box = useRef<HTMLDivElement>(null);
  const [pop, setPop] = useState<Pop | null>(null);
  const change = useRef(onChange);
  useEffect(() => {
    change.current = onChange;
  });

  const place = useCallback((r: { left: number; bottom: number }) => {
    const b = box.current!.getBoundingClientRect();
    return { top: r.bottom - b.top + 6, left: Math.max(0, Math.min(r.left - b.left, b.width - 272)) };
  }, []);

  const linkAt = (editor: Editor, a: HTMLAnchorElement): Pop | null => {
    const pos = editor.view.posAtDOM(a, 0);
    const mark = editor.schema.marks.link!;
    const $pos = editor.state.doc.resolve(pos);
    const href = a.getAttribute("href") ?? "";
    let from = pos;
    let to = pos;
    $pos.parent.forEach((node, offset) => {
      const start = $pos.start() + offset;
      if (!node.marks.some((m) => m.type === mark && m.attrs.href === href)) return;
      if (start === to || (start <= pos && start + node.nodeSize >= pos)) {
        if (from === to) from = start;
        to = start + node.nodeSize;
      }
    });
    return to > from ? { kind: "link", href, from, to, ...place(a.getBoundingClientRect()) } : null;
  };

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        italic: false,
        strike: false,
        code: false,
        codeBlock: false,
        blockquote: false,
        horizontalRule: false,
        underline: false,
        // It would add an empty line to the end of every note that ends in a list.
        trailingNode: false,
        link: {
          openOnClick: false,
          autolink: true,
          linkOnPaste: true,
          defaultProtocol: "https",
          isAllowedUri: (url) => safeNoteHref(url) !== null,
          shouldAutoLink: (url) => ADDRESS.test(url),
          HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" },
        },
      }),
      PlainAddress,
      Placeholder.configure({ placeholder: "Logins, preferences, links: anything the team should remember about this client…" }),
    ],
    // Copying a login or an address gives the lines as they look, without empty ones in between.
    coreExtensionOptions: { clipboardTextSerializer: { blockSeparator: "\n" } },
    content: noteToDoc(content),
    onUpdate: ({ editor: e }) => change.current(docToNote(e.getJSON() as NoteNode)),
    onSelectionUpdate: ({ editor: e }) => {
      const { from, to, empty } = e.state.selection;
      if (!empty) return setPop({ kind: "format", ...place(e.view.coordsAtPos(to)) });
      const at = e.view.domAtPos(from).node;
      const a = (at instanceof Element ? at : at.parentElement)?.closest("a");
      setPop(a && e.isActive("link") ? linkAt(e, a) : null);
    },
    editorProps: {
      attributes: { class: LOOK, "aria-label": "Note", role: "textbox", "aria-multiline": "true" },
      handleClick: (view, _pos, event) => {
        const a = (event.target as Element).closest?.("a");
        const href = a && event.button === 0 && view.state.selection.empty ? safeNoteHref(a.getAttribute("href")) : null;
        if (!href) return false;
        event.preventDefault();
        window.open(href, "_blank", "noopener,noreferrer");
        return true;
      },
      handlePaste: (view) => {
        forgetPlain(view);
        return false;
      },
      handleKeyDown: (view, event) => {
        if (event.key.length === 1 && !event.metaKey && !event.ctrlKey) forgetPlain(view);
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
          event.preventDefault();
          editLink();
          return true;
        }
        if (event.key === "Escape") setPop(null);
        return false;
      },
    },
  });

  /** The link box for the link at the caret, the words picked, or a new link at the caret. */
  const editLink = () => {
    if (!editor) return;
    if (editor.isActive("link")) editor.commands.extendMarkRange("link");
    const { from, to } = editor.state.selection;
    setPop({ kind: "edit", href: String(editor.getAttributes("link").href ?? ""), text: editor.state.doc.textBetween(from, to, " "), from, to, ...place(editor.view.coordsAtPos(to)) });
  };

  useImperativeHandle(ref, () => ({
    replace: (next) => {
      if (!editor) return;
      const { from, to } = editor.state.selection;
      editor.commands.setContent(noteToDoc(next), { emitUpdate: false });
      const end = editor.state.doc.content.size;
      if (editor.isFocused) editor.commands.setTextSelection({ from: Math.min(from, end), to: Math.min(to, end) });
      setPop(null);
    },
    addLink: () => {
      // From the ⋯ menu: it takes the focus back as it closes, so the box opens after that.
      setTimeout(() => {
        editor?.commands.focus();
        editLink();
      }, 60);
    },
    focus: () => {
      if (!editor) return false;
      // Straight on the element: the editor's own command waits a frame, and what's typed meanwhile would land elsewhere.
      editor.view.dom.focus();
      return editor.commands.setTextSelection(editor.state.doc.content.size);
    },
  }));

  const ready = useRef(onReady);
  useEffect(() => {
    if (editor) ready.current?.();
  }, [editor]);

  const removeLink = (p: { from: number; to: number }) => {
    if (!editor) return;
    const chain = editor.chain().focus().setTextSelection({ from: p.from, to: p.to }).unsetLink();
    if (ADDRESS.test(editor.state.doc.textBetween(p.from, p.to))) chain.setMark("plainAddress");
    chain.setTextSelection(p.to).run();
    setPop(null);
  };
  const saveLink = (p: { from: number; to: number }, text: string, href: string) => {
    editor?.chain().focus().insertContentAt({ from: p.from, to: p.to }, { type: "text", text, marks: [{ type: "link", attrs: { href } }] }).unsetMark("link").run();
    setPop(null);
  };

  return (
    <div
      ref={box}
      className="relative min-h-full cursor-text"
      onMouseOver={(e) => {
        const a = (e.target as Element).closest?.("a");
        if (editor && a && editor.view.dom.contains(a) && pop?.kind !== "edit" && editor.state.selection.empty) setPop(linkAt(editor, a as HTMLAnchorElement));
      }}
      onMouseDown={(e) => {
        // The empty space under the text is part of the page: a click there puts the caret at the end.
        if (e.target === e.currentTarget) {
          e.preventDefault();
          editor?.commands.focus("end");
        }
      }}
    >
      <EditorContent editor={editor} className="min-h-full" onBlur={() => pop?.kind === "format" && setTimeout(() => setPop((p) => (p?.kind === "format" ? null : p)), 150)} />
      {pop ? (
        <div className={cn("absolute z-20 rounded-xl border border-line bg-surface p-1 shadow-lg", pop.kind === "edit" ? "w-68 p-3" : "flex max-w-68 items-center gap-0.5")} style={{ top: pop.top, left: pop.left }} data-note-pop={pop.kind}>
          {pop.kind === "link" ? (
            <>
              <a href={safeNoteHref(pop.href) ?? undefined} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-brand hover:bg-surface-muted">
                <ExternalLink className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">{pop.href.replace(/^(https?:\/\/(www\.)?|mailto:|tel:)/i, "")}</span>
              </a>
              <Tool label="Edit link" onClick={() => setPop({ ...pop, kind: "edit", text: editor!.state.doc.textBetween(pop.from, pop.to, " ") })}><Pencil /></Tool>
              <Tool label="Remove link" onClick={() => removeLink(pop)}><Unlink /></Tool>
            </>
          ) : pop.kind === "format" ? (
            <>
              <Tool label="Bold" on={editor?.isActive("bold")} onClick={() => editor?.chain().focus().toggleBold().run()}><Bold /></Tool>
              <Tool label="Heading" on={editor?.isActive("heading")} onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}><Heading2 /></Tool>
              <Tool label="List" on={editor?.isActive("bulletList")} onClick={() => editor?.chain().focus().toggleBulletList().run()}><List /></Tool>
              <Tool label="Link" on={editor?.isActive("link")} onClick={editLink}><Link2 /></Tool>
            </>
          ) : (
            <LinkForm key={`${pop.from}-${pop.to}`} text={pop.text} href={pop.href} onSave={(text, href) => saveLink(pop, text, href)} onRemove={pop.href ? () => removeLink(pop) : undefined} onClose={() => (setPop(null), editor?.commands.focus())} />
          )}
        </div>
      ) : null}
    </div>
  );
}

function Tool({ label, on, onClick, children }: { label: string; on?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} aria-pressed={on} onMouseDown={(e) => e.preventDefault()} onClick={onClick} className={cn("shrink-0 rounded-lg p-1.5 hover:bg-surface-muted hover:text-ink [&_svg]:size-4", on ? "text-brand" : "text-muted")}>
      {children}
    </button>
  );
}

function LinkForm({ text: text0, href: href0, onSave, onRemove, onClose }: { text: string; href: string; onSave: (text: string, href: string) => void; onRemove?: () => void; onClose: () => void }) {
  const [text, setText] = useState(text0);
  const [href, setHref] = useState(href0 || (safeNoteHref(text0) ? text0 : ""));
  const [bad, setBad] = useState(false);
  const save = () => {
    const url = safeNoteHref(href);
    if (!url) return setBad(true);
    onSave(text.trim() || href.trim(), url);
  };
  return (
    <form
      aria-label="Link"
      className="space-y-2"
      onSubmit={(e) => (e.preventDefault(), save())}
      onKeyDown={(e) => {
        if (e.key === "Escape") (e.stopPropagation(), onClose());
      }}
    >
      <div>
        <Label htmlFor="note-link-text">Text</Label>
        <Input id="note-link-text" value={text} onChange={(e) => setText(e.target.value)} placeholder="Brand folder" />
      </div>
      <div>
        <Label htmlFor="note-link-href">Link</Label>
        <Input id="note-link-href" value={href} onChange={(e) => (setHref(e.target.value), setBad(false))} placeholder="https://…" inputMode="url" autoFocus aria-invalid={bad} />
        {bad ? <p role="alert" className="mt-1 text-xs text-danger">That isn&apos;t a web address.</p> : null}
      </div>
      <div className="flex items-center gap-2">
        {onRemove ? <Button variant="ghost" size="sm" className="px-2 text-danger" onClick={onRemove}>Remove</Button> : null}
        <Button variant="ghost" size="sm" className="ml-auto" onClick={onClose}>Cancel</Button>
        <Button type="submit" size="sm">Apply</Button>
      </div>
    </form>
  );
}
