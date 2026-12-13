"use client";

import { ExternalLink, Globe, Loader2, MoreHorizontal, Save, Settings2, Code2, Trash2, FlaskConical, Copy, History } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Button, Input, Label } from "@/components/ui";
import { Dialog, DropdownItem, DropdownMenu, DropdownSeparator } from "@/components/ui/overlay";
import { SITE_IFRAME_SANDBOX } from "@/lib/site-html";
import type { FormSyncResult } from "@asr/core";
import { deletePageAction, duplicatePageAction, publishPageAction, saveHtmlPageAction, updatePageDetailsAction } from "../actions";

/** Website pages: the HTML on the left, a sandboxed preview on the right; publish when it's ready. */
export function HtmlPageEditor({
  subAccountId,
  pageId,
  initial,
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
  const [html, setHtml] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [preview, setPreview] = useState(initial);
  const [live, setLive] = useState(published);
  const [details, setDetails] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [forms, setForms] = useState<FormSyncResult[] | null>(null);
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

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-2">
          <textarea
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
        <iframe
          title="Preview"
          sandbox={SITE_IFRAME_SANDBOX}
          srcDoc={preview.replace(/\{\{\s*form_action\s*\}\}/g, formAction)}
          className="h-[70vh] w-full rounded-xl border border-line bg-white"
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
