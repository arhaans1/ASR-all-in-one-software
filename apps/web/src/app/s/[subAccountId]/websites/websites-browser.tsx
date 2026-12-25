"use client";

import { keepDates, type DateRangeValue } from "@asr/core/date-range";
import { DateRangePicker } from "@/components/date-range-picker";
import { CopyPlus, ExternalLink, Rocket, Send, Folder, FolderPlus, Globe, MoreHorizontal, Pencil, PenLine, Plus, Search, Trash2 } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";
import { AiButton } from "@/components/ai-button";
import { Badge, Button, Input, Label, Select } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Dialog, DropdownItem, DropdownLabel, DropdownMenu, DropdownSeparator } from "@/components/ui/overlay";
import { aiBuildHref } from "@/lib/ai-builder-links";
import { copyWebsiteToAccountAction, createSiteFolderAction, publishWebsiteAction, createWebsiteAction, deleteSiteFolderAction, duplicateWebsiteAction, moveWebsitesToFolderAction, renameSiteFolderAction, updateWebsiteAction, websitesBulkAction } from "./actions";
import { DeleteWebsiteDialog, deletedPagesText } from "./[websiteId]/website-forms";

export type BrowserWebsite = {
  id: string;
  name: string;
  status: "draft" | "published";
  folderId: string | null;
  domain: string | null;
  domainStatus: string | null;
  homePageId: string | null;
  homeSlug: string | null;
  pageCount: number;
  liveCount: number;
  unpublishedChanges: number;
  views: number;
  pages: { title: string; slug: string }[];
  updatedAt: string;
};
type FolderRow = { id: string; name: string; count: number };
type View = "all" | "live" | "draft" | "none" | `folder:${string}`;
type Sort = "updated" | "name" | "pages" | "views";

const num = (v: number) => v.toLocaleString("en-IN");
const ago = (iso: string) => {
  const d = (Date.now() - new Date(iso).getTime()) / 1000;
  if (d < 3600) return `${Math.max(1, Math.round(d / 60))}m ago`;
  if (d < 86400) return `${Math.round(d / 3600)}h ago`;
  if (d < 86400 * 30) return `${Math.round(d / 86400)}d ago`;
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
};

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

export function WebsiteStatus({ w }: { w: { status: "draft" | "published"; unpublishedChanges: number } }) {
  if (w.status !== "published") return <Badge>Draft</Badge>;
  if (w.unpublishedChanges) return <Badge tone="warning">Unpublished changes</Badge>;
  return <Badge tone="success">Live</Badge>;
}

export function WebsitesBrowser({
  subAccountId,
  edit,
  websites,
  folders,
  domains,
  copyTargets = [],
  dates,
}: {
  subAccountId: string;
  edit: boolean;
  websites: BrowserWebsite[];
  folders: FolderRow[];
  domains: { id: string; hostname: string }[];
  /** Other client accounts this person can copy a website to. */
  copyTargets?: { id: string; name: string }[];
  /** The dates the views are for (`range` in the address; the server counts them). */
  dates: DateRangeValue;
}) {
  const base = `/s/${subAccountId}/websites`;
  const router = useRouter();
  const [view, setView] = useState<View>("all");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<Sort>("updated");
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);
  const [folderDialog, setFolderDialog] = useState<{ mode: "new" } | { mode: "rename"; folder: FolderRow } | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleteFor, setDeleteFor] = useState<BrowserWebsite | null>(null);
  const [copyFor, setCopyFor] = useState<BrowserWebsite | null>(null);
  const [renameFor, setRenameFor] = useState<BrowserWebsite | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkDelete, setBulkDelete] = useState(false);
  const [bulkPages, setBulkPages] = useState(false);
  const { busy, run } = useRun();

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get("view")) setView(q.get("view") as View);
    if (q.get("q")) setSearch(q.get("q")!);
    if (["name", "pages", "views"].includes(q.get("sort") ?? "")) setSort(q.get("sort") as Sort);
  }, []);
  useEffect(() => {
    const q = keepDates(new URLSearchParams(window.location.search));
    if (view !== "all") q.set("view", view);
    if (search) q.set("q", search);
    if (sort !== "updated") q.set("sort", sort);
    const next = `${window.location.pathname}${q.size ? `?${q}` : ""}`;
    if (next !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(window.history.state, "", next);
  }, [view, search, sort]);

  const folderName = useMemo(() => new Map(folders.map((f) => [f.id, f.name])), [folders]);
  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const list = websites.filter(
      (w) =>
        (view === "all" ||
          (view === "live" && w.status === "published") ||
          (view === "draft" && w.status !== "published") ||
          (view === "none" && !w.folderId) ||
          (view.startsWith("folder:") && w.folderId === view.slice(7))) &&
        (!needle ||
          w.name.toLowerCase().includes(needle) ||
          (w.domain ?? "").includes(needle) ||
          w.pages.some((p) => p.title.toLowerCase().includes(needle) || p.slug.includes(needle))),
    );
    const by: Record<Sort, (a: BrowserWebsite, b: BrowserWebsite) => number> = {
      updated: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
      name: () => 0,
      pages: (a, b) => b.pageCount - a.pageCount,
      views: (a, b) => b.views - a.views,
    };
    return list.sort((a, b) => by[sort](a, b) || a.name.localeCompare(b.name));
  }, [websites, view, search, sort]);
  const totals = useMemo(() => ({ pages: shown.reduce((s, w) => s + w.pageCount, 0), views: shown.reduce((s, w) => s + w.views, 0), live: shown.filter((w) => w.status === "published").length }), [shown]);

  const move = (ids: string[], folderId: string | null) =>
    run(
      () => moveWebsitesToFolderAction(subAccountId, ids, folderId),
      (n: number) => (ids.length > 1 ? `Moved ${n} websites to ${folderId ? folderName.get(folderId) : "no folder"}.` : `Moved to ${folderId ? folderName.get(folderId) : "no folder"}.`),
      () => ids.length > 1 && setSelected(new Set()),
    );
  const ws = (n: number) => `${n} website${n === 1 ? "" : "s"}`;
  const pg = (n: number) => `${n} page${n === 1 ? "" : "s"}`;
  // Ticked websites that are still in the list (one deleted elsewhere drops out).
  const ticked = websites.filter((w) => selected.has(w.id)).map((w) => w.id);
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const drop = (folderId: string | null, key: string) =>
    edit
      ? {
          onDragOver: (e: React.DragEvent) => {
            if (!dragId) return;
            e.preventDefault();
            setDropOn(key);
          },
          onDragLeave: () => setDropOn((k) => (k === key ? null : k)),
          onDrop: (e: React.DragEvent) => {
            e.preventDefault();
            const id = dragId;
            setDragId(null);
            setDropOn(null);
            if (id) move([id], folderId);
          },
        }
      : {};
  const navItem = (key: View, label: ReactNode, count: number, extra?: ReactNode, target?: { folderId: string | null }) => (
    <li key={key} className="group relative">
      <button
        type="button"
        onClick={() => setView(key)}
        aria-current={view === key ? "page" : undefined}
        data-folder-nav={key}
        {...(target ? drop(target.folderId, key) : {})}
        className={cn("flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm", view === key ? "bg-brand-soft font-medium text-ink" : "text-muted hover:bg-surface-muted hover:text-ink", dropOn === key && "ring-2 ring-brand")}
      >
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="text-xs tabular-nums text-subtle">{count}</span>
      </button>
      {extra}
    </li>
  );
  const viewLabel = view === "all" ? "All websites" : view === "live" ? "Live" : view === "draft" ? "Drafts" : view === "none" ? "Not in a folder" : (folderName.get(view.slice(7)) ?? "Folder");

  return (
    <div className="grid gap-6 lg:grid-cols-[12rem_minmax(0,1fr)]">
      <aside className="space-y-4" aria-label="Website folders">
        <ul className="space-y-0.5">
          {navItem("all", "All websites", websites.length)}
          {navItem("live", "Live", websites.filter((w) => w.status === "published").length)}
          {navItem("draft", "Drafts", websites.filter((w) => w.status !== "published").length)}
        </ul>
        <div>
          <div className="mb-1 flex items-center justify-between px-2.5">
            <p className="text-xs font-semibold tracking-wide text-subtle uppercase">Folders</p>
            {edit ? (
              <button type="button" onClick={() => setFolderDialog({ mode: "new" })} className="rounded p-0.5 text-muted hover:bg-surface-muted hover:text-ink" aria-label="Add a folder">
                <FolderPlus className="size-4" />
              </button>
            ) : null}
          </div>
          <ul className="space-y-0.5">
            {folders.map((fo) =>
              navItem(
                `folder:${fo.id}`,
                <span className="inline-flex items-center gap-1.5">
                  <Folder className="size-3.5 shrink-0" /> {fo.name}
                </span>,
                websites.filter((w) => w.folderId === fo.id).length,
                edit ? (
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
                          if (!window.confirm(`Delete the folder "${fo.name}"? Its websites stay, in no folder.`)) return;
                          run(() => deleteSiteFolderAction(subAccountId, "website", fo.id), "Folder deleted. Its websites are kept.", () => view === `folder:${fo.id}` && setView("all"));
                        }}
                      >
                        <Trash2 /> Delete folder
                      </DropdownItem>
                    </DropdownMenu>
                  </span>
                ) : null,
                { folderId: fo.id },
              ),
            )}
            {folders.length ? navItem("none", <span className="italic">Not in a folder</span>, websites.filter((w) => !w.folderId).length, null, { folderId: null }) : null}
          </ul>
          {folders.length === 0 ? <p className="px-2.5 text-xs text-muted">Group websites into folders, then drag rows onto a folder.</p> : null}
        </div>
      </aside>

      <section className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-ink" data-testid="websites-view-title">
            {viewLabel} <span className="text-sm font-normal text-muted">· {shown.length}</span>
          </h2>
          {edit ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" onClick={() => setFolderDialog({ mode: "new" })}>
                <FolderPlus /> New folder
              </Button>
              <AiButton href={aiBuildHref(subAccountId, "website")} label="Build with AI" />
              <Button size="sm" onClick={() => setCreating(true)}>
                <Plus /> New website
              </Button>
            </div>
          ) : null}
        </div>

        <div className="flex justify-end">
          <DateRangePicker value={dates} size="sm" />
        </div>
        <dl className="grid grid-cols-3 gap-3">
          {[
            ["Live websites", num(totals.live)],
            ["Pages", num(totals.pages)],
            ["Views", num(totals.views)],
          ].map(([k, v]) => (
            <div key={k} className="rounded-xl border border-line bg-surface px-4 py-3">
              <dt className="text-xs text-muted">{k}</dt>
              <dd className="mt-0.5 text-lg font-semibold text-ink tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>

        <div className="flex flex-wrap items-center gap-2">
          <label className="relative block min-w-48 flex-1">
            <span className="sr-only">Search websites</span>
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-subtle" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name, page or domain" className="pl-8" type="search" />
          </label>
          <Select value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort" className="w-auto">
            <option value="updated">Recently updated</option>
            <option value="name">Name</option>
            <option value="pages">Most pages</option>
            <option value="views">Most views</option>
          </Select>
        </div>

        {edit && ticked.length ? (
          <div data-websites-bulk-bar className="flex flex-wrap items-center gap-2 rounded-xl border border-brand/30 bg-brand-soft px-3 py-2 text-sm">
            <span className="font-medium text-ink">{ticked.length} selected</span>
            <DropdownMenu
              trigger={
                <Button size="sm" variant="secondary" disabled={busy}>
                  <Folder /> Move to folder
                </Button>
              }
            >
              {folders.map((fo) => (
                <DropdownItem key={fo.id} onSelect={() => move(ticked, fo.id)}>
                  <Folder /> {fo.name}
                </DropdownItem>
              ))}
              {folders.length ? <DropdownSeparator /> : null}
              <DropdownItem onSelect={() => move(ticked, null)}>No folder</DropdownItem>
            </DropdownMenu>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() =>
                run(
                  () => websitesBulkAction(subAccountId, ticked, { kind: "publish" }),
                  (r: { websites: number; pages: number }) => `${ws(r.websites)} published: the menu and footer are on every page${r.pages ? `, and ${pg(r.pages)} went live` : ""}.`,
                  () => setSelected(new Set()),
                )
              }
            >
              <Rocket /> Publish
            </Button>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => (setBulkPages(false), setBulkDelete(true))}>
              <Trash2 /> Delete…
            </Button>
            <button type="button" className="text-muted hover:text-ink" onClick={() => setSelected(new Set())}>
              Clear
            </button>
          </div>
        ) : null}

        {shown.length === 0 ? (
          <div className="rounded-xl border border-dashed border-line px-5 py-10 text-center text-sm text-muted">
            {websites.length === 0 ? (
              <span className="flex flex-col items-center gap-3">
                <Globe className="size-8 text-subtle" />
                No websites yet. A website groups pages under one menu and footer, on your domain.
                {edit ? (
                  <Button size="sm" onClick={() => setCreating(true)}>
                    <Plus /> New website
                  </Button>
                ) : null}
              </span>
            ) : search ? (
              "No websites match."
            ) : (
              "Nothing here. Drag websites onto this folder."
            )}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-line bg-surface">
            <table className="w-full text-sm" data-testid="websites-table">
              <thead className="border-b border-line bg-surface-muted/50 text-left text-xs text-muted">
                <tr>
                  {edit ? (
                    <th className="w-8 px-3 py-2">
                      <input
                        type="checkbox"
                        checked={shown.every((w) => selected.has(w.id))}
                        onChange={(e) => setSelected(e.target.checked ? new Set([...selected, ...shown.map((w) => w.id)]) : new Set([...selected].filter((id) => !shown.some((w) => w.id === id))))}
                        aria-label="Select every website shown"
                        className="size-4 accent-brand"
                      />
                    </th>
                  ) : null}
                  <th className="px-3 py-2 font-medium">Website</th>
                  <th className="px-2 py-2 text-right font-medium">Pages</th>
                  <th className="px-2 py-2 text-right font-medium whitespace-nowrap">Views</th>
                  <th className="px-2 py-2 font-medium">Status</th>
                  <th className="px-2 py-2 font-medium">Updated</th>
                  <th className="w-10 px-3 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {shown.map((w) => (
                  <tr data-click-row=""
                    key={w.id}
                    data-website-row={w.name}
                    draggable={edit}
                    onDragStart={(e) => {
                      setDragId(w.id);
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", w.id);
                    }}
                    onDragEnd={() => (setDragId(null), setDropOn(null))}
                    className={cn("hover:bg-surface-muted/40", dragId === w.id && "opacity-50", edit && "cursor-grab active:cursor-grabbing")}
                  >
                    {edit ? (
                      <td className="px-3 py-2">
                        <input type="checkbox" checked={selected.has(w.id)} onChange={() => toggle(w.id)} aria-label={`Select ${w.name}`} className="size-4 accent-brand" />
                      </td>
                    ) : null}
                    <td className="w-full max-w-0 px-3 py-2">
                      <div className="flex items-center gap-3">
                        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand">
                          <Globe className="size-4" />
                        </span>
                        <div className="min-w-0">
                          <RowLink href={`${base}/${w.id}`} className="block truncate font-medium text-ink hover:underline">
                            {w.name}
                          </RowLink>
                          <span className="block truncate text-xs text-muted">
                            {w.domain ?? "No domain yet"}
                            {w.folderId ? ` · ${folderName.get(w.folderId) ?? "Folder"}` : ""}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td className="px-2 py-2 text-right whitespace-nowrap tabular-nums">
                      {w.pageCount}
                      {w.pageCount ? <span className="text-xs text-muted"> · {w.liveCount} live</span> : null}
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums">{num(w.views)}</td>
                    <td className="px-2 py-2 whitespace-nowrap">
                      <WebsiteStatus w={w} />
                    </td>
                    <td className="px-2 py-2 whitespace-nowrap text-muted">{ago(w.updatedAt)}</td>
                    <td className="px-3 py-2 text-right">
                      <DropdownMenu
                        trigger={
                          <button type="button" className="rounded-md p-1 text-muted hover:bg-surface-muted hover:text-ink" aria-label={`${w.name} options`} disabled={busy}>
                            <MoreHorizontal className="size-4" />
                          </button>
                        }
                      >
                        <DropdownItem asChild>
                          <Link href={`${base}/${w.id}`}>
                            <Pencil /> Open
                          </Link>
                        </DropdownItem>
                        {w.homeSlug ? (
                          <DropdownItem asChild>
                            <a href={w.domain && w.domainStatus === "active" ? `https://${w.domain}/` : `/p/${subAccountId}/${w.homeSlug}`} target="_blank" rel="noreferrer">
                              <ExternalLink /> Open live site
                            </a>
                          </DropdownItem>
                        ) : (
                          // Shown (greyed) even with nothing live yet, so people know where it is and what to do first.
                          <div role="menuitem" aria-disabled="true" className="flex cursor-not-allowed items-start gap-2 rounded-lg px-2 py-1.5 text-sm text-subtle [&_svg]:mt-0.5 [&_svg]:size-4">
                            <ExternalLink />
                            <span>
                              Open live site
                              <span className="block text-xs">{w.pageCount ? "Publish the site (or a page) first." : "Add a page first."}</span>
                            </span>
                          </div>
                        )}
                        {edit ? (
                          <>
                            <DropdownItem
                              onSelect={() =>
                                run(() => publishWebsiteAction(subAccountId, w.id), (n: number) => `"${w.name}" published: the menu and footer are on every page${n ? `, and ${n} page${n === 1 ? "" : "s"} went live` : ""}.`)
                              }
                            >
                              <Rocket /> {w.status === "published" ? (w.unpublishedChanges ? "Publish changes" : "Publish again") : "Publish"}
                            </DropdownItem>
                            <DropdownSeparator />
                            <DropdownLabel>Move to folder</DropdownLabel>
                            {folders.map((fo) => (
                              <DropdownItem key={fo.id} onSelect={() => move([w.id], fo.id)}>
                                <Folder /> {fo.name}
                                {w.folderId === fo.id ? " ✓" : ""}
                              </DropdownItem>
                            ))}
                            {w.folderId ? <DropdownItem onSelect={() => move([w.id], null)}>Out of the folder</DropdownItem> : null}
                            {folders.length === 0 ? <p className="px-2 py-1 text-xs text-muted">No folders yet.</p> : null}
                            <DropdownSeparator />
                            <DropdownItem onSelect={() => setRenameFor(w)}>
                              <PenLine /> Rename
                            </DropdownItem>
                            <DropdownItem
                              onSelect={() =>
                                run(
                                  () => duplicateWebsiteAction(subAccountId, w.id),
                                  (c: { name: string; pages: number }) => `Copied as "${c.name}" with ${c.pages} draft page${c.pages === 1 ? "" : "s"}.`,
                                  (c: { id: string }) => router.push(`${base}/${c.id}`),
                                )
                              }
                            >
                              <CopyPlus /> Duplicate
                            </DropdownItem>
                            {copyTargets.length ? (
                              <DropdownItem onSelect={() => setCopyFor(w)}>
                                <Send /> Copy to another client account…
                              </DropdownItem>
                            ) : null}
                            <DropdownItem danger onSelect={() => setDeleteFor(w)}>
                              <Trash2 /> Delete
                            </DropdownItem>
                          </>
                        ) : null}
                      </DropdownMenu>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <Dialog
        open={!!copyFor}
        onOpenChange={(o) => !o && setCopyFor(null)}
        title="Copy to another client account"
        description="A draft copy of this website, with its pages, page folders, menu, footer and look, and the forms on its pages, in another account of your agency. Booking calendars and products belong to this account: pick them again there."
      >
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            const target = String(new FormData(e.currentTarget).get("target") ?? "");
            const w = copyFor!;
            if (!target) return;
            run(() => copyWebsiteToAccountAction(subAccountId, w.id, target), (r: { message: string }) => r.message, () => setCopyFor(null));
          }}
        >
          <div>
            <Label htmlFor="site-copy-target">Client account</Label>
            <Select id="site-copy-target" name="target" required defaultValue="">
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
              Copy website
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog open={!!folderDialog} onOpenChange={(o) => !o && setFolderDialog(null)} title={folderDialog?.mode === "rename" ? "Rename folder" : "New folder"}>
        <form
          key={folderDialog?.mode === "rename" ? folderDialog.folder.id : "new"}
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            const name = String(new FormData(e.currentTarget).get("name") ?? "").trim();
            if (!name || !folderDialog) return;
            if (folderDialog.mode === "new") run(() => createSiteFolderAction(subAccountId, "website", name), `Folder "${name}" added. Drag websites onto it.`, () => setFolderDialog(null));
            else run(() => renameSiteFolderAction(subAccountId, "website", folderDialog.folder.id, name), "Folder renamed.", () => setFolderDialog(null));
          }}
        >
          <div>
            <Label htmlFor="site-folder-name">Folder name</Label>
            <Input id="site-folder-name" name="name" required maxLength={60} autoFocus defaultValue={folderDialog?.mode === "rename" ? folderDialog.folder.name : ""} placeholder="Client sites" />
          </div>
          <div className="flex justify-end">
            <Button type="submit" disabled={busy}>
              {folderDialog?.mode === "rename" ? "Rename" : "Add folder"}
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog open={creating} onOpenChange={setCreating} title="New website" description="Start empty, then add pages and a menu. Nothing changes for visitors until you publish.">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const name = String(f.get("name") ?? "").trim();
            const domainId = String(f.get("domain") ?? "") || null;
            const folderId = view.startsWith("folder:") ? view.slice(7) : null;
            run(() => createWebsiteAction(subAccountId, { name, domainId, folderId }), "Website created.", (id: string) => {
              setCreating(false);
              router.push(`${base}/${id}`);
            });
          }}
        >
          <div>
            <Label htmlFor="new-site-name">Name</Label>
            <Input id="new-site-name" name="name" required maxLength={80} autoFocus placeholder="Main website" />
          </div>
          <div>
            <Label htmlFor="new-site-domain" hint="You can connect one later on the Domain tab">
              Domain
            </Label>
            <Select id="new-site-domain" name="domain" defaultValue="">
              <option value="">No domain yet</option>
              {domains.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.hostname}
                </option>
              ))}
            </Select>
          </div>
          <div className="flex justify-end">
            <Button type="submit" disabled={busy}>
              Create website
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={bulkDelete}
        onOpenChange={setBulkDelete}
        title={`Delete ${ws(ticked.length)}?`}
        description="Their menus, footers and page folders go. Their pages stay (in no website) and keep their addresses, unless you delete them too."
      >
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={bulkPages} onChange={(e) => setBulkPages(e.target.checked)} className="mt-0.5 size-4 accent-brand" />
          <span>
            Also delete their pages
            <span className="block text-xs text-muted">For good: their addresses stop working. Pages that are a funnel step are kept.</span>
          </span>
        </label>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setBulkDelete(false)}>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={busy}
            onClick={() =>
              run(
                () => websitesBulkAction(subAccountId, ticked, { kind: "delete", pages: bulkPages }),
                (r: { websites: number; pages: number; kept: string[] }) =>
                  `${ws(r.websites)} deleted. ${bulkPages ? deletedPagesText({ deleted: r.pages, skipped: r.kept }) : "Their pages are kept."}`,
                () => (setBulkDelete(false), setSelected(new Set())),
              )
            }
          >
            {bulkPages ? "Delete websites and pages" : "Delete websites"}
          </Button>
        </div>
      </Dialog>

      <Dialog open={!!renameFor} onOpenChange={(o) => !o && setRenameFor(null)} title="Rename website" description="Its pages, menu and domain stay as they are.">
        {renameFor ? (
          <form
            key={renameFor.id}
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              const name = String(new FormData(e.currentTarget).get("name") ?? "").trim();
              run(() => updateWebsiteAction(subAccountId, renameFor.id, { name }), `Renamed to "${name}".`, () => setRenameFor(null));
            }}
          >
            <div>
              <Label htmlFor="rename-website-name">Website name</Label>
              <Input id="rename-website-name" name="name" defaultValue={renameFor.name} maxLength={80} required autoFocus />
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setRenameFor(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy}>
                Save
              </Button>
            </div>
          </form>
        ) : null}
      </Dialog>

      <DeleteWebsiteDialog subAccountId={subAccountId} site={deleteFor} onOpenChange={(o) => !o && setDeleteFor(null)} onDone={() => setDeleteFor(null)} />
    </div>
  );
}
