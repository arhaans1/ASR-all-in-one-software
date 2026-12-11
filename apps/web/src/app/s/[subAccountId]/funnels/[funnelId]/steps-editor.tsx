"use client";

import { FUNNEL_PAGE_TYPE_KEYS, FUNNEL_PAGE_TYPES, type FunnelPageType } from "@asr/core/funnel-settings";
import { ArrowDown, ArrowUp, Check, Copy, CopyPlus, ExternalLink, FileText, Globe, GripVertical, Link2, Loader2, MonitorPlay, Pencil, Plus, ShoppingCart, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";
import { Badge, Button, Input, Label, Select } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { QrButton } from "@/components/qr-code";
import {
  addFunnelStepAction,
  duplicateFunnelStepAction,
  funnelStepReferencesAction,
  moveFunnelStepAction,
  publishFunnelStepPageAction,
  removeFunnelStepAction,
  renameFunnelStepAction,
  setFunnelStepPathAction,
  setFunnelStepUrlAction,
} from "../actions";

export type EditorStep = {
  id: string;
  name: string;
  kind: string;
  /** Page steps: what the page is for (opt-in, sales, …). */
  pageType?: FunnelPageType | null;
  url: string | null;
  slug: string | null;
  pageId: string | null;
  publishedAt: string | null;
  /** What the step shows under its name when it isn't a page (filled link, room, …). */
  detail: string;
  webinarHref?: string | null;
};

type Props = {
  subAccountId: string;
  funnelId: string;
  origin: string;
  steps: EditorStep[];
  canEdit: boolean;
  live: boolean;
  /** A funnel started from scratch: it can have no steps at all. */
  scratch?: boolean;
  /** The account's pages, for "Add step → copy of a page". */
  pages?: { id: string; title: string }[];
};

const ICONS: Record<string, ReactNode> = {
  page: <FileText className="size-4 text-subtle" />,
  webinar: <MonitorPlay className="size-4 text-subtle" />,
  checkout: <ShoppingCart className="size-4 text-subtle" />,
};

function useRun() {
  const [busy, start] = useTransition();
  const router = useRouter();
  const run = (fn: () => Promise<{ ok?: boolean; error?: string } | { ok: true; data: unknown }>, done?: string, after?: () => void) =>
    start(async () => {
      const res = (await fn()) as { ok?: boolean; error?: string };
      if (!res.ok) return void toast.error(res.error ?? "Something went wrong.");
      if (done) toast.success(done);
      after?.();
      router.refresh();
    });
  return { busy, run };
}

export function StepsEditor({ subAccountId, funnelId, origin, steps, canEdit, live, scratch = false, pages = [] }: Props) {
  const { busy, run } = useRun();
  const [dragId, setDragId] = useState<string | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const drop = (to: number) => {
    const id = dragId;
    setDragId(null);
    setOverIndex(null);
    const from = steps.findIndex((s) => s.id === id);
    if (!id || from < 0 || from === to) return;
    run(() => moveFunnelStepAction(subAccountId, funnelId, id, to));
  };
  return (
    <div>
      {steps.length === 0 ? (
        <div className="px-5 py-8 text-center" data-testid="funnel-no-steps">
          <p className="text-sm font-medium text-ink">No steps yet</p>
          <p className="mt-1 text-sm text-muted">Add the pages of your funnel in the order visitors go through them: an opt-in or sales page first, then an order, upsell or thank-you page…</p>
        </div>
      ) : null}
      <ol className="divide-y divide-line">
        {steps.map((s, i) => (
          <StepRow
            key={s.id}
            {...{ subAccountId, funnelId, origin, canEdit, live, scratch }}
            step={s}
            index={i}
            count={steps.length}
            busy={busy}
            onMove={(to) => run(() => moveFunnelStepAction(subAccountId, funnelId, s.id, to))}
            drag={
              canEdit
                ? {
                    dragging: dragId === s.id,
                    over: overIndex === i && dragId !== null && dragId !== s.id,
                    onStart: () => setDragId(s.id),
                    onEnd: () => (setDragId(null), setOverIndex(null)),
                    onOver: () => setOverIndex(i),
                    onDrop: () => drop(i),
                  }
                : null
            }
          />
        ))}
      </ol>
      {canEdit ? (
        <div className="border-t border-line px-5 py-3">
          <AddStep subAccountId={subAccountId} funnelId={funnelId} steps={steps} pages={pages} />
        </div>
      ) : null}
    </div>
  );
}

type Drag = { dragging: boolean; over: boolean; onStart: () => void; onEnd: () => void; onOver: () => void; onDrop: () => void };

function StepRow({
  subAccountId,
  funnelId,
  origin,
  canEdit,
  live,
  scratch,
  step: s,
  index,
  count,
  busy,
  onMove,
  drag,
}: Omit<Props, "steps" | "pages"> & { step: EditorStep; index: number; count: number; busy: boolean; onMove: (to: number) => void; drag: Drag | null }) {
  const base = `/s/${subAccountId}`;
  const [editing, setEditing] = useState<"name" | "path" | "url" | null>(null);
  const { busy: copying, run } = useRun();
  const pageUrl = s.slug ? `${origin}/p/${subAccountId}/${s.slug}` : null;
  const canCopy = s.kind === "page" || s.kind === "link" || s.kind === "checkout";
  return (
    <li
      className={`flex flex-wrap items-start gap-x-3 gap-y-2 px-4 py-3 sm:flex-nowrap sm:px-5 ${drag?.dragging ? "opacity-50" : ""} ${drag?.over ? "bg-brand-soft" : ""}`}
      data-step={s.name}
      draggable={!!drag && !editing}
      onDragStart={(e) => {
        if (!drag) return;
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", s.id);
        drag.onStart();
      }}
      onDragEnd={() => drag?.onEnd()}
      onDragOver={(e) => {
        if (!drag) return;
        e.preventDefault();
        drag.onOver();
      }}
      onDrop={(e) => {
        if (!drag) return;
        e.preventDefault();
        drag.onDrop();
      }}
    >
      {drag ? (
        <span className="mt-1.5 cursor-grab text-subtle" title="Drag to reorder" aria-hidden>
          <GripVertical className="size-4" />
        </span>
      ) : null}
      <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-surface-muted text-xs font-semibold text-muted">{index + 1}</span>
      <span className="mt-1.5">{ICONS[s.kind] ?? <Link2 className="size-4 text-subtle" />}</span>
      <div className="min-w-0 flex-1">
        {editing === "name" ? (
          <InlineEdit
            label="Step name"
            initial={s.name}
            maxLength={80}
            onCancel={() => setEditing(null)}
            onSave={(v) => renameFunnelStepAction(subAccountId, funnelId, s.id, v)}
            onSaved={() => setEditing(null)}
          />
        ) : (
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-medium break-words text-ink">{s.name}</span>
            {canEdit ? (
              <button type="button" onClick={() => setEditing("name")} className="text-subtle hover:text-ink" aria-label={`Rename "${s.name}"`}>
                <Pencil className="size-3.5" />
              </button>
            ) : null}
            {s.kind === "page" && s.pageType && s.pageType !== "custom" ? <span className="text-xs text-muted">{FUNNEL_PAGE_TYPES[s.pageType].label}</span> : null}
            {s.kind === "page" ? s.publishedAt ? <Badge tone="success">Published</Badge> : <Badge>Draft</Badge> : null}
          </span>
        )}

        {s.kind === "page" && s.slug ? (
          editing === "path" ? (
            <InlineEdit
              label="Web address"
              prefix={`${origin.replace(/^https?:\/\//, "")}/p/${subAccountId.slice(0, 8)}…/`}
              initial={s.slug}
              maxLength={64}
              normalize={(v) => v.toLowerCase().replace(/[^a-z0-9-]+/g, "-")}
              hint="Lowercase letters, numbers and dashes. The old address keeps working: visitors are sent on to the new one (308), and this funnel's forms are updated."
              onCancel={() => setEditing(null)}
              onSave={(v) => setFunnelStepPathAction(subAccountId, funnelId, s.id, v)}
              onSaved={() => setEditing(null)}
              done="Address changed. The old one now sends visitors here."
            />
          ) : (
            <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
              <span className="truncate font-mono">/{s.slug}</span>
              <CopyButton value={pageUrl!} name={s.name} />
              <QrButton url={pageUrl!} name={s.name} />
              <a href={pageUrl!} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-ink" aria-label={`Open the page "${s.name}" in a new tab`}>
                <ExternalLink className="size-3.5" /> {s.publishedAt ? "Open" : "Open (drafts show a 404)"}
              </a>
              {canEdit ? (
                <button type="button" onClick={() => setEditing("path")} className="font-medium text-brand hover:underline">
                  Change address
                </button>
              ) : null}
            </span>
          )
        ) : (s.kind === "link" || s.kind === "checkout") && editing === "url" ? (
          <InlineEdit
            label="Link"
            initial={s.url ?? ""}
            maxLength={2000}
            hint="A full https:// link, or a funnel field such as {{funnel.offer_link}}."
            onCancel={() => setEditing(null)}
            onSave={(v) => setFunnelStepUrlAction(subAccountId, funnelId, s.id, v)}
            onSaved={() => setEditing(null)}
          />
        ) : (
          <span className="mt-0.5 flex min-w-0 items-center gap-2 text-xs text-muted">
            <span className="truncate">{s.detail}</span>
            {canEdit && (s.kind === "link" || s.kind === "checkout") ? (
              <button type="button" onClick={() => setEditing("url")} className="shrink-0 font-medium text-brand hover:underline">
                Edit link
              </button>
            ) : null}
          </span>
        )}
      </div>

      <span className="flex w-full shrink-0 flex-wrap items-center justify-end gap-x-2 gap-y-1 text-sm whitespace-nowrap sm:w-auto sm:flex-nowrap">
        {s.kind === "page" && s.pageId ? (
          <Link href={`${base}/pages/${s.pageId}`} className="font-medium text-brand hover:underline">
            Edit page
          </Link>
        ) : s.webinarHref ? (
          <Link href={s.webinarHref} className="font-medium text-brand hover:underline">
            Open webinar
          </Link>
        ) : null}
        {canEdit && live && s.kind === "page" && !s.publishedAt ? <PublishStepPage subAccountId={subAccountId} funnelId={funnelId} stepId={s.id} /> : null}
        {canEdit ? (
          <>
            <button type="button" disabled={busy || index === 0} onClick={() => onMove(index - 1)} className="rounded p-1 text-subtle hover:bg-surface-muted hover:text-ink disabled:opacity-30" aria-label={`Move "${s.name}" up`}>
              <ArrowUp className="size-4" />
            </button>
            <button type="button" disabled={busy || index === count - 1} onClick={() => onMove(index + 1)} className="rounded p-1 text-subtle hover:bg-surface-muted hover:text-ink disabled:opacity-30" aria-label={`Move "${s.name}" down`}>
              <ArrowDown className="size-4" />
            </button>
            {canCopy ? (
              <button type="button" disabled={copying} onClick={() => run(() => duplicateFunnelStepAction(subAccountId, funnelId, s.id), s.kind === "page" ? "Step duplicated: the copy is a draft page." : "Step duplicated.")} className="rounded p-1 text-subtle hover:bg-surface-muted hover:text-ink disabled:opacity-30" aria-label={`Duplicate "${s.name}"`}>
                {copying ? <Loader2 className="size-4 animate-spin" /> : <CopyPlus className="size-4" />}
              </button>
            ) : null}
            <RemoveStep subAccountId={subAccountId} funnelId={funnelId} step={s} disabled={count <= 1 && !scratch} />
          </>
        ) : null}
      </span>
    </li>
  );
}

function InlineEdit({
  label,
  initial,
  maxLength,
  prefix,
  hint,
  normalize,
  onSave,
  onSaved,
  onCancel,
  done,
}: {
  label: string;
  initial: string;
  maxLength: number;
  prefix?: string;
  hint?: string;
  normalize?: (v: string) => string;
  onSave: (v: string) => Promise<{ ok?: boolean; error?: string } | { ok: true; data: unknown }>;
  onSaved: () => void;
  onCancel: () => void;
  done?: string;
}) {
  const [value, setValue] = useState(initial);
  const { busy, run } = useRun();
  const save = () => run(() => onSave(value.trim()), done, onSaved);
  return (
    <form
      className="mt-1"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <span className="flex items-center gap-1.5">
        {prefix ? <span className="hidden shrink-0 font-mono text-xs text-muted sm:inline">{prefix}</span> : null}
        <Input
          aria-label={label}
          autoFocus
          value={value}
          maxLength={maxLength}
          onChange={(e) => setValue(normalize ? normalize(e.target.value) : e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && onCancel()}
          className="h-8 text-sm"
        />
        <Button size="sm" type="submit" disabled={busy || !value.trim()} aria-label="Save">
          {busy ? <Loader2 className="animate-spin" /> : <Check />}
        </Button>
        <Button size="sm" variant="ghost" type="button" onClick={onCancel} aria-label="Cancel">
          <X />
        </Button>
      </span>
      {hint ? <span className="mt-1 block text-xs text-muted">{hint}</span> : null}
    </form>
  );
}

function CopyButton({ value, name }: { value: string; name: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
      className="inline-flex items-center gap-1 hover:text-ink"
      aria-label={`Copy the address of "${name}"`}
    >
      {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />} {copied ? "Copied" : "Copy"}
    </button>
  );
}

function PublishStepPage({ subAccountId, funnelId, stepId }: { subAccountId: string; funnelId: string; stepId: string }) {
  const { busy, run } = useRun();
  return (
    <Button size="sm" variant="secondary" disabled={busy} onClick={() => run(() => publishFunnelStepPageAction(subAccountId, funnelId, stepId), "Page published. Forms now send people here when it's their next step.")}>
      {busy ? <Loader2 className="animate-spin" /> : <Globe />} Publish
    </Button>
  );
}

function RemoveStep({ subAccountId, funnelId, step, disabled }: { subAccountId: string; funnelId: string; step: EditorStep; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [refs, setRefs] = useState<{ kind: string; name: string }[] | null>(null);
  const { busy, run } = useRun();
  const [loading, startLoading] = useTransition();
  const openDialog = () => {
    setOpen(true);
    setRefs(null);
    startLoading(async () => {
      const res = await funnelStepReferencesAction(subAccountId, funnelId, step.id);
      setRefs(res.ok ? res.data : []);
    });
  };
  return (
    <>
      <button type="button" disabled={disabled} onClick={openDialog} className="rounded p-1 text-subtle hover:bg-surface-muted hover:text-danger disabled:opacity-30" aria-label={`Remove "${step.name}"`}>
        <Trash2 className="size-4" />
      </button>
      <Dialog open={open} onOpenChange={setOpen} title={`Remove "${step.name}" from the funnel?`} description={step.pageId ? "The page itself stays under Pages (and stays live if it is), so links to it keep working. Delete it there if you want it gone." : "The step is taken out of the funnel."}>
        {loading || refs === null ? (
          <p className="flex items-center gap-2 text-sm text-muted">
            <Loader2 className="size-4 animate-spin" /> Checking what points at it…
          </p>
        ) : refs.length ? (
          <div role="alert" className="rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm text-ink">
            <p className="font-medium">Still in use:</p>
            <ul className="mt-1 list-disc pl-5">
              {refs.map((r, i) => (
                <li key={i}>
                  {r.kind === "automation" ? "Automation" : r.kind === "funnel_form" ? "This page shows the form" : "Form sends people here:"} &ldquo;{r.name}&rdquo;
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-muted">The funnel&apos;s forms are re-pointed to the next step. Check the items above after removing.</p>
          </div>
        ) : (
          <p className="text-sm text-muted">Nothing else points at this step. The funnel&apos;s forms move on to the next step.</p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setOpen(false)}>
            Keep it
          </Button>
          <Button variant="danger" disabled={busy || loading || refs === null} onClick={() => run(() => removeFunnelStepAction(subAccountId, funnelId, step.id, (refs ?? []).length > 0), "Step removed.", () => setOpen(false))}>
            {busy ? <Loader2 className="animate-spin" /> : null} {refs?.length ? "Remove anyway" : "Remove step"}
          </Button>
        </div>
      </Dialog>
    </>
  );
}

function AddStep({ subAccountId, funnelId, steps, pages }: { subAccountId: string; funnelId: string; steps: EditorStep[]; pages: { id: string; title: string }[] }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<"page" | "link">("page");
  const [pageType, setPageType] = useState<FunnelPageType>(steps.length ? "thank_you" : "optin");
  const [start, setStart] = useState<"blank" | "layout" | "copy">("layout");
  const [copyPageId, setCopyPageId] = useState(pages[0]?.id ?? "");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  // "" = at the end (the default): the server appends after the funnel's last step as it is then, so a list that's a
  // refresh behind (adding steps back to back) can't put the new one in the wrong place.
  const [after, setAfter] = useState("");
  const { busy, run } = useRun();
  // Steps and pages change after the dialog was first shown (router.refresh): fall back to what's there now.
  const afterStepId = after && steps.some((s) => s.id === after) ? after : null;
  const copyId = pages.some((p) => p.id === copyPageId) ? copyPageId : (pages[0]?.id ?? "");
  const openDialog = () => {
    const t: FunnelPageType = steps.length ? "thank_you" : "optin";
    setPageType(t);
    setName(FUNNEL_PAGE_TYPES[t].label);
    setAfter("");
    setOpen(true);
  };
  const submit = () =>
    run(
      () => addFunnelStepAction(subAccountId, funnelId, kind === "page" ? { kind, name, pageType, start, copyPageId: start === "copy" ? copyId : null, afterStepId } : { kind, name, url, afterStepId }),
      kind === "page" ? "Page added as a draft. Edit it, then publish." : "Link step added.",
      () => {
        setOpen(false);
        setName("");
        setUrl("");
      },
    );
  return (
    <>
      <Button variant="secondary" size="sm" onClick={openDialog}>
        <Plus /> Add step
      </Button>
      <Dialog open={open} onOpenChange={setOpen} title="Add a step" description="A new page on this funnel's web address, or a link to somewhere else (a checkout, a group, an outside page).">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <fieldset className="flex gap-4 text-sm">
            <legend className="sr-only">Step type</legend>
            {(["page", "link"] as const).map((k) => (
              <label key={k} className="flex items-center gap-2">
                <input type="radio" name="kind" checked={kind === k} onChange={() => setKind(k)} /> {k === "page" ? "Page" : "Outside link"}
              </label>
            ))}
          </fieldset>
          {kind === "page" ? (
            <div>
              <Label htmlFor="step-type">Page type</Label>
              <Select
                id="step-type"
                value={pageType}
                onChange={(e) => {
                  const t = e.target.value as FunnelPageType;
                  setPageType(t);
                  if (!name.trim() || Object.values(FUNNEL_PAGE_TYPES).some((p) => p.label === name)) setName(FUNNEL_PAGE_TYPES[t].label);
                }}
              >
                {FUNNEL_PAGE_TYPE_KEYS.map((k) => (
                  <option key={k} value={k}>
                    {FUNNEL_PAGE_TYPES[k].label}
                  </option>
                ))}
              </Select>
              <p className="mt-1 text-xs text-muted">{FUNNEL_PAGE_TYPES[pageType].hint}</p>
            </div>
          ) : null}
          <div>
            <Label htmlFor="step-name">Name</Label>
            <Input id="step-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder={kind === "page" ? FUNNEL_PAGE_TYPES[pageType].label : "WhatsApp group"} required />
          </div>
          {kind === "page" ? (
            <fieldset className="space-y-1.5 text-sm">
              <legend className="mb-1 text-sm font-medium text-ink">Start from</legend>
              <label className="flex items-center gap-2">
                <input type="radio" name="start" checked={start === "layout"} onChange={() => setStart("layout")} /> Starter layout for this page type
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="start" checked={start === "blank"} onChange={() => setStart("blank")} /> Blank page
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="start" checked={start === "copy"} disabled={!pages.length} onChange={() => setStart("copy")} /> A copy of one of your pages
              </label>
              {start === "copy" ? (
                <Select aria-label="Page to copy" value={copyId} onChange={(e) => setCopyPageId(e.target.value)}>
                  {pages.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </Select>
              ) : null}
            </fieldset>
          ) : (
            <div>
              <Label htmlFor="step-url" hint="https:// or a funnel field such as {{funnel.offer_link}}">
                Link
              </Label>
              <Input id="step-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" required />
            </div>
          )}
          {steps.length ? (
            <div>
              <Label htmlFor="step-after">Place it after</Label>
              <Select id="step-after" value={afterStepId ?? (steps.at(-1)?.id ?? "")} onChange={(e) => setAfter(e.target.value === steps.at(-1)?.id ? "" : e.target.value)}>
                {steps.map((s, i) => (
                  <option key={s.id} value={s.id}>
                    {i + 1}. {s.name}
                  </option>
                ))}
              </Select>
              <p className="mt-1 text-xs text-muted">Forms on the page before it will send people to it once it&apos;s published. Drag steps to reorder them later.</p>
            </div>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" type="button" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !name.trim() || (kind === "link" && !url.trim()) || (kind === "page" && start === "copy" && !copyId)}>
              {busy ? <Loader2 className="animate-spin" /> : <Plus />} Add step
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
