"use client";

import { FUNNEL_PAGE_TYPES } from "@asr/core/funnel-basics";
import {
  ArrowDown,
  ArrowRightLeft,
  ArrowUp,
  BarChart3,
  Check,
  Copy,
  CopyPlus,
  ExternalLink,
  Eye,
  FlaskConical,
  GripVertical,
  Link2,
  Loader2,
  MoreHorizontal,
  Pencil,
  Settings2,
  SquarePen,
  Trash2,
} from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { AiButton } from "@/components/ai-button";
import { useRowClicks } from "@/components/row-link";
import { PageThumb } from "@/components/page-thumb";
import { QrButton } from "@/components/qr-code";
import { Badge, Button, buttonClass, Input, Label, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Dialog, DropdownItem, DropdownMenu, DropdownSeparator, Sheet } from "@/components/ui/overlay";
import { aiEditHref } from "@/lib/ai-builder-links";
import { duplicateFunnelStepAction, moveFunnelStepAction, moveFunnelStepToFunnelAction, renameFunnelStepAction, saveFunnelStepSettingsAction, setFunnelStepPathAction, setFunnelStepUrlAction } from "../actions";
import { AddStep, ICONS, InlineEdit, PublishStepPage, RemoveStepDialog, useRun, type EditorStep } from "./steps-editor";

export type StepInfo = {
  pageTitle: string | null;
  html: boolean;
  seo: { title: string; description: string; image: string; noindex: boolean };
  headCode: string;
  bodyCode: string;
  changed: boolean;
  updatedAt: string | null;
  forms: { id: string; name: string; redirectUrl: string | null }[];
  next: { stepId: string; name: string } | null;
  ab: { id: string; status: "running" | "ended"; goal: string; splitPercent: number; variantPageId: string; variantTitle: string; winner: string | null } | null;
};

export type WorkspaceStep = EditorStep & {
  /** The public address visitors use: the connected domain's when there is one, else the app's. */
  liveUrl: string | null;
  views: number | null;
  uniques: number | null;
  optIns: number | null;
  sales: number;
  revenue: Record<string, number>;
  info: StepInfo | null;
};

export type TrackingSummary = {
  dataset: { name: string; pixelId: string; capi: boolean; enabled: boolean } | null;
  /** Automatic Meta events switched on for this funnel. */
  autoEvents: { lead: boolean; schedule: boolean; purchase: boolean; registration: boolean; viewContent: boolean };
  funnelCode: boolean;
};

type PanelTab = "overview" | "settings" | "stats" | "tracking" | "ab";
const PANEL_TABS: [PanelTab, string][] = [
  ["overview", "Overview"],
  ["settings", "Page settings"],
  ["stats", "Stats"],
  ["tracking", "Tracking"],
  ["ab", "A/B test"],
];

const num = (v: number | null | undefined) => (v === null || v === undefined ? "—" : v.toLocaleString("en-IN"));
const pct = (a: number | null, b: number | null) => (a !== null && b ? `${((a / b) * 100).toFixed(1)}%` : "—");
const money = (r: Record<string, number>) => {
  const parts = Object.entries(r)
    .filter(([, v]) => v)
    .map(([c, v]) => new Intl.NumberFormat("en-IN", { style: "currency", currency: c, maximumFractionDigits: 0 }).format(v / 100));
  return parts.length ? parts.join(" + ") : "—";
};
const OPT_IN_TYPES = new Set(["optin", "webinar_registration", "booking"]);
const SALE_TYPES = new Set(["sales", "order", "upsell", "watch"]);

/** The number that matters for the step: opt-in rate on opt-in pages, sales on sales pages, else views. */
function keyMetric(s: WorkspaceStep): string {
  if (s.kind === "checkout") return `${num(s.sales)} sale${s.sales === 1 ? "" : "s"}`;
  if (!s.pageId) return s.kind === "webinar" ? "Webinar" : "Link";
  const views = `${num(s.views)} view${s.views === 1 ? "" : "s"}`;
  if (!s.uniques && !s.sales) return views;
  if (OPT_IN_TYPES.has(s.pageType ?? "") || (s.optIns ?? 0) > 0) return `${views} · ${pct(s.optIns, s.uniques)} opt-in`;
  if (SALE_TYPES.has(s.pageType ?? "") || s.sales > 0) return `${views} · ${num(s.sales)} sale${s.sales === 1 ? "" : "s"}`;
  return views;
}

function status(s: WorkspaceStep): { label: string; tone: "success" | "warning" | "neutral" } | null {
  if (s.kind !== "page") return null;
  if (!s.publishedAt) return { label: "Draft", tone: "neutral" };
  if (s.info?.changed) return { label: "Unpublished changes", tone: "warning" };
  return { label: "Published", tone: "success" };
}

const normalizeSlug = (v: string) => v.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
const SLUG_OK = /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/;

export function StepsWorkspace({
  subAccountId,
  funnelId,
  origin,
  steps,
  canEdit,
  canCode,
  live,
  scratch,
  pages,
  otherFunnels,
  tracking,
}: {
  subAccountId: string;
  funnelId: string;
  origin: string;
  steps: WorkspaceStep[];
  canEdit: boolean;
  canCode: boolean;
  live: boolean;
  scratch: boolean;
  pages: { id: string; title: string }[];
  otherFunnels: { id: string; name: string }[];
  tracking: TrackingSummary;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tab, setTab] = useState<PanelTab>("overview");
  const [drawerFor, setDrawerFor] = useState<string | null>(null);
  const [moveFor, setMoveFor] = useState<{ id: string; copy: boolean } | null>(null);
  const [removeFor, setRemoveFor] = useState<string | null>(null);
  const [slugFor, setSlugFor] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const { busy, run } = useRun();

  // The selected step and panel tab live in the address (?step=…&panel=…), so a reload or a shared link opens them,
  // and switching steps never reloads the page.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const s = q.get("step");
    if (s) setSelectedId(s);
    const p = q.get("panel");
    if (p && PANEL_TABS.some(([k]) => k === p)) setTab(p as PanelTab);
  }, []);
  // The whole step card selects the step; its icons, menu and drag handle keep their own clicks.
  useRowClicks();
  const selected = steps.find((s) => s.id === selectedId) ?? steps[0] ?? null;
  useEffect(() => {
    if (!selected) return;
    const q = new URLSearchParams(window.location.search);
    q.set("step", selected.id);
    if (tab === "overview") q.delete("panel");
    else q.set("panel", tab);
    const next = `${window.location.pathname}?${q}`;
    if (next !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(window.history.state, "", next);
  }, [selected, tab]);

  const drop = (to: number) => {
    const id = dragId;
    setDragId(null);
    setOverIndex(null);
    const from = steps.findIndex((s) => s.id === id);
    if (!id || from < 0 || from === to) return;
    run(() => moveFunnelStepAction(subAccountId, funnelId, id, to), "Steps reordered. The forms now send people to the new next step.");
  };
  const byId = (id: string | null) => steps.find((s) => s.id === id) ?? null;
  const actions = (s: WorkspaceStep, i: number): StepActions => ({
    editSlug: canEdit && s.kind === "page" && s.slug ? () => (setSelectedId(s.id), setSlugFor(s.id)) : null,
    settings: canEdit && s.kind === "page" ? () => setDrawerFor(s.id) : null,
    duplicate: canEdit && (s.kind === "page" || s.kind === "link" || s.kind === "checkout") ? () => run(() => duplicateFunnelStepAction(subAccountId, funnelId, s.id), s.kind === "page" ? "Step duplicated: the copy is a draft page." : "Step duplicated.") : null,
    move: canEdit && otherFunnels.length && (s.kind === "page" || s.kind === "link" || s.kind === "checkout") ? () => setMoveFor({ id: s.id, copy: false }) : null,
    copy: canEdit && otherFunnels.length && (s.kind === "page" || s.kind === "link" || s.kind === "checkout") ? () => setMoveFor({ id: s.id, copy: true }) : null,
    remove: canEdit && (steps.length > 1 || scratch) ? () => setRemoveFor(s.id) : null,
    up: canEdit && i > 0 ? () => run(() => moveFunnelStepAction(subAccountId, funnelId, s.id, i - 1)) : null,
    down: canEdit && i < steps.length - 1 ? () => run(() => moveFunnelStepAction(subAccountId, funnelId, s.id, i + 1)) : null,
  });

  return (
    <div className="grid gap-6 lg:grid-cols-[19rem_minmax(0,1fr)]">
      <aside className="min-w-0" aria-label="Funnel steps">
        <div className="rounded-xl border border-line bg-surface">
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <p className="text-sm font-semibold text-ink">
              Steps <span className="font-normal text-muted">· {steps.length}</span>
            </p>
            <span className="text-xs text-muted">Last 30 days</span>
          </div>
          {steps.length === 0 ? (
            <div className="px-4 py-8 text-center" data-testid="funnel-no-steps">
              <p className="text-sm font-medium text-ink">No steps yet</p>
              <p className="mt-1 text-sm text-muted">Add the pages of your funnel in the order visitors go through them: an opt-in or sales page first, then an order, upsell or thank-you page…</p>
            </div>
          ) : null}
          <ol className="p-2" data-steps>
            {steps.map((s, i) => {
              const st = status(s);
              const isSel = selected?.id === s.id;
              return (
                <li
                  key={s.id}
                  data-step={s.name}
                  className={cn("group relative rounded-lg", dragId === s.id && "opacity-50", overIndex === i && dragId && dragId !== s.id && "ring-2 ring-brand")}
                  draggable={canEdit && slugFor !== s.id}
                  onDragStart={(e) => {
                    if (!canEdit) return;
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", s.id);
                    setDragId(s.id);
                  }}
                  onDragEnd={() => (setDragId(null), setOverIndex(null))}
                  onDragOver={(e) => {
                    if (!dragId) return;
                    e.preventDefault();
                    setOverIndex(i);
                  }}
                  onDrop={(e) => {
                    if (!dragId) return;
                    e.preventDefault();
                    drop(i);
                  }}
                >
                  {i < steps.length - 1 ? <span aria-hidden className="absolute top-10 bottom-[-0.5rem] left-[1.6rem] w-px bg-line" /> : null}
                  <div data-click-row="" className={cn("relative flex gap-2.5 rounded-lg px-2 py-2", isSel ? "bg-brand-soft" : "hover:bg-surface-muted/60")}>
                    {canEdit ? (
                      <span data-row-ignore="" className="absolute top-3 -left-1 hidden cursor-grab text-subtle group-hover:block" title="Drag to reorder" aria-hidden>
                        <GripVertical className="size-3.5" />
                      </span>
                    ) : null}
                    <span className={cn("relative z-10 mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold", isSel ? "bg-action text-on-action" : "bg-surface-muted text-muted")}>{i + 1}</span>
                    <div className="min-w-0 flex-1">
                      <button type="button" data-row-link="" onClick={() => setSelectedId(s.id)} aria-current={isSel ? "step" : undefined} className="block w-full min-w-0 text-left">
                        <span className="flex items-center gap-1.5">
                          <span className="shrink-0">{ICONS[s.kind] ?? <Link2 className="size-4 text-subtle" />}</span>
                          <span className="truncate text-sm font-medium text-ink" data-step-name>
                            {s.name}
                          </span>
                          {st ? <span className={cn("ml-auto size-2 shrink-0 rounded-full", st.tone === "success" ? "bg-success" : st.tone === "warning" ? "bg-warning" : "bg-line-strong bg-subtle/40")} title={st.label} /> : null}
                        </span>
                      </button>
                      {slugFor === s.id && s.slug ? (
                        <SlugEdit subAccountId={subAccountId} funnelId={funnelId} step={s} onDone={() => setSlugFor(null)} />
                      ) : (
                        <span className="mt-0.5 block truncate text-xs text-muted">{s.slug ? <span className="font-mono">/{s.slug}</span> : s.detail}</span>
                      )}
                      <span className="mt-0.5 block truncate text-xs text-subtle" data-step-metric>
                        {keyMetric(s)}
                        {st && st.tone !== "success" ? ` · ${st.label}` : ""}
                      </span>
                      <QuickActions subAccountId={subAccountId} step={s} a={actions(s, i)} compact busy={busy} />
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
          {canEdit ? (
            <div className="border-t border-line px-4 py-3">
              <AddStep subAccountId={subAccountId} funnelId={funnelId} steps={steps} pages={pages} />
            </div>
          ) : null}
        </div>
      </aside>

      <section className="min-w-0" aria-label="Selected step">
        {selected ? (
          <StepPanel
            key={selected.id}
            {...{ subAccountId, funnelId, origin, canEdit, canCode, live, tracking }}
            step={selected}
            index={steps.indexOf(selected)}
            count={steps.length}
            prev={steps[steps.indexOf(selected) - 1] ?? null}
            tab={tab}
            setTab={setTab}
            actions={actions(selected, steps.indexOf(selected))}
            busy={busy}
            onSelect={setSelectedId}
          />
        ) : null}
      </section>

      {byId(drawerFor) ? (
        <Sheet open onOpenChange={(o) => !o && setDrawerFor(null)} title={`Quick settings: ${byId(drawerFor)!.name}`} description="Name, address, search and share details, tracking code and what happens after a form on this page." wide>
          <StepSettingsForm subAccountId={subAccountId} funnelId={funnelId} step={byId(drawerFor)!} mode="drawer" canCode={canCode} onSaved={() => setDrawerFor(null)} />
        </Sheet>
      ) : null}
      {moveFor && byId(moveFor.id) ? <MoveDialog subAccountId={subAccountId} funnelId={funnelId} step={byId(moveFor.id)!} copy={moveFor.copy} funnels={otherFunnels} onClose={() => setMoveFor(null)} /> : null}
      {byId(removeFor) ? <RemoveStepDialog subAccountId={subAccountId} funnelId={funnelId} step={byId(removeFor)!} open onOpenChange={(o) => !o && setRemoveFor(null)} onRemoved={() => setSelectedId(null)} /> : null}
    </div>
  );
}

type StepActions = {
  editSlug: (() => void) | null;
  settings: (() => void) | null;
  duplicate: (() => void) | null;
  move: (() => void) | null;
  copy: (() => void) | null;
  remove: (() => void) | null;
  up: (() => void) | null;
  down: (() => void) | null;
};

const iconBtn = "inline-flex size-7 items-center justify-center rounded-md text-subtle hover:bg-surface hover:text-ink disabled:opacity-40 [&_svg]:size-3.5";

/** Change address, quick settings, open live, edit / preview in a new tab, copy the address and the step menu. */
function QuickActions({ subAccountId, step: s, a, compact, busy }: { subAccountId: string; step: WorkspaceStep; a: StepActions; compact?: boolean; busy: boolean }) {
  const base = `/s/${subAccountId}`;
  const isPage = s.kind === "page" && !!s.pageId;
  return (
    <span className={cn("flex flex-wrap items-center", compact ? "-ml-1.5 mt-1 gap-0" : "gap-1")} data-quick-actions>
      {a.editSlug ? (
        <button type="button" onClick={a.editSlug} className={iconBtn} aria-label={`Change the address of "${s.name}"`} title="Change the address">
          <Pencil />
        </button>
      ) : null}
      {a.settings ? (
        <button type="button" onClick={a.settings} className={iconBtn} aria-label={`Quick settings for "${s.name}"`} title="Quick settings">
          <Settings2 />
        </button>
      ) : null}
      {isPage ? (
        s.publishedAt && s.liveUrl ? (
          <a href={s.liveUrl} target="_blank" rel="noreferrer" className={iconBtn} aria-label={`Open the page "${s.name}" in a new tab`} title="Open the live page">
            <ExternalLink />
          </a>
        ) : (
          <span className={cn(iconBtn, "cursor-not-allowed opacity-40")} aria-disabled="true" aria-label={`"${s.name}" isn't live yet`} title="Not live yet: publish the page first. Preview shows the draft.">
            <ExternalLink />
          </span>
        )
      ) : null}
      {isPage ? (
        <a href={`${base}/pages/${s.pageId}`} target="_blank" rel="noreferrer" className={iconBtn} aria-label={`Edit "${s.name}" in a new tab`} title="Edit in a new tab">
          <SquarePen />
        </a>
      ) : null}
      {isPage ? (
        <a href={`/preview/${subAccountId}/${s.pageId}`} target="_blank" rel="noreferrer" className={iconBtn} aria-label={`Preview "${s.name}" in a new tab`} title="Preview the draft in a new tab">
          <Eye />
        </a>
      ) : null}
      {s.liveUrl ? <CopyIcon value={s.liveUrl} name={s.name} /> : null}
      <StepMenu step={s} a={a} busy={busy} />
    </span>
  );
}

function CopyIcon({ value, name }: { value: string; name: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={iconBtn}
      aria-label={`Copy the address of "${name}"`}
      title={copied ? "Copied" : "Copy the address"}
      onClick={() =>
        void navigator.clipboard?.writeText(value).then(() => {
          setCopied(true);
          toast.success("Address copied.");
          setTimeout(() => setCopied(false), 1500);
        })
      }
    >
      {copied ? <Check className="text-success" /> : <Copy />}
    </button>
  );
}

function StepMenu({ step: s, a, busy }: { step: WorkspaceStep; a: StepActions; busy: boolean }) {
  if (!a.duplicate && !a.move && !a.remove && !a.up && !a.down) return null;
  return (
    <DropdownMenu
      trigger={
        <button type="button" className={iconBtn} aria-label={`More actions for "${s.name}"`} disabled={busy}>
          {busy ? <Loader2 className="animate-spin" /> : <MoreHorizontal />}
        </button>
      }
    >
      {a.duplicate ? (
        <DropdownItem onSelect={a.duplicate}>
          <CopyPlus /> Duplicate step
        </DropdownItem>
      ) : null}
      {a.copy ? (
        <DropdownItem onSelect={a.copy}>
          <Copy /> Copy to another funnel
        </DropdownItem>
      ) : null}
      {a.move ? (
        <DropdownItem onSelect={a.move}>
          <ArrowRightLeft /> Move to another funnel
        </DropdownItem>
      ) : null}
      {a.up ? (
        <DropdownItem onSelect={a.up}>
          <ArrowUp /> Move up
        </DropdownItem>
      ) : null}
      {a.down ? (
        <DropdownItem onSelect={a.down}>
          <ArrowDown /> Move down
        </DropdownItem>
      ) : null}
      {a.remove ? (
        <>
          <DropdownSeparator />
          <DropdownItem danger onSelect={a.remove}>
            <Trash2 /> Remove or delete…
          </DropdownItem>
        </>
      ) : null}
    </DropdownMenu>
  );
}

/** The pencil's inline address edit: Enter saves, Escape cancels; the old address keeps working (308). */
function SlugEdit({ subAccountId, funnelId, step: s, onDone }: { subAccountId: string; funnelId: string; step: WorkspaceStep; onDone: () => void }) {
  return (
    <InlineEdit
      label="Web address"
      initial={s.slug ?? ""}
      maxLength={64}
      normalize={normalizeSlug}
      hint={`The old address /${s.slug} will send visitors to the new one (308), and this funnel's forms follow.`}
      onCancel={onDone}
      onSave={(v) => setFunnelStepPathAction(subAccountId, funnelId, s.id, v)}
      onSaved={onDone}
      done="Address changed. The old one now sends visitors here."
    />
  );
}

function StepPanel({
  subAccountId,
  funnelId,
  origin,
  canEdit,
  canCode,
  live,
  tracking,
  step: s,
  index,
  count,
  prev,
  tab,
  setTab,
  actions,
  busy,
  onSelect,
}: {
  subAccountId: string;
  funnelId: string;
  origin: string;
  canEdit: boolean;
  canCode: boolean;
  live: boolean;
  tracking: TrackingSummary;
  step: WorkspaceStep;
  index: number;
  count: number;
  prev: WorkspaceStep | null;
  tab: PanelTab;
  setTab: (t: PanelTab) => void;
  actions: StepActions;
  busy: boolean;
  onSelect: (id: string) => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const [editingUrl, setEditingUrl] = useState(false);
  const st = status(s);
  const isPage = s.kind === "page" && !!s.pageId;
  const typeLabel = s.kind === "page" ? (s.pageType ? FUNNEL_PAGE_TYPES[s.pageType].label : "Page") : s.kind === "checkout" ? "Checkout" : s.kind === "webinar" ? "Webinar" : "Outside link";
  const appUrl = s.slug ? `${origin}/p/${subAccountId}/${s.slug}` : null;
  return (
    <div className="rounded-xl border border-line bg-surface" data-step-panel={s.name}>
      <div className="border-b border-line px-5 pt-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            {renaming ? (
              <InlineEdit label="Step name" initial={s.name} maxLength={80} onCancel={() => setRenaming(false)} onSave={(v) => renameFunnelStepAction(subAccountId, funnelId, s.id, v)} onSaved={() => setRenaming(false)} />
            ) : (
              <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold text-ink">
                <span className="break-words">{s.name}</span>
                {canEdit ? (
                  <button type="button" onClick={() => setRenaming(true)} className="text-subtle hover:text-ink" aria-label={`Rename "${s.name}"`}>
                    <Pencil className="size-3.5" />
                  </button>
                ) : null}
                {st ? <Badge tone={st.tone}>{st.label}</Badge> : null}
              </h2>
            )}
            <p className="mt-0.5 text-xs text-muted">
              Step {index + 1} of {count} · {typeLabel}
              {s.info?.html ? " · Website (HTML) page" : ""}
            </p>
            {s.liveUrl ? (
              <p className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                <span className="truncate font-mono text-ink" data-step-url>
                  {s.liveUrl}
                </span>
                {appUrl ? <QrButton url={s.liveUrl} name={s.name} /> : null}
              </p>
            ) : s.kind === "link" || s.kind === "checkout" ? (
              editingUrl ? (
                <InlineEdit label="Link" initial={s.url ?? ""} maxLength={2000} hint="A full https:// link, or a funnel field such as {{funnel.offer_link}}." onCancel={() => setEditingUrl(false)} onSave={(v) => setFunnelStepUrlAction(subAccountId, funnelId, s.id, v)} onSaved={() => setEditingUrl(false)} />
              ) : (
                <p className="mt-1.5 flex items-center gap-2 text-xs text-muted">
                  <span className="truncate">{s.detail}</span>
                  {canEdit ? (
                    <button type="button" onClick={() => setEditingUrl(true)} className="shrink-0 font-medium text-brand hover:underline">
                      Edit link
                    </button>
                  ) : null}
                </p>
              )
            ) : (
              <p className="mt-1.5 text-xs text-muted">{s.detail}</p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canEdit && live && isPage && !s.publishedAt ? <PublishStepPage subAccountId={subAccountId} funnelId={funnelId} stepId={s.id} /> : null}
            {isPage ? (
              <a href={`/preview/${subAccountId}/${s.pageId}`} target="_blank" rel="noreferrer" className={buttonClass("secondary", "sm")}>
                <Eye /> Preview
              </a>
            ) : null}
            {isPage && canEdit ? <AiButton href={aiEditHref(subAccountId, s.pageId!)} label="Edit with AI" newTab /> : null}
            {isPage ? (
              <Link href={`/s/${subAccountId}/pages/${s.pageId}`} className={buttonClass("primary", "sm")}>
                <SquarePen /> Edit page
              </Link>
            ) : s.webinarHref ? (
              <Link href={s.webinarHref} className={buttonClass("secondary", "sm")}>
                Open webinar
              </Link>
            ) : null}
          </div>
        </div>
        <div className="mt-2">
          <QuickActions subAccountId={subAccountId} step={s} a={actions} busy={busy} />
        </div>
        {isPage ? (
          <nav className="mt-2 -mb-px flex gap-1 overflow-x-auto" aria-label="Step sections">
            {PANEL_TABS.map(([k, label]) => (
              <button key={k} type="button" onClick={() => setTab(k)} aria-current={tab === k ? "page" : undefined} className={cn("border-b-2 px-3 py-2 text-sm whitespace-nowrap", tab === k ? "border-brand font-medium text-ink" : "border-transparent text-muted hover:text-ink")}>
                {label}
              </button>
            ))}
          </nav>
        ) : (
          <div className="h-4" />
        )}
      </div>

      <div className="p-5">
        {!isPage ? (
          <NonPageStep step={s} />
        ) : tab === "overview" ? (
          <StepOverview subAccountId={subAccountId} step={s} tracking={tracking} canEdit={canEdit} onSelect={onSelect} setTab={setTab} />
        ) : tab === "settings" ? (
          <StepSettingsForm subAccountId={subAccountId} funnelId={funnelId} step={s} mode="page" canCode={canCode} readOnly={!canEdit} />
        ) : tab === "stats" ? (
          <StepStats step={s} prev={prev} funnelId={funnelId} subAccountId={subAccountId} />
        ) : tab === "tracking" ? (
          <StepTracking subAccountId={subAccountId} funnelId={funnelId} step={s} tracking={tracking} canCode={canCode} canEdit={canEdit} />
        ) : (
          <StepAb subAccountId={subAccountId} step={s} canEdit={canEdit} />
        )}
      </div>
    </div>
  );
}

function NonPageStep({ step: s }: { step: WorkspaceStep }) {
  return (
    <div className="space-y-3 text-sm">
      {s.kind === "checkout" ? (
        <Tiles items={[["Sales · 30 days", num(s.sales)], ["Revenue · 30 days", money(s.revenue)]]} />
      ) : null}
      <p className="text-muted">
        {s.kind === "checkout"
          ? "The checkout where visitors pay. Its link comes from the funnel's product (Sales tab)."
          : s.kind === "webinar"
            ? "The live or evergreen webinar visitors join. Manage it on the webinar's own page."
            : "Visitors are sent to this outside link when it's their next step."}
      </p>
    </div>
  );
}

function Tiles({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      {items.map(([k, v]) => (
        <div key={k} className="rounded-lg border border-line px-3 py-2.5">
          <dt className="text-xs text-muted">{k}</dt>
          <dd className="mt-0.5 truncate text-base font-semibold text-ink tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 py-2 text-sm">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 text-right text-ink">{children}</dd>
    </div>
  );
}

function StepOverview({ subAccountId, step: s, tracking, canEdit, onSelect, setTab }: { subAccountId: string; step: WorkspaceStep; tracking: TrackingSummary; canEdit: boolean; onSelect: (id: string) => void; setTab: (t: PanelTab) => void }) {
  const info = s.info;
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]">
      <div>
        <a href={`/preview/${subAccountId}/${s.pageId}`} target="_blank" rel="noreferrer" className="block" aria-label={`Preview "${s.name}"`}>
          <PageThumb subAccountId={subAccountId} pageId={s.pageId} html={info?.html} title={s.name} className="w-full" />
        </a>
        {info?.updatedAt ? <p className="mt-1.5 text-xs text-muted">Edited {new Date(info.updatedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</p> : null}
      </div>
      <div className="min-w-0 space-y-5">
        <Tiles
          items={[
            ["Views · 30 days", num(s.views)],
            ["Unique visitors", num(s.uniques)],
            ["Opt-ins", num(s.optIns)],
            ["Opt-in rate", pct(s.optIns, s.uniques)],
            ["Sales", num(s.sales)],
            ["Revenue", money(s.revenue)],
          ]}
        />
        <section>
          <h3 className="flex items-center justify-between text-sm font-semibold text-ink">
            Step settings
            {canEdit ? (
              <button type="button" onClick={() => setTab("settings")} className="text-xs font-medium text-brand hover:underline">
                Edit
              </button>
            ) : null}
          </h3>
          <dl className="mt-1 divide-y divide-line">
            <Row label="Address">{s.slug ? <span className="font-mono">/{s.slug}</span> : "—"}</Row>
            <Row label="Search title">{info?.seo.title || <span className="text-muted">The page&apos;s title</span>}</Row>
            <Row label="After this step">
              {info?.next ? (
                <button type="button" onClick={() => onSelect(info.next!.stepId)} className="text-brand hover:underline">
                  {info.next.name}
                </button>
              ) : (
                <span className="text-muted">Nothing: the last step</span>
              )}
            </Row>
            <Row label="Forms on this page">{info?.forms.length ? info.forms.map((f) => f.name).join(", ") : <span className="text-muted">None</span>}</Row>
          </dl>
        </section>
        <section>
          <h3 className="flex items-center justify-between text-sm font-semibold text-ink">
            Tracking
            <button type="button" onClick={() => setTab("tracking")} className="text-xs font-medium text-brand hover:underline">
              Details
            </button>
          </h3>
          <dl className="mt-1 divide-y divide-line">
            <Row label="Meta Pixel">{tracking.dataset ? `${tracking.dataset.name} (${tracking.dataset.pixelId})` : <span className="text-muted">None for this funnel</span>}</Row>
            <Row label="Conversions API">{tracking.dataset?.capi ? <Badge tone="success">On</Badge> : <Badge>Off</Badge>}</Row>
            <Row label="Page code">{info?.headCode || info?.bodyCode ? "Head / body code added" : <span className="text-muted">None (the funnel&apos;s code still loads)</span>}</Row>
          </dl>
        </section>
        <section>
          <h3 className="flex items-center justify-between text-sm font-semibold text-ink">
            A/B test
            <button type="button" onClick={() => setTab("ab")} className="text-xs font-medium text-brand hover:underline">
              Details
            </button>
          </h3>
          <p className="mt-1 text-sm text-muted">{info?.ab ? (info.ab.status === "running" ? `Running: ${100 - info.ab.splitPercent}% see this page, ${info.ab.splitPercent}% see "${info.ab.variantTitle}".` : `Last test ended${info.ab.winner ? `, version ${info.ab.winner.toUpperCase()} won` : ""}.`) : "No test on this page."}</p>
        </section>
      </div>
    </div>
  );
}

function StepStats({ step: s, prev, funnelId, subAccountId }: { step: WorkspaceStep; prev: WorkspaceStep | null; funnelId: string; subAccountId: string }) {
  const reached = prev && prev.uniques && s.uniques !== null ? s.uniques / prev.uniques : null;
  return (
    <div className="space-y-4">
      <Tiles
        items={[
          ["Views · 30 days", num(s.views)],
          ["Unique visitors", num(s.uniques)],
          ["Opt-ins", num(s.optIns)],
          ["Opt-in rate", pct(s.optIns, s.uniques)],
          ["Sales", num(s.sales)],
          ["Revenue", money(s.revenue)],
        ]}
      />
      {prev ? (
        <p className="text-sm text-muted">
          {reached === null ? `No visitors on "${prev.name}" yet.` : `${(reached * 100).toFixed(1)}% of "${prev.name}"'s visitors reached this step.`}
        </p>
      ) : null}
      <p className="text-xs text-muted">
        Views and unique visitors are counted by the published page (robots and previews aren&apos;t). Opt-ins are forms, sign-ups and bookings made on the page; sales are its visitors who paid afterwards.{" "}
        <Link href={`/s/${subAccountId}/funnels/${funnelId}?tab=stats`} className="inline-flex items-center gap-1 font-medium text-brand hover:underline">
          <BarChart3 className="size-3.5" /> Numbers for every step, any dates
        </Link>
      </p>
    </div>
  );
}

const PAGE_EVENTS: Record<string, { key: keyof TrackingSummary["autoEvents"]; label: string }[]> = {
  optin: [{ key: "lead", label: "Lead when the form is sent" }],
  webinar_registration: [{ key: "registration", label: "CompleteRegistration on sign-up" }],
  booking: [{ key: "schedule", label: "Schedule when a call is booked" }],
  order: [{ key: "purchase", label: "Purchase when the order is paid" }],
  sales: [{ key: "purchase", label: "Purchase when the order is paid" }],
  upsell: [{ key: "purchase", label: "Purchase when the offer is paid" }],
};

function StepTracking({ subAccountId, funnelId, step: s, tracking, canCode, canEdit }: { subAccountId: string; funnelId: string; step: WorkspaceStep; tracking: TrackingSummary; canCode: boolean; canEdit: boolean }) {
  const events = [{ key: "viewContent" as const, label: "PageView and ViewContent (the Pixel, in the browser)" }, ...(PAGE_EVENTS[s.pageType ?? ""] ?? (s.info?.forms.length ? PAGE_EVENTS.optin! : []))];
  return (
    <div className="space-y-6">
      <section>
        <h3 className="text-sm font-semibold text-ink">Meta Pixel and Conversions API</h3>
        {tracking.dataset ? (
          <dl className="mt-1 divide-y divide-line">
            <Row label="Dataset">
              {tracking.dataset.name} <span className="text-muted">({tracking.dataset.pixelId})</span>
              {!tracking.dataset.enabled ? <Badge className="ml-2">Paused</Badge> : null}
            </Row>
            <Row label="Conversions API">{tracking.dataset.capi ? <Badge tone="success">Token saved: events go server-side too</Badge> : <Badge tone="warning">No token: browser only</Badge>}</Row>
          </dl>
        ) : (
          <p className="mt-1 text-sm text-muted">No Meta dataset for this funnel or the site. Pick one on the funnel&apos;s Tracking tab.</p>
        )}
        <h4 className="mt-4 text-xs font-semibold tracking-wide text-muted uppercase">Events from this page</h4>
        <ul className="mt-1 space-y-1 text-sm">
          {events.map((e) => {
            const on = !!tracking.dataset && tracking.autoEvents[e.key];
            return (
              <li key={e.key} className="flex items-center gap-2">
                <span className={cn("size-2 rounded-full", on ? "bg-success" : "bg-subtle/40")} />
                <span className={on ? "text-ink" : "text-muted"}>{e.label}</span>
                {!on ? <span className="text-xs text-muted">({tracking.dataset ? "switched off" : "no dataset"})</span> : null}
              </li>
            );
          })}
        </ul>
        <Link href={`/s/${subAccountId}/funnels/${funnelId}?tab=tracking`} className="mt-2 inline-block text-xs font-medium text-brand hover:underline">
          Funnel tracking: dataset, automatic events and code for every page
        </Link>
      </section>
      <section>
        <h3 className="text-sm font-semibold text-ink">This page&apos;s own code</h3>
        <p className="mt-0.5 text-xs text-muted">Loaded only on this step, after the site&apos;s and the funnel&apos;s code{tracking.funnelCode ? " (the funnel has code too)" : ""}. Goes live when the page is published.</p>
        <div className="mt-3">
          <StepSettingsForm subAccountId={subAccountId} funnelId={funnelId} step={s} mode="code" canCode={canCode} readOnly={!canEdit} />
        </div>
      </section>
    </div>
  );
}

function StepAb({ subAccountId, step: s, canEdit }: { subAccountId: string; step: WorkspaceStep; canEdit: boolean }) {
  const ab = s.info?.ab;
  const href = `/s/${subAccountId}/pages/${s.pageId}/split-test`;
  return (
    <div className="space-y-3 text-sm">
      {ab ? (
        <dl className="divide-y divide-line">
          <Row label="Status">{ab.status === "running" ? <Badge tone="success">Running</Badge> : <Badge>Ended{ab.winner ? `: ${ab.winner.toUpperCase()} won` : ""}</Badge>}</Row>
          <Row label="Version B">{ab.variantTitle}</Row>
          <Row label="Split">{`${100 - ab.splitPercent}% A · ${ab.splitPercent}% B`}</Row>
          <Row label="Goal">{ab.goal.replace("_", " ")}</Row>
        </dl>
      ) : (
        <p className="text-muted">Test two versions of this page: visitors are split between them and the one with more {s.pageType === "optin" ? "opt-ins" : "conversions"} wins.</p>
      )}
      {canEdit || ab ? (
        <Link href={href} className={buttonClass(ab ? "secondary" : "primary", "sm")}>
          <FlaskConical /> {ab ? (ab.status === "running" ? "See results" : "Results and new test") : "Start an A/B test"}
        </Link>
      ) : null}
    </div>
  );
}

/**
 * The step's settings: the drawer (everything), the Page settings tab (name, address, search, share) or the Tracking
 * tab's page code. One save; the old address keeps working (308) when it changes.
 */
function StepSettingsForm({ subAccountId, funnelId, step: s, mode, canCode, readOnly, onSaved }: { subAccountId: string; funnelId: string; step: WorkspaceStep; mode: "drawer" | "page" | "code"; canCode: boolean; readOnly?: boolean; onSaved?: () => void }) {
  const info = s.info;
  const [name, setName] = useState(s.name);
  const [slug, setSlug] = useState(s.slug ?? "");
  const [seoTitle, setSeoTitle] = useState(info?.seo.title ?? "");
  const [seoDescription, setSeoDescription] = useState(info?.seo.description ?? "");
  const [seoImage, setSeoImage] = useState(info?.seo.image ?? "");
  const [noindex, setNoindex] = useState(info?.seo.noindex ?? false);
  const [headCode, setHeadCode] = useState(info?.headCode ?? "");
  const [bodyCode, setBodyCode] = useState(info?.bodyCode ?? "");
  const { busy, run } = useRun();
  const showMain = mode !== "code";
  const showCode = mode !== "page";
  const slugChanged = !!s.slug && slug !== s.slug;
  const slugBad = slugChanged && !SLUG_OK.test(slug);
  const dirty = useMemo(
    () =>
      (showMain && (name !== s.name || slug !== (s.slug ?? "") || seoTitle !== (info?.seo.title ?? "") || seoDescription !== (info?.seo.description ?? "") || seoImage !== (info?.seo.image ?? "") || noindex !== (info?.seo.noindex ?? false))) ||
      (showCode && canCode && (headCode !== (info?.headCode ?? "") || bodyCode !== (info?.bodyCode ?? ""))),
    [showMain, showCode, canCode, name, slug, seoTitle, seoDescription, seoImage, noindex, headCode, bodyCode, s, info],
  );
  const save = () =>
    run(
      async () => {
        const res = await saveFunnelStepSettingsAction(subAccountId, funnelId, s.id, {
          ...(showMain ? { name, slug: s.slug ? slug : undefined, seoTitle, seoDescription, seoImage: seoImage || null, noindex } : {}),
          ...(showCode && canCode ? { headCode, bodyCode } : {}),
        });
        if (res.ok && res.data.previousSlug) toast.success(`Saved. The old address /${res.data.previousSlug} now sends visitors to /${slug}.`);
        else if (res.ok) toast.success(res.data.changed.length ? "Settings saved." : "Nothing to save.");
        return res;
      },
      undefined,
      onSaved,
    );
  const id = (k: string) => `${mode}-${s.id}-${k}`;
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!slugBad) save();
      }}
    >
      <fieldset disabled={readOnly || busy} className="space-y-4">
        {showMain ? (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor={id("name")}>Step name</Label>
                <Input id={id("name")} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} required />
              </div>
              {s.slug ? (
                <div>
                  <Label htmlFor={id("slug")}>Web address</Label>
                  <div className="flex items-center gap-1">
                    <span className="font-mono text-xs text-muted">/</span>
                    <Input id={id("slug")} value={slug} maxLength={64} onChange={(e) => setSlug(normalizeSlug(e.target.value))} className="font-mono" aria-invalid={slugBad} />
                  </div>
                  {slugBad ? (
                    <p className="mt-1 text-xs text-danger">Lowercase letters, numbers and dashes, not starting or ending with a dash.</p>
                  ) : slugChanged ? (
                    <p className="mt-1 text-xs text-warning" role="status">
                      The old address /{s.slug} will send visitors here (308), and the funnel&apos;s forms follow.
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
            <div>
              <Label htmlFor={id("seo-title")} hint="Shown in Google and when the link is shared">
                Search title
              </Label>
              <Input id={id("seo-title")} value={seoTitle} maxLength={200} onChange={(e) => setSeoTitle(e.target.value)} placeholder={info?.pageTitle ?? s.name} />
            </div>
            <div>
              <Label htmlFor={id("seo-desc")}>Search description</Label>
              <Textarea id={id("seo-desc")} value={seoDescription} maxLength={500} rows={2} onChange={(e) => setSeoDescription(e.target.value)} />
            </div>
            <div>
              <Label htmlFor={id("seo-image")} hint="https:// image, 1200 × 630 works best">
                Social share image
              </Label>
              <Input id={id("seo-image")} value={seoImage} maxLength={2000} onChange={(e) => setSeoImage(e.target.value)} placeholder="https://" type="url" />
            </div>
            <label className="flex items-center gap-2 text-sm text-ink">
              <input type="checkbox" checked={noindex} onChange={(e) => setNoindex(e.target.checked)} className="size-4 accent-brand" /> Hide from search engines
            </label>
            <p className="text-xs text-muted">
              The browser tab icon (favicon) is set per domain, under{" "}
              <Link href={`/s/${subAccountId}/pages/domains`} className="text-brand hover:underline">
                Pages → Domains
              </Link>
              .
            </p>
          </>
        ) : null}
        {showCode ? (
          canCode ? (
            <div className="space-y-3">
              <div>
                <Label htmlFor={id("head")} hint="Inside <head>: pixels, verification tags, styles">
                  Head code
                </Label>
                <Textarea id={id("head")} value={headCode} rows={4} onChange={(e) => setHeadCode(e.target.value)} className="font-mono text-xs" spellCheck={false} />
              </div>
              <div>
                <Label htmlFor={id("body")} hint="Before </body>: chat widgets, scripts">
                  Body code
                </Label>
                <Textarea id={id("body")} value={bodyCode} rows={4} onChange={(e) => setBodyCode(e.target.value)} className="font-mono text-xs" spellCheck={false} />
              </div>
            </div>
          ) : (
            <p className="rounded-lg border border-line bg-surface-muted/50 px-3 py-2 text-xs text-muted">
              Adding code needs the &ldquo;Custom code on pages (head/body scripts)&rdquo; permission. {info?.headCode || info?.bodyCode ? "This page has code already." : ""}
            </p>
          )
        ) : null}
      </fieldset>
      {mode !== "code" ? <AfterSubmit step={s} subAccountId={subAccountId} /> : null}
      {!readOnly && (mode !== "code" || canCode) ? (
        <div className="flex justify-end gap-2">
          <Button type="submit" disabled={busy || !dirty || slugBad || !name.trim()}>
            {busy ? <Loader2 className="animate-spin" /> : null} Save
          </Button>
        </div>
      ) : null}
    </form>
  );
}

/** Where the page's forms send people: always the next step (reorder the steps to change it). */
function AfterSubmit({ step: s, subAccountId }: { step: WorkspaceStep; subAccountId: string }) {
  const info = s.info;
  return (
    <div className="rounded-lg border border-line px-3 py-2.5 text-sm">
      <p className="font-medium text-ink">After a form on this page is sent</p>
      {info?.forms.length ? (
        <ul className="mt-1 space-y-0.5 text-muted">
          {info.forms.map((f) => (
            <li key={f.id}>
              <Link href={`/s/${subAccountId}/forms/${f.id}`} className="text-ink hover:underline">
                {f.name}
              </Link>{" "}
              → {info.next ? `the next step, "${info.next.name}"` : f.redirectUrl ? "its own thank-you link" : "a thank-you message"}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-0.5 text-muted">This page shows no form.</p>
      )}
      <p className="mt-1 text-xs text-muted">Funnel forms always go to the next step. Drag the steps to change the order.</p>
    </div>
  );
}

function MoveDialog({ subAccountId, funnelId, step: s, copy, funnels, onClose }: { subAccountId: string; funnelId: string; step: WorkspaceStep; copy: boolean; funnels: { id: string; name: string }[]; onClose: () => void }) {
  const [to, setTo] = useState(funnels[0]?.id ?? "");
  const { busy, run } = useRun();
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={copy ? `Copy "${s.name}" to another funnel` : `Move "${s.name}" to another funnel`}
      description={
        copy
          ? `A copy becomes the last step of the other funnel${s.kind === "page" ? ", with a new draft page at its own address" : ""}. This step stays here as it is.`
          : "It leaves this funnel and becomes the last step of the other one, with its page, address and stats. Both funnels' forms are re-pointed."
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          run(
            async () => {
              const res = copy ? await duplicateFunnelStepAction(subAccountId, funnelId, s.id, to) : await moveFunnelStepToFunnelAction(subAccountId, funnelId, s.id, to);
              if (res.ok) toast.success(copy ? `Copied to "${res.data.funnelName}".` : `Moved to "${res.data.funnelName}".`);
              return res;
            },
            undefined,
            onClose,
          );
        }}
      >
        <div>
          <Label htmlFor="move-to">Funnel</Label>
          <Select id="move-to" value={to} onChange={(e) => setTo(e.target.value)}>
            {funnels.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || !to}>
            {busy ? <Loader2 className="animate-spin" /> : copy ? <Copy /> : <ArrowRightLeft />} {copy ? "Copy step" : "Move step"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
