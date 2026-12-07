"use client";

import "./doc-prose.css";
import Highlight from "@tiptap/extension-highlight";
import Image from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import TextAlign from "@tiptap/extension-text-align";
import { CharacterCount, Placeholder } from "@tiptap/extensions";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { AlertTriangle, Check, Eye, Loader2, Printer } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { saveDocAction } from "@/app/s/[subAccountId]/docs/actions";
import { Badge, Button, cn } from "@/components/ui";
import { DocToolbar } from "./doc-toolbar";

/** Images pasted or dropped straight into a doc are kept inline up to this size; bigger ones go through the library. */
const INLINE_IMAGE_MAX = 1_000_000;
/** Autosave: this long after the last keystroke, and at least this often while typing. */
const SAVE_IDLE_MS = 1200;
const SAVE_MAX_WAIT_MS = 8000;

export type DocEditorDoc = { id: string; title: string; html: string; revision: number; updatedAt: string; updatedByName: string | null };
type Status = "saved" | "dirty" | "saving" | "error" | "conflict";

/** The editor's extensions: the same set of blocks and marks the server keeps (@asr/core doc-format). */
export function docExtensions(placeholder = "Start writing, or paste from Google Docs or Word…") {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3, 4] },
      link: { openOnClick: false, autolink: true, defaultProtocol: "https", HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" } },
    }),
    Highlight,
    TextAlign.configure({ types: ["heading", "paragraph"] }),
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: { resizable: true } }),
    Image.configure({ allowBase64: true }),
    Placeholder.configure({ placeholder }),
    CharacterCount,
  ];
}

/** Word's and Google Docs' paste wrappers: conditional comments, Office tags, styles. The editor keeps the rest. */
function cleanPastedHtml(html: string): string {
  return html
    .replace(/<!--\[if[\s\S]*?<!\[endif\]-->/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<\/?o:p[^>]*>/gi, "")
    .replace(/<\/?(w|m|v):[^>]*>/gi, "");
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

function insertImageFiles(editor: Editor, files: File[], pos?: number): boolean {
  const images = files.filter((f) => /^image\/(png|jpe?g|gif|webp)$/.test(f.type));
  if (!images.length) return false;
  for (const file of images) {
    if (file.size > INLINE_IMAGE_MAX) {
      toast.error(`"${file.name}" is over 1 MB. Add it to the media library, then insert it with the image button.`);
      continue;
    }
    void readAsDataUrl(file).then((src) => {
      const chain = editor.chain().focus();
      (pos !== undefined ? chain.insertContentAt(pos, { type: "image", attrs: { src, alt: file.name } }) : chain.setImage({ src, alt: file.name })).run();
    });
  }
  return true;
}

const RELATIVE = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
function ago(iso: string, now: number): string {
  const s = Math.round((new Date(iso).getTime() - now) / 1000);
  if (s > -45) return "just now";
  const m = Math.round(s / 60);
  if (m > -60) return RELATIVE.format(m, "minute");
  const h = Math.round(m / 60);
  if (h > -24) return RELATIVE.format(h, "hour");
  return new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}

/**
 * A doc, Google Docs style: the title, a formatting bar and the page. Saves itself a moment after you stop typing
 * (Ctrl+S saves now); a save made on top of someone else's newer save is refused, and you choose what to keep.
 * Read-only people get the same page without the bar. Embeddable anywhere (the Library uses it): pass the doc as
 * loaded by getDoc and whether this person may edit (docs.edit).
 */
export function DocEditor({
  subAccountId,
  doc,
  canEdit,
  canPickMedia = false,
  className,
  onSaved,
}: {
  subAccountId: string;
  doc: DocEditorDoc;
  canEdit: boolean;
  canPickMedia?: boolean;
  className?: string;
  onSaved?: (saved: { revision: number; updatedAt: string; title: string }) => void;
}) {
  const [title, setTitle] = useState(doc.title === "Untitled document" && !doc.html ? "" : doc.title);
  const [status, setStatus] = useState<Status>("saved");
  const [lastEdit, setLastEdit] = useState({ at: doc.updatedAt, by: doc.updatedByName });
  const [now, setNow] = useState(() => Date.now());
  const revision = useRef(doc.revision);
  const pending = useRef<{ title?: string; html?: string }>({});
  const inFlight = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const firstDirtyAt = useRef<number | null>(null);
  const conflictRevision = useRef<number | null>(null);

  const flush = useCallback(async (): Promise<void> => {
    clearTimeout(timer.current);
    if (inFlight.current) return;
    const change = pending.current;
    if (change.title === undefined && change.html === undefined) return;
    pending.current = {};
    firstDirtyAt.current = null;
    inFlight.current = true;
    setStatus("saving");
    const res = await saveDocAction(subAccountId, doc.id, { ...change, baseRevision: revision.current }).catch(() => ({ ok: false as const, error: "Couldn't save. Check your connection; we'll keep trying." }));
    inFlight.current = false;
    if (res.ok) {
      revision.current = res.revision;
      setLastEdit({ at: res.updatedAt, by: "you" });
      onSaved?.(res);
      if (pending.current.title !== undefined || pending.current.html !== undefined) return void flush();
      setStatus("saved");
      return;
    }
    // Keep what didn't save; newer edits made meanwhile win.
    pending.current = { ...change, ...pending.current };
    if ("conflictRevision" in res && res.conflictRevision) {
      conflictRevision.current = res.conflictRevision;
      setStatus("conflict");
      return;
    }
    setStatus("error");
    timer.current = setTimeout(() => void flush(), 5000);
  }, [subAccountId, doc.id, onSaved]);

  const queue = useCallback(
    (change: { title?: string; html?: string }) => {
      pending.current = { ...pending.current, ...change };
      if (conflictRevision.current !== null) return; // waiting for the person to choose
      setStatus((s) => (s === "saving" ? s : "dirty"));
      firstDirtyAt.current ??= Date.now();
      clearTimeout(timer.current);
      const waited = Date.now() - firstDirtyAt.current;
      timer.current = setTimeout(() => void flush(), waited > SAVE_MAX_WAIT_MS ? 0 : SAVE_IDLE_MS);
    },
    [flush],
  );

  const editor = useEditor({
    extensions: docExtensions(),
    content: doc.html || "",
    editable: canEdit,
    immediatelyRender: false,
    editorProps: {
      attributes: { class: "doc-prose min-h-[50vh]", "aria-label": "Document", spellcheck: "true" },
      transformPastedHTML: cleanPastedHtml,
      handlePaste: (view, event) => {
        const files = Array.from(event.clipboardData?.files ?? []);
        // Rich text from Word or Google Docs also carries an image of itself: keep the text then.
        if (!files.length || event.clipboardData?.getData("text/html")) return false;
        return editorRef.current ? insertImageFiles(editorRef.current, files) : false;
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved) return false;
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (!files.length || !editorRef.current) return false;
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        if (insertImageFiles(editorRef.current, files, pos)) {
          event.preventDefault();
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: e }) => queue({ html: e.getHTML() }),
  });
  const editorRef = useRef<Editor | null>(null);
  editorRef.current = editor;

  const words = useEditorState({ editor, selector: ({ editor: e }) => (e ? (e.storage.characterCount?.words?.() ?? 0) : 0) }) ?? 0;

  // Ctrl/Cmd+S saves now; leaving with unsaved changes asks first; the "edited … ago" line stays fresh.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void flush();
      }
    };
    const onLeave = (e: BeforeUnloadEvent) => {
      if (pending.current.title !== undefined || pending.current.html !== undefined || inFlight.current) e.preventDefault();
    };
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    window.addEventListener("keydown", onKey);
    window.addEventListener("beforeunload", onLeave);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("beforeunload", onLeave);
      clearInterval(tick);
      // Leaving the page inside the app: send what's left.
      void flush();
    };
  }, [flush]);

  function keepMine() {
    if (conflictRevision.current === null) return;
    revision.current = conflictRevision.current;
    conflictRevision.current = null;
    void flush();
  }

  return (
    <div className={cn("mx-auto w-full max-w-[52rem]", className)}>
      <div data-doc-no-print className="mb-2 flex min-h-8 flex-wrap items-center justify-between gap-2 px-1 text-xs text-muted">
        <div className="flex items-center gap-2" aria-live="polite">
          {!canEdit ? (
            <Badge>
              <Eye className="mr-1 inline size-3" />
              View only
            </Badge>
          ) : status === "saving" ? (
            <span className="inline-flex items-center gap-1">
              <Loader2 className="size-3 animate-spin" /> Saving…
            </span>
          ) : status === "dirty" ? (
            <span>Unsaved changes</span>
          ) : status === "error" ? (
            <span className="inline-flex items-center gap-1 text-warning">
              <AlertTriangle className="size-3" /> Not saved yet. Retrying…
            </span>
          ) : status === "saved" ? (
            <span className="inline-flex items-center gap-1" data-testid="doc-saved">
              <Check className="size-3" /> Saved
            </span>
          ) : null}
          <span>
            {lastEdit.by ? `Edited by ${lastEdit.by}` : "Edited"} {ago(lastEdit.at, now)}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span>{words.toLocaleString("en-IN")} {words === 1 ? "word" : "words"}</span>
          <Button size="sm" variant="ghost" type="button" onClick={() => window.print()}>
            <Printer /> Print / PDF
          </Button>
        </div>
      </div>
      {status === "conflict" ? (
        <div data-doc-no-print role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-ink">
          <span>Someone else saved this doc while you were editing. Your latest changes aren&apos;t saved.</span>
          <span className="flex gap-2">
            <Button size="sm" variant="secondary" type="button" onClick={() => window.location.reload()}>
              Load their version
            </Button>
            <Button size="sm" type="button" onClick={keepMine}>
              Keep mine
            </Button>
          </span>
        </div>
      ) : null}
      <div className="doc-page" data-doc-print>
        {canEdit && editor ? <DocToolbar editor={editor} canPickMedia={canPickMedia} /> : null}
        <div className="px-6 pt-8 pb-16 sm:px-14 sm:pt-12">
          {canEdit ? (
            <textarea
              value={title}
              rows={1}
              maxLength={200}
              aria-label="Title"
              placeholder="Untitled document"
              onChange={(e) => {
                const v = e.target.value.replace(/\n/g, " ");
                setTitle(v);
                queue({ title: v.trim() || "Untitled document" });
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  editor?.commands.focus("start");
                }
              }}
              className="field-sizing-content mb-6 block w-full resize-none border-0 bg-transparent p-0 text-[2.25rem] leading-tight font-bold tracking-tight text-ink placeholder:text-subtle focus:ring-0 focus:outline-none"
            />
          ) : (
            <h1 className="mb-6 text-[2.25rem] leading-tight font-bold tracking-tight text-ink">{title || "Untitled document"}</h1>
          )}
          {editor ? <EditorContent editor={editor} /> : <div className="doc-prose min-h-[50vh]" dangerouslySetInnerHTML={{ __html: doc.html }} />}
        </div>
      </div>
    </div>
  );
}
