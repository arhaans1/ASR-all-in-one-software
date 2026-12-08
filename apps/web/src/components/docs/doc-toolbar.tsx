"use client";

import type { Editor } from "@tiptap/react";
import { useEditorState } from "@tiptap/react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  ChevronDown,
  Code2,
  Highlighter,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  MessageSquarePlus,
  Minus,
  Quote,
  Redo2,
  RemoveFormatting,
  Strikethrough,
  Table2,
  Underline,
  Undo2,
  Upload,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { MediaPicker } from "@/components/media-picker";
import { Button, cn, Input } from "@/components/ui";
import { DropdownItem, DropdownMenu, DropdownSeparator } from "@/components/ui/overlay";
import { insertImageFiles, type UploadDocImage } from "./doc-images";

function Tool({ label, active, disabled, onClick, children }: { label: string; active?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active ?? undefined}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cn(
        "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-muted hover:text-ink disabled:opacity-40 [&_svg]:size-4",
        active && "bg-brand-soft text-brand hover:bg-brand-soft hover:text-brand",
      )}
    >
      {children}
    </button>
  );
}

const Sep = () => <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-line" />;

const STYLES = [
  { value: "p", label: "Normal text" },
  { value: "1", label: "Heading 1" },
  { value: "2", label: "Heading 2" },
  { value: "3", label: "Heading 3" },
  { value: "4", label: "Heading 4" },
] as const;

/** The formatting bar above a doc (sticky while scrolling). */
export function DocToolbar({ editor, canPickMedia, uploadImage, onComment }: { editor: Editor; canPickMedia: boolean; uploadImage: UploadDocImage; onComment?: () => void }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      style: ([1, 2, 3, 4] as const).find((level) => e.isActive("heading", { level }))?.toString() ?? "p",
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      underline: e.isActive("underline"),
      strike: e.isActive("strike"),
      highlight: e.isActive("highlight"),
      link: e.isActive("link"),
      left: e.isActive({ textAlign: "left" }),
      center: e.isActive({ textAlign: "center" }),
      right: e.isActive({ textAlign: "right" }),
      bullet: e.isActive("bulletList"),
      ordered: e.isActive("orderedList"),
      task: e.isActive("taskList"),
      quote: e.isActive("blockquote"),
      code: e.isActive("codeBlock"),
      table: e.isActive("table"),
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  });
  const [panel, setPanel] = useState<null | "link" | "image">(null);
  const [value, setValue] = useState("");
  const chain = () => editor.chain().focus();

  function openLink() {
    setValue((editor.getAttributes("link").href as string | undefined) ?? "");
    setPanel(panel === "link" ? null : "link");
  }
  function applyLink() {
    const href = value.trim();
    if (!href) chain().extendMarkRange("link").unsetLink().run();
    else {
      const url = /^(https?:|mailto:|tel:|#|\/)/i.test(href) ? href : `https://${href}`;
      if (editor.state.selection.empty && !editor.isActive("link")) chain().insertContent({ type: "text", text: href, marks: [{ type: "link", attrs: { href: url } }] }).run();
      else chain().extendMarkRange("link").setLink({ href: url }).run();
    }
    setPanel(null);
  }
  function insertImage(src: string) {
    const url = src.trim();
    if (!/^https?:\/\//i.test(url)) return;
    chain().setImage({ src: url }).run();
    setPanel(null);
    setValue("");
  }

  return (
    <div data-doc-no-print className="sticky top-0 z-20 -mx-px rounded-t-xl border-b border-line bg-surface/95 backdrop-blur">
      <div role="toolbar" aria-label="Formatting" className="flex flex-wrap items-center gap-0.5 px-2 py-1.5">
        <Tool label="Undo (Ctrl+Z)" disabled={!s.canUndo} onClick={() => chain().undo().run()}>
          <Undo2 />
        </Tool>
        <Tool label="Redo (Ctrl+Shift+Z)" disabled={!s.canRedo} onClick={() => chain().redo().run()}>
          <Redo2 />
        </Tool>
        <Sep />
        <select
          aria-label="Text style"
          value={s.style}
          onChange={(e) => {
            const v = e.target.value;
            if (v === "p") chain().setParagraph().run();
            else chain().setHeading({ level: Number(v) as 1 | 2 | 3 | 4 }).run();
          }}
          className="h-8 shrink-0 rounded-md border-0 bg-transparent pr-7 pl-2 text-sm text-ink hover:bg-surface-muted focus:ring-2 focus:ring-brand/30"
        >
          {STYLES.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <Sep />
        <Tool label="Bold (Ctrl+B)" active={s.bold} onClick={() => chain().toggleBold().run()}>
          <Bold />
        </Tool>
        <Tool label="Italic (Ctrl+I)" active={s.italic} onClick={() => chain().toggleItalic().run()}>
          <Italic />
        </Tool>
        <Tool label="Underline (Ctrl+U)" active={s.underline} onClick={() => chain().toggleUnderline().run()}>
          <Underline />
        </Tool>
        <Tool label="Strikethrough" active={s.strike} onClick={() => chain().toggleStrike().run()}>
          <Strikethrough />
        </Tool>
        <Tool label="Highlight" active={s.highlight} onClick={() => chain().toggleHighlight().run()}>
          <Highlighter />
        </Tool>
        <Tool label="Link (Ctrl+K)" active={s.link || panel === "link"} onClick={openLink}>
          <Link2 />
        </Tool>
        <Sep />
        <Tool label="Align left" active={s.left} onClick={() => chain().setTextAlign("left").run()}>
          <AlignLeft />
        </Tool>
        <Tool label="Align centre" active={s.center} onClick={() => chain().setTextAlign("center").run()}>
          <AlignCenter />
        </Tool>
        <Tool label="Align right" active={s.right} onClick={() => chain().setTextAlign("right").run()}>
          <AlignRight />
        </Tool>
        <Sep />
        <Tool label="Bulleted list" active={s.bullet} onClick={() => chain().toggleBulletList().run()}>
          <List />
        </Tool>
        <Tool label="Numbered list" active={s.ordered} onClick={() => chain().toggleOrderedList().run()}>
          <ListOrdered />
        </Tool>
        <Tool label="Checklist" active={s.task} onClick={() => chain().toggleTaskList().run()}>
          <ListChecks />
        </Tool>
        <Sep />
        <Tool label="Quote" active={s.quote} onClick={() => chain().toggleBlockquote().run()}>
          <Quote />
        </Tool>
        <Tool label="Code block" active={s.code} onClick={() => chain().toggleCodeBlock().run()}>
          <Code2 />
        </Tool>
        <Tool label="Divider" onClick={() => chain().setHorizontalRule().run()}>
          <Minus />
        </Tool>
        <Tool label="Image" active={panel === "image"} onClick={() => (setValue(""), setPanel(panel === "image" ? null : "image"))}>
          <ImagePlus />
        </Tool>
        <DropdownMenu
          align="start"
          trigger={
            <button
              type="button"
              aria-label="Table"
              title="Table"
              className={cn("inline-flex h-8 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-muted hover:bg-surface-muted hover:text-ink [&_svg]:size-4", s.table && "bg-brand-soft text-brand")}
            >
              <Table2 />
              <ChevronDown className="size-3!" />
            </button>
          }
        >
          <DropdownItem onSelect={() => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}>Insert table (3 × 3)</DropdownItem>
          {s.table ? (
            <>
              <DropdownSeparator />
              <DropdownItem onSelect={() => chain().addRowAfter().run()}>Add row below</DropdownItem>
              <DropdownItem onSelect={() => chain().addRowBefore().run()}>Add row above</DropdownItem>
              <DropdownItem onSelect={() => chain().addColumnAfter().run()}>Add column right</DropdownItem>
              <DropdownItem onSelect={() => chain().addColumnBefore().run()}>Add column left</DropdownItem>
              <DropdownItem onSelect={() => chain().toggleHeaderRow().run()}>Header row on/off</DropdownItem>
              <DropdownItem onSelect={() => chain().mergeOrSplit().run()}>Merge or split cells</DropdownItem>
              <DropdownSeparator />
              <DropdownItem onSelect={() => chain().deleteRow().run()}>Delete row</DropdownItem>
              <DropdownItem onSelect={() => chain().deleteColumn().run()}>Delete column</DropdownItem>
              <DropdownItem danger onSelect={() => chain().deleteTable().run()}>
                Delete table
              </DropdownItem>
            </>
          ) : null}
        </DropdownMenu>
        <Sep />
        <Tool
          label="Clear formatting"
          onClick={() =>
            chain()
              .command(({ tr, state }) => {
                // Every mark but comment highlights.
                const { from, to } = state.selection;
                for (const type of Object.values(state.schema.marks)) if (type.name !== "comment") tr.removeMark(from, to, type);
                return true;
              })
              .clearNodes()
              .run()
          }
        >
          <RemoveFormatting />
        </Tool>
        {onComment ? (
          <>
            <Sep />
            <Tool label="Add comment (Ctrl+Alt+M)" onClick={onComment}>
              <MessageSquarePlus />
            </Tool>
          </>
        ) : null}
      </div>
      {panel ? (
        <form
          className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (panel === "link") applyLink();
            else insertImage(value);
          }}
        >
          <Input
            autoFocus
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && (setPanel(null), editor.commands.focus())}
            placeholder={panel === "link" ? "Paste or type a link (empty removes it)" : "Image link (https://…)"}
            aria-label={panel === "link" ? "Link address" : "Image address"}
            className="h-8 max-w-md flex-1 text-sm"
          />
          <Button size="sm" type="submit">
            {panel === "link" ? "Apply" : "Insert"}
          </Button>
          {panel === "image" ? (
            <>
              <input
                ref={fileInput}
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp"
                multiple
                hidden
                aria-label="Image file"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = "";
                  if (files.length && insertImageFiles(editor, uploadImage, files)) setPanel(null);
                }}
              />
              <Button size="sm" variant="secondary" type="button" onClick={() => fileInput.current?.click()}>
                <Upload /> Upload
              </Button>
            </>
          ) : null}
          {panel === "image" && canPickMedia ? <MediaPicker onPick={(url) => insertImage(url)} /> : null}
          <Button size="sm" variant="ghost" type="button" onClick={() => (setPanel(null), editor.commands.focus())}>
            Cancel
          </Button>
        </form>
      ) : null}
    </div>
  );
}
