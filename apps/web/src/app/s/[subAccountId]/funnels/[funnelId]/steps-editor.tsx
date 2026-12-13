"use client";

import { FUNNEL_PAGE_TYPE_KEYS, FUNNEL_PAGE_TYPES, type FunnelPageType } from "@asr/core/funnel-settings";
import { Check, FileText, Globe, Loader2, MonitorPlay, Plus, ShoppingCart, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";
import { Button, Input, Label, Select } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { addFunnelStepAction, funnelStepReferencesAction, publishFunnelStepPageAction, removeFunnelStepAction } from "../actions";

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


export const ICONS: Record<string, ReactNode> = {
  page: <FileText className="size-4 text-subtle" />,
  webinar: <MonitorPlay className="size-4 text-subtle" />,
  checkout: <ShoppingCart className="size-4 text-subtle" />,
};

export function useRun() {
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

export function InlineEdit({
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

export function PublishStepPage({ subAccountId, funnelId, stepId }: { subAccountId: string; funnelId: string; stepId: string }) {
  const { busy, run } = useRun();
  return (
    <Button size="sm" variant="secondary" disabled={busy} onClick={() => run(() => publishFunnelStepPageAction(subAccountId, funnelId, stepId), "Page published. Forms now send people here when it's their next step.")}>
      {busy ? <Loader2 className="animate-spin" /> : <Globe />} Publish
    </Button>
  );
}

export function RemoveStepDialog({ subAccountId, funnelId, step, open, onOpenChange, onRemoved }: { subAccountId: string; funnelId: string; step: EditorStep; open: boolean; onOpenChange: (o: boolean) => void; onRemoved?: () => void }) {
  const [refs, setRefs] = useState<{ kind: string; name: string }[] | null>(null);
  const [alsoPage, setAlsoPage] = useState(false);
  const { busy, run } = useRun();
  const [loading, startLoading] = useTransition();
  useEffect(() => {
    if (!open) return;
    setRefs(null);
    setAlsoPage(false);
    startLoading(async () => {
      const res = await funnelStepReferencesAction(subAccountId, funnelId, step.id);
      setRefs(res.ok ? res.data : []);
    });
  }, [open, subAccountId, funnelId, step.id]);
  const close = onOpenChange;
  return (
    <Dialog open={open} onOpenChange={close} title={`Remove "${step.name}" from the funnel?`} description={step.pageId ? "The page itself stays under Pages (and stays live if it is), so links to it keep working. Delete it there if you want it gone." : "The step is taken out of the funnel."}>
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
      {step.pageId ? (
        <label className="mt-4 flex items-start gap-2 text-sm text-ink">
          <input type="checkbox" className="mt-0.5 size-4 accent-danger" checked={alsoPage} onChange={(e) => setAlsoPage(e.target.checked)} />
          <span>
            Delete the page too
            <span className="block text-xs text-muted">Its address{step.slug ? ` /${step.slug}` : ""} stops working. This can&apos;t be undone.</span>
          </span>
        </label>
      ) : null}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={() => close(false)}>
          Keep it
        </Button>
        <Button
          variant="danger"
          disabled={busy || loading || refs === null}
          onClick={() =>
            run(() => removeFunnelStepAction(subAccountId, funnelId, step.id, (refs ?? []).length > 0, alsoPage), alsoPage ? "Step and page deleted." : "Step removed.", () => {
              close(false);
              onRemoved?.();
            })
          }
        >
          {busy ? <Loader2 className="animate-spin" /> : null} {alsoPage ? "Delete step and page" : refs?.length ? "Remove anyway" : "Remove step"}
        </Button>
      </div>
    </Dialog>
  );
}

export function AddStep({ subAccountId, funnelId, steps, pages }: { subAccountId: string; funnelId: string; steps: EditorStep[]; pages: { id: string; title: string }[] }) {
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
