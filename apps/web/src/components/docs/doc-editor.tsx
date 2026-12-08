"use client";

import "./doc-prose.css";
import Highlight from "@tiptap/extension-highlight";
import Image from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import TextAlign from "@tiptap/extension-text-align";
import { CharacterCount, Placeholder } from "@tiptap/extensions";
import type { Node as PmNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { Mapping } from "@tiptap/pm/transform";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { AlertTriangle, Check, Eye, Loader2, MessageSquare, MessageSquarePlus, Printer } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  addDocCommentAction,
  docCommentsAction,
  loadDocAction,
  saveDocAction,
  saveDocMarksAction,
  type DocCommentsState,
} from "@/app/s/[subAccountId]/docs/actions";
import { Badge, Button, cn } from "@/components/ui";
import { CommentMark, commentRanges, findText, parseDocHtml, withoutComments } from "./comment-mark";
import { DocComments, type CommentDraft } from "./doc-comments";
import { docImageUploader, insertImageFiles } from "./doc-images";
import { DocToolbar } from "./doc-toolbar";
import type { MentionPerson } from "./mention-textarea";

/** Images pasted or dropped straight into a doc are kept inline up to this size; bigger ones go through the library. */
/** Autosave: this long after the last keystroke, and at least this often while typing. */
const SAVE_IDLE_MS = 1200;
const SAVE_MAX_WAIT_MS = 8000;
/** Comments and other people's saves are checked this often while the doc is open. */
const POLL_MS = 20_000;

/** `updatedAt`: when the title or text last changed (the doc's edited_at), by `updatedByName`. */
export type DocEditorDoc = { id: string; title: string; html: string; revision: number; updatedAt: string; updatedByName: string | null };

/** Comments on the doc (docs/DOCS.md "Comments"); leave out for a doc without a comments panel. */
export type DocEditorComments = {
  initial: DocCommentsState;
  /** The people who can be @mentioned. */
  people: MentionPerson[];
  /** The signed-in person (their own comments can be edited and deleted). */
  me: string;
  /** docs.delete: may delete anyone's comment. */
  canModerate: boolean;
  /** A thread to open (from an alert's link). */
  openThread?: string | null;
};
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
    CommentMark,
  ];
}

/** Word's and Google Docs' paste wrappers: conditional comments, Office tags, styles. The editor keeps the rest. */
function cleanPastedHtml(html: string): string {
  return html
    .replace(/<!--\[if[\s\S]*?<!\[endif\]-->/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<\/?o:p[^>]*>/gi, "")
    .replace(/<\/?(w|m|v):[^>]*>/gi, "")
    // Highlights of comments copied from a doc don't come with the text.
    .replace(/\sdata-comment="[^"]*"/gi, "");
}

/** Removes one comment's highlight from the doc in a transaction. */
function removeCommentFrom(tr: Transaction, id: string) {
  const found: { from: number; to: number; mark: import("@tiptap/pm/model").Mark }[] = [];
  tr.doc.descendants((node, pos) => {
    if (!node.isText) return;
    for (const m of node.marks) if (m.type.name === "comment" && m.attrs.id === id) found.push({ from: pos, to: pos + node.nodeSize, mark: m });
  });
  for (const f of found) tr.removeMark(f.from, f.to, f.mark);
}

<<<<<<< HEAD
=======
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
      toast.error(`"${file.name}" is over 1 MB. Add it to the Library, then insert it with the image button.`);
      continue;
    }
    void readAsDataUrl(file).then((src) => {
      const chain = editor.chain().focus();
      (pos !== undefined ? chain.insertContentAt(pos, { type: "image", attrs: { src, alt: file.name } }) : chain.setImage({ src, alt: file.name })).run();
    });
  }
  return true;
}

>>>>>>> origin/main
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
 * (Ctrl+S saves now); a save made on top of someone else's newer save is refused, and you choose what to keep (when
 * they only added or removed comment highlights, theirs are merged in without asking). Read-only people get the same
 * page without the bar. With `comments`, a comments panel: select text and choose Comment, or comment on the whole doc.
 * Embeddable anywhere (the Library uses it): pass the doc as loaded by getDoc and whether this person may edit.
 */
export function DocEditor({
  subAccountId,
  doc,
  canEdit,
  canPickMedia = false,
  comments,
  className,
  onSaved,
}: {
  subAccountId: string;
  doc: DocEditorDoc;
  canEdit: boolean;
  canPickMedia?: boolean;
  comments?: DocEditorComments;
  className?: string;
  onSaved?: (saved: { revision: number; updatedAt: string; title: string }) => void;
}) {
  const [title, setTitle] = useState(doc.title === "Untitled document" && !doc.html ? "" : doc.title);
  const [status, setStatus] = useState<Status>("saved");
  const [stale, setStale] = useState(false);
  const [lastEdit, setLastEdit] = useState({ at: doc.updatedAt, by: doc.updatedByName });
  const [now, setNow] = useState(() => Date.now());
  const revision = useRef(doc.revision);
  const pending = useRef<{ title?: string; html?: string }>({});
  const inFlight = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const firstDirtyAt = useRef<number | null>(null);
  const conflictRevision = useRef<number | null>(null);
  // The doc as last saved (or loaded) and the edits made since, as position maps: someone else's comment highlights
  // (marks don't move positions) are mapped onto the edits that aren't saved yet.
  const baseDoc = useRef<PmNode | null>(null);
  const baseTitle = useRef(doc.title);
  const maps = useRef(new Mapping());
  const merging = useRef(false);

  // Comments.
  const [thread, setThread] = useState<DocCommentsState | null>(comments?.initial ?? null);
  const [panelOpen, setPanelOpen] = useState(() => !!comments && (!!comments.openThread || comments.initial.threads.some((t) => !t.resolvedAt)));
  const [active, setActive] = useState<string | null>(comments?.openThread ?? null);
  const [draft, setDraft] = useState<CommentDraft | null>(null);
  const draftRange = useRef<{ from: number; to: number } | null>(null);
  const [selectionTip, setSelectionTip] = useState<{ top: number; left: number } | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const commentsOn = !!comments && !!thread?.allowComments;
  const commentsOnRef = useRef(commentsOn);
  commentsOnRef.current = commentsOn;
  const openIds = (thread?.threads ?? []).filter((t) => !t.resolvedAt).map((t) => t.id);
  const hasPending = () => pending.current.title !== undefined || pending.current.html !== undefined;
  const activeRef = useRef(active);
  activeRef.current = active;

  /** Scrolls a thread's card into view in the panel and, when asked, its highlighted text in the doc. */
  function showThread(id: string, inDoc: boolean) {
    requestAnimationFrame(() => {
      document.getElementById(`comment-${id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      if (inDoc) document.querySelector(`.ProseMirror [data-comment="${id}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
    });
  }

  /**
   * Someone else saved: fetch their doc. Viewers simply see it. Editors take in their comment highlights when nothing
   * else changed (returns false when the text or title changed: a real conflict).
   */
  const mergeRemote = useCallback(async (): Promise<boolean> => {
    const ed = editorRef.current;
    if (!ed || merging.current) return false;
    merging.current = true;
    try {
      const res = await loadDocAction(subAccountId, doc.id).catch(() => null);
      if (!res?.ok) return false;
      if (res.revision === revision.current) return true;
      if (!canEdit) {
        ed.commands.setContent(res.html || "", { emitUpdate: false });
        revision.current = res.revision;
        baseDoc.current = ed.state.doc;
        baseTitle.current = res.title;
        maps.current = new Mapping();
        setTitle(res.title);
        return true;
      }
      const remote = parseDocHtml(ed.schema, res.html);
      if (!baseDoc.current || res.title !== baseTitle.current || !withoutComments(remote).eq(withoutComments(baseDoc.current))) return false;
      const before = commentRanges(baseDoc.current);
      const after = commentRanges(remote);
      const type = ed.schema.marks.comment!;
      const tr = ed.state.tr;
      for (const [id, ranges] of after) {
        if (before.has(id)) continue;
        for (const [f, t] of ranges) {
          const a = maps.current.map(f, 1);
          const b = maps.current.map(t, -1);
          if (a < b) tr.addMark(a, b, type.create({ id }));
        }
      }
      for (const id of before.keys()) if (!after.has(id)) removeCommentFrom(tr, id);
      revision.current = res.revision;
      baseDoc.current = remote;
      if (tr.docChanged) ed.view.dispatch(tr.setMeta("addToHistory", false));
      return true;
    } finally {
      merging.current = false;
    }
  }, [subAccountId, doc.id, canEdit]);

  const flush = useCallback(async (): Promise<void> => {
    clearTimeout(timer.current);
    if (inFlight.current || !canEdit) return;
    const change = pending.current;
    if (change.title === undefined && change.html === undefined) return;
    pending.current = {};
    firstDirtyAt.current = null;
    inFlight.current = true;
    setStatus("saving");
    const sentDoc = editorRef.current?.state.doc ?? null;
    const sentMaps = maps.current.maps.length;
    const res = await saveDocAction(subAccountId, doc.id, { ...change, baseRevision: revision.current }).catch(() => ({ ok: false as const, error: "Couldn't save. Check your connection; we'll keep trying." }));
    inFlight.current = false;
    if (res.ok) {
      revision.current = res.revision;
      if (sentDoc) baseDoc.current = sentDoc;
      maps.current = new Mapping(maps.current.maps.slice(sentMaps));
      if (change.title !== undefined) baseTitle.current = res.title;
      setLastEdit((e) => (e.at === res.editedAt ? e : { at: res.editedAt, by: "you" }));
      onSaved?.(res);
      if (hasPending()) return void flush();
      setStatus("saved");
      return;
    }
    // Keep what didn't save; newer edits made meanwhile win.
    pending.current = { ...change, ...pending.current };
    if ("conflictRevision" in res && res.conflictRevision) {
      // Only comment highlights changed on the server: take them in and save again.
      if (await mergeRemote()) {
        pending.current.html = editorRef.current?.getHTML() ?? pending.current.html;
        return void flush();
      }
      conflictRevision.current = res.conflictRevision;
      setStatus("conflict");
      return;
    }
    setStatus("error");
    timer.current = setTimeout(() => void flush(), 5000);
  }, [subAccountId, doc.id, onSaved, canEdit, mergeRemote]);

  const queue = useCallback(
    (change: { title?: string; html?: string }) => {
      if (!canEdit) return;
      pending.current = { ...pending.current, ...change };
      if (conflictRevision.current !== null) return; // waiting for the person to choose
      setStatus((s) => (s === "saving" ? s : "dirty"));
      firstDirtyAt.current ??= Date.now();
      clearTimeout(timer.current);
      const waited = Date.now() - firstDirtyAt.current;
      timer.current = setTimeout(() => void flush(), waited > SAVE_MAX_WAIT_MS ? 0 : SAVE_IDLE_MS);
    },
    [flush, canEdit],
  );

  /** Where the floating "Comment" button goes for a selection (beside its end), or nothing. */
  function placeTip(e: Editor) {
    const { empty, to } = e.state.selection;
    if (empty || !commentsOnRef.current || !pageRef.current || e.state.doc.textBetween(e.state.selection.from, to, " ").trim() === "") return setSelectionTip(null);
    try {
      const end = e.view.coordsAtPos(to);
      const box = pageRef.current.getBoundingClientRect();
      setSelectionTip({ top: end.top - box.top - 4, left: Math.min(end.right - box.left + 8, box.width - 44) });
    } catch {
      setSelectionTip(null);
    }
  }

  const uploadImage = useMemo(() => docImageUploader(subAccountId, doc.id), [subAccountId, doc.id]);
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
        return editorRef.current ? insertImageFiles(editorRef.current, uploadImage, files) : false;
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved) return false;
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (!files.length || !editorRef.current) return false;
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        if (insertImageFiles(editorRef.current, uploadImage, files, pos)) {
          event.preventDefault();
          return true;
        }
        return false;
      },
    },
    onCreate: ({ editor: e }) => {
      baseDoc.current = e.state.doc;
    },
    onTransaction: ({ transaction }) => {
      if (!transaction.docChanged) return;
      maps.current.appendMapping(transaction.mapping);
      if (draftRange.current) draftRange.current = { from: transaction.mapping.map(draftRange.current.from, 1), to: transaction.mapping.map(draftRange.current.to, -1) };
    },
    onUpdate: ({ editor: e }) => queue({ html: e.getHTML() }),
    onSelectionUpdate: ({ editor: e }) => {
      placeTip(e);
      // Clicking highlighted text opens its thread.
      const ids = e.state.selection.$head.marks().filter((m) => m.type.name === "comment").map((m) => m.attrs.id as string);
      if (ids.length) {
        const id = activeRef.current && ids.includes(activeRef.current) ? activeRef.current : ids[0]!;
        setActive(id);
        setPanelOpen(true);
        showThread(id, false);
      }
    },
    onBlur: () => setTimeout(() => setSelectionTip(null), 200),
  });
  const editorRef = useRef<Editor | null>(null);
  editorRef.current = editor;

  const words = useEditorState({ editor, selector: ({ editor: e }) => (e ? (e.storage.characterCount?.words?.() ?? 0) : 0) }) ?? 0;

  // Ctrl/Cmd+S saves now; Ctrl/Cmd+Alt+M comments on the selection; leaving with unsaved changes asks first; the
  // "edited … ago" line stays fresh.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void flush();
      }
      if ((e.metaKey || e.ctrlKey) && e.altKey && e.code === "KeyM") {
        e.preventDefault();
        startCommentRef.current();
      }
    };
    const onLeave = (e: BeforeUnloadEvent) => {
      if (hasPending() || inFlight.current) e.preventDefault();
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

  /** New comments and other people's saves while the doc is open. */
  const refresh = useCallback(async () => {
    if (!comments || document.hidden) return;
    const res = await docCommentsAction(subAccountId, doc.id).catch(() => null);
    if (!res?.ok) return;
    setThread({ threads: res.threads, revision: res.revision, allowComments: res.allowComments });
    if (res.revision !== revision.current && !inFlight.current && !hasPending() && conflictRevision.current === null) {
      if (!(await mergeRemote()) && canEdit) setStale(true);
    }
  }, [comments, subAccountId, doc.id, mergeRemote, canEdit]);

  useEffect(() => {
    if (!comments) return;
    const every = setInterval(() => void refresh(), POLL_MS);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(every);
      window.removeEventListener("focus", onFocus);
    };
  }, [comments, refresh]);

  // A thread opened from an alert's link: bring it and its text into view once the doc is shown.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !editor || !comments?.openThread) return;
    opened.current = true;
    showThread(comments.openThread, true);
  }, [editor, comments?.openThread]);

  function onCommentsState(next: DocCommentsState) {
    setThread(next);
    // A deleted thread's highlight was removed on the server: take that in now when nothing is waiting to save.
    if (next.revision !== revision.current && !inFlight.current && !hasPending()) void mergeRemote();
  }

  function startComment() {
    const ed = editorRef.current;
    if (!ed || !commentsOnRef.current) return;
    const { from, to, empty } = ed.state.selection;
    const quote = empty ? "" : ed.state.doc.textBetween(from, to, "\n", " ").trim().slice(0, 2000);
    if (!quote) {
      toast.message("Select the text you want to comment on first.");
      return;
    }
    draftRange.current = { from, to };
    setDraft({ quote });
    setActive(null);
    setPanelOpen(true);
    setSelectionTip(null);
  }
  const startCommentRef = useRef(startComment);
  startCommentRef.current = startComment;

  /** Saves a highlight for someone who can't edit the doc (editors' highlights go with their autosave). */
  async function saveMarksAsViewer(id: string, quote: string, retry = true): Promise<void> {
    const ed = editorRef.current;
    if (!ed) return;
    const res = await saveDocMarksAction(subAccountId, doc.id, { html: ed.getHTML(), baseRevision: revision.current }).catch(() => null);
    if (res?.ok) {
      revision.current = res.revision;
      baseDoc.current = ed.state.doc;
      return;
    }
    if (res && !res.ok && res.conflictRevision && retry && (await mergeRemote())) {
      const range = findText(ed.state.doc, quote);
      if (range) {
        ed.view.dispatch(ed.state.tr.addMark(range[0], range[1], ed.schema.marks.comment!.create({ id })).setMeta("addToHistory", false));
        return saveMarksAsViewer(id, quote, false);
      }
    }
    toast.error("The comment is saved, but its text couldn't be highlighted (the doc changed). Reload to see it.");
  }

  async function submitDraft(body: string): Promise<boolean> {
    const ed = editorRef.current;
    if (!ed || !draft) return false;
    const res = await addDocCommentAction(subAccountId, doc.id, { body, quote: draft.quote }).catch(() => null);
    if (!res?.ok) {
      toast.error(res?.error ?? "Couldn't reach the server. Try again.");
      return false;
    }
    setThread({ threads: res.threads, revision: res.revision, allowComments: res.allowComments });
    let range: [number, number] | null = draftRange.current && draftRange.current.from < draftRange.current.to ? [draftRange.current.from, draftRange.current.to] : null;
    if (!range || ed.state.doc.textBetween(range[0], range[1], "\n", " ").trim() !== draft.quote) range = findText(ed.state.doc, draft.quote) ?? range;
    draftRange.current = null;
    setDraft(null);
    setActive(res.id);
    if (range) {
      ed.view.dispatch(ed.state.tr.addMark(range[0], range[1], ed.schema.marks.comment!.create({ id: res.id })).setMeta("addToHistory", false));
      if (!canEdit) await saveMarksAsViewer(res.id, draft.quote);
    }
    return true;
  }

  function keepMine() {
    if (conflictRevision.current === null) return;
    revision.current = conflictRevision.current;
    conflictRevision.current = null;
    void flush();
  }

  const openCount = openIds.length;
  // Highlights: open threads only (resolved ones keep their mark in the doc, unstyled, and come back if reopened).
  const highlightCss = openIds.length
    ? `${openIds.map((id) => `.doc-prose [data-comment="${id}"]`).join(",")}{background-color:rgb(250 204 21 / .28);border-bottom:2px solid rgb(234 179 8 / .7);cursor:pointer}` +
      (active && openIds.includes(active) ? `.doc-prose [data-comment="${active}"]{background-color:rgb(250 204 21 / .6)}` : "")
    : "";

  return (
    <div className={cn("mx-auto flex w-full max-w-[52rem] items-start gap-6", comments && panelOpen && "xl:max-w-[74rem]", className)}>
      {highlightCss ? <style data-doc-no-print>{`@media screen{${highlightCss}}`}</style> : null}
      <div className="min-w-0 flex-1">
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
            {comments ? (
              <Button size="sm" variant={panelOpen ? "secondary" : "ghost"} type="button" aria-expanded={panelOpen} onClick={() => setPanelOpen((o) => !o)}>
                <MessageSquare /> Comments{openCount ? ` (${openCount})` : ""}
              </Button>
            ) : null}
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
        ) : stale && status === "saved" ? (
          <div data-doc-no-print role="status" className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface-muted px-4 py-3 text-sm text-ink">
            <span>Someone else changed this doc.</span>
            <Button size="sm" variant="secondary" type="button" onClick={() => window.location.reload()}>
              Load the latest
            </Button>
          </div>
        ) : null}
        <div className="doc-page relative" data-doc-print ref={pageRef}>
          {canEdit && editor ? <DocToolbar editor={editor} canPickMedia={canPickMedia} uploadImage={uploadImage} onComment={commentsOn ? startComment : undefined} /> : null}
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
          {selectionTip ? (
            <button
              type="button"
              data-doc-no-print
              aria-label="Comment"
              title="Comment (Ctrl+Alt+M)"
              onMouseDown={(e) => e.preventDefault()}
              onClick={startComment}
              style={{ top: selectionTip.top, left: selectionTip.left }}
              className="absolute z-30 inline-flex size-9 items-center justify-center rounded-full border border-line bg-surface text-ink shadow-md hover:bg-surface-muted"
            >
              <MessageSquarePlus className="size-4" />
            </button>
          ) : null}
        </div>
      </div>
      {comments && thread && panelOpen ? (
        <DocComments
          subAccountId={subAccountId}
          docId={doc.id}
          state={thread}
          onState={onCommentsState}
          me={comments.me}
          canModerate={comments.canModerate}
          canToggle={canEdit}
          people={comments.people}
          active={active}
          onActivate={(id) => {
            if (id === active) return;
            setActive(id);
            if (id) showThread(id, true);
          }}
          draft={draft}
          onDraftSubmit={submitDraft}
          onDraftCancel={() => ((draftRange.current = null), setDraft(null))}
          onClose={() => setPanelOpen(false)}
          className="fixed inset-y-0 right-0 z-40 w-[22rem] max-w-full overflow-y-auto border-l border-line bg-surface p-4 shadow-xl xl:sticky xl:top-4 xl:z-auto xl:max-h-[calc(100vh-2rem)] xl:w-80 xl:shrink-0 xl:rounded-xl xl:border xl:shadow-none"
        />
      ) : null}
    </div>
  );
}
