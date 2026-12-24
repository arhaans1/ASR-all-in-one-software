"use client";

import { ExternalLink, Globe, Loader2, MoreHorizontal, Save, Settings2, Code2, Trash2, FlaskConical, Copy, History, MousePointerClick, Sparkles, Type, Undo2 } from "lucide-react";
import { LibraryLinkPicker } from "@/components/library-link-picker";
import { IntentLink as Link } from "@/components/intent-link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Button, Input, Label } from "@/components/ui";
import { Dialog, DropdownItem, DropdownMenu, DropdownSeparator } from "@/components/ui/overlay";
import { EmbedFrame } from "@/components/embed-frame";
import { SITE_IFRAME_SANDBOX } from "@/lib/site-html";
import type { FormSyncResult } from "@asr/core";
import { applyPreviewImageEdit, applyPreviewTextEdit, mapHtmlSource } from "@asr/core/html-source-map";
import { withEditBridge } from "@/lib/html-edit-bridge";
import { deletePageAction, duplicatePageAction, publishPageAction, saveHtmlPageAction, updatePageDetailsAction } from "../actions";

/** The AI panel stays open across the reload after the AI changed the page (the editor remounts on the new draft). */
const aiOpenAfterReload = new Set<string>();

/** Website pages: the HTML on the left, a sandboxed preview on the right; publish when it's ready. */
export function HtmlPageEditor({
  subAccountId,
  pageId,
  initial: stored,
  published,
  liveUrl,
  formAction,
  title,
  slug,
}: {
  subAccountId: string;
  pageId: string;
  initial: string;
  published: { at: string | null; inSync: boolean };
  liveUrl: string;
  formAction: string;
  title: string;
  slug: string;
}) {
  // The code box works in "\n" line breaks (a textarea's value and selection always do); pages pasted into a form were
  // stored with "\r\n", which put "Find in code" a character off per line.
  const initial = useMemo(() => stored.replace(/\r\n?/g, "\n"), [stored]);
  const [html, setHtml] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [preview, setPreview] = useState(initial);
  const [live, setLive] = useState(published);
  const [details, setDetails] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [forms, setForms] = useState<FormSyncResult[] | null>(null);
  // Click-to-edit (docs/CUSTOM-PAGES.md "Editing in the preview").
  const [view, setView] = useState<"split" | "code" | "preview">("split");
  const [mode, setMode] = useState<"off" | "select" | "text">("off");
  const [undo, setUndo] = useState<string[]>([]);
  // "Ask AI" (docs/AI-BUILDER.md "In the page editor"): the chat (PageAiChat, outside this editor) shows in #page-ai-slot.
  const [aiOpen, setAiOpen] = useState(() => aiOpenAfterReload.has(pageId));
  useEffect(() => void aiOpenAfterReload.delete(pageId), [pageId]);
  const aiOpenRef = useRef(aiOpen);
  aiOpenRef.current = aiOpen;
  const frame = useRef<HTMLIFrameElement>(null);
  const code = useRef<HTMLTextAreaElement>(null);
  const scrollY = useRef(0);
  const [saving, startSave] = useTransition();
  const [publishing, startPublish] = useTransition();
  const latest = useRef(html);
  latest.current = html;
  const dirty = html !== saved;
  const router = useRouter();
  // "Duplicate" (docs/DUPLICATE.md): a draft copy of the saved page, opened in the editor.
  const duplicate = async () => {
    if (dirty && !window.confirm("Your unsaved changes won't be in the copy. Duplicate the last saved version?")) return;
    const res = await duplicatePageAction(subAccountId, pageId);
    if (!res.ok) return void toast.error(res.error);
    toast.success("Copy made. It's a draft until you publish it.");
    router.push(`/s/${subAccountId}/pages/${res.data}`);
  };

  // The preview follows the code after a short pause.
  useEffect(() => {
    const t = setTimeout(() => setPreview(html), 600);
    return () => clearTimeout(t);
  }, [html]);

  // The preview shows the page with each element's place in the code; the script reports clicks and typed text.
  const mapped = useMemo(() => {
    const { annotated, spans } = mapHtmlSource(preview);
    return { source: preview, spans, doc: withEditBridge(annotated, scrollY.current).replace(/\{\{\s*form_action\s*\}\}/g, formAction) };
  }, [preview, formAction]);
  const mappedRef = useRef(mapped);
  mappedRef.current = mapped;
  const modeRef = useRef(mode);
  modeRef.current = mode;

  const showInCode = useCallback((start: number, end: number) => {
    setView((v) => (v === "preview" ? "split" : v));
    requestAnimationFrame(() => {
      const el = code.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(start, end);
      const line = el.value.slice(0, start).split("\n").length - 1;
      const lh = parseFloat(getComputedStyle(el).lineHeight) || 18;
      el.scrollTop = Math.max(0, line * lh - el.clientHeight / 3);
    });
  }, []);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const d = (e.data ?? {}) as { source?: string; type?: string; id?: number; y?: number; text?: string | null; html?: string | null; src?: string };
      if (d.source !== "asr-html-edit") return;
      const m = mappedRef.current;
      if (d.type === "ready") {
        frame.current.contentWindow?.postMessage({ source: "asr-html-edit-parent", type: "mode", mode: modeRef.current }, "*");
      } else if (d.type === "scroll" && typeof d.y === "number") {
        scrollY.current = d.y;
      } else if (d.type === "pick" && typeof d.id === "number") {
        const span = m.spans[d.id];
        if (span && latest.current === m.source) {
          showInCode(span.start, span.end);
          // With the AI panel open, the picked element goes with the next message.
          const html = m.source.slice(span.start, span.end);
          const label = /^<([a-z][\w-]*)/i.exec(html)?.[1]?.toLowerCase() ?? "element";
          if (aiOpenRef.current) window.dispatchEvent(new CustomEvent("asr:page-ai", { detail: { pageId, html, label } }));
        }
      } else if ((d.type === "text" || d.type === "image") && typeof d.id === "number") {
        if (latest.current !== m.source) return void toast.error("The code changed while you were editing. Try again in a moment.");
        let next: string | null = null;
        if (d.type === "text") next = applyPreviewTextEdit(m.source, m.spans, d.id, { text: d.text, html: d.html });
        else {
          const url = window.prompt("New image address (https://…). Upload pictures in Media and copy their link.", d.src ?? "");
          if (url === null) return;
          next = applyPreviewImageEdit(m.source, m.spans, d.id, url);
          if (next === null) return void toast.error("Use an https:// image address.");
        }
        if (next === null || next === m.source) return;
        setUndo((u) => [...u.slice(-49), m.source]);
        setHtml(next);
        setPreview(next);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [showInCode, pageId]);

  useEffect(() => {
    frame.current?.contentWindow?.postMessage({ source: "asr-html-edit-parent", type: "mode", mode }, "*");
  }, [mode]);

  const undoEdit = () => {
    const prev = undo[undo.length - 1];
    if (prev === undefined) return;
    setUndo((u) => u.slice(0, -1));
    setHtml(prev);
    setPreview(prev);
  };

  useEffect(() => {
    const onLeave = (e: BeforeUnloadEvent) => {
      if (latest.current !== saved) e.preventDefault();
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, [saved]);

  const save = useCallback(async () => {
    const value = latest.current;
    const res = await saveHtmlPageAction(subAccountId, pageId, value);
    if (!res.ok) {
      toast.error(res.error);
      return false;
    }
    const next = res.data.html;
    if (next !== value) {
      // New forms' ids replace data-asr-form="auto"; keep typing since the save in step.
      const ids = res.data.forms.filter((f) => f.created && f.formId).map((f) => f.formId!);
      setHtml((current) => (current === value ? next : ids.reduce((h, id) => h.replace(/(data-asr-form\s*=\s*)(["'])\s*auto\s*\2/i, `$1$2${id}$2`), current)));
    }
    setSaved(next);
    setForms(res.data.forms.length ? res.data.forms : null);
    setLive((l) => ({ ...l, inSync: false }));
    return true;
  }, [subAccountId, pageId]);

  // The AI works on the saved draft: unsaved code is saved before a message goes; its changes then load here.
  useEffect(() => {
    const onSend = (e: Event) => {
      const d = (e as CustomEvent<{ pageId?: string; waitFor?: Promise<boolean>[] }>).detail;
      if (d?.pageId === pageId && latest.current !== saved) d.waitFor?.push(save());
    };
    const onChanged = (e: Event) => {
      if ((e as CustomEvent<{ pageId?: string }>).detail?.pageId !== pageId) return;
      if (latest.current !== saved && !window.confirm("The AI changed this page. Load its version? What you typed since the last save is lost.")) return;
      if (aiOpenRef.current) aiOpenAfterReload.add(pageId);
      router.refresh();
    };
    window.addEventListener("asr:page-ai-send", onSend);
    window.addEventListener("asr:page-changed", onChanged);
    return () => {
      window.removeEventListener("asr:page-ai-send", onSend);
      window.removeEventListener("asr:page-changed", onChanged);
    };
  }, [pageId, saved, save, router]);

  const publish = (on: boolean) =>
    startPublish(async () => {
      if (on && latest.current !== saved && !(await save())) return;
      const res = await publishPageAction(subAccountId, pageId, on);
      if (!res.ok) return void toast.error(res.error);
      setLive({ at: on ? new Date().toISOString() : null, inSync: on });
      toast.success(on ? "Your page is live." : "Page unpublished.");
    });

  return (
    <div>
      <div className="sticky top-14 z-30 -mx-4 mb-4 flex flex-wrap items-center gap-2 border-b border-line bg-canvas/90 px-4 py-2 backdrop-blur sm:-mx-6 sm:px-6 lg:top-0 lg:-mx-8 lg:px-8">
        <span className="text-xs text-muted">{dirty ? "Unsaved changes" : "Saved"}</span>
        <Badge>HTML page</Badge>
        <div className="ml-auto flex items-center gap-2">
          {live.at ? (
            <a href={liveUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm text-muted hover:text-ink">
              View live <ExternalLink className="size-3.5" />
            </a>
          ) : null}
          <Button size="sm" variant="secondary" onClick={() => startSave(async () => void ((await save()) && toast.success("Draft saved.")))} disabled={saving || !dirty}>
            {saving ? <Loader2 className="animate-spin" /> : <Save />} Save draft
          </Button>
          <Button size="sm" onClick={() => publish(true)} disabled={publishing || (live.at !== null && live.inSync && !dirty)}>
            {publishing ? <Loader2 className="animate-spin" /> : <Globe />}
            {live.at ? (live.inSync && !dirty ? "Live" : "Update live page") : "Publish"}
          </Button>
          <DropdownMenu trigger={<Button size="sm" variant="secondary" aria-label="More"><MoreHorizontal /></Button>}>
            <DropdownItem onSelect={() => setDetails(true)}>
              <Settings2 /> Page details
            </DropdownItem>
            <DropdownItem asChild>
              <Link href={`/s/${subAccountId}/pages/${pageId}/tracking`}>
                <Code2 /> Tracking code
              </Link>
            </DropdownItem>
            <DropdownItem onSelect={() => void duplicate()}>
              <Copy /> Duplicate
            </DropdownItem>
            <DropdownItem asChild>
              <Link href={`/s/${subAccountId}/pages/${pageId}/history`}>
                <History /> Version history
              </Link>
            </DropdownItem>
            <DropdownItem asChild>
              <Link href={`/s/${subAccountId}/pages/${pageId}/split-test`}>
                <FlaskConical /> A/B test
              </Link>
            </DropdownItem>
            {live.at ? (
              <DropdownItem onSelect={() => publish(false)}>
                <Globe /> Unpublish
              </DropdownItem>
            ) : null}
            <DropdownSeparator />
            <DropdownItem danger onSelect={() => setConfirmDelete(true)}>
              <Trash2 /> Delete page
            </DropdownItem>
          </DropdownMenu>
        </div>
      </div>

      <div className="mb-2 flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border border-line p-0.5" role="group" aria-label="Layout">
          {(["split", "code", "preview"] as const).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setView(v)}
              aria-pressed={view === v}
              className={`rounded-md px-2.5 py-1 text-xs ${view === v ? "bg-brand/10 font-medium text-ink" : "text-muted hover:text-ink"}`}
            >
              {v === "split" ? "Code and preview" : v === "code" ? "Code" : "Preview"}
            </button>
          ))}
        </div>
        {view !== "code" ? (
          <>
            <Button size="sm" variant={mode === "text" ? "primary" : "secondary"} aria-pressed={mode === "text"} onClick={() => setMode((m) => (m === "text" ? "off" : "text"))} title="Click text in the preview to type over it; click an image to change it">
              <Type /> Edit text
            </Button>
            <Button size="sm" variant={mode === "select" ? "primary" : "secondary"} aria-pressed={mode === "select"} onClick={() => setMode((m) => (m === "select" ? "off" : "select"))} title="Click something in the preview to find it in the code">
              <MousePointerClick /> Find in code
            </Button>
          </>
        ) : null}
        <Button size="sm" variant={aiOpen ? "primary" : "secondary"} aria-pressed={aiOpen} onClick={() => setAiOpen((o) => !o)} title="Ask AI to change this page">
          <Sparkles /> Ask AI
        </Button>
        {view !== "preview" ? <LibraryLinkPicker target={() => code.current} ariaLabel="Insert a link to a Library file in the code" /> : null}
        {undo.length ? (
          <Button size="sm" variant="ghost" onClick={undoEdit}>
            <Undo2 /> Undo preview edit
          </Button>
        ) : null}
        {mode === "text" ? <span className="text-xs text-muted">Enter keeps it, Esc cancels. Links and forms are paused.</span> : null}
      </div>
      {aiOpen ? (
        <div className="mb-3 rounded-xl border border-line bg-surface p-3">
          <p className="text-xs text-muted">Tip: turn on Find in code and click a part of the preview to ask about just that part.</p>
          <div id="page-ai-slot" data-page-id={pageId} />
        </div>
      ) : null}
      <div className={`grid gap-4 ${view === "split" ? "lg:grid-cols-2" : ""}`}>
        <div className={`space-y-2 ${view === "preview" ? "hidden" : ""}`}>
          <textarea
            ref={code}
            value={html}
            onChange={(e) => setHtml(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "s") {
                e.preventDefault();
                startSave(async () => void ((await save()) && toast.success("Draft saved.")));
              }
            }}
            spellCheck={false}
            aria-label="Page HTML"
            className="h-[70vh] w-full resize-y rounded-xl border border-line bg-surface p-3 font-mono text-xs leading-relaxed text-ink focus:border-brand focus:outline-none"
          />
          <p className="text-xs text-muted">
            Forms: <code>{'<form method="post" action="{{form_action}}">'}</code> with fields named <code>name</code>, <code>email</code>, <code>phone</code> (any others are saved as a note). Each lead becomes a contact with a deal in
            your “Website Leads” pipeline at “New Lead”. Link to your other pages by their web address, e.g. <code>href=&quot;about&quot;</code>. Or use{" "}
            <code>{'<form data-asr-form="auto" data-asr-form-name="…">'}</code>: saving makes a form in Forms from its inputs (their answers are saved on the contact).
          </p>
          {forms ? <FieldsDetected subAccountId={subAccountId} forms={forms} /> : null}
        </div>
        <EmbedFrame
          frameRef={frame}
          title="Preview"
          sandbox={SITE_IFRAME_SANDBOX}
          html={mapped.doc}
          className={`h-[70vh] w-full rounded-xl border border-line bg-white ${view === "code" ? "hidden" : ""}`}
        />
      </div>

      <Dialog open={details} onOpenChange={setDetails} title="Page details" description="Name and web address. The page's own <title> and meta tags are what Google shows.">
        <ActionForm action={updatePageDetailsAction.bind(null, subAccountId, pageId)} successMessage="Page details saved." className="space-y-3">
          <div>
            <Label htmlFor="page-title">Page name</Label>
            <Input id="page-title" name="title" defaultValue={title} required />
          </div>
          <div>
            <Label htmlFor="page-slug">Web address</Label>
            <Input id="page-slug" name="slug" defaultValue={slug} required pattern="[a-z0-9]([a-z0-9\-]{0,62}[a-z0-9])?" title="Lowercase letters, numbers and dashes" />
          </div>
          <div className="flex justify-end">
            <SubmitButton size="sm">Save details</SubmitButton>
          </div>
        </ActionForm>
      </Dialog>

      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete} title="Delete this page?" description="It goes offline immediately. This can't be undone.">
        <ActionForm action={deletePageAction.bind(null, subAccountId, pageId)}>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
            <SubmitButton variant="danger">Delete page</SubmitButton>
          </div>
        </ActionForm>
      </Dialog>
    </div>
  );
}

/** What saving did to the page's data-asr-form forms (docs/CUSTOM-PAGES.md "Forms from your HTML"). */
function FieldsDetected({ subAccountId, forms }: { subAccountId: string; forms: FormSyncResult[] }) {
  return (
    <div className="space-y-3 rounded-xl border border-line bg-surface p-3 text-xs">
      <p className="font-medium text-ink">Fields detected</p>
      {forms.map((f, i) => (
        <div key={f.formId ?? i} className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            {f.formId ? (
              <Link href={`/s/${subAccountId}/forms/${f.formId}`} className="font-medium text-brand hover:underline">
                {f.name}
              </Link>
            ) : (
              <span className="font-medium text-ink">{f.name}</span>
            )}
            {f.created ? <Badge>New form</Badge> : f.updated ? <Badge>Updated</Badge> : null}
          </div>
          {f.fields.length ? (
            <ul className="grid gap-x-4 gap-y-0.5 text-muted sm:grid-cols-2">
              {f.fields.map((x) => (
                <li key={x.input}>
                  <code className="text-ink">{x.input}</code> → {x.contactField ? x.contactField.replace("_", " ") : x.label}
                </li>
              ))}
            </ul>
          ) : null}
          {f.warnings.map((w) => (
            <p key={w} className="text-amber-700 dark:text-amber-400">
              {w}
            </p>
          ))}
        </div>
      ))}
    </div>
  );
}
