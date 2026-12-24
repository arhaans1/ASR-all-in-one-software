"use client";

import {
  CLIENT_ASSETS_KEY,
  childFolders,
  folderTrail,
  isDocxFile,
  isLegacyWordFile,
  libraryHref,
  libraryView,
  libraryViewKey,
  moveTargets,
  type LibraryFile,
  type LibraryFolder,
  type LibraryNative,
  type LibraryView,
} from "@asr/core/library-client";
import { bytesLabel, fileTypeOf, isHeic, opensInline, storedFileType } from "@asr/core/file-types";
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Download,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FolderUp,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FilePen,
  FileText,
  FileVideo,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Globe,
  LayoutGrid,
  Link2,
  List,
  Loader2,
  Lock,
  MoreVertical,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition, type ComponentProps, type DragEvent, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import {
  archiveFileAction,
  createFolderAction,
  deleteFolderAction,
  fileLinkAction,
  moveFilesAction,
  renameFileAction,
  replaceFileAction,
  shortLinkAction,
  updateFolderAction,
} from "@/app/library-actions";
import { Button, EmptyState, Input, Select } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { useEdgeFade } from "@/components/ui/edge-fade";
import { ContextMenu, Dialog, DialogClose, DropdownItem, DropdownMenu, DropdownSeparator, useContextMenu, type MenuPoint } from "@/components/ui/overlay";
import { droppedFiles, inputFiles } from "@/lib/dropped-files";
import { addLibraryFiles, onUploaded, type PickedFile } from "@/lib/upload-store";
import { uploadToLibrary } from "@/lib/media-upload";
import { thumbUrl } from "@/lib/thumb";
import { DriveImportButton } from "./drive-import";
import { DocxPreview, useOpenInDocs } from "./library-docx";
import { PublicLinkDialog } from "./public-link-dialog";
import { NativeItem, NewFileMenu, useNewNative, type NativeAccess } from "./library-natives";

export type { LibraryView };

/**
 * One loaded page of a folder's files (the server's first, then "Load more"). The first page also has the folder's
 * docs and sheets (docs/SHEETS.md "In the Library").
 */
type FilesPage = { files: LibraryFile[]; next: string | null; natives?: LibraryNative[] };

/** How the folder links switch views in the browser (no server round trip for the page) and load ahead on hover. */
type Nav = { base: string; go: (v: LibraryView | null) => void; prefetch: (v: LibraryView | null) => void };

/**
 * A link to a Library view. A plain click switches in the browser: the address changes (back and forward work, the
 * link opens in a new tab as usual) and the files come from the cache, or one small request. Hover or focus loads it
 * ahead.
 */
function ViewLink({ nav, to, ...rest }: { nav: Nav; to: LibraryView | null } & Omit<ComponentProps<typeof Link>, "href" | "prefetch">) {
  // Only once the pointer (or focus) rests on the link: sweeping across the tabs doesn't fire a load for each one, which
  // would hold up the folder that's actually opened (they share the server's few database connections).
  const timer = useRef<number | null>(null);
  const cancel = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  const soon = () => {
    cancel();
    timer.current = window.setTimeout(() => nav.prefetch(to), PREFETCH_AFTER_MS);
  };
  useEffect(() => cancel, []);
  return (
    <Link
      {...rest}
      href={libraryHref(nav.base, to)}
      prefetch={false}
      onMouseEnter={soon}
      onMouseLeave={cancel}
      onFocus={soon}
      onBlur={cancel}
      onClick={(e) => {
        cancel();
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        nav.go(to);
      }}
    />
  );
}

/** How long the pointer rests on a folder link before its files load ahead. */
const PREFETCH_AFTER_MS = 120;

type Result<T> = { ok: true; data: T } | { ok?: false; error: string };
const failed = <T,>(r: Result<T>): r is { error: string } => "error" in r;
const sizeLabel = bytesLabel;
const kindLabel = (f: Pick<LibraryFile, "mime" | "name">) => storedFileType(f).label;
/** "11 Dec 2026", in India time like the rest of the app. */
const DATE = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
const dateLabel = (iso: string) => DATE.format(new Date(iso));

/**
 * The Library (docs/ONBOARDING-REVAMP.md §4), Google Drive style: top-level folders as tabs, the open tab's folders as
 * a tree on the left, the current folder's folders and files on the right (grid or list), multi-file upload (button or
 * drop), preview, download, rename, move and delete (archive). The agency's fixed folders show a lock: only agency
 * people rename or hide them, nobody deletes or moves them. RLS and the database decide; menus hide what they'd refuse.
 */
export function LibraryBrowser({
  subAccountId,
  base,
  folders: allFolders,
  view: servedView,
  page: servedPage,
  unfiled,
  agency,
  docs = null,
  responsesTabId = null,
  storage = null,
  drive = false,
  held = false,
  children,
}: {
  subAccountId: string;
  /** The page's address ("/s/<id>/media"). */
  base: string;
  folders: LibraryFolder[];
  /** The view the server rendered, and the first page of its files. */
  view: LibraryView;
  page: FilesPage;
  /** How many files sit in no folder (the Unfiled tab shows only while there are some). */
  unfiled: number;
  /** Agency people: rename and hide fixed folders, see hidden ones. */
  agency: boolean;
  /** Docs and sheets: what the person may do (null: no Docs here). */
  docs?: NativeAccess | null;
  /** The tab that shows the onboarding answers (the template's "responses" folder), if any. */
  responsesTabId?: string | null;
  /** What the account stores, and its limit (null: none). */
  storage?: { usedBytes: number; limitBytes: number | null } | null;
  /** "Import from Google Drive" for the agency's own team (docs/DRIVE-IMPORT.md). */
  drive?: boolean;
  /** A client held on onboarding: starts in Client Assets, with a hint of what to add. */
  held?: boolean;
  /** The onboarding answers, when `view` is "responses". */
  children?: ReactNode;
}) {
  const startKey = held ? CLIENT_ASSETS_KEY : null;
  const router = useRouter();
  const [busy, start] = useTransition();
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState<LibraryFile | null>(null);
  const [layout, setLayout] = useState<"grid" | "list">("grid");
  // "Open in Docs" on Word files (docs/ONBOARDING-REVAMP.md §4 "Word files"): only for people who can edit docs here.
  const openDocs = useOpenInDocs(subAccountId);
  const openInDocs = (f: LibraryFile) => (docs?.edit && !f.archived && isDocxFile(f) ? () => void openDocs.open(f) : undefined);
  const input = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const tabStrip = useRef<HTMLDivElement>(null);
  useEdgeFade(tabStrip);

  useEffect(() => {
    const saved = window.localStorage.getItem("library-layout");
    if (saved === "list" || saved === "grid") setLayout(saved);
  }, []);
  const changeLayout = (l: "grid" | "list") => {
    setLayout(l);
    window.localStorage.setItem("library-layout", l);
  };

  // People outside the agency don't see hidden folders (or what's inside them).
  const folders = useMemo(() => {
    if (agency) return allFolders;
    const hidden = new Set(allFolders.filter((f) => f.hidden).map((f) => f.id));
    return allFolders.filter((f) => !folderTrail(allFolders, f.id).some((x) => hidden.has(x.id)));
  }, [agency, allFolders]);

  // The view comes from the address, so the browser's back and forward buttons work after in-browser switches.
  const params = useSearchParams();
  const view = useMemo(
    () => libraryView({ f: params.get("f"), archived: params.get("archived"), responses: params.get("responses") }, allFolders, { agency, responsesTabId, startKey }),
    [params, allFolders, agency, responsesTabId, startKey],
  );
  const viewKey = libraryViewKey(view);
  // Search (`?q=`): file names, and the titles and text of docs and sheets, in every folder.
  const query = (params.get("q") ?? "").trim().slice(0, 100);
  const [typed, setTyped] = useState(query);
  const [typedFor, setTypedFor] = useState(query);
  if (typedFor !== query) {
    setTypedFor(query);
    setTyped(query);
  }

  // Loaded files per view. The server's render (first load, or router.refresh() after a change) starts a new cache.
  const [store, setStore] = useState(() => ({ gen: 0, pages: new Map([[libraryViewKey(servedView), servedPage]]) }));
  const [served, setServed] = useState(servedPage);
  if (served !== servedPage) {
    setServed(servedPage);
    setStore((s) => ({ gen: s.gen + 1, pages: new Map([[libraryViewKey(servedView), servedPage]]) }));
  }
  const [loadError, setLoadError] = useState<string | null>(null);
  const inflight = useRef(new Set<string>());
  const storeRef = useRef(store);
  useEffect(() => {
    storeRef.current = store;
  }, [store]);

  const fetchPage = useCallback(
    async (v: LibraryView, before?: string | null, signal?: AbortSignal): Promise<FilesPage> => {
      const q = new URLSearchParams(v.kind === "archived" ? { archived: "1" } : { f: v.kind === "folder" ? v.id : "unfiled" });
      if (before) q.set("before", before);
      const res = await fetch(`/api/library/${subAccountId}/files?${q}`, { headers: { accept: "application/json" }, signal });
      const body = (await res.json().catch(() => null)) as (FilesPage & { error?: string }) | null;
      if (!res.ok || !body?.files) throw new Error(body?.error ?? "The files didn't load. Check your connection and try again.");
      return body;
    },
    [subAccountId],
  );
  // Loads ahead (hover) that are still on their way, by view: opening another view cancels them, so only the opened
  // folder's files are read.
  const ahead = useRef(new Map<string, AbortController>());
  // The view the person opened last: its load reports errors, even when it started as a load ahead.
  const opened = useRef<string | null>(null);
  /** Loads a view's first page into the cache (once; does nothing if it's there or on its way). */
  const load = useCallback(
    async (v: LibraryView, quiet = false) => {
      if (v.kind === "responses") return;
      const { gen, pages } = storeRef.current;
      const key = libraryViewKey(v);
      if (pages.has(key) || inflight.current.has(`${gen}:${key}`)) return;
      inflight.current.add(`${gen}:${key}`);
      const controller = quiet ? new AbortController() : null;
      if (controller) ahead.current.set(key, controller);
      try {
        const page = await fetchPage(v, null, controller?.signal);
        setStore((s) => (s.gen === gen ? { gen, pages: new Map(s.pages).set(key, page) } : s));
      } catch (error) {
        if (!controller?.signal.aborted && (!quiet || opened.current === key)) setLoadError((error as Error).message);
      } finally {
        inflight.current.delete(`${gen}:${key}`);
        if (controller && ahead.current.get(key) === controller) ahead.current.delete(key);
      }
    },
    [fetchPage],
  );
  /** Cancels the loads ahead of every view but `key`. */
  const cancelAhead = useCallback((key: string) => {
    for (const [k, c] of ahead.current) {
      if (k === key) continue;
      c.abort();
      ahead.current.delete(k);
    }
  }, []);
  const resolve = useCallback((v: LibraryView | null) => v ?? libraryView({}, allFolders, { agency, responsesTabId, startKey }), [allFolders, agency, responsesTabId, startKey]);
  const nav: Nav = useMemo(
    () => ({
      base,
      prefetch: (v) => void load(resolve(v), true),
      go: (v) => {
        const to = resolve(v);
        opened.current = libraryViewKey(to);
        cancelAhead(opened.current);
        setLoadError(null);
        window.history.pushState(null, "", libraryHref(base, v));
        void load(to);
      },
    }),
    [base, load, resolve, cancelAhead],
  );
  // The open view isn't loaded (back / forward to it, or a switch whose load ahead hadn't finished): load it. Only the
  // open view: other folders load when they're opened (or the pointer rests on their link), never all at once.
  useEffect(() => {
    opened.current = viewKey;
    cancelAhead(viewKey);
    void load(view);
  }, [view, viewKey, store.gen, load, cancelAhead]);

  // Typing searches after a pause; the address keeps the search (back returns to the folder).
  useEffect(() => {
    const next = typed.trim().slice(0, 100);
    if (next === query) return;
    const t = window.setTimeout(() => {
      const href = next ? `${base}${base.includes("?") ? "&" : "?"}q=${encodeURIComponent(next)}` : libraryHref(base, view.kind === "responses" ? null : view);
      if (query && next) window.history.replaceState(null, "", href);
      else window.history.pushState(null, "", href);
    }, 300);
    return () => window.clearTimeout(t);
  }, [typed, query, base, view]);
  const [found, setFound] = useState<{ key: string; files: LibraryFile[]; natives: LibraryNative[]; error?: string } | null>(null);
  const searchKey = query ? `${store.gen}:${query}` : "";
  useEffect(() => {
    if (!searchKey) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(`/api/library/${subAccountId}/search?q=${encodeURIComponent(query)}`, { headers: { accept: "application/json" }, signal: controller.signal });
        const body = (await res.json().catch(() => null)) as { files?: LibraryFile[]; natives?: LibraryNative[]; error?: string } | null;
        if (!res.ok || !body?.files) throw new Error(body?.error ?? "The search didn't load. Check your connection and try again.");
        setFound({ key: searchKey, files: body.files, natives: body.natives ?? [] });
      } catch (error) {
        if (!controller.signal.aborted) setFound({ key: searchKey, files: [], natives: [], error: (error as Error).message });
      }
    })();
    return () => controller.abort();
  }, [searchKey, query, subAccountId]);

  const current = store.pages.get(viewKey);
  const files = current?.files ?? [];
  const natives = docs?.view ? (current?.natives ?? []) : [];
  const loading = view.kind !== "responses" && !current;
  const [loadingMore, setLoadingMore] = useState(false);
  const loadMore = async () => {
    const cursor = current?.next;
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const more = await fetchPage(view, cursor);
      // Added to the view's list if it still ends where this page starts, even when the server's render came in
      // meanwhile and started a new cache with the same first page.
      setStore((s) => {
        const had = s.pages.get(viewKey);
        return had?.next === cursor ? { gen: s.gen, pages: new Map(s.pages).set(viewKey, { ...had, files: [...had.files, ...more.files], next: more.next }) } : s;
      });
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setLoadingMore(false);
    }
  };

  const currentId = view.kind === "folder" ? view.id : null;
  const trail = folderTrail(folders, currentId);
  const tab = view.kind === "responses" ? (folders.find((f) => f.id === responsesTabId) ?? null) : (trail[0] ?? null);
  const tabs = childFolders(folders, null);
  // Named as the agency named it; no such tab (no template, or hidden): the hint leaves the folder out.
  const assetsTab = held ? tabs.find((f) => f.systemKey === CLIENT_ASSETS_KEY) : undefined;
  const subfolders = currentId ? childFolders(folders, currentId) : [];
  const canUpload = view.kind === "folder" || view.kind === "unfiled";
  const moveOptions = useMemo(() => folderOptions(folders), [folders]);
  // Right-click on empty space in the file area: New folder, Upload files, New doc, New sheet, in the open folder.
  const space = useContextMenu();
  const [newFolder, setNewFolder] = useState(false);
  const native = useNewNative(subAccountId, currentId);
  const canNewFile = canUpload && !!docs?.edit;

  const run = <T,>(fn: () => Promise<Result<T>>, done?: string) =>
    start(async () => {
      const res = await fn();
      if (failed(res)) return void toast.error(res.error);
      if (done) toast.success(done);
      router.refresh();
    });

  // Uploads go through the tray (lib/upload-store.ts), so people can carry on working; this page shows each file as it lands.
  const upload = async (picked: PickedFile[]) => {
    if (!picked.length) return;
    try {
      const { added, skipped } = await addLibraryFiles(subAccountId, currentId, picked);
      if (skipped) toast.success(added ? `${skipped} file${skipped === 1 ? " was" : "s were"} already here, so only the rest upload.` : "Everything in there is already in the Library.");
      if (picked.some((p) => p.folder)) router.refresh();
    } catch (error) {
      toast.error(error instanceof Error && error.message && !error.message.startsWith("server") ? error.message : "The upload couldn't start. Check your connection and try again.");
    }
  };
  useEffect(() => {
    let timer: number | null = null;
    const off = onUploaded((sub, kind) => {
      if (sub !== subAccountId || kind !== "library") return;
      // Many small files land close together: one refresh for all of them.
      timer ??= window.setTimeout(() => ((timer = null), router.refresh()), 1500);
    });
    return () => {
      off();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [router, subAccountId]);
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (canUpload) void droppedFiles(e.dataTransfer).then(upload);
  };

  // Keep the open tab in view when the strip scrolls sideways (many tabs, or a narrow screen).
  const activeTabKey = query ? "" : view.kind === "folder" ? (trail[0]?.id ?? "") : view.kind;
  useEffect(() => {
    tabStrip.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabKey]);

  const title = view.kind === "archived" ? "Archived" : view.kind === "unfiled" ? (tabs.length ? "Unfiled" : "Files") : view.kind === "responses" ? "Onboarding responses" : (trail.at(-1)?.name ?? "");

  return (
    <div className="space-y-4">
      {held ? (
        <p role="status" data-testid="library-onboarding-hint" className="flex items-start gap-2.5 rounded-xl border border-brand/20 bg-brand-soft/60 px-4 py-3 text-sm text-ink">
          <Upload className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />
          <span>Upload your logo, coach images, testimonials, case studies, screenshots, or audio here{assetsTab ? ` under ${assetsTab.name}` : ""}.</span>
        </p>
      ) : null}
      {/* Search the whole Library, and the Archived view: always in view, above the tabs. */}
      <div className="flex flex-wrap items-center gap-2">
        <form
          role="search"
          className="relative min-w-0 flex-1 sm:max-w-sm"
          onSubmit={(e) => {
            e.preventDefault();
            const next = typed.trim().slice(0, 100);
            if (next && next !== query) window.history.pushState(null, "", `${base}${base.includes("?") ? "&" : "?"}q=${encodeURIComponent(next)}`);
          }}
        >
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-subtle" aria-hidden />
          <input
            type="search"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={held ? "Search files" : "Search files, docs and sheets"}
            aria-label="Search the Library"
            maxLength={100}
            className="h-9 w-full rounded-lg border border-line bg-surface pr-3 pl-8 text-sm placeholder:text-subtle focus:border-brand focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/30"
          />
        </form>
        <ViewLink
          nav={nav}
          to={view.kind === "archived" ? null : { kind: "archived" }}
          aria-current={view.kind === "archived" ? "page" : undefined}
          className={cn("ml-auto inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-sm whitespace-nowrap", view.kind === "archived" ? "border-brand bg-brand-soft font-medium text-brand" : "border-line text-muted hover:bg-surface-muted hover:text-ink")}
        >
          <Archive className="size-4" /> {view.kind === "archived" ? "Back to the Library" : "Archived"}
        </ViewLink>
      </div>

      {/* Top tabs: the top-level folders. On a computer they wrap onto more lines when there are many, so every folder is
          in view; on a phone they scroll sideways with no scrollbar and the edge faded while there are more that way
          (useEdgeFade). "+ Tab" stays in view. */}
      <nav className="flex items-end gap-1 border-b border-line" aria-label="Library folders">
        <div ref={tabStrip} className="no-scrollbar flex min-w-0 flex-1 items-end gap-1 overflow-x-auto overflow-y-hidden sm:flex-wrap sm:gap-y-0 sm:overflow-visible">
          {tabs.map((f) => {
            const active = !query && tab?.id === f.id && view.kind !== "archived" && view.kind !== "unfiled";
            return (
              <ViewLink
                key={f.id}
                nav={nav}
                to={{ kind: "folder", id: f.id }}
                aria-current={active ? "page" : undefined}
                className={cn("inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm whitespace-nowrap", active ? "border-brand font-medium text-ink" : "border-transparent text-muted hover:text-ink", f.hidden && "opacity-60")}
              >
                {f.hidden ? <EyeOff className="size-3.5" aria-label="Hidden from the client" /> : null}
                {f.name}
              </ViewLink>
            );
          })}
          {unfiled > 0 || !tabs.length ? (
            <ViewLink nav={nav} to={{ kind: "unfiled" }} aria-current={!query && view.kind === "unfiled" ? "page" : undefined} className={cn("shrink-0 border-b-2 px-3 py-2.5 text-sm whitespace-nowrap", !query && view.kind === "unfiled" ? "border-brand font-medium text-ink" : "border-transparent text-muted hover:text-ink")}>
              {tabs.length ? `Unfiled (${unfiled})` : "Files"}
            </ViewLink>
          ) : null}
        </div>
        <NameDialog
          title="New top-level folder"
          label="Folder name"
          submit="Create"
          trigger={
            <button type="button" className="mb-1 inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1.5 text-sm text-muted hover:bg-surface-muted hover:text-ink" aria-label="New top-level folder">
              <Plus className="size-4" /> Tab
            </button>
          }
          onSave={(name) => createFolderAction(subAccountId, { parentId: null, name })}
          onDone={() => router.refresh()}
        />
      </nav>

      <div className={cn("grid gap-6", tab ? "md:grid-cols-[14rem_1fr]" : null)}>
        {/* Left: the open tab's folder tree (Unfiled, Archived and search have no tree). */}
        {tab ? (
          <aside aria-label="Folders in this tab" className="hidden md:block">
            <ul className="space-y-0.5 text-sm">
              <TreeNode key={tab.id} folder={tab} folders={folders} currentId={currentId} trail={trail.map((f) => f.id)} nav={nav} depth={0} />
              {responsesTabId && tab.id === responsesTabId ? (
                <li>
                  <Link href={libraryHref(base, { kind: "responses" })} aria-current={view.kind === "responses" ? "page" : undefined} className={cn("flex items-center gap-1.5 rounded-md py-1 pr-2 pl-6", view.kind === "responses" ? "bg-brand-soft font-medium text-brand" : "text-muted hover:bg-surface-muted hover:text-ink")}>
                    <ClipboardList className="size-4 shrink-0" aria-hidden /> Onboarding responses
                  </Link>
                </li>
              ) : null}
            </ul>
          </aside>
        ) : null}

        <section className="min-w-0 space-y-4" aria-label={title}>
          <div className="flex flex-wrap items-center gap-2">
            {/* On phones the path has a line of its own, so the buttons don't squeeze it onto two lines. */}
            <nav aria-label="Folder path" className="flex w-full min-w-0 flex-wrap items-center gap-1 text-sm sm:w-auto sm:flex-1">
              {query ? (
                <span className="px-1.5 font-semibold text-ink">Search</span>
              ) : view.kind === "folder" ? (
                trail.map((f, i) => (
                  <span key={f.id} className="flex items-center gap-1">
                    {i ? <ChevronRight className="size-3.5 text-subtle" aria-hidden /> : null}
                    <ViewLink nav={nav} to={{ kind: "folder", id: f.id }} aria-current={i === trail.length - 1 ? "page" : undefined} className={cn("rounded-md px-1.5 py-0.5 whitespace-nowrap hover:bg-surface-muted", i === trail.length - 1 ? "font-semibold text-ink" : "text-muted")}>
                      {f.name}
                    </ViewLink>
                    {i === trail.length - 1 && f.systemKey ? <Lock className="size-3.5 text-subtle" aria-label="A fixed folder from the agency" /> : null}
                  </span>
                ))
              ) : (
                <span className="px-1.5 font-semibold text-ink">{title}</span>
              )}
            </nav>
            {view.kind === "folder" && !query ? (
              <NameDialog
                title="New folder"
                label="Folder name"
                submit="Create"
                open={newFolder}
                onOpenChange={setNewFolder}
                trigger={
                  <Button type="button" variant="secondary" size="sm" disabled={busy}>
                    <FolderPlus /> New folder
                  </Button>
                }
                onSave={(name) => createFolderAction(subAccountId, { parentId: currentId, name })}
                onDone={() => router.refresh()}
              />
            ) : null}
            {canUpload && !query && docs?.edit ? <NewFileMenu subAccountId={subAccountId} folderId={currentId} disabled={busy} /> : null}
            {canUpload && !query && drive ? <DriveImportButton subAccountId={subAccountId} folderId={currentId} folderName={view.kind === "folder" ? title : null} /> : null}
            {canUpload && !query ? (
              <>
                <input
                  ref={input}
                  type="file"
                  multiple
                  className="hidden"
                  aria-label="Files to upload"
                  onChange={(e) => {
                    const picked = inputFiles(e.currentTarget.files);
                    e.currentTarget.value = "";
                    void upload(picked);
                  }}
                />
                <input
                  ref={(el) => {
                    folderInput.current = el;
                    // Not a React prop: picks a folder with everything in it.
                    el?.setAttribute("webkitdirectory", "");
                  }}
                  type="file"
                  multiple
                  className="hidden"
                  aria-label="Folder to upload"
                  onChange={(e) => {
                    const picked = inputFiles(e.currentTarget.files);
                    e.currentTarget.value = "";
                    void upload(picked);
                  }}
                />
                <DropdownMenu
                  trigger={
                    <Button type="button" size="sm">
                      <Upload /> Upload <ChevronDown />
                    </Button>
                  }
                >
                  <DropdownItem onSelect={() => input.current?.click()}>
                    <Upload /> Upload files
                  </DropdownItem>
                  <DropdownItem onSelect={() => folderInput.current?.click()}>
                    <FolderUp /> Upload a folder
                  </DropdownItem>
                </DropdownMenu>
              </>
            ) : null}
            {view.kind !== "responses" ? (
              <div className="flex rounded-lg border border-line p-0.5" role="group" aria-label="Layout">
                <button type="button" onClick={() => changeLayout("grid")} aria-pressed={layout === "grid"} className={cn("rounded-md p-1", layout === "grid" ? "bg-surface-muted text-ink" : "text-muted")} aria-label="Grid">
                  <LayoutGrid className="size-4" />
                </button>
                <button type="button" onClick={() => changeLayout("list")} aria-pressed={layout === "list"} className={cn("rounded-md p-1", layout === "list" ? "bg-surface-muted text-ink" : "text-muted")} aria-label="List">
                  <List className="size-4" />
                </button>
              </div>
            ) : null}
          </div>

          {!tab && !query && (view.kind === "unfiled" || view.kind === "archived") ? (
            <p className="-mt-2 text-sm text-muted">{view.kind === "archived" ? "Files you deleted. Restore them any time, or delete them forever." : tabs.length ? "Files that aren't in a folder yet." : "Everything you upload or create. Add a tab to sort files into folders."}</p>
          ) : null}
          {query ? (
            <SearchResults
              query={query}
              found={found?.key === searchKey ? found : null}
              subAccountId={subAccountId}
              layout={layout}
              folders={folders}
              agency={agency}
              docs={docs}
              moveOptions={moveOptions}
              hasTabs={tabs.length > 0}
              run={run}
              onPreview={setPreview}
              openInDocs={openInDocs}
              onDone={() => router.refresh()}
              onClear={() => (setTyped(""), window.history.pushState(null, "", libraryHref(base, view.kind === "responses" ? null : view)))}
            />
          ) : view.kind === "responses" ? (
            children
          ) : (
            <div
              data-testid="library-drop"
              onDragOver={(e) => {
                if (!canUpload) return;
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              onContextMenu={(e) => (view.kind === "folder" || canUpload) && space.onContextMenu(e)}
              className={cn("min-h-64 rounded-xl border-2 border-dashed p-3 transition-colors", dragging ? "border-brand bg-brand-soft/40" : "border-transparent")}
            >
              {loadError && loading ? (
                <EmptyState icon={FolderOpen} title="The files didn't load">
                  {loadError}{" "}
                  <button type="button" className="font-medium text-brand hover:underline" onClick={() => (setLoadError(null), void load(view))}>
                    Try again
                  </button>
                </EmptyState>
              ) : !loading && !subfolders.length && !files.length && !natives.length ? (
                <EmptyState icon={view.kind === "archived" ? Archive : FolderOpen} title={view.kind === "archived" ? "Nothing archived" : "Nothing here yet"}>
                  {canUpload ? `Drop files or whole folders here, or press Upload. Any kind of file works, up to 20 GB each.${docs?.edit ? " Or make a document or sheet with New file." : ""}` : null}
                </EmptyState>
              ) : (
                <>
                  {subfolders.length ? (
                    <section aria-label="Folders" className="mb-5">
                      <h3 className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">Folders</h3>
                      <ul className={cn(layout === "grid" ? "grid gap-2 sm:grid-cols-2 lg:grid-cols-4" : "divide-y divide-line rounded-xl border border-line")}>
                        {subfolders.map((f) => (
                          <FolderItem key={f.id} layout={layout} nav={nav} subAccountId={subAccountId} item={f} folders={folders} agency={agency} run={run} onDone={() => router.refresh()} />
                        ))}
                      </ul>
                    </section>
                  ) : null}
                  {loading ? (
                    <div data-testid="library-loading" aria-busy="true" aria-label="Loading files" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                      {Array.from({ length: 10 }, (_, i) => (
                        <div key={i} className="aspect-square animate-pulse rounded-xl bg-surface-muted" />
                      ))}
                    </div>
                  ) : null}
                  {files.length || natives.length ? (
                    <section aria-label="Files">
                      {subfolders.length ? <h3 className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">Files</h3> : null}
                      {layout === "grid" ? (
                        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                          {natives.map((n) => (
                            <NativeItem key={n.id} layout="grid" subAccountId={subAccountId} item={n} can={docs!} folderOptions={moveOptions} hasTabs={tabs.length > 0} />
                          ))}
                          {files.map((m) => (
                            <FileItem key={m.id} layout="grid" subAccountId={subAccountId} item={m} folders={folders} hasTabs={tabs.length > 0} onPreview={() => setPreview(m)} onOpenInDocs={openInDocs(m)} run={run} onDone={() => router.refresh()} />
                          ))}
                        </ul>
                      ) : (
                        <ul className="divide-y divide-line rounded-xl border border-line">
                          {natives.map((n) => (
                            <NativeItem key={n.id} layout="list" subAccountId={subAccountId} item={n} can={docs!} folderOptions={moveOptions} hasTabs={tabs.length > 0} />
                          ))}
                          {files.map((m) => (
                            <FileItem key={m.id} layout="list" subAccountId={subAccountId} item={m} folders={folders} hasTabs={tabs.length > 0} onPreview={() => setPreview(m)} onOpenInDocs={openInDocs(m)} run={run} onDone={() => router.refresh()} />
                          ))}
                        </ul>
                      )}
                      {current?.next ? (
                        <div className="mt-4 flex justify-center">
                          <Button type="button" variant="secondary" size="sm" disabled={loadingMore} onClick={() => void loadMore()}>
                            {loadingMore ? "Loading…" : "Load more files"}
                          </Button>
                        </div>
                      ) : null}
                    </section>
                  ) : null}
                </>
              )}
            </div>
          )}
        </section>
      </div>

      <ContextMenu at={space.at} onClose={space.close} label="Add to this folder">
        {view.kind === "folder" ? (
          <DropdownItem disabled={busy} onSelect={() => setNewFolder(true)}>
            <FolderPlus /> New folder
          </DropdownItem>
        ) : null}
        {canUpload ? (
          <>
            <DropdownItem onSelect={() => input.current?.click()}>
              <Upload /> Upload files
            </DropdownItem>
            <DropdownItem onSelect={() => folderInput.current?.click()}>
              <FolderUp /> Upload a folder
            </DropdownItem>
          </>
        ) : null}
        {canNewFile ? (
          <>
            <DropdownSeparator />
            <DropdownItem disabled={busy || native.busy} onSelect={() => native.create("doc")}>
              <FileText /> New doc
            </DropdownItem>
            <DropdownItem disabled={busy || native.busy} onSelect={() => native.create("sheet")}>
              <FileSpreadsheet /> New sheet
            </DropdownItem>
          </>
        ) : null}
      </ContextMenu>
      {storage ? (
        <p className="text-xs text-muted" data-testid="storage-used">
          {bytesLabel(storage.usedBytes)} used{storage.limitBytes === null ? "" : ` of ${bytesLabel(storage.limitBytes)}`} (Library and contact files)
          {storage.limitBytes !== null && storage.usedBytes >= storage.limitBytes ? <span className="text-danger">. The limit is reached: delete files you don&apos;t need, or ask your agency for more space.</span> : null}
        </p>
      ) : null}
      <PreviewDialog subAccountId={subAccountId} item={preview} onClose={() => setPreview(null)} onOpenInDocs={preview ? openInDocs(preview) : undefined} opening={!!preview && openDocs.opening === preview.id} />
    </div>
  );
}

/** Search results: what matched, in any folder (items in folders hidden from this person are left out, as in the tree). */
function SearchResults({
  query,
  found,
  subAccountId,
  layout,
  folders,
  agency,
  docs,
  moveOptions,
  hasTabs,
  run,
  onPreview,
  openInDocs,
  onDone,
  onClear,
}: {
  query: string;
  found: { files: LibraryFile[]; natives: LibraryNative[]; error?: string } | null;
  subAccountId: string;
  layout: "grid" | "list";
  folders: LibraryFolder[];
  agency: boolean;
  docs: NativeAccess | null;
  moveOptions: { id: string; label: string }[];
  hasTabs: boolean;
  run: <T>(fn: () => Promise<Result<T>>, done?: string) => void;
  onPreview: (f: LibraryFile) => void;
  /** "Open in Docs" for this file, when it's a Word file and the person can edit docs. */
  openInDocs: (f: LibraryFile) => (() => void) | undefined;
  onDone: () => void;
  onClear: () => void;
}) {
  const visible = useMemo(() => new Set(folders.map((f) => f.id)), [folders]);
  const shown = (folderId: string | null) => agency || !folderId || visible.has(folderId);
  const natives = docs?.view ? (found?.natives ?? []).filter((n) => shown(n.folderId)) : [];
  const files = (found?.files ?? []).filter((m) => shown(m.folderId));
  const clear = (
    <button type="button" className="inline-flex items-center gap-1 font-medium text-brand hover:underline" onClick={onClear}>
      <X className="size-3.5" aria-hidden /> Clear search
    </button>
  );
  if (!found) {
    return (
      <div data-testid="library-loading" aria-busy="true" aria-label="Searching" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="aspect-square animate-pulse rounded-xl bg-surface-muted" />
        ))}
      </div>
    );
  }
  if (found.error || (!files.length && !natives.length)) {
    return (
      <EmptyState icon={Search} title={found.error ? "The search didn't load" : `Nothing matches "${query}"`}>
        {found.error ?? "Search looks at the words in file names, file tags and types (like video or png), and the titles and text of docs and sheets, in every folder."} {clear}
      </EmptyState>
    );
  }
  const count = files.length + natives.length;
  return (
    <section aria-label="Search results" className="space-y-3">
      <p className="flex flex-wrap items-center gap-3 text-sm text-muted">
        <span>
          {count === 1 ? "1 result" : `${count} results`} for "{query}"
        </span>
        {clear}
      </p>
      <ul className={layout === "grid" ? "grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5" : "divide-y divide-line rounded-xl border border-line"}>
        {natives.map((n) => (
          <NativeItem key={n.id} layout={layout} subAccountId={subAccountId} item={n} can={docs!} folderOptions={moveOptions} hasTabs={hasTabs} />
        ))}
        {files.map((m) => (
          <FileItem key={m.id} layout={layout} subAccountId={subAccountId} item={m} folders={folders} hasTabs={hasTabs} onPreview={() => onPreview(m)} onOpenInDocs={openInDocs(m)} run={run} onDone={onDone} />
        ))}
      </ul>
    </section>
  );
}

function TreeNode({ folder, folders, currentId, trail, nav, depth }: { folder: LibraryFolder; folders: LibraryFolder[]; currentId: string | null; trail: string[]; nav: Nav; depth: number }) {
  const kids = childFolders(folders, folder.id);
  const [open, setOpen] = useState(depth === 0 || trail.includes(folder.id));
  // Opening a folder deeper down (from the right side) opens its parents here.
  const trailKey = trail.join("/");
  const [seenTrail, setSeenTrail] = useState(trailKey);
  if (seenTrail !== trailKey) {
    setSeenTrail(trailKey);
    if (trail.includes(folder.id) && !open) setOpen(true);
  }
  const active = currentId === folder.id;
  return (
    <li>
      <div className="flex items-center" style={{ paddingLeft: `${depth * 0.75}rem` }}>
        {kids.length ? (
          <button type="button" onClick={() => setOpen(!open)} className="rounded p-0.5 text-subtle hover:text-ink" aria-label={open ? `Collapse ${folder.name}` : `Expand ${folder.name}`} aria-expanded={open}>
            {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          </button>
        ) : (
          <span className="w-[1.125rem]" />
        )}
        <ViewLink nav={nav} to={{ kind: "folder", id: folder.id }} aria-current={active ? "page" : undefined} className={cn("flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1", active ? "bg-brand-soft font-medium text-brand" : "text-ink hover:bg-surface-muted", folder.hidden && "opacity-60")}>
          {active || open ? <FolderOpen className="size-4 shrink-0" aria-hidden /> : <Folder className="size-4 shrink-0" aria-hidden />}
          <span className="truncate">{folder.name}</span>
        </ViewLink>
      </div>
      {open && kids.length ? (
        <ul className="space-y-0.5">
          {kids.map((k) => (
            <TreeNode key={k.id} folder={k} folders={folders} currentId={currentId} trail={trail} nav={nav} depth={depth + 1} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/** Every folder as "Tab › Folder › Sub-folder", for "Move to". */
function folderOptions(folders: LibraryFolder[]) {
  return folders
    .map((f) => ({ id: f.id, label: folderTrail(folders, f.id).map((x) => x.name).join(" › ") }))
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
}

type FolderProps = { subAccountId: string; item: LibraryFolder; folders: LibraryFolder[]; agency: boolean; run: <T>(fn: () => Promise<Result<T>>, done?: string) => void; onDone: () => void };

/** A subfolder of the open folder; right-click (or the Menu key) opens its menu at the pointer. */
function FolderItem({ layout, nav, ...props }: FolderProps & { layout: "grid" | "list"; nav: Nav }) {
  const { item } = props;
  const context = useContextMenu();
  // A fixed folder has no menu for the client's team: the browser's own menu (open in a new tab) stays.
  const hasMenu = !item.systemKey || props.agency;
  return (
    <li
      onContextMenu={(e) => (hasMenu ? context.onContextMenu(e) : e.stopPropagation())}
      className={cn("group flex items-center gap-2 bg-surface px-3 py-2.5", layout === "grid" && "rounded-xl border border-line hover:border-line-strong", item.hidden && "opacity-60")}
    >
      <Folder className="size-5 shrink-0 fill-brand-soft text-brand" aria-hidden />
      <ViewLink nav={nav} to={{ kind: "folder", id: item.id }} className="min-w-0 flex-1 truncate text-sm font-medium text-ink">
        {item.name}
      </ViewLink>
      {item.systemKey ? <Lock className="size-3.5 shrink-0 text-subtle" aria-label="A fixed folder from the agency" /> : null}
      {hasMenu ? <FolderMenu {...props} at={context.at} onCloseAt={context.close} /> : null}
    </li>
  );
}

function FolderMenu({ subAccountId, item, folders, agency, run, onDone, at, onCloseAt }: FolderProps & { at: MenuPoint | null; onCloseAt: () => void }) {
  const [dialog, setDialog] = useState<"rename" | "move" | null>(null);
  const [parent, setParent] = useState(item.parentId ?? "");
  const fixed = !!item.systemKey;
  const canRename = !fixed || agency;
  if (!canRename && !agency) return null;
  const items = (
    <>
        {canRename ? (
          <DropdownItem onSelect={() => setDialog("rename")}>
            <Pencil /> Rename
          </DropdownItem>
        ) : null}
        {!fixed ? (
          <DropdownItem
            onSelect={() => {
              setParent(item.parentId ?? "");
              setDialog("move");
            }}
          >
            <FolderInput /> Move
          </DropdownItem>
        ) : null}
        {agency ? (
          <DropdownItem onSelect={() => run(() => updateFolderAction(subAccountId, item.id, { hidden: !item.hidden }), item.hidden ? "Folder shown to the client again" : "Folder hidden from the client")}>
            {item.hidden ? <Eye /> : <EyeOff />} {item.hidden ? "Show to the client" : "Hide from the client"}
          </DropdownItem>
        ) : null}
        {!fixed ? (
          <>
            <DropdownSeparator />
            <DropdownItem danger onSelect={() => run(() => deleteFolderAction(subAccountId, item.id), "Folder deleted")}>
              <Trash2 /> Delete folder
            </DropdownItem>
          </>
        ) : null}
    </>
  );
  return (
    <>
      <DropdownMenu
        trigger={
          <button type="button" className="rounded-md p-1 text-muted hover:bg-surface-muted hover:text-ink" aria-label={`Actions for folder ${item.name}`}>
            <MoreVertical className="size-4" />
          </button>
        }
      >
        {items}
      </DropdownMenu>
      <ContextMenu at={at} onClose={onCloseAt} label={`Actions for folder ${item.name}`}>
        {items}
      </ContextMenu>
      <NameDialog open={dialog === "rename"} onOpenChange={(o) => setDialog(o ? "rename" : null)} title="Rename folder" label="Folder name" submit="Save" initial={item.name} onSave={(name) => updateFolderAction(subAccountId, item.id, { name })} onDone={onDone} />
      <Dialog open={dialog === "move"} onOpenChange={(o) => setDialog(o ? "move" : null)} title={`Move “${item.name}”`}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            setDialog(null);
            run(() => updateFolderAction(subAccountId, item.id, { parentId: parent || null }), "Folder moved");
          }}
        >
          <Select aria-label="Move into" value={parent} onChange={(e) => setParent(e.target.value)}>
            <option value="">Top level (its own tab)</option>
            {folderOptions(moveTargets(folders, item.id)).map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </Select>
          <div className="flex justify-end">
            <Button type="submit" size="sm">
              Move
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

/** An iPhone photo's picture: a WebP made from it (the first time it's shown). */
const photoUrl = (subAccountId: string, item: LibraryFile) => `/api/library/${subAccountId}/preview/${item.id}`;

const KIND_ICON = { image: FileImage, video: FileVideo, audio: FileAudio, document: FileText, archive: FileArchive, code: FileCode } as const;

function Thumb({ subAccountId, item, className }: { subAccountId: string; item: LibraryFile; className?: string }) {
  const [broken, setBroken] = useState(false);
  const src = item.mime.startsWith("image/") && item.url ? thumbUrl(item.url) : isHeic(item.mime) ? photoUrl(subAccountId, item) : null;
  if (src && !broken)
    // eslint-disable-next-line @next/next/no-img-element -- library files of any size
    return <img src={src} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} width={item.width ?? undefined} height={item.height ?? undefined} className={cn("bg-surface-muted object-contain", className)} />;
  const { kind, label } = storedFileType(item);
  const Icon = KIND_ICON[kind as keyof typeof KIND_ICON] ?? FileText;
  return (
    <span className={cn("flex flex-col items-center justify-center gap-1 overflow-hidden bg-surface-muted text-muted", className)}>
      <Icon className="size-7 shrink-0" aria-hidden />
      <span className="max-w-full truncate px-1 text-[10px] font-medium uppercase">{label}</span>
    </span>
  );
}

/** A file in the grid or the list: thumbnail (opens the preview), name and details, and its menu. */
function FileItem({
  layout,
  subAccountId,
  item,
  folders,
  hasTabs,
  onPreview,
  onOpenInDocs,
  run,
  onDone,
}: {
  layout: "grid" | "list";
  subAccountId: string;
  item: LibraryFile;
  folders: LibraryFolder[];
  hasTabs: boolean;
  onPreview: () => void;
  /** Word files, for people who can edit docs: make an editable doc of it in the same folder and open it. */
  onOpenInDocs?: () => void;
  run: <T>(fn: () => Promise<Result<T>>, done?: string) => void;
  onDone: () => void;
}) {
  const [dialog, setDialog] = useState<"rename" | "move" | "link" | null>(null);
  const [target, setTarget] = useState(item.folderId ?? "");
  /** Private documents: shared by a public link that's turned on and off, and replaced with newer versions. */
  const isDocument = item.bucket === "library";
  const newVersion = useRef<HTMLInputElement>(null);
  const replaceWith = async (file: File) => {
    if (fileTypeOf(file.name, file.type).bucket !== "library") return void toast.error("A document can only be replaced with another document, not an image or video.");
    // Uploaded into the same folder (the tray shows how far it is), then the two files trade places.
    const up = await uploadToLibrary(subAccountId, file, item.category, item.folderId);
    if (!up.ok) return void toast.error(up.error);
    run(() => replaceFileAction(subAccountId, item.id, up.id), `New version of ${item.name} is in. The older one is under Archived.`);
  };
  const download = () =>
    run(async () => {
      const res = await fileLinkAction(subAccountId, item.id, true);
      if (!failed(res)) window.location.assign(res.data.url);
      return res;
    });
  // A short link on this address (/f/<code>), the same one every time, that opens the file without signing in
  // (docs/ONBOARDING-REVAMP.md §4 "Short links"). The clipboard gets it while the code is still coming, so Safari allows it.
  const copyLink = async () => {
    const res = shortLinkAction(subAccountId, item.id).catch((): Result<{ code: string; url: string }> => ({ error: "Couldn't make the link. Try again." }));
    await copyText(
      res.then((r) => (failed(r) ? Promise.reject(new Error(r.error)) : r.data.url)),
      "Link copied",
    );
    const r = await res;
    if (failed(r)) toast.error(r.error);
  };
  const items = (
    <>
      <DropdownItem onSelect={onPreview}>
        <Eye /> Preview
      </DropdownItem>
      {onOpenInDocs ? (
        <DropdownItem onSelect={onOpenInDocs}>
          <FilePen /> Open in Docs
        </DropdownItem>
      ) : null}
      <DropdownItem onSelect={download}>
        <Download /> Download
      </DropdownItem>
      {item.archived ? null : isDocument ? (
        <DropdownItem onSelect={() => setDialog("link")}>
          <Globe /> Public link
        </DropdownItem>
      ) : (
        <DropdownItem onSelect={copyLink}>
          <Link2 /> Copy link
        </DropdownItem>
      )}
      <DropdownSeparator />
      {item.archived ? (
        <DropdownItem onSelect={() => run(() => archiveFileAction(subAccountId, item.id, false), "File restored")}>
          <ArchiveRestore /> Restore
        </DropdownItem>
      ) : (
        <>
          <DropdownItem onSelect={() => setDialog("rename")}>
            <Pencil /> Rename
          </DropdownItem>
          <DropdownItem
            onSelect={() => {
              setTarget(item.folderId ?? "");
              setDialog("move");
            }}
          >
            <FolderInput /> Move
          </DropdownItem>
          {isDocument ? (
            <DropdownItem onSelect={() => newVersion.current?.click()}>
              <RefreshCw /> Replace with a new version
            </DropdownItem>
          ) : null}
          <DropdownItem danger onSelect={() => run(() => archiveFileAction(subAccountId, item.id, true), "File deleted. Find it under Archived.")}>
            <Trash2 /> Delete
          </DropdownItem>
        </>
      )}
    </>
  );
  const menu = (
    <DropdownMenu
      trigger={
        <button type="button" className="rounded-md p-1 text-muted hover:bg-surface-muted hover:text-ink" aria-label={`Actions for ${item.name}`}>
          <MoreVertical className="size-4" />
        </button>
      }
    >
      {items}
    </DropdownMenu>
  );
  const publicBadge = item.publicLink ? (
    <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-brand" title="Public link on: anyone with the link can open this file">
      <Globe className="size-3" aria-hidden /> Public
    </span>
  ) : null;
  // Right-click (or the Menu key) on the card: the same menu, at the pointer.
  const context = useContextMenu();
  return (
    <li onContextMenu={context.onContextMenu} className={cn(layout === "grid" ? "overflow-hidden rounded-xl border border-line bg-surface hover:border-line-strong" : "flex items-center gap-3 bg-surface px-3 py-2")}>
      <ContextMenu at={context.at} onClose={context.close} label={`Actions for ${item.name}`}>
        {items}
      </ContextMenu>
      {layout === "grid" ? (
        <>
          <button type="button" onClick={onPreview} className="block w-full" aria-label={`Preview ${item.name}`}>
            <Thumb subAccountId={subAccountId} item={item} className="aspect-[4/3] w-full" />
          </button>
          <div className="flex items-center gap-1 px-2.5 py-2">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm text-ink" title={item.name}>
                {item.name}
              </p>
              <p className="text-xs text-muted">
                {kindLabel(item)} · {sizeLabel(item.sizeBytes)}
              </p>
              {publicBadge}
            </div>
            {menu}
          </div>
        </>
      ) : (
        <>
          <button type="button" onClick={onPreview} aria-label={`Preview ${item.name}`} className="shrink-0 overflow-hidden rounded-md">
            <Thumb subAccountId={subAccountId} item={item} className="size-10" />
          </button>
          <button type="button" onClick={onPreview} className="min-w-0 flex-1 truncate text-left text-sm text-ink" title={item.name}>
            {item.name}
          </button>
          {publicBadge}
          <span className="hidden w-24 text-xs text-muted sm:block">{kindLabel(item)}</span>
          <span className="hidden w-20 text-right text-xs text-muted tabular-nums sm:block">{sizeLabel(item.sizeBytes)}</span>
          <span className="hidden w-28 text-right text-xs text-muted md:block">{dateLabel(item.createdAt)}</span>
          {menu}
        </>
      )}
      <NameDialog open={dialog === "rename"} onOpenChange={(o) => setDialog(o ? "rename" : null)} title="Rename file" label="File name" submit="Save" initial={item.name} onSave={(name) => renameFileAction(subAccountId, item.id, name)} onDone={onDone} />
      {isDocument && !item.archived ? (
        <>
          <PublicLinkDialog subAccountId={subAccountId} item={item} open={dialog === "link"} onOpenChange={(o) => setDialog(o ? "link" : null)} onChanged={onDone} />
          <input
            ref={newVersion}
            type="file"
            hidden
            aria-label={`New version of ${item.name}`}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (file) void replaceWith(file);
            }}
          />
        </>
      ) : null}
      <Dialog open={dialog === "move"} onOpenChange={(o) => setDialog(o ? "move" : null)} title={`Move “${item.name}”`}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            setDialog(null);
            run(() => moveFilesAction(subAccountId, [item.id], target || null), "File moved");
          }}
        >
          <Select aria-label="Move to folder" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">{hasTabs ? "Unfiled (no folder)" : "No folder"}</option>
            {folderOptions(folders).map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </Select>
          <div className="flex justify-end">
            <Button type="submit" size="sm">
              Move
            </Button>
          </div>
        </form>
      </Dialog>
    </li>
  );
}

/**
 * Images (iPhone photos as a WebP made from them), videos and recordings the browser can play, and PDFs in a frame (signed
 * link), with nothing converted: a video it can't play offers Download. HTML, SVG, code and archives only download. Word files (.docx) formatted, converted on the server, with
 * "Open in Docs" for people who can edit docs; other Office files (and old .doc files) offer Download. Opens at once, with nothing to
 * wait for: an image shows its grid thumbnail (already loaded) straight away and swaps to the full image once that has
 * loaded; the PDF's and the download's signed links come in behind it.
 */
function PreviewDialog({
  subAccountId,
  item,
  onClose,
  onOpenInDocs,
  opening,
}: {
  subAccountId: string;
  item: LibraryFile | null;
  onClose: () => void;
  onOpenInDocs?: () => void;
  opening: boolean;
}) {
  // Signed links, kept with the file they're for (a link that comes back after the dialog moved on is ignored).
  const [links, setLinks] = useState<{ id: string; open?: string; download?: string }>({ id: "" });
  const [fullFor, setFullFor] = useState<string | null>(null);
  /** A file this browser turned out not to show or play. */
  const [brokenFor, setBrokenFor] = useState<string | null>(null);
  useEffect(() => {
    if (!item) return;
    let live = true;
    const add = (part: { open?: string; download?: string }) => live && setLinks((l) => (l.id === item.id ? { ...l, ...part } : { id: item.id, ...part }));
    void (async () => {
      // The PDF's frame (or the player's address) first, it's what's on screen, then the download link.
      if (!item.url && opensInline(item.mime)) {
        const open = await fileLinkAction(subAccountId, item.id, false);
        if (!failed(open)) add({ open: open.data.url });
      }
      const dl = await fileLinkAction(subAccountId, item.id, true);
      if (!failed(dl)) add({ download: dl.data.url });
    })();
    return () => {
      live = false;
    };
  }, [item, subAccountId]);
  const mine = item && links.id === item.id ? links : null;
  // Public images and videos have their address already; a PDF or a recording needs its signed link.
  const heic = !!item && isHeic(item.mime);
  const url = item && brokenFor !== item.id ? (item.url ?? (heic ? photoUrl(subAccountId, item) : (mine?.open ?? null))) : null;
  const shows = !!item && brokenFor !== item.id && (heic || opensInline(item.mime));
  const broken = () => item && setBrokenFor(item.id);
  const downloadUrl = mine?.download ?? null;
  const full = !!item && fullFor === item.id;
  return (
    <Dialog open={!!item} onOpenChange={(o) => !o && onClose()} title={item?.name ?? ""} description={item ? `${kindLabel(item)} · ${sizeLabel(item.sizeBytes)}${item.width && item.height ? ` · ${item.width}×${item.height}` : ""}` : undefined} extraWide>
      {item ? (
        <div className="space-y-4">
          <div className="flex max-h-[70vh] min-h-48 items-center justify-center overflow-hidden rounded-lg bg-surface-muted">
            {item.mime.startsWith("video/") && url ? (
              <video key={item.id} src={url} controls playsInline preload="metadata" onError={broken} className="max-h-[70vh] w-full" aria-label={item.name} />
            ) : item.mime.startsWith("audio/") && url ? (
              <audio key={item.id} src={url} controls onError={broken} className="w-full max-w-md p-6" aria-label={item.name} />
            ) : item.mime.startsWith("image/") && url ? (
              <div className="grid max-h-[70vh] place-items-center">
                {/* The grid's thumbnail (in the browser's cache) at the full image's size, until the full image is in. */}
                {!full && !heic ? (
                  // eslint-disable-next-line @next/next/no-img-element -- public library files
                  <img src={thumbUrl(url)} alt="" aria-hidden data-testid="preview-placeholder" width={item.width ?? undefined} height={item.height ?? undefined} className="col-start-1 row-start-1 h-auto max-h-[70vh] max-w-full object-contain" />
                ) : null}
                {/* eslint-disable-next-line @next/next/no-img-element -- public library files */}
                <img
                  key={item.id}
                  src={url}
                  alt={item.name}
                  decoding="async"
                  width={item.width ?? undefined}
                  height={item.height ?? undefined}
                  onLoad={() => setFullFor(item.id)}
                  onError={broken}
                  className={cn("col-start-1 row-start-1 h-auto max-h-[70vh] max-w-full object-contain", !full && !heic && "opacity-0")}
                />
              </div>
            ) : item.mime === "application/pdf" && url ? (
              <iframe src={url} title={item.name} className="h-[70vh] w-full bg-white" />
            ) : isDocxFile(item) ? (
              <DocxPreview subAccountId={subAccountId} item={item} />
            ) : isLegacyWordFile(item) ? (
              <p className="max-w-md p-8 text-center text-sm text-muted">This is an old Word file (.doc), which can't be shown here. Download it to open it in Word, or save it as .docx there and upload that to preview it and open it in Docs.</p>
            ) : (
              <p className="max-w-md p-8 text-center text-sm text-muted">
                {shows
                  ? "Loading…"
                  : item.mime.startsWith("video/")
                    ? "This browser can't play this video. Download it to watch it in a video player."
                    : item.mime.startsWith("audio/")
                      ? "This browser can't play this recording. Download it to listen to it."
                      : `${kindLabel(item)} files open in their own app. Download it to view.`}
              </p>
            )}
          </div>
          <div className="flex min-h-8 flex-wrap justify-end gap-2">
            {onOpenInDocs ? (
              <Button type="button" variant="secondary" size="sm" onClick={onOpenInDocs} disabled={opening} aria-busy={opening}>
                {opening ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <FilePen className="size-4" aria-hidden />}
                {opening ? "Opening in Docs…" : "Open in Docs"}
              </Button>
            ) : null}
            {downloadUrl ? (
              <a href={downloadUrl} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-action px-3 text-sm font-medium text-on-action hover:bg-action-hover">
                <Download className="size-4" /> Download
              </a>
            ) : null}
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}

/** A small "name it" dialog: new folder, rename folder, rename file. */
function NameDialog({
  title,
  label,
  submit,
  initial = "",
  trigger,
  open,
  onOpenChange,
  onSave,
  onDone,
}: {
  title: string;
  label: string;
  submit: string;
  initial?: string;
  trigger?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onSave: (name: string) => Promise<Result<unknown>>;
  onDone: () => void;
}) {
  const [own, setOwn] = useState(false);
  const isOpen = open ?? own;
  const setOpen = onOpenChange ?? setOwn;
  const [name, setName] = useState(initial);
  const [pending, start] = useTransition();
  const save = (e: FormEvent) => {
    e.preventDefault();
    start(async () => {
      const res = await onSave(name.trim());
      if (failed(res)) return void toast.error(res.error);
      setOpen(false);
      if (!initial) setName("");
      onDone();
    });
  };
  return (
    <Dialog
      trigger={trigger}
      open={isOpen}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setName(initial);
      }}
      title={title}
    >
      <form onSubmit={save} className="space-y-4">
        <Input aria-label={label} value={name} onChange={(e) => setName(e.target.value)} maxLength={initial ? 200 : 80} autoFocus required />
        <div className="flex justify-end gap-2">
          <DialogClose asChild>
            <Button type="button" variant="ghost" size="sm">
              Cancel
            </Button>
          </DialogClose>
          <Button type="submit" size="sm" disabled={pending || !name.trim()}>
            {submit}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * Puts a link on the clipboard and says so (or says it couldn't, e.g. when the browser blocks the clipboard). A link that
 * is still coming goes in as a ClipboardItem promise where the browser has one: Safari refuses a write made after the
 * click's await.
 */
async function copyText(text: string | Promise<string>, done: string) {
  let link: string | undefined;
  const value = Promise.resolve(text).then((t) => (link = t));
  try {
    if (typeof text !== "string" && typeof ClipboardItem !== "undefined" && navigator.clipboard.write) {
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": value.then((t) => new Blob([t], { type: "text/plain" })) })]);
    } else {
      await navigator.clipboard.writeText(await value);
    }
    toast.success(done);
  } catch {
    // The link itself failed: the caller says why.
    if (typeof text !== "string" && link === undefined) return;
    toast.error("Couldn't copy the link: the browser blocked the clipboard.");
  }
}
