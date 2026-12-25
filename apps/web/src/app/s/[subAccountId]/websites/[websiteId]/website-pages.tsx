"use client";

import { Check, ChevronDown, ChevronRight, Copy, CopyPlus, EyeOff, ExternalLink, Eye, FileText, Folder, FolderPlus, Globe, Home, Loader2, MoreHorizontal, Pencil, Plus, Rocket, Search, Settings2, SquarePen, Trash2, Unlink } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Badge, Button, Input, Label, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Dialog, DropdownItem, DropdownLabel, DropdownMenu, DropdownSeparator, Sheet } from "@/components/ui/overlay";
import {
  addExistingPagesAction,
  addWebsitePageAction,
  createSiteFolderAction,
  deleteSiteFolderAction,
  duplicateWebsitePageAction,
  publishWebsitePageAction,
  removeWebsitePageAction,
  renameSiteFolderAction,
  savePageSettingsAction,
  setPageFolderAction,
  setPageInMenuAction,
  updateWebsiteAction,
  websitePagesBulkAction,
  deletePagesAction,
  unpublishPagesAction,
} from "../actions";
import { deletedPagesText, unpublishConfirm, unpublishedText, useRun } from "./website-forms";

export type SitePage = {
  id: string;
  title: string;
  slug: string;
  folderId: string | null;
  isHtml: boolean;
  status: "draft" | "live" | "changed";
  inMenu: boolean;
  isHome: boolean;
  funnelId: string | null;
  views: number;
  updatedAt: string;
  liveUrl: string;
  seo: { title: string; description: string; image: string | null; noindex: boolean };
  headCode: string;
  bodyCode: string;
};
type FolderRow = { id: string; name: string; count: number };
type View = "all" | "top" | `folder:${string}`;

const num = (v: number) => v.toLocaleString("en-IN");
const ago = (iso: string) => {
  const d = (Date.now() - new Date(iso).getTime()) / 1000;
  if (d < 3600) return `${Math.max(1, Math.round(d / 60))}m ago`;
  if (d < 86400) return `${Math.round(d / 3600)}h ago`;
  if (d < 86400 * 30) return `${Math.round(d / 86400)}d ago`;
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
};
const normalizeSlug = (v: string) => v.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
const SLUG_OK = /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/;
const iconBtn = "inline-flex size-7 items-center justify-center rounded-md text-subtle hover:bg-surface-muted hover:text-ink disabled:opacity-40 [&_svg]:size-3.5";

function PageStatus({ p }: { p: SitePage }) {
  if (p.status === "draft") return <Badge>Draft</Badge>;
  if (p.status === "changed") return <Badge tone="warning">Unpublished changes</Badge>;
  return <Badge tone="success">Live</Badge>;
}

export function WebsitePages({
  subAccountId,
  websiteId,
  pages,
  folders,
  menuParents,
  otherPages,
  otherSites = [],
  edit,
  canCode,
}: {
  subAccountId: string;
  websiteId: string;
  pages: SitePage[];
  folders: FolderRow[];
  menuParents: { id: string; label: string }[];
  otherPages: { id: string; title: string; slug: string }[];
  /** The account's other websites, for Move to website. */
  otherSites?: { id: string; name: string }[];
  edit: boolean;
  canCode: boolean;
}) {
  const [view, setView] = useState<View>("all");
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<Set<string>>(new Set(folders.map((f) => f.id)));
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);
  const [slugFor, setSlugFor] = useState<string | null>(null);
  const [settingsFor, setSettingsFor] = useState<SitePage | null>(null);
  const [deleteFor, setDeleteFor] = useState<SitePage | null>(null);
  const [adding, setAdding] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [bulkDelete, setBulkDelete] = useState(false);
  const [folderDialog, setFolderDialog] = useState<{ mode: "new" } | { mode: "rename"; folder: FolderRow } | null>(null);
  const { busy, run } = useRun();

  const folderName = useMemo(() => new Map(folders.map((f) => [f.id, f.name])), [folders]);
  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase().replace(/^\/+/, "");
    return pages
      .filter((p) => (view === "all" || (view === "top" && !p.folderId) || (view.startsWith("folder:") && p.folderId === view.slice(7))) && (!needle || p.title.toLowerCase().includes(needle) || p.slug.includes(needle)))
      .sort((a, b) => Number(b.isHome) - Number(a.isHome) || a.title.localeCompare(b.title, "en", { numeric: true }));
  }, [pages, view, search]);
  const currentFolder = view.startsWith("folder:") ? view.slice(7) : null;
  // Ticked pages that are still on the list (a filter or search hides the rest from the bulk actions).
  const ticked = shown.filter((p) => picked.has(p.id));
  const allTicked = shown.length > 0 && ticked.length === shown.length;
  const tick = (id: string) => setPicked((s) => (s.has(id) ? (s.delete(id), new Set(s)) : new Set(s).add(id)));
  const bulk = (op: Parameters<typeof websitePagesBulkAction>[3], done: (n: number) => string) =>
    run(() => websitePagesBulkAction(subAccountId, websiteId, ticked.map((p) => p.id), op), done, () => setPicked(new Set()));
  const pl = (n: number) => `${n} page${n === 1 ? "" : "s"}`;

  const moveTo = (pageId: string, folderId: string | null) => run(() => setPageFolderAction(subAccountId, websiteId, pageId, folderId), `Moved to ${folderId ? folderName.get(folderId) : "the top level"}.`);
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
            if (id) moveTo(id, folderId);
          },
        }
      : {};
  const treeBtn = (key: View, label: ReactNode, count: number, target?: { folderId: string | null }) => (
    <button
      type="button"
      onClick={() => setView(key)}
      aria-current={view === key ? "page" : undefined}
      data-page-folder={key}
      {...(target ? drop(target.folderId, key) : {})}
      className={cn("flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-sm", view === key ? "bg-brand-soft font-medium text-ink" : "text-muted hover:bg-surface-muted hover:text-ink", dropOn === key && "ring-2 ring-brand")}
    >
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="text-xs tabular-nums text-subtle">{count}</span>
    </button>
  );
  const pageLeaf = (p: SitePage) => (
    <li key={p.id}>
      <button type="button" onClick={() => setSearch(p.slug)} className="flex w-full items-center gap-1.5 truncate rounded px-2 py-0.5 text-left text-xs text-muted hover:text-ink">
        {p.isHome ? <Home className="size-3 shrink-0" /> : <FileText className="size-3 shrink-0" />} <span className="truncate">{p.title}</span>
      </button>
    </li>
  );

  return (
    <div className="grid gap-6 lg:grid-cols-[13rem_minmax(0,1fr)]">
      <aside aria-label="Page tree" className="space-y-1">
        <div className="flex">{treeBtn("all", "All pages", pages.length)}</div>
        <div className="mb-1 flex items-center justify-between px-2 pt-3">
          <p className="text-xs font-semibold tracking-wide text-subtle uppercase">Folders</p>
          {edit ? (
            <button type="button" onClick={() => setFolderDialog({ mode: "new" })} className="rounded p-0.5 text-muted hover:bg-surface-muted hover:text-ink" aria-label="Add a page folder">
              <FolderPlus className="size-4" />
            </button>
          ) : null}
        </div>
        <ul className="space-y-0.5">
          {folders.map((fo) => {
            const inside = pages.filter((p) => p.folderId === fo.id);
            const isOpen = open.has(fo.id);
            return (
              <li key={fo.id} className="group">
                <div className="relative flex items-center">
                  <button
                    type="button"
                    onClick={() => setOpen((s) => (s.has(fo.id) ? (s.delete(fo.id), new Set(s)) : new Set(s).add(fo.id)))}
                    className="rounded p-0.5 text-subtle hover:text-ink"
                    aria-label={`${isOpen ? "Collapse" : "Expand"} ${fo.name}`}
                    aria-expanded={isOpen}
                  >
                    {isOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                  </button>
                  {treeBtn(
                    `folder:${fo.id}`,
                    <span className="inline-flex items-center gap-1.5">
                      <Folder className="size-3.5 shrink-0" /> {fo.name}
                    </span>,
                    inside.length,
                    { folderId: fo.id },
                  )}
                  {edit ? (
                    <span className="absolute top-1 right-6 hidden group-hover:block">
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
                            if (!window.confirm(`Delete the folder "${fo.name}"? Its pages stay, at the top level.`)) return;
                            run(() => deleteSiteFolderAction(subAccountId, "page", fo.id, websiteId), "Folder deleted. Its pages are kept.", () => view === `folder:${fo.id}` && setView("all"));
                          }}
                        >
                          <Trash2 /> Delete folder
                        </DropdownItem>
                      </DropdownMenu>
                    </span>
                  ) : null}
                </div>
                {isOpen && inside.length ? <ul className="ml-5 border-l border-line pl-1">{inside.map(pageLeaf)}</ul> : null}
              </li>
            );
          })}
          <li>
            <div className="flex pl-5">{treeBtn("top", <span className="italic">Top level</span>, pages.filter((p) => !p.folderId).length, { folderId: null })}</div>
            <ul className="ml-5 border-l border-line pl-1">{pages.filter((p) => !p.folderId).map(pageLeaf)}</ul>
          </li>
        </ul>
        {folders.length === 0 && edit ? <p className="px-2 pt-1 text-xs text-muted">Make folders like &ldquo;Programs&rdquo; or &ldquo;Legal&rdquo;, then drag pages onto them.</p> : null}
      </aside>

      <section className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative min-w-48 flex-1">
            <span className="sr-only">Search pages</span>
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-subtle" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name or address" className="pl-8" type="search" />
          </label>
          {edit ? (
            <Button size="sm" onClick={() => setAdding(true)}>
              <Plus /> Add page
            </Button>
          ) : null}
        </div>

        {edit && ticked.length ? (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-brand/40 bg-brand-soft/40 px-3 py-2 text-sm" data-site-bulk-bar>
            <span className="font-medium">{pl(ticked.length)} ticked</span>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => bulk({ kind: "publish" }, (n) => `${pl(n)} published.`)}>
              <Rocket /> Publish
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => {
                if (window.confirm(unpublishConfirm(ticked.length))) run(() => unpublishPagesAction(subAccountId, ticked.map((p) => p.id), websiteId), unpublishedText, () => setPicked(new Set()));
              }}
            >
              <EyeOff /> Unpublish
            </Button>
            <DropdownMenu
              trigger={
                <Button size="sm" variant="secondary" disabled={busy}>
                  <Folder /> Move to folder
                </Button>
              }
            >
              <DropdownItem onSelect={() => bulk({ kind: "move", folderId: null }, (n) => `${pl(n)} moved to the top level.`)}>Top level</DropdownItem>
              {folders.map((fo) => (
                <DropdownItem key={fo.id} onSelect={() => bulk({ kind: "move", folderId: fo.id }, (n) => `${pl(n)} moved to ${fo.name}.`)}>
                  {fo.name}
                </DropdownItem>
              ))}
            </DropdownMenu>
            {otherSites.length ? (
              <DropdownMenu
                trigger={
                  <Button size="sm" variant="secondary" disabled={busy}>
                    <Globe /> Move to website
                  </Button>
                }
              >
                <DropdownLabel>Move to website</DropdownLabel>
                {otherSites.map((site) => (
                  <DropdownItem
                    key={site.id}
                    onSelect={() => run(() => addExistingPagesAction(subAccountId, site.id, ticked.map((p) => p.id), { inMenu: false }), (n: number) => `${pl(n)} moved to ${site.name}. Add them to its menu there.`, () => setPicked(new Set()))}
                  >
                    {site.name}
                  </DropdownItem>
                ))}
              </DropdownMenu>
            ) : null}
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => bulk({ kind: "remove" }, (n) => `${pl(n)} taken out of the website. The pages are kept.`)}>
              <Unlink /> Remove from website
            </Button>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setBulkDelete(true)}>
              <Trash2 /> Delete…
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>
              Clear
            </Button>
          </div>
        ) : null}

        {shown.length === 0 ? (
          <div className="rounded-xl border border-dashed border-line px-5 py-10 text-center text-sm text-muted">{pages.length === 0 ? "No pages yet. Add the first one: it becomes the home page." : search ? "No pages match." : "No pages here. Drag pages onto this folder."}</div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-line bg-surface">
            <table className="w-full text-sm" data-testid="website-pages">
              <thead className="border-b border-line bg-surface-muted/50 text-left text-xs text-muted">
                <tr>
                  {edit ? (
                    <th className="w-8 py-2 pl-3">
                      <input type="checkbox" checked={allTicked} onChange={() => setPicked(allTicked ? new Set() : new Set(shown.map((p) => p.id)))} aria-label="Select every page shown" className="size-4 accent-brand" />
                    </th>
                  ) : null}
                  <th className="px-3 py-2 font-medium">Page</th>
                  <th className="px-2 py-2 font-medium whitespace-nowrap">In menu</th>
                  <th className="px-2 py-2 font-medium">Status</th>
                  <th className="px-2 py-2 text-right font-medium">Views</th>
                  <th className="px-2 py-2 font-medium">Updated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {shown.map((p) => (
                  <tr data-click-row=""
                    key={p.id}
                    data-site-page={p.title}
                    draggable={edit && slugFor !== p.id}
                    onDragStart={(e) => {
                      setDragId(p.id);
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", p.id);
                    }}
                    onDragEnd={() => (setDragId(null), setDropOn(null))}
                    className={cn("align-top hover:bg-surface-muted/40", dragId === p.id && "opacity-50")}
                  >
                    {edit ? (
                      <td className="py-2.5 pl-3">
                        <input type="checkbox" checked={picked.has(p.id)} onChange={() => tick(p.id)} aria-label={`Select ${p.title}`} className="size-4 accent-brand" />
                      </td>
                    ) : null}
                    <td className="w-full max-w-0 px-3 py-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <RowLink href={`/s/${subAccountId}/pages/${p.id}`} className="truncate font-medium text-ink hover:underline">
                          {p.title}
                        </RowLink>
                        {p.isHome ? (
                          <Badge tone="brand">
                            <Home className="size-3" /> Home
                          </Badge>
                        ) : null}
                        {p.folderId && view === "all" ? <span className="truncate text-xs text-muted">· {folderName.get(p.folderId)}</span> : null}
                      </div>
                      {slugFor === p.id ? (
                        <SlugEdit
                          page={p}
                          onCancel={() => setSlugFor(null)}
                          onSave={(slug) => run(() => savePageSettingsAction(subAccountId, websiteId, p.id, { slug }), `Address changed. The old one, /${p.slug}, now sends visitors to /${slug}.`, () => setSlugFor(null))}
                          busy={busy}
                        />
                      ) : (
                        <span className="block truncate font-mono text-xs text-muted" data-page-path>
                          /{p.isHome ? "" : p.slug}
                          {p.isHome ? <span className="font-sans"> (also /{p.slug})</span> : null}
                        </span>
                      )}
                      <QuickActions
                        subAccountId={subAccountId}
                        p={p}
                        edit={edit}
                        busy={busy}
                        folders={folders}
                        onSlug={() => setSlugFor(p.id)}
                        onSettings={() => setSettingsFor(p)}
                        onHome={() => run(() => updateWebsiteAction(subAccountId, websiteId, { homePageId: p.id }), `"${p.title}" is now the home page.`)}
                        onPublish={() => run(() => publishWebsitePageAction(subAccountId, websiteId, p.id), `"${p.title}" is live.`)}
                        onUnpublish={() => {
                          if (window.confirm(unpublishConfirm(1, p.title))) run(() => unpublishPagesAction(subAccountId, [p.id], websiteId), unpublishedText);
                        }}
                        onDuplicate={() => run(() => duplicateWebsitePageAction(subAccountId, websiteId, p.id, p.folderId), (c: { slug: string }) => `Duplicated as /${c.slug} (a draft).`)}
                        onMove={(f) => moveTo(p.id, f)}
                        onRemove={() => run(() => removeWebsitePageAction(subAccountId, websiteId, p.id, false), `"${p.title}" taken out of the website. The page is kept.`)}
                        onDelete={() => setDeleteFor(p)}
                      />
                    </td>
                    <td className="px-2 py-2">
                      <InMenuSwitch key={`${p.id}:${p.inMenu}`} subAccountId={subAccountId} websiteId={websiteId} page={p} disabled={!edit || busy} />
                    </td>
                    <td className="px-2 py-2 whitespace-nowrap">
                      <PageStatus p={p} />
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums">{num(p.views)}</td>
                    <td className="px-2 py-2 whitespace-nowrap text-muted">{ago(p.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <Sheet open={!!settingsFor} onOpenChange={(o) => !o && setSettingsFor(null)} title={settingsFor ? `Quick settings: ${settingsFor.title}` : "Quick settings"} description="Saved at once. Search and share details and code go live when the page is published.">
        {settingsFor ? <PageSettingsForm key={settingsFor.id} subAccountId={subAccountId} websiteId={websiteId} page={settingsFor} canCode={canCode} onSaved={() => setSettingsFor(null)} /> : null}
      </Sheet>

      <Dialog
        open={bulkDelete}
        onOpenChange={setBulkDelete}
        title={`Delete ${pl(ticked.length)}?`}
        description="They're deleted for good and their addresses stop working. Pages that are a funnel step are kept: remove them from the funnel first. To keep pages and only take them out of this website, use Remove from website instead."
      >
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={() => setBulkDelete(false)}>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={busy}
            onClick={() => run(() => deletePagesAction(subAccountId, ticked.map((p) => p.id), websiteId), deletedPagesText, () => (setBulkDelete(false), setPicked(new Set())))}
          >
            Delete pages
          </Button>
        </div>
      </Dialog>

      <Dialog open={!!deleteFor} onOpenChange={(o) => !o && setDeleteFor(null)} title={`Delete "${deleteFor?.title ?? ""}"?`} description="The page is deleted for good and its address stops working. To keep the page and only take it out of this website, use Remove from website instead.">
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={() => setDeleteFor(null)}>
            Cancel
          </Button>
          <Button variant="danger" disabled={busy || !!deleteFor?.funnelId} title={deleteFor?.funnelId ? "This page is a funnel step: remove it from the funnel first." : undefined} onClick={() => run(() => removeWebsitePageAction(subAccountId, websiteId, deleteFor!.id, true), "Page deleted.", () => setDeleteFor(null))}>
            <Trash2 /> Delete page
          </Button>
        </div>
      </Dialog>

      <AddPageDialog open={adding} onOpenChange={setAdding} subAccountId={subAccountId} websiteId={websiteId} folders={folders} currentFolder={currentFolder} menuParents={menuParents} otherPages={otherPages} />

      <Dialog open={!!folderDialog} onOpenChange={(o) => !o && setFolderDialog(null)} title={folderDialog?.mode === "rename" ? "Rename folder" : "New page folder"}>
        <form
          key={folderDialog?.mode === "rename" ? folderDialog.folder.id : "new"}
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            const name = String(new FormData(e.currentTarget).get("name") ?? "").trim();
            if (!name || !folderDialog) return;
            if (folderDialog.mode === "new") run(() => createSiteFolderAction(subAccountId, "page", name, websiteId), `Folder "${name}" added. Drag pages onto it.`, (id: string) => (setFolderDialog(null), setOpen((s) => new Set(s).add(id))));
            else run(() => renameSiteFolderAction(subAccountId, "page", folderDialog.folder.id, name, websiteId), "Folder renamed.", () => setFolderDialog(null));
          }}
        >
          <div>
            <Label htmlFor="page-folder-name">Folder name</Label>
            <Input id="page-folder-name" name="name" required maxLength={60} autoFocus defaultValue={folderDialog?.mode === "rename" ? folderDialog.folder.name : ""} placeholder="Programs" />
          </div>
          <div className="flex justify-end">
            <Button type="submit" disabled={busy}>
              {folderDialog?.mode === "rename" ? "Rename" : "Add folder"}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}

function SlugEdit({ page: p, onSave, onCancel, busy }: { page: SitePage; onSave: (slug: string) => void; onCancel: () => void; busy: boolean }) {
  const [v, setV] = useState(p.slug);
  const bad = v !== p.slug && !SLUG_OK.test(v);
  return (
    <form
      className="mt-1"
      onSubmit={(e) => {
        e.preventDefault();
        if (v === p.slug) return onCancel();
        if (!bad) onSave(v);
      }}
    >
      <span className="flex items-center gap-1.5">
        <span className="font-mono text-xs text-muted">/</span>
        <Input aria-label="Web address" autoFocus value={v} maxLength={64} onChange={(e) => setV(normalizeSlug(e.target.value))} onKeyDown={(e) => e.key === "Escape" && onCancel()} className="h-8 font-mono text-xs" aria-invalid={bad} disabled={busy} />
        <Button type="submit" size="sm" disabled={busy || bad}>
          {busy ? <Loader2 className="animate-spin" /> : null} Save
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </span>
      {bad ? (
        <p className="mt-1 text-xs text-danger">Lowercase letters, numbers and dashes, not starting or ending with a dash.</p>
      ) : v !== p.slug ? (
        <p className="mt-1 text-xs text-warning" role="status">
          The old address /{p.slug} will send visitors to /{v} (308).
        </p>
      ) : null}
    </form>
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

function QuickActions({
  subAccountId,
  p,
  edit,
  busy,
  folders,
  onSlug,
  onSettings,
  onHome,
  onPublish,
  onUnpublish,
  onDuplicate,
  onMove,
  onRemove,
  onDelete,
}: {
  subAccountId: string;
  p: SitePage;
  edit: boolean;
  busy: boolean;
  folders: FolderRow[];
  onSlug: () => void;
  onSettings: () => void;
  onHome: () => void;
  onPublish: () => void;
  onUnpublish: () => void;
  onDuplicate: () => void;
  onMove: (folderId: string | null) => void;
  onRemove: () => void;
  onDelete: () => void;
}) {
  return (
    <span className="-ml-1.5 mt-1 flex flex-wrap items-center" data-quick-actions>
      {edit ? (
        <button type="button" onClick={onSlug} className={iconBtn} aria-label={`Change the address of "${p.title}"`} title="Change the address">
          <Pencil />
        </button>
      ) : null}
      {edit ? (
        <button type="button" onClick={onSettings} className={iconBtn} aria-label={`Quick settings for "${p.title}"`} title="Quick settings">
          <Settings2 />
        </button>
      ) : null}
      {p.status !== "draft" ? (
        <a href={p.liveUrl} target="_blank" rel="noreferrer" className={iconBtn} aria-label={`Open the page "${p.title}" in a new tab`} title="Open the live page">
          <ExternalLink />
        </a>
      ) : (
        <span className={cn(iconBtn, "cursor-not-allowed opacity-40")} aria-disabled="true" aria-label={`"${p.title}" isn't live yet`} title="Not live yet: publish the page first. Preview shows the draft.">
          <ExternalLink />
        </span>
      )}
      <a href={`/s/${subAccountId}/pages/${p.id}`} target="_blank" rel="noreferrer" className={iconBtn} aria-label={`Edit "${p.title}" in a new tab`} title="Edit in a new tab">
        <SquarePen />
      </a>
      <a href={`/preview/${subAccountId}/${p.id}`} target="_blank" rel="noreferrer" className={iconBtn} aria-label={`Preview "${p.title}" in a new tab`} title="Preview the draft in a new tab">
        <Eye />
      </a>
      <CopyIcon value={p.liveUrl} name={p.title} />
      {edit ? (
        <DropdownMenu
          trigger={
            <button type="button" className={iconBtn} aria-label={`More actions for "${p.title}"`} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : <MoreHorizontal />}
            </button>
          }
        >
          <DropdownItem onSelect={onPublish}>
            <Rocket /> {p.status === "draft" ? "Publish page" : p.status === "changed" ? "Publish changes" : "Publish again"}
          </DropdownItem>
          {p.status !== "draft" ? (
            <DropdownItem onSelect={onUnpublish}>
              <EyeOff /> Unpublish page
            </DropdownItem>
          ) : null}
          {!p.isHome ? (
            <DropdownItem onSelect={onHome}>
              <Home /> Set as home page
            </DropdownItem>
          ) : null}
          <DropdownItem onSelect={onDuplicate}>
            <CopyPlus /> Duplicate page
          </DropdownItem>
          <DropdownSeparator />
          <DropdownLabel>Move to folder</DropdownLabel>
          {folders.map((fo) => (
            <DropdownItem key={fo.id} onSelect={() => onMove(fo.id)}>
              <Folder /> {fo.name}
              {p.folderId === fo.id ? " ✓" : ""}
            </DropdownItem>
          ))}
          {p.folderId ? <DropdownItem onSelect={() => onMove(null)}>Top level</DropdownItem> : null}
          {folders.length === 0 ? <p className="px-2 py-1 text-xs text-muted">No folders yet.</p> : null}
          <DropdownSeparator />
          <DropdownItem onSelect={onRemove}>
            <Unlink /> Remove from website
          </DropdownItem>
          <DropdownItem danger onSelect={onDelete}>
            <Trash2 /> Delete page…
          </DropdownItem>
        </DropdownMenu>
      ) : null}
    </span>
  );
}

function PageSettingsForm({ subAccountId, websiteId, page: p, canCode, onSaved }: { subAccountId: string; websiteId: string; page: SitePage; canCode: boolean; onSaved: () => void }) {
  const [title, setTitle] = useState(p.title);
  const [slug, setSlug] = useState(p.slug);
  const [seoTitle, setSeoTitle] = useState(p.seo.title);
  const [seoDescription, setSeoDescription] = useState(p.seo.description);
  const [seoImage, setSeoImage] = useState(p.seo.image ?? "");
  const [noindex, setNoindex] = useState(p.seo.noindex);
  const [headCode, setHeadCode] = useState(p.headCode);
  const [bodyCode, setBodyCode] = useState(p.bodyCode);
  const { busy, run } = useRun();
  const slugChanged = slug !== p.slug;
  const slugBad = slugChanged && !SLUG_OK.test(slug);
  const dirty =
    title !== p.title || slugChanged || seoTitle !== p.seo.title || seoDescription !== p.seo.description || seoImage !== (p.seo.image ?? "") || noindex !== p.seo.noindex || (canCode && (headCode !== p.headCode || bodyCode !== p.bodyCode));
  const id = (k: string) => `page-${p.id}-${k}`;
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (slugBad) return;
        run(
          () => savePageSettingsAction(subAccountId, websiteId, p.id, { title, slug, seoTitle, seoDescription, seoImage: seoImage || null, noindex, ...(canCode ? { headCode, bodyCode } : {}) }),
          (r: { changed: string[]; previousSlug: string | null }) => (r.previousSlug ? `Saved. The old address /${r.previousSlug} now sends visitors to /${slug}.` : r.changed.length ? "Settings saved." : "Nothing to save."),
          onSaved,
        );
      }}
    >
      <fieldset disabled={busy} className="space-y-4">
        <div>
          <Label htmlFor={id("title")}>Page name</Label>
          <Input id={id("title")} value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} required />
        </div>
        <div>
          <Label htmlFor={id("slug")}>Web address</Label>
          <div className="flex items-center gap-1">
            <span className="font-mono text-xs text-muted">/</span>
            <Input id={id("slug")} value={slug} maxLength={64} onChange={(e) => setSlug(normalizeSlug(e.target.value))} className="font-mono" aria-invalid={slugBad} disabled={!!p.funnelId} />
          </div>
          {p.funnelId ? (
            <p className="mt-1 text-xs text-muted">This page is a funnel step: change its address on the funnel&apos;s Steps tab.</p>
          ) : slugBad ? (
            <p className="mt-1 text-xs text-danger">Lowercase letters, numbers and dashes, not starting or ending with a dash.</p>
          ) : slugChanged ? (
            <p className="mt-1 text-xs text-warning" role="status">
              The old address /{p.slug} will send visitors here (308).
            </p>
          ) : null}
        </div>
        <div>
          <Label htmlFor={id("seo-title")} hint="Shown in Google and when the link is shared">
            Search title
          </Label>
          <Input id={id("seo-title")} value={seoTitle} maxLength={200} onChange={(e) => setSeoTitle(e.target.value)} placeholder={p.title} />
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
        {canCode ? (
          <div className="space-y-3">
            <div>
              <Label htmlFor={id("head")} hint="Inside <head>: pixels, verification tags, styles">
                Head code
              </Label>
              <Textarea id={id("head")} value={headCode} rows={3} onChange={(e) => setHeadCode(e.target.value)} className="font-mono text-xs" spellCheck={false} />
            </div>
            <div>
              <Label htmlFor={id("body")} hint="Before </body>: chat widgets, scripts">
                Body code
              </Label>
              <Textarea id={id("body")} value={bodyCode} rows={3} onChange={(e) => setBodyCode(e.target.value)} className="font-mono text-xs" spellCheck={false} />
            </div>
          </div>
        ) : (
          <p className="rounded-lg border border-line bg-surface-muted/50 px-3 py-2 text-xs text-muted">Adding code needs the &ldquo;Custom code on pages (head/body scripts)&rdquo; permission.</p>
        )}
        <div className="rounded-lg border border-line bg-surface-muted/40 px-3 py-2 text-xs text-muted">
          <p className="font-medium text-ink">After a form is sent</p>
          <p className="mt-0.5">
            Each form on this page follows its own &ldquo;After submit&rdquo; setting (a thank-you message or another page).{" "}
            <Link href={`/s/${subAccountId}/forms`} className="text-brand hover:underline">
              Open Forms
            </Link>
          </p>
        </div>
      </fieldset>
      <div className="flex justify-end">
        <Button type="submit" disabled={busy || !dirty || slugBad || !title.trim()}>
          {busy ? <Loader2 className="animate-spin" /> : null} Save
        </Button>
      </div>
    </form>
  );
}

function AddPageDialog({
  open,
  onOpenChange,
  subAccountId,
  websiteId,
  folders,
  currentFolder,
  menuParents,
  otherPages,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  subAccountId: string;
  websiteId: string;
  folders: FolderRow[];
  currentFolder: string | null;
  menuParents: { id: string; label: string }[];
  otherPages: { id: string; title: string; slug: string }[];
}) {
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [slug, setSlug] = useState("");
  const { busy, run } = useRun();
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Add a page" description="New pages start blank in your brand kit's colour and font, as drafts.">
      <div className="mb-3 flex gap-1 rounded-lg border border-line p-0.5 text-sm" role="tablist">
        {(
          [
            ["new", "New page"],
            ["existing", `Existing page${otherPages.length ? ` (${otherPages.length})` : ""}`],
          ] as const
        ).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={mode === k} onClick={() => setMode(k)} className={cn("flex-1 rounded-md px-2 py-1", mode === k ? "bg-surface-muted font-medium text-ink" : "text-muted")}>
            {l}
          </button>
        ))}
      </div>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const s = (k: string) => String(f.get(k) ?? "").trim();
          const folderId = s("folder") || null;
          const inMenu = f.get("menu") === "on";
          if (mode === "new")
            run(
              () => addWebsitePageAction(subAccountId, websiteId, { title: s("title"), slug: slug || undefined, folderId, inMenu, menuParentId: s("parent") || null }),
              (p: { slug: string }) => `Page added at /${p.slug}.`,
              () => (onOpenChange(false), setSlug("")),
            );
          else if (picked.size) run(() => addExistingPagesAction(subAccountId, websiteId, [...picked], { folderId, inMenu }), (n: number) => `${n} page${n === 1 ? "" : "s"} added.`, () => (onOpenChange(false), setPicked(new Set())));
        }}
      >
        {mode === "new" ? (
          <>
            <div>
              <Label htmlFor="new-page-title">Page name</Label>
              <Input id="new-page-title" name="title" required maxLength={120} autoFocus placeholder="About" />
            </div>
            <div>
              <Label htmlFor="new-page-slug" hint="Leave empty to make one from the name">
                Web address
              </Label>
              <div className="flex items-center gap-1">
                <span className="font-mono text-xs text-muted">/</span>
                <Input id="new-page-slug" value={slug} onChange={(e) => setSlug(normalizeSlug(e.target.value))} maxLength={64} className="font-mono" placeholder="about" />
              </div>
            </div>
          </>
        ) : otherPages.length ? (
          <ul className="max-h-64 space-y-1 overflow-y-auto rounded-lg border border-line p-2">
            {otherPages.map((o) => (
              <li key={o.id}>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-brand"
                    checked={picked.has(o.id)}
                    onChange={() => setPicked((s) => (s.has(o.id) ? (s.delete(o.id), new Set(s)) : new Set(s).add(o.id)))}
                    aria-label={`Add "${o.title}"`}
                  />
                  <span className="truncate text-ink">{o.title}</span>
                  <span className="truncate font-mono text-xs text-muted">/{o.slug}</span>
                </label>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">Every page is already in a website or a funnel.</p>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="new-page-folder">Folder</Label>
            <Select id="new-page-folder" name="folder" defaultValue={currentFolder ?? ""}>
              <option value="">Top level</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </Select>
          </div>
          {mode === "new" ? (
            <div>
              <Label htmlFor="new-page-parent">In the menu under</Label>
              <Select id="new-page-parent" name="parent" defaultValue="">
                <option value="">Top of the menu</option>
                {menuParents.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
        </div>
        <label className="flex items-center gap-2 text-sm text-ink">
          <input type="checkbox" name="menu" defaultChecked className="size-4 accent-brand" /> Show in the menu
        </label>
        <div className="flex justify-end">
          <Button type="submit" disabled={busy || (mode === "existing" && picked.size === 0)}>
            {busy ? <Loader2 className="animate-spin" /> : null} {mode === "new" ? "Add page" : "Add pages"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** "In the menu" switch: flips at once, saves in the background, and flips back if the save is refused. */
function InMenuSwitch({ subAccountId, websiteId, page: p, disabled }: { subAccountId: string; websiteId: string; page: SitePage; disabled: boolean }) {
  const [on, setOn] = useState(p.inMenu);
  const { busy, run } = useRun();
  return (
    <span className="relative inline-flex items-center" title={on ? "In the menu" : "Not in the menu"}>
      <input
        type="checkbox"
        className="peer absolute inset-0 z-10 m-0 size-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
        role="switch"
        checked={on}
        disabled={disabled || busy}
        aria-label={`Show "${p.title}" in the menu`}
        onChange={(e) => {
          const next = e.target.checked;
          setOn(next);
          run(
            async () => {
              const res = await setPageInMenuAction(subAccountId, websiteId, p.id, next);
              if (!res.ok) setOn(!next);
              return res;
            },
            next ? `"${p.title}" added to the menu. Publish to show it live.` : `"${p.title}" taken out of the menu. Publish to update the live site.`,
          );
        }}
      />
      <span className="pointer-events-none h-5 w-9 rounded-full bg-line transition peer-checked:bg-brand peer-focus-visible:ring-2 peer-focus-visible:ring-brand peer-disabled:opacity-50" />
      <span className="pointer-events-none absolute left-0.5 size-4 rounded-full bg-white shadow transition peer-checked:translate-x-4" />
    </span>
  );
}
