"use client";

import { CATALOG_CATEGORIES, ELEMENT_CATALOG, nodeLabel, type CatalogItem } from "@asr/core/page-tree/catalog";
import type { Device, PageNode } from "@asr/core/page-tree/types";
import { isLayoutType } from "@asr/core/page-tree/walk";
import {
  AudioLines, BadgeIndianRupee, Building2, CalendarDays, ChartColumn, ChevronDown, ChevronRight, CircleHelp, ClipboardList, Code, Columns2, Columns3, Columns4, Eye, EyeOff, FileText, FolderKanban,
  GalleryHorizontal, GripVertical, Heading1, Heading2, Image as ImageIcon, Images, Layers, LayoutGrid, LayoutTemplate, ListChecks, ListOrdered, Loader, Lock, MapPin, Megaphone, MessageSquare, Minus, MousePointerClick,
  MoveVertical, Palette, PanelBottom, PanelTop, PanelTopOpen, PanelsLeftBottom, Pilcrow, Plus, Quote, Receipt, RectangleHorizontal, Rows3, Search, Share2, ShoppingCart, Sparkles, Square, Star, Timer, Users, Video,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import { cn } from "@/components/ui/cn";
import { LibraryPicker } from "@/components/library-picker";
import { kindColor } from "./canvas";
import { DEVICE_ICONS } from "./fields";

export type RailTab = "add" | "layers" | "pages" | "saved" | "media" | "popups" | "theme" | "ai";

const CATALOG_ICONS: Record<string, LucideIcon> = {
  "rectangle-horizontal": RectangleHorizontal, "rows-3": Rows3, "columns-2": Columns2, "columns-3": Columns3, "columns-4": Columns4, "move-vertical": MoveVertical, "heading-1": Heading1,
  "heading-2": Heading2, pilcrow: Pilcrow, "mouse-pointer-click": MousePointerClick, image: ImageIcon, youtube: Video, "list-checks": ListChecks, star: Star, minus: Minus,
  "clipboard-list": ClipboardList, "calendar-days": CalendarDays, "shopping-cart": ShoppingCart, timer: Timer, quote: Quote, "circle-help": CircleHelp, "badge-indian-rupee": BadgeIndianRupee,
  loader: Loader, code: Code, "panel-top": PanelTop, "layout-grid": LayoutGrid, "chart-column": ChartColumn, "align-left": FileText, "panels-left-bottom": PanelsLeftBottom, megaphone: Megaphone,
  images: Images, "gallery-horizontal": GalleryHorizontal, "folder-kanban": FolderKanban, receipt: Receipt, "building-2": Building2, "list-ordered": ListOrdered, users: Users, "share-2": Share2,
  "map-pin": MapPin, "panel-top-open": PanelTopOpen, "panel-bottom": PanelBottom, "audio-lines": AudioLines, lock: Lock,
};
export const catalogIcon = (name: string): LucideIcon => CATALOG_ICONS[name] ?? Square;

export const RAIL_TABS: { key: RailTab; label: string; icon: LucideIcon }[] = [
  { key: "add", label: "Add", icon: Plus },
  { key: "layers", label: "Layers", icon: Layers },
  { key: "pages", label: "Pages", icon: FileText },
  { key: "saved", label: "Saved", icon: LayoutTemplate },
  { key: "media", label: "Media", icon: ImageIcon },
  { key: "popups", label: "Pop-ups", icon: MessageSquare },
  { key: "theme", label: "Theme", icon: Palette },
  { key: "ai", label: "AI", icon: Sparkles },
];

/** The element library: drag onto the page, or click to add after the selected part. */
export function AddPanel({ onPointerDown, onAdd }: { onPointerDown: (item: CatalogItem, e: React.PointerEvent) => void; onAdd: (item: CatalogItem) => void }) {
  const [find, setFind] = useState("");
  const q = find.trim().toLowerCase();
  const groups = CATALOG_CATEGORIES.map((c) => ({ ...c, items: ELEMENT_CATALOG.filter((i) => i.category === c.key && (!q || i.label.toLowerCase().includes(q) || i.description.toLowerCase().includes(q))) })).filter((g) => g.items.length);
  return (
    <div className="space-y-4 p-3" data-add-panel>
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted" />
        <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find an element" aria-label="Find an element" className="h-8 w-full rounded-md border border-line bg-surface pr-2 pl-7 text-sm outline-none focus:border-brand" />
      </div>
      <p className="text-xs text-muted">Drag onto the page, or click to add after the selected part.</p>
      {groups.map((g) => (
        <div key={g.key}>
          <p className="mb-1.5 text-[11px] font-semibold tracking-wide text-muted uppercase">{g.label}</p>
          <div className="grid grid-cols-2 gap-1.5">
            {g.items.map((item) => {
              const Icon = catalogIcon(item.icon);
              return (
                <button
                  key={item.key}
                  type="button"
                  title={item.description}
                  data-element={item.key}
                  onPointerDown={(e) => onPointerDown(item, e)}
                  onClick={() => onAdd(item)}
                  className="flex touch-none items-center gap-2 rounded-md border border-line bg-surface px-2 py-2 text-left text-xs font-medium text-ink select-none hover:border-brand hover:bg-brand-soft"
                >
                  <Icon className="size-4 shrink-0 text-muted" aria-hidden />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      ))}
      {groups.length === 0 ? <p className="text-sm text-muted">Nothing matches &ldquo;{find}&rdquo;.</p> : null}
    </div>
  );
}

/** Layers: the page's parts as a tree. Click selects, drag reorders, the eye hides on the device being edited. */
export function LayersPanel({
  root,
  selectedId,
  device,
  drop,
  onSelect,
  onPointerDown,
  onHidden,
  onRename,
}: {
  root: PageNode[];
  selectedId: string | null;
  device: Device;
  /** The drop line while dragging over Layers: before / after / inside a row. */
  drop: { id: string; where: "before" | "after" | "inside" } | null;
  onSelect: (id: string) => void;
  onPointerDown: (node: PageNode, e: React.PointerEvent) => void;
  onHidden: (id: string, hidden: boolean) => void;
  onRename: (id: string, name: string) => void;
}) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
  const DeviceIcon = DEVICE_ICONS[device];
  const rows: ReactNode[] = [];
  const visit = (nodes: PageNode[], depth: number) => {
    for (const n of nodes) {
      const container = isLayoutType(n.type);
      const open = !closed.has(n.id);
      const hidden = n.hidden?.[device] === true;
      const mark = drop?.id === n.id ? drop.where : null;
      rows.push(
        <div
          key={n.id}
          role="treeitem"
          aria-selected={selectedId === n.id}
          aria-expanded={container ? open : undefined}
          data-layer-id={n.id}
          data-layer-depth={depth}
          onPointerDown={(e) => {
            if ((e.target as HTMLElement).closest("button, input")) return;
            onPointerDown(n, e);
          }}
          onClick={() => onSelect(n.id)}
          onDoubleClick={() => setRenaming(n.id)}
          className={cn(
            "group relative flex h-7 cursor-pointer touch-none items-center gap-1 rounded pr-1 text-xs select-none hover:bg-surface-muted",
            selectedId === n.id && "bg-brand-soft text-ink",
            hidden && "opacity-50",
            mark === "inside" && "ring-2 ring-[#7c3aed] ring-inset",
          )}
          style={{ paddingLeft: 4 + depth * 14 }}
        >
          {mark === "before" || mark === "after" ? <span className={cn("pointer-events-none absolute right-0 h-0.5 rounded bg-[#7c3aed]", mark === "before" ? "-top-px" : "-bottom-px")} style={{ left: 4 + depth * 14 }} /> : null}
          {container && n.children?.length ? (
            <button
              type="button"
              aria-label={open ? "Collapse" : "Expand"}
              onClick={(e) => {
                e.stopPropagation();
                setClosed((s) => {
                  const next = new Set(s);
                  if (open) next.add(n.id);
                  else next.delete(n.id);
                  return next;
                });
              }}
              className="text-muted hover:text-ink"
            >
              {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
            </button>
          ) : (
            <span className="w-3.5" />
          )}
          <GripVertical className="size-3 shrink-0 text-muted opacity-0 group-hover:opacity-100" aria-hidden />
          <span className="size-2 shrink-0 rounded-full" style={{ background: kindColor(n.type) }} />
          {renaming === n.id ? (
            <input
              autoFocus
              defaultValue={n.name ?? ""}
              placeholder={nodeLabel({ type: n.type })}
              aria-label="Layer name"
              onClick={(e) => e.stopPropagation()}
              onBlur={(e) => {
                onRename(n.id, e.target.value);
                setRenaming(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                if (e.key === "Escape") setRenaming(null);
                e.stopPropagation();
              }}
              className="h-6 min-w-0 flex-1 rounded border border-brand bg-surface px-1 text-xs outline-none"
            />
          ) : (
            <span className="min-w-0 flex-1 truncate">{nodeLabel(n)}{n.globalId ? <span className="ml-1 text-[10px] text-brand">global</span> : null}</span>
          )}
          <button
            type="button"
            aria-label={hidden ? "Show on this device" : "Hide on this device"}
            title={hidden ? "Hidden on this device: click to show" : "Hide on this device"}
            onClick={(e) => {
              e.stopPropagation();
              onHidden(n.id, !hidden);
            }}
            className={cn("text-muted hover:text-ink", hidden ? "opacity-100" : "opacity-0 group-hover:opacity-100")}
          >
            {hidden ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
          </button>
        </div>,
      );
      if (container && open && n.children?.length) visit(n.children, depth + 1);
    }
  };
  visit(root, 0);
  return (
    <div className="p-2" data-layers>
      <p className="mb-2 flex items-center gap-1 px-1 text-xs text-muted">
        <DeviceIcon className="size-3.5" /> The eye hides a part on this device. Double-click to rename.
      </p>
      <div role="tree" aria-label="Layers" className="space-y-px">
        {rows}
      </div>
      {root.length === 0 ? <p className="px-1 text-sm text-muted">The page is empty. Add a section from Add.</p> : null}
    </div>
  );
}

export function PagesPanel({ subAccountId, pageId, pages }: { subAccountId: string; pageId: string; pages: { id: string; title: string; slug: string; live: boolean }[] | null }) {
  if (pages === null) return <p className="flex items-center gap-2 p-3 text-sm text-muted"><Loader className="size-4 animate-spin" /> Loading pages…</p>;
  return (
    <div className="space-y-1 p-2">
      {pages.map((p) => (
        <Link key={p.id} href={`/s/${subAccountId}/pages/${p.id}`} aria-current={p.id === pageId ? "page" : undefined} className={cn("block rounded-md px-2 py-1.5 text-sm hover:bg-surface-muted", p.id === pageId && "bg-brand-soft font-medium")}>
          <span className="block truncate text-ink">{p.title}</span>
          <span className="block truncate text-xs text-muted">/{p.slug} · {p.live ? "Live" : "Draft"}</span>
        </Link>
      ))}
      <Link href={`/s/${subAccountId}/pages`} className="mt-2 block px-2 text-xs font-medium text-brand hover:underline">
        All pages and new page
      </Link>
    </div>
  );
}

export type SavedItem = { id: string; name: string; label: string; kind: "global" | "template"; node: PageNode };

export function SavedPanel({ items, onPointerDown, onAdd, onManage }: { items: SavedItem[]; onPointerDown: (item: SavedItem, e: React.PointerEvent) => void; onAdd: (item: SavedItem) => void; onManage: () => void }) {
  const [find, setFind] = useState("");
  const q = find.trim().toLowerCase();
  const shown = useMemo(() => items.filter((i) => !q || i.name.toLowerCase().includes(q)), [items, q]);
  return (
    <div className="space-y-3 p-3">
      <p className="text-xs text-muted">
        <strong className="text-ink">Global</strong> sections stay the same on every page (change one, change all). <strong className="text-ink">Templates</strong> are copied, then edited on their own. Save one from a section&apos;s Advanced tab.
      </p>
      {items.length > 6 ? <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find" aria-label="Find a saved section" className="h-8 w-full rounded-md border border-line bg-surface px-2 text-sm outline-none focus:border-brand" /> : null}
      <div className="space-y-1.5">
        {shown.map((i) => (
          <button
            key={i.id}
            type="button"
            onPointerDown={(e) => onPointerDown(i, e)}
            onClick={() => onAdd(i)}
            className="flex w-full touch-none items-center gap-2 rounded-md border border-line bg-surface px-2 py-2 text-left text-sm select-none hover:border-brand hover:bg-brand-soft"
          >
            {i.kind === "global" ? <Layers className="size-4 shrink-0 text-brand" /> : <LayoutTemplate className="size-4 shrink-0 text-muted" />}
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium text-ink">{i.name}</span>
              <span className="block text-xs text-muted">{i.kind === "global" ? "Global" : "Template"} · {i.label}</span>
            </span>
          </button>
        ))}
      </div>
      {items.length === 0 ? <p className="text-sm text-muted">Nothing saved yet.</p> : null}
      <button type="button" onClick={onManage} className="text-xs font-medium text-brand hover:underline">
        Manage global sections
      </button>
    </div>
  );
}

export function MediaPanel({ onImage, onVideo }: { onImage: (url: string) => void; onVideo: (url: string) => void }) {
  return (
    <div className="space-y-3 p-3">
      <p className="text-xs text-muted">Pick from your Library: an image or video is added after the selected part (or replaces the selected image).</p>
      <div className="flex flex-wrap gap-2">
        <LibraryPicker kind="image" label="Add an image" onPick={(f) => onImage(f.url)} />
        <LibraryPicker kind="video" label="Add a video" onPick={(f) => onVideo(f.url)} />
      </div>
    </div>
  );
}
