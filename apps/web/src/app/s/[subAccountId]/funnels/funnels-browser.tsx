"use client";

import { keepDates, type DateRangeValue } from "@asr/core/date-range";
import { DateRangePicker } from "@/components/date-range-picker";
import { AlertTriangle, ArrowRightLeft, Copy, ExternalLink, Folder, FolderInput, FolderPlus, LayoutGrid, List, MoreHorizontal, Pencil, PenLine, Search, Sparkles, Trash2 } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";
import { PageThumb } from "@/components/page-thumb";
import { Badge, Button, buttonClass, formatMoney, Input, Label, Select } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Dialog, DropdownItem, DropdownLabel, DropdownMenu, DropdownSeparator } from "@/components/ui/overlay";
import { aiBuildHref } from "@/lib/ai-builder-links";
import { RenameFunnelDialog } from "./rename-funnel";
import { AiButton } from "@/components/ai-button";
import { copyFunnelRowAction, createFolderAction, deleteFolderAction, deleteFunnelRowAction, deleteFunnelsAction, duplicateFunnelRowAction, moveToFolderAction, renameFolderAction } from "./actions";

export type BrowserFunnel = {
  id: string;
  name: string;
  type: string;
  typeLabel: string;
  status: "draft" | "published";
  folderId: string | null;
  updatedAt: string;
  steps: number;
  firstPageId: string | null;
  firstSlug: string | null;
  firstIsHtml: boolean;
  domain: string | null;
  pages: { title: string; slug: string }[];
  visitors: number;
  optIns: number;
  sales: number;
  revenue: Record<string, number>;
  /** Problems of a live funnel (funnelListHealth); null when fine or not live. */
  health: string[] | null;
};

type FolderRow = { id: string; name: string; count: number };
type View = "all" | "live" | "draft" | "none" | `folder:${string}`;
type Sort = "updated" | "name" | "visitors" | "sales";

/** Where the Lovable-style builder lives (W2). */

const num = (v: number) => v.toLocaleString("en-IN");
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const money = (r: Record<string, number>) => {
  const parts = Object.entries(r)
    .filter(([, v]) => v !== 0)
    .map(([c, v]) => formatMoney(v, c));
  return parts.length ? parts.join(" + ") : null;
};
const ago = (iso: string) => {
  const d = (Date.now() - new Date(iso).getTime()) / 1000;
  if (d < 3600) return `${Math.max(1, Math.round(d / 60))}m ago`;
  if (d < 86400) return `${Math.round(d / 3600)}h ago`;
  if (d < 86400 * 30) return `${Math.round(d / 86400)}d ago`;
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
};

type PagesResult = { pagesDeleted: number; keptPages: string[] };

/** The delete dialogs' warning: a funnel's step pages go with it (GHL), live ones too. */
function deleteFunnelsText(pages: number, funnels: number) {
  const one = funnels === 1;
  const lead = pages ? `${one ? "Its" : "Their"} ${pages} page${pages === 1 ? " is" : "s are"} deleted too, live ones included: their addresses stop working. ` : "";
  return `${lead}${one ? "Its forms, automations, pipeline and webinar stay." : "Their forms, automations, pipelines and webinars stay."}`;
}

function pagesDeletedText(r: PagesResult) {
  const gone = r.pagesDeleted ? ` ${r.pagesDeleted} page${r.pagesDeleted === 1 ? "" : "s"} deleted.` : "";
  const kept = r.keptPages.length ? ` Kept ${r.keptPages.length === 1 ? "a page" : `${r.keptPages.length} pages`} another funnel uses: ${r.keptPages.join(", ")}.` : "";
  return gone + kept;
}

function KeepPagesBox({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 size-4 accent-brand" />
      <span>
        Keep the pages
        <span className="block text-xs text-muted">Only the funnel goes; its pages stay in All pages with their addresses.</span>
      </span>
    </label>
  );
}

function useRun() {
  const [busy, start] = useTransition();
  const router = useRouter();
  const run = <T,>(fn: () => Promise<{ ok?: boolean; error?: string; data?: T }>, done?: string | ((data: T) => string), after?: (data: T) => void) =>
    start(async () => {
      const res = await fn();
      if (!res.ok) return void toast.error(res.error ?? "Something went wrong.");
      const msg = typeof done === "function" ? done(res.data as T) : done;
      if (msg) toast.success(msg);
      after?.(res.data as T);
      router.refresh();
    });
  return { busy, run };
}

export function FunnelsBrowser({
  subAccountId,
  funnels,
  folders,
  types,
  admin,
  create,
  copyTargets,
  dates,
}: {
  subAccountId: string;
  funnels: BrowserFunnel[];
  folders: FolderRow[];
  types: { key: string; label: string }[];
  admin: boolean;
  create: ReactNode;
  copyTargets: { id: string; name: string }[];
  /** The dates the numbers are for (`range` in the address; the server counts them). */
  dates: DateRangeValue;
}) {
  const base = `/s/${subAccountId}/funnels`;
  const [view, setView] = useState<View>("all");
  const [search, setSearch] = useState("");
  const [type, setType] = useState("");
  // The status filter narrows whatever view is open (a folder included); the sidebar's Live / Drafts are views of all funnels.
  const [status, setStatus] = useState<"" | "live" | "draft">("");
  const [sort, setSort] = useState<Sort>("updated");
  const [layout, setLayout] = useState<"list" | "grid">("list");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dragIds, setDragIds] = useState<string[] | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);
  const [folderDialog, setFolderDialog] = useState<{ mode: "new" } | { mode: "rename"; folder: FolderRow } | null>(null);
  const [copyFor, setCopyFor] = useState<BrowserFunnel | null>(null);
  const [deleteFor, setDeleteFor] = useState<BrowserFunnel | null>(null);
  const [renameFor, setRenameFor] = useState<BrowserFunnel | null>(null);
  const [bulkDelete, setBulkDelete] = useState(false);
  const [keepPages, setKeepPages] = useState(false);
  const { busy, run } = useRun();

  // The view, search and layout survive a reload (in the address) without a server round trip.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const v = q.get("view");
    if (v) setView(v as View);
    if (q.get("q")) setSearch(q.get("q")!);
    if (q.get("type")) setType(q.get("type")!);
    if (q.get("status") === "live" || q.get("status") === "draft") setStatus(q.get("status") as "live" | "draft");
    if (q.get("sort")) setSort(q.get("sort") as Sort);
    try {
      if (localStorage.getItem("asr.funnels.layout") === "grid") setLayout("grid");
    } catch {}
  }, []);
  useEffect(() => {
    const q = keepDates(new URLSearchParams(window.location.search));
    if (view !== "all") q.set("view", view);
    if (search) q.set("q", search);
    if (type) q.set("type", type);
    if (status) q.set("status", status);
    if (sort !== "updated") q.set("sort", sort);
    const next = `${window.location.pathname}${q.size ? `?${q}` : ""}`;
    if (next !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(window.history.state, "", next);
  }, [view, search, type, status, sort]);
  const setLayoutSaved = (l: "list" | "grid") => {
    setLayout(l);
    try {
      localStorage.setItem("asr.funnels.layout", l);
    } catch {}
  };

  const folderName = useMemo(() => new Map(folders.map((f) => [f.id, f.name])), [folders]);
  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase().replace(/^\/+/, "");
    const list = funnels.filter(
      (f) =>
        (view === "all" ||
          (view === "live" && f.status === "published") ||
          (view === "draft" && f.status !== "published") ||
          (view === "none" && !f.folderId) ||
          (view.startsWith("folder:") && f.folderId === view.slice(7))) &&
        (!type || f.type === type) &&
        (!status || (status === "live") === (f.status === "published")) &&
        (!needle ||
          f.name.toLowerCase().includes(needle) ||
          f.typeLabel.toLowerCase().includes(needle) ||
          (f.domain ?? "").includes(needle) ||
          f.pages.some((p) => p.slug.includes(needle) || p.title.toLowerCase().includes(needle))),
    );
    const total = (r: Record<string, number>) => Object.values(r).reduce((s, v) => s + v, 0);
    const by: Record<Sort, (a: BrowserFunnel, b: BrowserFunnel) => number> = {
      updated: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
      name: (a, b) => a.name.localeCompare(b.name, "en", { numeric: true, sensitivity: "base" }),
      visitors: (a, b) => b.visitors - a.visitors,
      sales: (a, b) => b.sales - a.sales || total(b.revenue) - total(a.revenue),
    };
    return list.sort((a, b) => by[sort](a, b) || a.name.localeCompare(b.name));
  }, [funnels, view, search, type, status, sort]);

  const kpi = useMemo(() => {
    const visitors = shown.reduce((s, f) => s + f.visitors, 0);
    const optIns = shown.reduce((s, f) => s + f.optIns, 0);
    const revenue: Record<string, number> = {};
    for (const f of shown) for (const [c, v] of Object.entries(f.revenue)) revenue[c] = (revenue[c] ?? 0) + v;
    return { visitors, optIns, rate: visitors ? optIns / visitors : 0, sales: shown.reduce((s, f) => s + f.sales, 0), revenue };
  }, [shown]);

  const counts = {
    all: funnels.length,
    live: funnels.filter((f) => f.status === "published").length,
    draft: funnels.filter((f) => f.status !== "published").length,
    none: funnels.filter((f) => !f.folderId).length,
  };
  const viewLabel =
    view === "all" ? "All funnels" : view === "live" ? "Live" : view === "draft" ? "Drafts" : view === "none" ? "Not in a folder" : (folderName.get(view.slice(7)) ?? "Folder");

  const move = (ids: string[], folderId: string | null) =>
    run(() => moveToFolderAction(subAccountId, "funnel", ids, folderId), (n: number) => `Moved ${n} funnel${n === 1 ? "" : "s"} ${folderId ? `to ${folderName.get(folderId)}` : "out of the folder"}.`, () => setSelected(new Set()));

  const allShown = shown.length > 0 && shown.every((f) => selected.has(f.id));
  const tickShown = (on: boolean) => setSelected(on ? new Set([...selected, ...shown.map((f) => f.id)]) : new Set([...selected].filter((id) => !shown.some((f) => f.id === id))));
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const dragProps = (f: BrowserFunnel) =>
    admin
      ? {
          draggable: true,
          onDragStart: (e: React.DragEvent) => {
            const ids = selected.has(f.id) ? [...selected] : [f.id];
            setDragIds(ids);
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", ids.join(","));
          },
          onDragEnd: () => (setDragIds(null), setDropOn(null)),
        }
      : {};
  const dropProps = (folderId: string | null, key: string) =>
    admin
      ? {
          onDragOver: (e: React.DragEvent) => {
            if (!dragIds) return;
            e.preventDefault();
            setDropOn(key);
          },
          onDragLeave: () => setDropOn((k) => (k === key ? null : k)),
          onDrop: (e: React.DragEvent) => {
            e.preventDefault();
            const ids = dragIds ?? [];
            setDragIds(null);
            setDropOn(null);
            if (ids.length) move(ids, folderId);
          },
        }
      : {};

  const navItem = (key: View, label: ReactNode, count: number, extra?: ReactNode, drop?: { folderId: string | null }) => (
    <li key={key} className="group relative">
      <button
        type="button"
        onClick={() => {
          setView(key);
          if (key === "live" || key === "draft") setStatus("");
        }}
        aria-current={view === key ? "page" : undefined}
        data-folder-nav={key}
        {...(drop ? dropProps(drop.folderId, key) : {})}
        className={cn(
          "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm",
          view === key ? "bg-brand-soft font-medium text-ink" : "text-muted hover:bg-surface-muted hover:text-ink",
          dropOn === key && "ring-2 ring-brand",
        )}
      >
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="text-xs tabular-nums text-subtle">{count}</span>
      </button>
      {extra}
    </li>
  );

  return (
    <div className="grid gap-6 lg:grid-cols-[12rem_minmax(0,1fr)]">
      <aside className="space-y-4" aria-label="Funnel folders">
        <ul className="space-y-0.5">
          {navItem("all", "All funnels", counts.all)}
          {navItem("live", "Live", counts.live)}
          {navItem("draft", "Drafts", counts.draft)}
        </ul>
        <div>
          <div className="mb-1 flex items-center justify-between px-2.5">
            <p className="text-xs font-semibold tracking-wide text-subtle uppercase">Folders</p>
            <button type="button" onClick={() => setFolderDialog({ mode: "new" })} className="rounded p-0.5 text-muted hover:bg-surface-muted hover:text-ink" aria-label="Add a folder">
              <FolderPlus className="size-4" />
            </button>
          </div>
          <ul className="space-y-0.5">
            {folders.map((fo) =>
              navItem(
                `folder:${fo.id}`,
                <span className="inline-flex items-center gap-1.5">
                  <Folder className="size-3.5 shrink-0" /> {fo.name}
                </span>,
                funnels.filter((f) => f.folderId === fo.id).length,
                <span className="absolute top-1 right-7 hidden group-hover:block">
                  <DropdownMenu
                    trigger={
                      <button type="button" className="rounded p-0.5 text-muted hover:bg-surface hover:text-ink" aria-label={`${fo.name} folder options`}>
                        <MoreHorizontal className="size-3.5" />
                      </button>
                    }
                  >
                    <DropdownItem onSelect={() => setFolderDialog({ mode: "rename", folder: fo })}>
                      <Pencil /> Rename
                    </DropdownItem>
                    <DropdownItem
                      danger
                      onSelect={() => {
                        if (!window.confirm(`Delete the folder "${fo.name}"? Its funnels stay, in no folder.`)) return;
                        run(() => deleteFolderAction(subAccountId, "funnel", fo.id), `Folder deleted. Its funnels are kept.`, () => view === `folder:${fo.id}` && setView("all"));
                      }}
                    >
                      <Trash2 /> Delete folder
                    </DropdownItem>
                  </DropdownMenu>
                </span>,
                { folderId: fo.id },
              ),
            )}
            {folders.length ? navItem("none", <span className="italic">Not in a folder</span>, counts.none, null, { folderId: null }) : null}
          </ul>
          {folders.length === 0 ? <p className="px-2.5 text-xs text-muted">Group funnels into folders, then drag rows onto a folder.</p> : null}
        </div>
      </aside>

      <section className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-ink" data-testid="funnels-view-title">
            {viewLabel} <span className="text-sm font-normal text-muted">· {shown.length}</span>
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" onClick={() => setFolderDialog({ mode: "new" })}>
              <FolderPlus /> New folder
            </Button>
            {admin ? (
              <AiButton href={aiBuildHref(subAccountId, "funnel")} label="Build with AI" />
            ) : null}
            {create}
          </div>
        </div>

        <div className="flex justify-end">
          <DateRangePicker value={dates} size="sm" />
        </div>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="funnels-kpis">
          {[
            ["Visitors", num(kpi.visitors)],
            ["Opt-ins", num(kpi.optIns)],
            ["Opt-in rate", kpi.visitors ? pct(kpi.rate) : "—"],
            ["Sales", kpi.sales ? `${num(kpi.sales)}${money(kpi.revenue) ? ` · ${money(kpi.revenue)}` : ""}` : "0"],
          ].map(([k, v]) => (
            <div key={k} className="rounded-xl border border-line bg-surface px-4 py-3">
              <dt className="text-xs text-muted">{k}</dt>
              <dd className="mt-0.5 truncate text-lg font-semibold text-ink tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>

        <div className="flex flex-wrap items-center gap-2">
          <label className="relative min-w-48 flex-1">
            <span className="sr-only">Search funnels</span>
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-subtle" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name, page address or domain" className="pl-8" type="search" />
          </label>
          <Select value={status} onChange={(e) => setStatus(e.target.value as "" | "live" | "draft")} aria-label="Status" className="w-auto">
            <option value="">Any status</option>
            <option value="live">Live</option>
            <option value="draft">Draft</option>
          </Select>
          <Select value={type} onChange={(e) => setType(e.target.value)} aria-label="Type" className="w-auto">
            <option value="">All types</option>
            {types.map((t) => (
              <option key={t.key} value={t.key}>
                {t.label}
              </option>
            ))}
          </Select>
          <Select value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort" className="w-auto">
            <option value="updated">Recently updated</option>
            <option value="name">Name</option>
            <option value="visitors">Most visitors</option>
            <option value="sales">Most sales</option>
          </Select>
          <div className="flex rounded-lg border border-line p-0.5" role="group" aria-label="Layout">
            <button type="button" onClick={() => setLayoutSaved("list")} aria-pressed={layout === "list"} className={cn("rounded-md p-1.5", layout === "list" ? "bg-surface-muted text-ink" : "text-muted")} aria-label="List view">
              <List className="size-4" />
            </button>
            <button type="button" onClick={() => setLayoutSaved("grid")} aria-pressed={layout === "grid"} className={cn("rounded-md p-1.5", layout === "grid" ? "bg-surface-muted text-ink" : "text-muted")} aria-label="Grid view">
              <LayoutGrid className="size-4" />
            </button>
          </div>
        </div>

        {selected.size && admin ? (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-brand/30 bg-brand-soft px-3 py-2 text-sm">
            <span className="font-medium text-ink">{selected.size} selected</span>
            <MoveMenu folders={folders} onMove={(id) => move([...selected], id)} />
            <Button size="sm" variant="secondary" onClick={() => setBulkDelete(true)}>
              <Trash2 /> Delete…
            </Button>
            <button type="button" className="text-muted hover:text-ink" onClick={() => setSelected(new Set())}>
              Clear
            </button>
          </div>
        ) : null}

        {shown.length === 0 ? (
          <div className="rounded-xl border border-dashed border-line px-5 py-10 text-center text-sm text-muted">
            {funnels.length === 0 ? "No funnels yet." : search || type || status ? "No funnels match. Try another search or filter." : view.startsWith("folder:") ? "This folder is empty. Drag funnels here from All funnels." : "Nothing here."}
          </div>
        ) : layout === "list" ? (
          <div className="overflow-x-auto rounded-xl border border-line bg-surface">
            <table className="w-full text-sm" data-testid="funnels-table">
              <thead className="border-b border-line bg-surface-muted/50 text-left text-xs text-muted">
                <tr>
                  {admin ? (
                    <th className="w-8 px-3 py-2">
                      <input
                        type="checkbox"
                        checked={allShown}
                        onChange={(e) => tickShown(e.target.checked)}
                        aria-label="Select every funnel shown"
                        className="size-4 accent-brand"
                      />
                    </th>
                  ) : null}
                  <th className="px-3 py-2 font-medium">Funnel</th>
                  <th className="px-2 py-2 text-right font-medium whitespace-nowrap">Steps</th>
                  <th className="px-2 py-2 text-right font-medium whitespace-nowrap">Visitors</th>
                  <th className="px-2 py-2 text-right font-medium whitespace-nowrap">Opt-ins</th>
                  <th className="px-2 py-2 text-right font-medium whitespace-nowrap">Conv.</th>
                  <th className="px-2 py-2 text-right font-medium whitespace-nowrap">Sales</th>
                  <th className="px-2 py-2 font-medium">Status</th>
                  <th className="px-2 py-2 font-medium">Updated</th>
                  <th className="w-10 px-3 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {shown.map((f) => (
                  <tr data-click-row="" key={f.id} data-funnel-row={f.name} {...dragProps(f)} className={cn("hover:bg-surface-muted/40", dragIds?.includes(f.id) && "opacity-50", admin && "cursor-grab active:cursor-grabbing")}>
                    {admin ? (
                      <td className="px-3 py-2">
                        <input type="checkbox" checked={selected.has(f.id)} onChange={() => toggle(f.id)} aria-label={`Select ${f.name}`} className="size-4 accent-brand" />
                      </td>
                    ) : null}
                    <td className="w-full max-w-0 px-3 py-2">
                      <div className="flex items-center gap-3">
                        <PageThumb subAccountId={subAccountId} pageId={f.firstPageId} html={f.firstIsHtml} title={f.name} className="w-14 shrink-0" />
                        <div className="min-w-0">
                          <RowLink href={`${base}/${f.id}`} className="block truncate font-medium text-ink hover:underline">
                            {f.name}
                          </RowLink>
                          <span className="block truncate text-xs text-muted">
                            {f.typeLabel}
                            {f.folderId ? ` · ${folderName.get(f.folderId) ?? "Folder"}` : ""}
                            {f.domain ? ` · ${f.domain}` : f.firstSlug ? ` · /${f.firstSlug}` : ""}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums">{f.steps}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{num(f.visitors)}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{num(f.optIns)}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{f.visitors ? pct(f.optIns / f.visitors) : "—"}</td>
                    <td className="px-2 py-2 text-right tabular-nums" title={money(f.revenue) ?? undefined}>
                      {num(f.sales)}
                    </td>
                    <td className="px-2 py-2 whitespace-nowrap">
                      <StatusBadge f={f} />
                    </td>
                    <td className="px-2 py-2 whitespace-nowrap text-muted">{ago(f.updatedAt)}</td>
                    <td className="px-3 py-2 text-right">
                      <RowMenu f={f} base={base} subAccountId={subAccountId} admin={admin} folders={folders} copy={copyTargets.length > 0} onMove={(id) => move([f.id], id)} onCopy={() => setCopyFor(f)} onRename={() => setRenameFor(f)} onDelete={() => setDeleteFor(f)} run={run} busy={busy} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="space-y-3">
            {admin ? (
              <label className="flex w-fit items-center gap-2 text-sm text-muted">
                <input type="checkbox" checked={allShown} onChange={(e) => tickShown(e.target.checked)} aria-label="Select every funnel shown" className="size-4 accent-brand" />
                Select all
              </label>
            ) : null}
            <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" data-testid="funnels-grid">
              {shown.map((f) => (
                <li data-click-row="" key={f.id} data-funnel-card={f.name} {...dragProps(f)} className={cn("relative overflow-hidden rounded-xl border border-line bg-surface", dragIds?.includes(f.id) && "opacity-50", selected.has(f.id) && "ring-2 ring-brand")}>
                  {admin ? (
                    <input type="checkbox" checked={selected.has(f.id)} onChange={() => toggle(f.id)} aria-label={`Select ${f.name}`} className="absolute top-5 left-5 z-10 size-4 accent-brand shadow" />
                  ) : null}
                <Link href={`${base}/${f.id}`} draggable={false} className="block p-3 pb-0">
                  <PageThumb subAccountId={subAccountId} pageId={f.firstPageId} html={f.firstIsHtml} title={f.name} />
                </Link>
                <div className="flex items-start justify-between gap-2 p-3">
                  <div className="min-w-0">
                    <RowLink href={`${base}/${f.id}`} className="block truncate font-medium text-ink hover:underline">
                      {f.name}
                    </RowLink>
                    <span className="block truncate text-xs text-muted">
                      {f.typeLabel} · {f.steps} step{f.steps === 1 ? "" : "s"}
                      {f.folderId ? ` · ${folderName.get(f.folderId) ?? "Folder"}` : ""}
                    </span>
                    <span className="mt-1 block text-xs text-muted tabular-nums">
                      {num(f.visitors)} visitors · {num(f.optIns)} opt-ins · {num(f.sales)} sales
                    </span>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <StatusBadge f={f} />
                    <RowMenu f={f} base={base} subAccountId={subAccountId} admin={admin} folders={folders} copy={copyTargets.length > 0} onMove={(id) => move([f.id], id)} onCopy={() => setCopyFor(f)} onRename={() => setRenameFor(f)} onDelete={() => setDeleteFor(f)} run={run} busy={busy} />
                  </div>
                </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <FolderDialog
        state={folderDialog}
        onClose={() => setFolderDialog(null)}
        busy={busy}
        onSave={(name) => {
          if (!folderDialog) return;
          if (folderDialog.mode === "new") run(() => createFolderAction(subAccountId, "funnel", name), `Folder "${name}" added.${selected.size ? ` Moved the ${selected.size} selected into it.` : " Drag funnels onto it."}`, (id: string) => {
            setFolderDialog(null);
            // Funnels picked before making the folder go straight into it.
            if (selected.size) run(() => moveToFolderAction(subAccountId, "funnel", [...selected], id), undefined, () => setSelected(new Set()));
          });
          else run(() => renameFolderAction(subAccountId, "funnel", folderDialog.folder.id, name), "Folder renamed.", () => setFolderDialog(null));
        }}
      />

      <Dialog open={!!copyFor} onOpenChange={(o) => !o && setCopyFor(null)} title="Copy to another client account" description="A draft copy of this funnel, with its own pages, forms, automations, pipeline and webinar, in another account of your agency.">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            const target = String(new FormData(e.currentTarget).get("target") ?? "");
            const f = copyFor!;
            run(() => copyFunnelRowAction(subAccountId, f.id, target), (msg: string) => msg, () => setCopyFor(null));
          }}
        >
          <div>
            <Label htmlFor="row-copy-target">Client account</Label>
            <Select id="row-copy-target" name="target" required defaultValue="">
              <option value="" disabled>
                Choose an account
              </option>
              {copyTargets.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="flex justify-end">
            <Button type="submit" disabled={busy}>
              Copy funnel
            </Button>
          </div>
        </form>
      </Dialog>

      <RenameFunnelDialog subAccountId={subAccountId} funnel={renameFor} onClose={() => setRenameFor(null)} />

      <Dialog
        open={!!deleteFor}
        onOpenChange={(o) => !o && (setDeleteFor(null), setKeepPages(false))}
        title={`Delete "${deleteFor?.name ?? ""}"?`}
        description={deleteFunnelsText(deleteFor ? deleteFor.pages.length : 0, 1)}
      >
        <KeepPagesBox on={keepPages} onChange={setKeepPages} />
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => (setDeleteFor(null), setKeepPages(false))}>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={busy}
            onClick={() =>
              run(
                () => deleteFunnelRowAction(subAccountId, deleteFor!.id, keepPages),
                (r: PagesResult) => `Funnel deleted.${pagesDeletedText(r)}`,
                () => (setDeleteFor(null), setKeepPages(false)),
              )
            }
          >
            {keepPages || !deleteFor?.pages.length ? "Delete funnel" : "Delete funnel and pages"}
          </Button>
        </div>
      </Dialog>

      <Dialog
        open={bulkDelete}
        onOpenChange={(o) => (setBulkDelete(o), setKeepPages(false))}
        title={`Delete ${selected.size} funnel${selected.size === 1 ? "" : "s"}?`}
        description={deleteFunnelsText(funnels.filter((f) => selected.has(f.id)).reduce((n, f) => n + f.pages.length, 0), selected.size)}
      >
        <KeepPagesBox on={keepPages} onChange={setKeepPages} />
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => (setBulkDelete(false), setKeepPages(false))}>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={busy}
            onClick={() =>
              run(
                () => deleteFunnelsAction(subAccountId, [...selected], keepPages),
                (r: PagesResult & { funnels: number }) => `${r.funnels} funnel${r.funnels === 1 ? "" : "s"} deleted.${pagesDeletedText(r)}`,
                () => (setBulkDelete(false), setSelected(new Set()), setKeepPages(false)),
              )
            }
          >
            {keepPages ? "Delete funnels" : "Delete funnels and pages"}
          </Button>
        </div>
      </Dialog>
    </div>
  );
}

function StatusBadge({ f }: { f: BrowserFunnel }) {
  if (f.status !== "published") return <Badge>Draft</Badge>;
  if (f.health?.length)
    return (
      <span title={f.health.join("\n")} data-funnel-health>
        <Badge tone="warning">
          <AlertTriangle className="size-3" aria-hidden /> Needs attention
        </Badge>
      </span>
    );
  return <Badge tone="success">Live</Badge>;
}

function MoveMenu({ folders, onMove, trigger }: { folders: FolderRow[]; onMove: (folderId: string | null) => void; trigger?: ReactNode }) {
  return (
    <DropdownMenu
      align="start"
      trigger={
        trigger ?? (
          <Button size="sm" variant="secondary">
            <FolderInput /> Move to folder
          </Button>
        )
      }
    >
      <DropdownLabel>Move to</DropdownLabel>
      {folders.map((fo) => (
        <DropdownItem key={fo.id} onSelect={() => onMove(fo.id)}>
          <Folder /> {fo.name}
        </DropdownItem>
      ))}
      {folders.length ? <DropdownSeparator /> : null}
      <DropdownItem onSelect={() => onMove(null)}>No folder</DropdownItem>
    </DropdownMenu>
  );
}

function RowMenu({
  f,
  base,
  subAccountId,
  admin,
  folders,
  copy,
  onMove,
  onCopy,
  onRename,
  onDelete,
  run,
  busy,
}: {
  f: BrowserFunnel;
  base: string;
  subAccountId: string;
  admin: boolean;
  folders: FolderRow[];
  copy: boolean;
  onMove: (folderId: string | null) => void;
  onCopy: () => void;
  onRename: () => void;
  onDelete: () => void;
  run: ReturnType<typeof useRun>["run"];
  busy: boolean;
}) {
  const router = useRouter();
  return (
    <DropdownMenu
      trigger={
        <button type="button" className="rounded-md p-1 text-muted hover:bg-surface-muted hover:text-ink" aria-label={`${f.name} options`} disabled={busy}>
          <MoreHorizontal className="size-4" />
        </button>
      }
    >
      <DropdownItem asChild>
        <Link href={`${base}/${f.id}`}>
          <Pencil /> Open
        </Link>
      </DropdownItem>
      {f.status === "published" && f.firstSlug ? (
        <DropdownItem asChild>
          <a href={f.domain ? `https://${f.domain}/` : `/p/${subAccountId}/${f.firstSlug}`} target="_blank" rel="noreferrer">
            <ExternalLink /> Open live page
          </a>
        </DropdownItem>
      ) : null}
      {admin ? (
        <>
          <DropdownItem onSelect={onRename}>
            <PenLine /> Rename
          </DropdownItem>
          <DropdownItem onSelect={() => run(() => duplicateFunnelRowAction(subAccountId, f.id), (c: { name: string }) => `Duplicated as "${c.name}" (a draft).`, (c: { id: string }) => router.push(`${base}/${c.id}`))}>
            <Copy /> Duplicate
          </DropdownItem>
          {copy ? (
            <DropdownItem onSelect={onCopy}>
              <ArrowRightLeft /> Copy to account
            </DropdownItem>
          ) : null}
          <DropdownSeparator />
          <DropdownLabel>Move to folder</DropdownLabel>
          {folders.map((fo) => (
            <DropdownItem key={fo.id} onSelect={() => onMove(fo.id)}>
              <Folder /> {fo.name}
              {f.folderId === fo.id ? " ✓" : ""}
            </DropdownItem>
          ))}
          {f.folderId ? <DropdownItem onSelect={() => onMove(null)}>Out of the folder</DropdownItem> : null}
          {folders.length === 0 ? <p className="px-2 py-1 text-xs text-muted">No folders yet.</p> : null}
          <DropdownSeparator />
          <DropdownItem danger onSelect={onDelete}>
            <Trash2 /> Delete
          </DropdownItem>
        </>
      ) : null}
    </DropdownMenu>
  );
}

function FolderDialog({ state, onClose, onSave, busy }: { state: { mode: "new" } | { mode: "rename"; folder: FolderRow } | null; onClose: () => void; onSave: (name: string) => void; busy: boolean }) {
  return (
    <Dialog open={!!state} onOpenChange={(o) => !o && onClose()} title={state?.mode === "rename" ? "Rename folder" : "New folder"}>
      <form
        key={state?.mode === "rename" ? state.folder.id : "new"}
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          const name = String(new FormData(e.currentTarget).get("name") ?? "").trim();
          if (name) onSave(name);
        }}
      >
        <div>
          <Label htmlFor="folder-name">Folder name</Label>
          <Input id="folder-name" name="name" required maxLength={60} autoFocus defaultValue={state?.mode === "rename" ? state.folder.name : ""} placeholder="Masterclasses" />
        </div>
        <div className="flex justify-end">
          <Button type="submit" disabled={busy}>
            {state?.mode === "rename" ? "Rename" : "Add folder"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
