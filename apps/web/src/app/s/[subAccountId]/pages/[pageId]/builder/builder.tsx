"use client";

import type { PagePlace, ResolvedSiteChrome } from "@asr/core";
import { FORM_FONTS } from "@asr/core/form-theme";
import { cleanPageTokens, PAGE_TOKEN_COLORS, PAGE_TOKEN_SIZES, type PageTokens } from "@asr/core/page-tokens";
import { AI_SECTION_TYPES, type PageContent, type SectionType, type StoredSection } from "@asr/core/page-schema";
import { nodeLabel, type CatalogItem } from "@asr/core/page-tree/catalog";
import { clearNodeOverride, createFromCatalog, nodeLook, pasteNodeLook, type NodeLook, createNode, duplicateNode, duplicateNodes, findNode, nudgeNodes, insertNode, globalCopies, locateNode, moveNode, newNodeId, nodeFromSection, removeNode, removeNodes, renameNode, sameCopy, sectionFromNode, setNodeCss, setNodeGate, setNodeHidden, TreeOpError, updateNodeProps } from "@asr/core/page-tree/ops";
import { applyPagePopups, pagePopups } from "@asr/core/page-popup-links";
import { treeCss } from "@asr/core/page-tree/style";
import { customCssProblem } from "@asr/core/page-tree/custom-css";
import { DEVICES, type Device, type PageNode } from "@asr/core/page-tree/types";
import { isBlockType, sectionsOf, walkTree } from "@asr/core/page-tree/walk";
import { ArrowLeft, Check, ChevronDown, Code2, Copy, ExternalLink, Eye, FlaskConical, Globe, History, Layers, Loader2, MoreHorizontal, PanelLeft, PanelRight, Redo2, Save, Settings2, Sparkles, Trash2, Undo2 } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";
import type { BookingCalendarData } from "@/components/booking/booking-widget";
import type { PublicFormData } from "@/components/forms/public-form";
import { PageEmbedsProvider, PopupsPanel, sectionHrefs } from "@/components/page-embeds";
import { EditContext, type FieldPath } from "@/components/page/editable";
import { PageRenderer, type PageReviews } from "@/components/page/page-renderer";
import { Button, Input, Label, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { DropdownItem, DropdownMenu, DropdownSeparator } from "@/components/ui/overlay";
import { emptyHistory, isTextTarget, recordChange, redoStep, undoStep } from "@/lib/edit-history";
import { createGlobalSectionAction, duplicatePageAction, newSectionAction, publishPageAction, rewriteSectionAction, setFunnelBookDelayAction, type GlobalSectionItem } from "../../actions";
import { GlobalSectionsDialog } from "../global-sections";
import { PageDetailsDialog, DeletePageDialog } from "../page-dialogs";
import { SectionSettings } from "../section-settings";
import { builderPagesAction, createGlobalNodeAction, deleteSavedAction, pageStampAction, renameSavedAction, saveTemplateAction, saveTreeAction, type GlobalNodeItem, type TemplateItem } from "./actions";
import { Canvas, type CanvasMenuItem, type CanvasApi, type DropIndicator } from "./canvas";
import { SiteChromeFrame } from "./site-chrome-frame";
import { DEVICE_ICONS } from "./fields";
import { RichTextBox } from "./rich-text-box";
import { richOnCanvas, richPatch, richValue } from "./rich-value";
import { Inspector, partLabel, type InspectorTab, type PagePart } from "./inspector";
import { AddPanel, LayersPanel, MediaPanel, PagesPanel, RAIL_TABS, SavedPanel, type RailTab, type SavedItem } from "./left-rail";
import { accepts, dropItem, isWithin, pasteNode, pathTo, type DragItem, type DropTarget } from "./tree-edit";

type SaveState = "saved" | "dirty" | "saving" | "error" | "conflict";
type Tree = PageContent & { version: 2; root: PageNode[] };
/** Whether Alt+↑ / ↓ can move any of several selected parts. */
const canNudge = (root: PageNode[], ids: string[], dir: -1 | 1) => {
  try {
    return nudgeNodes(root, ids, dir) !== null;
  } catch {
    return false;
  }
};
type DragState = { item: DragItem; x: number; y: number; target: DropTarget | null; indicator: DropIndicator | null; layer: { id: string; where: "before" | "after" | "inside" } | null };

const CLIPBOARD_KEY = "asr-builder-clipboard";
/** Copy style's clipboard (a part's look, `nodeLook`), shared by the account's pages in this browser. */
const STYLE_CLIPBOARD_KEY = "asr-builder-style";
function styleClipboard(): NodeLook | null {
  try {
    const v = JSON.parse(localStorage.getItem(STYLE_CLIPBOARD_KEY) ?? "null") as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as NodeLook) : null;
  } catch {
    return null;
  }
}
/** Removes links to global sections from a part and everything in it. */
const clearLinks = (n: PageNode): void => {
  delete n.globalId;
  n.children?.forEach(clearLinks);
};
const DEVICE_LABELS: Record<Device, string> = { desktop: "Desktop", tablet: "Tablet", mobile: "Mobile" };
const REWRITE_CHIPS = ["Make it shorter", "More persuasive", "Friendlier tone", "More professional", "Translate to Hindi"];

function setIn(obj: unknown, path: FieldPath, value: unknown): unknown {
  if (path.length === 0) return value;
  const [head, ...rest] = path;
  if (Array.isArray(obj)) return obj.map((v, i) => (i === head ? setIn(v, rest, value) : v));
  const o = (obj ?? {}) as Record<string, unknown>;
  return { ...o, [head as string]: setIn(o[head as string], rest, value) };
}

function ago(at: number | null, now: number): string {
  if (!at) return "";
  const s = Math.round((now - at) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** The open side panel, kept across the remount after `asr:page-changed` reloads the page (in this tab only). */
const railAfterReload = new Map<string, { rail: RailTab; open: boolean }>();

export function PageBuilder({
  subAccountId,
  pageId,
  initial,
  businessName,
  published,
  liveUrl,
  title,
  slug,
  forms,
  formOptions,
  calendars,
  calendarOptions,
  reviews,
  checkouts = {},
  productOptions = [],
  brandColors = [],
  globals: initialGlobals = [],
  templates: initialTemplates = [],
  globalNodes: initialGlobalNodes = [],
  stamp,
  bookDelay: initialBookDelay = null,
  classicHref,
  siteChrome = null,
  place = null,
}: {
  subAccountId: string;
  pageId: string;
  initial: Tree;
  businessName: string;
  published: { at: string | null; inSync: boolean };
  liveUrl: string;
  title: string;
  slug: string;
  forms: Record<string, PublicFormData>;
  formOptions: { id: string; name: string }[];
  calendars: Record<string, BookingCalendarData>;
  calendarOptions: { id: string; name: string }[];
  reviews: PageReviews;
  checkouts?: Record<string, ReactNode>;
  productOptions?: { id: string; name: string }[];
  brandColors?: string[];
  globals?: GlobalSectionItem[];
  /** Saved sections of kind template (copied onto pages). */
  templates?: TemplateItem[];
  /** Global sections made from the builder's own parts (sections, rows, columns, elements). */
  globalNodes?: GlobalNodeItem[];
  /** The page tree's fingerprint as loaded (treeStamp): saves are refused if the page changed elsewhere since. */
  stamp?: string | null;
  bookDelay?: { funnelId: string; funnelName: string; minutes: number } | null;
  /** The classic (section) editor for this page. */
  classicHref: string;
  /** The website's draft menu and footer when this page is in a website, drawn read-only around the page. */
  siteChrome?: ResolvedSiteChrome | null;
  /** The page's website or funnel (pagePlace): the breadcrumb, the page switcher and the Pages panel start there. */
  place?: PagePlace;
}) {
  const router = useRouter();
  const [content, setContent] = useState<Tree>(initial);
  const latest = useRef(content);
  const root = content.root;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Other parts selected with it (Shift / Ctrl / Cmd + click); `selectedId` is the one the Inspector shows.
  const [alsoIds, setAlsoIds] = useState<string[]>([]);
  // The paragraph or formatted headline being edited in place on the canvas (a click on it once it's selected).
  const [richEdit, setRichEdit] = useState<{ id: string; at?: { x: number; y: number } } | null>(null);
  const [device, setDevice] = useState<Device>("desktop");
  const [zoom, setZoom] = useState<"fit" | number>("fit");
  // After a change made elsewhere reloads the builder (it remounts), the same panel stays open, e.g. the AI chat.
  const [rail, setRail] = useState<RailTab>(() => railAfterReload.get(pageId)?.rail ?? "add");
  const [railOpen, setRailOpen] = useState(() => railAfterReload.get(pageId)?.open ?? true);
  // On a phone the Add panel would cover the page: it starts closed there and opens over the canvas.
  useEffect(() => {
    if (!railAfterReload.has(pageId) && window.matchMedia("(max-width: 639px)").matches) setRailOpen(false);
  }, [pageId]);
  useEffect(() => void railAfterReload.delete(pageId), [pageId]);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("content");
  const [save, setSave] = useState<SaveState>("saved");
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [live, setLive] = useState(published);
  const [globals, setGlobals] = useState(initialGlobals);
  const [templates, setTemplates] = useState(initialTemplates);
  const [globalNodes, setGlobalNodes] = useState(initialGlobalNodes);
  const globalNodesRef = useRef(globalNodes);
  globalNodesRef.current = globalNodes;
  const [bookDelay, setBookDelay] = useState(initialBookDelay);
  const [pages, setPages] = useState<{ id: string; title: string; slug: string; live: boolean }[] | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [details, setDetails] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [manageGlobals, setManageGlobals] = useState(false);
  const [publishing, startPublish] = useTransition();
  const canvas = useRef<CanvasApi>(null);
  const editedGlobals = useRef(new Set<string>());
  /** The page's tree as the server holds it: copies of global sections changed since then were edited here. */
  const savedRoot = useRef(initial.root);
  /** The stored tree's fingerprint as of the last load or save; `force` saves over a change made elsewhere. */
  const baseStamp = useRef(stamp ?? undefined);
  const conflict = useRef(false);
  const force = useRef(false);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(t);
  }, []);

  // ---- Saving ----------------------------------------------------------------------------------------------------
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    // The page changed elsewhere: nothing is saved until the person chooses (the banner).
    if (conflict.current && !force.current) {
      setSave("conflict");
      return false;
    }
    setSave("saving");
    const sent = latest.current;
    // Copies of the builder's own global sections that differ from what was saved (or, new here, from the global
    // section) were edited on this page; the others are brought up to date by the server.
    const edited = new Set(editedGlobals.current);
    for (const c of globalCopies(sent.root)) {
      const before = findNode(savedRoot.current, c.id) ?? globalNodesRef.current.find((g) => g.id === c.globalId)?.node;
      if (before && !sameCopy(c, before)) edited.add(c.globalId!);
    }
    const forced = force.current;
    force.current = false;
    const res = await saveTreeAction(subAccountId, pageId, sent, [...edited], { base: baseStamp.current, force: forced });
    if (!res.ok) {
      setSave("error");
      toast.error(res.error);
      return false;
    }
    if (res.data.conflict) {
      conflict.current = true;
      setSave("conflict");
      return false;
    }
    conflict.current = false;
    if (res.data.stamp) baseStamp.current = res.data.stamp;
    setSave((s) => (s === "saving" ? "saved" : s));
    setSavedAt(Date.now());
    // Global sections someone changed on another page came back current: show them (unless edited since, when the next
    // save compares against what was sent, so the stale copies aren't taken for edits).
    if (res.data.root && latest.current === sent) {
      const next = { ...sent, root: res.data.root, sections: sectionsOf(res.data.root) };
      latest.current = next;
      setContent(next);
      savedRoot.current = res.data.root;
    } else savedRoot.current = sent.root;
    return true;
  }, [subAccountId, pageId]);

  /** Shows the page as stored now (the builder reloads with it); changes made here since the last save are dropped. */
  const reloadLatest = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    conflict.current = false;
    setSave("saved");
    router.refresh();
  }, [router]);
  /** Saves this version over the change made elsewhere. */
  const keepMine = useCallback(() => {
    force.current = true;
    conflict.current = false;
    void flush();
  }, [flush]);
  /** Asks for the stored tree's fingerprint again after a change made on the server for this page (Make global). */
  const restamp = useCallback(async () => {
    const res = await pageStampAction(subAccountId, pageId);
    if (res.ok && res.data) baseStamp.current = res.data;
  }, [subAccountId, pageId]);

  // Something else changed this page and says so (e.g. the AI chat): show it, unless there are changes here to save.
  useEffect(() => {
    const onChanged = (e: Event) => {
      if ((e as CustomEvent<{ pageId?: string }>).detail?.pageId !== pageId) return;
      if (save === "saved") {
        railAfterReload.set(pageId, { rail, open: railOpen });
        router.refresh();
      } else conflict.current = true;
    };
    window.addEventListener("asr:page-changed", onChanged);
    return () => window.removeEventListener("asr:page-changed", onChanged);
  }, [pageId, save, router, rail, railOpen]);

  const apply = useCallback(
    (next: Tree) => {
      latest.current = next;
      setContent(next);
      setSave("dirty");
      setLive((l) => ({ ...l, inSync: false }));
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), 900);
    },
    [flush],
  );

  useEffect(() => {
    const onLeave = (e: BeforeUnloadEvent) => {
      if (save === "dirty" || save === "saving" || save === "conflict") e.preventDefault();
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, [save]);

  // ---- Changes and history (100 steps; typing in one field is one step) ------------------------------------------
  const history = useRef(emptyHistory<Tree>());
  const [, setHistoryTick] = useState(0);
  const changeContent = useCallback(
    (next: Tree, key: string | null) => {
      history.current = recordChange(history.current, latest.current, key, Date.now());
      setHistoryTick((t) => t + 1);
      apply(next);
    },
    [apply],
  );
  /** Applies a change to the tree; a refused change (a part that can't go there) shows why. */
  const change = useCallback(
    (fn: (root: PageNode[]) => PageNode[], key: string | null, touched?: string | readonly string[]) => {
      try {
        const nextRoot = fn(latest.current.root);
        for (const t of typeof touched === "string" ? [touched] : (touched ?? [])) {
          const n = findNode(nextRoot, t) ?? findNode(latest.current.root, t);
          if (n?.globalId) editedGlobals.current.add(n.globalId);
        }
        changeContent({ ...latest.current, root: nextRoot, sections: sectionsOf(nextRoot) }, key);
        return nextRoot;
      } catch (e) {
        toast.error(e instanceof TreeOpError ? e.message : "That change couldn't be made.");
        return null;
      }
    },
    [changeContent],
  );
  const step = useCallback(
    (dir: "undo" | "redo") => {
      const res = (dir === "undo" ? undoStep : redoStep)(history.current, latest.current);
      if (!res) return;
      history.current = res.history;
      setHistoryTick((t) => t + 1);
      for (const s of res.value.sections) if (s.globalId) editedGlobals.current.add(s.globalId);
      apply(res.value);
      if (selectedId && !findNode(res.value.root, selectedId)) setSelectedId(null);
      setAlsoIds((ids) => ids.filter((id) => findNode(res.value.root, id)));
    },
    [apply, selectedId],
  );

  // ---- Node actions ------------------------------------------------------------------------------------------------
  const select = useCallback((id: string | null) => {
    setSelectedId(id);
    setAlsoIds([]);
    setRichEdit((cur) => (cur?.id === id ? cur : null));
    if (id) setInspectorOpen(true);
  }, []);
  /** Shift / Ctrl / Cmd + click: adds a part to the selection, or takes it out (docs/FUNNELS.md "Selecting several parts"). */
  const toggleSelect = useCallback(
    (id: string) => {
      setRichEdit(null);
      if (!selectedId) return select(id);
      if (id === selectedId) {
        // Out of the selection: the part selected before it is the one the Inspector shows.
        if (!alsoIds.length) return;
        setSelectedId(alsoIds[alsoIds.length - 1]!);
        setAlsoIds(alsoIds.slice(0, -1));
      } else if (alsoIds.includes(id)) setAlsoIds(alsoIds.filter((x) => x !== id));
      else {
        setAlsoIds([...alsoIds, selectedId]);
        setSelectedId(id);
      }
    },
    [selectedId, alsoIds, select],
  );
  /** The parts an action on `id` applies to: the whole selection when `id` is one of several selected, else just it. */
  const groupFor = useCallback(
    (id: string) => (alsoIds.length && (id === selectedId || alsoIds.includes(id)) ? [...alsoIds, selectedId!] : [id]),
    [alsoIds, selectedId],
  );
  /** What dragging a part moves: it, or the whole selection when it's one of several selected parts. */
  const moveItem = (n: PageNode): DragItem => {
    const ids = groupFor(n.id);
    return ids.length > 1 ? { kind: "move", id: n.id, type: n.type, label: `${ids.length} parts`, ids } : { kind: "move", id: n.id, type: n.type, label: nodeLabel(n) };
  };
  const removeSelected = useCallback(
    (id: string) => {
      const ids = groupFor(id);
      if (ids.length > 1) {
        if (change((r) => removeNodes(r, ids), null, ids)) select(null);
        return;
      }
      const found = locateNode(latest.current.root, id);
      if (!found) return;
      if (change((r) => removeNode(r, id), null)) select(found.parent?.id ?? null);
    },
    [change, select, groupFor],
  );
  const duplicate = useCallback(
    (id: string) => {
      const ids = groupFor(id);
      if (ids.length > 1) {
        const made: string[] = [];
        change((r) => {
          const res = duplicateNodes(r, ids);
          made.push(...Object.values(res.ids));
          return res.root;
        }, null);
        // The copies become the selection.
        if (made.length) {
          select(made[made.length - 1]!);
          setAlsoIds(made.slice(0, -1));
        }
        return;
      }
      let newId: string | null = null;
      change((r) => {
        const res = duplicateNode(r, id);
        newId = res.id;
        return res.root;
      }, null);
      if (newId) select(newId);
    },
    [change, select, groupFor],
  );
  /** Hides (or shows) the selected parts on the device being edited. */
  const hideParts = useCallback(
    (ids: readonly string[], hidden: boolean) => change((r) => ids.reduce((acc, id) => setNodeHidden(acc, id, device, hidden), r), null, ids),
    [change, device],
  );
  /** Adds a tab to Tabs, or an item to an Accordion, at the end, and selects it. */
  const addPanel = useCallback(
    (groupId: string) => {
      const group = findNode(latest.current.root, groupId);
      const n = group?.children?.length ?? 0;
      const panel =
        group?.type === "accordion"
          ? createNode({ type: "accordion_item", props: { title: `Item ${n + 1}` }, children: [] })
          : createNode({ type: "tab", props: { label: `Tab ${n + 1}`, style: { padding: [20, 0, 0, 0] } }, children: [] });
      if (change((r) => insertNode(r, { parentId: groupId, node: panel }).root, null, groupId)) select(panel.id);
    },
    [change, select],
  );
  const insertNear = useCallback(
    (node: PageNode, opts: { keepGlobal?: boolean } = {}) => {
      let newId: string | null = null;
      change((r) => {
        const res = pasteNode(r, node, selectedId, opts);
        newId = res.id;
        return res.root;
      }, null);
      if (newId) {
        select(newId);
        requestAnimationFrame(() => canvas.current?.scrollTo(newId!));
      }
    },
    [change, select, selectedId],
  );
  const copySelected = useCallback(() => {
    const n = selectedId ? findNode(latest.current.root, selectedId) : null;
    if (!n) return false;
    try {
      localStorage.setItem(CLIPBOARD_KEY, JSON.stringify(n));
    } catch {
      return false;
    }
    toast.success(`${nodeLabel(n)} copied. Paste it here or on another page.`);
    return true;
  }, [selectedId]);
  const paste = useCallback(() => {
    let node: PageNode | null = null;
    try {
      node = JSON.parse(localStorage.getItem(CLIPBOARD_KEY) ?? "null") as PageNode | null;
    } catch {
      node = null;
    }
    if (!node || typeof node.type !== "string") return false;
    insertNear(node);
    return true;
  }, [insertNear]);

  const copyStyle = useCallback((id: string) => {
    const n = findNode(latest.current.root, id);
    if (!n) return false;
    try {
      localStorage.setItem(STYLE_CLIPBOARD_KEY, JSON.stringify(nodeLook(n)));
    } catch {
      return false;
    }
    toast.success(`${nodeLabel(n)}'s style copied. Paste it on another part with Ctrl+Alt+V.`);
    return true;
  }, []);
  const pasteStyle = useCallback(
    (id: string) => {
      const look = styleClipboard();
      if (!look) return false;
      const ids = groupFor(id);
      change((r) => ids.reduce((acc, x) => pasteNodeLook(acc, x, look), r), null, ids);
      return true;
    },
    [change, groupFor],
  );
  // Moves a part one place up or down among its neighbours (Alt+↑ / Alt+↓, the right-click menu); with several
  // selected, each of them (selected neighbours as a block).
  const moveBy = useCallback(
    (id: string, dir: -1 | 1) => {
      const group = groupFor(id);
      if (group.length > 1) {
        if (!canNudge(latest.current.root, group, dir)) return false;
        if (!change((r) => nudgeNodes(r, group, dir) ?? r, null, group)) return false;
        requestAnimationFrame(() => canvas.current?.scrollTo(id));
        return true;
      }
      const found = locateNode(latest.current.root, id);
      if (!found) return false;
      const index = found.index + dir;
      if (index < 0 || index >= found.siblings.length) return false;
      if (!change((r) => moveNode(r, id, { parentId: found.parent?.id ?? null, index }), null, id)) return false;
      requestAnimationFrame(() => canvas.current?.scrollTo(id));
      return true;
    },
    [change, groupFor],
  );
  /**
   * The arrow keys (docs/FUNNELS.md "Page builder"): ↑ / ↓ select the part before or after the selected one, ← the part
   * around it, → the first part inside it; Shift+↑ / ↓ add the next part to the selection.
   */
  const selectNext = useCallback(
    (key: string, extend: boolean) => {
      if (!selectedId) return false;
      const found = locateNode(latest.current.root, selectedId);
      if (!found) return false;
      const to = key === "arrowleft" ? found.parent?.id : key === "arrowright" ? found.node.children?.[0]?.id : found.siblings[found.index + (key === "arrowup" ? -1 : 1)]?.id;
      if (!to) return false;
      if (extend) {
        setRichEdit(null);
        setAlsoIds([...alsoIds, selectedId].filter((x) => x !== to));
        setSelectedId(to);
      } else select(to);
      canvas.current?.scrollTo(to);
      return true;
    },
    [selectedId, alsoIds, select],
  );
  // Edits a paragraph or headline in place on the canvas (`at`: where it was clicked, for the cursor).
  const editText = useCallback((id: string, at?: { x: number; y: number }) => {
    const n = findNode(latest.current.root, id);
    if (!n || !richOnCanvas(n)) return false;
    // A headline typed into as plain words saves them on blur: before it's swapped for the rich text box.
    const active = canvas.current?.frameWindow()?.document.activeElement;
    if (active && "blur" in active && typeof active.blur === "function") active.blur();
    select(id);
    setRichEdit({ id, at });
    return true;
  }, [select]);

  // ---- Keyboard ----------------------------------------------------------------------------------------------------
  const onKey = useCallback(
    (e: KeyboardEvent) => {
      if (isTextTarget(e.target)) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      // Enter on a focused button, link or menu item is that control's own.
      const onControl = !!(e.target as Element | null)?.closest?.("button, a[href], select, summary, [role=menuitem]");
      if (mod && e.altKey && e.code === "KeyC" && selectedId) {
        if (!copyStyle(selectedId)) return;
      } else if (mod && e.altKey && e.code === "KeyV" && selectedId) {
        if (!pasteStyle(selectedId)) return;
      } else if (e.altKey && !mod && (k === "arrowup" || k === "arrowdown") && selectedId) {
        if (!moveBy(selectedId, k === "arrowup" ? -1 : 1)) return;
      } else if (!mod && !e.altKey && (k === "arrowup" || k === "arrowdown" || (!e.shiftKey && (k === "arrowleft" || k === "arrowright"))) && selectedId) {
        // Not where the arrows are the control's own (radios, tabs, menus, sliders).
        if ((e.target as Element | null)?.closest?.("[role=radio], [role=tab], [role=menuitem], [role=slider], [role=option], [role=listbox]")) return;
        if (!selectNext(k, e.shiftKey)) return;
      } else if (k === "enter" && !mod && !e.shiftKey && !onControl && selectedId) {
        if (!editText(selectedId)) return;
      } else if (mod && k === "z" && !e.shiftKey) step("undo");
      else if (mod && ((k === "z" && e.shiftKey) || k === "y")) step("redo");
      else if (mod && k === "s") void flush();
      else if (mod && k === "d" && selectedId) duplicate(selectedId);
      else if (mod && k === "c" && selectedId && !(e.target as Node | null)?.ownerDocument?.getSelection()?.toString()) {
        if (!copySelected()) return;
      } else if (mod && k === "v") {
        if (!paste()) return;
      } else if ((k === "delete" || k === "backspace") && selectedId && !mod) removeSelected(selectedId);
      // With several parts selected, Esc clears the selection; with one, it selects the part around it.
      else if (k === "escape" && alsoIds.length) select(null);
      else if (k === "escape" && selectedId) select(locateNode(latest.current.root, selectedId)?.parent?.id ?? null);
      else return;
      e.preventDefault();
    },
    [step, flush, selectedId, alsoIds, duplicate, copySelected, paste, removeSelected, select, copyStyle, pasteStyle, editText, moveBy, selectNext],
  );
  useEffect(() => {
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onKey]);

  // ---- Drag and drop (library, Saved, Layers, the canvas) ------------------------------------------------------------
  const dragRef = useRef<{ item: DragItem; startX: number; startY: number; active: boolean; target: DropTarget | null } | null>(null);
  const layerTarget = (x: number, y: number, item: DragItem): DragState["layer"] & { target: DropTarget } | null => {
    const row = document.elementsFromPoint(x, y).find((el) => el instanceof HTMLElement && el.dataset.layerId) as HTMLElement | undefined;
    if (!row) return null;
    const r = latest.current.root;
    const found = locateNode(r, row.dataset.layerId!);
    if (!found) return null;
    const type = item.kind === "node" ? item.node.type : item.type;
    const moving = item.kind === "move" ? item.id : null;
    const rect = row.getBoundingClientRect();
    const rel = (y - rect.top) / rect.height;
    const n = found.node;
    if (n.children && accepts(n.type, type) && (rel > 0.25 && rel < 0.75) && !(moving && isWithin(r, n.id, moving))) {
      return { id: n.id, where: "inside", target: { parentId: n.id, index: n.children.length } };
    }
    if (!accepts(found.parent?.type ?? null, type) || (moving && found.parent && isWithin(r, found.parent.id, moving))) return null;
    const before = rel < 0.5;
    return { id: n.id, where: before ? "before" : "after", target: { parentId: found.parent?.id ?? null, index: found.index + (before ? 0 : 1) } };
  };
  const startDrag = useCallback(
    (item: DragItem, start: { clientX: number; clientY: number }, fromFrame: boolean) => {
      const toParent = (x: number, y: number) => (fromFrame || false ? canvas.current!.toParent(x, y) : { x, y });
      const p = toParent(start.clientX, start.clientY);
      dragRef.current = { item, startX: p.x, startY: p.y, active: false, target: null };
      const frameWin = canvas.current?.frameWindow() ?? null;
      const move = (ev: PointerEvent, inFrame: boolean) => {
        const d = dragRef.current;
        if (!d) return;
        const pt = inFrame ? canvas.current!.toParent(ev.clientX, ev.clientY) : { x: ev.clientX, y: ev.clientY };
        if (!d.active) {
          if (Math.hypot(pt.x - d.startX, pt.y - d.startY) < 5) return;
          d.active = true;
        }
        ev.preventDefault();
        const layer = layerTarget(pt.x, pt.y, d.item);
        if (layer) {
          d.target = layer.target;
          setDrag({ item: d.item, x: pt.x, y: pt.y, target: layer.target, indicator: null, layer: { id: layer.id, where: layer.where } });
          return;
        }
        const res = canvas.current?.dropAt(pt.x, pt.y, d.item) ?? null;
        const hit = res && res !== "outside" ? res : null;
        d.target = hit?.target ?? null;
        setDrag({ item: d.item, x: pt.x, y: pt.y, target: d.target, indicator: hit?.indicator ?? null, layer: null });
      };
      const onParentMove = (ev: PointerEvent) => move(ev, false);
      const onFrameMove = (ev: PointerEvent) => move(ev, true);
      const end = (commit: boolean) => {
        window.removeEventListener("pointermove", onParentMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("keydown", onEsc, true);
        frameWin?.removeEventListener("pointermove", onFrameMove);
        frameWin?.removeEventListener("pointerup", onUp);
        frameWin?.removeEventListener("pointercancel", onCancel);
        const d = dragRef.current;
        dragRef.current = null;
        setDrag(null);
        if (!commit || !d?.active || !d.target) return;
        let newId: string | null = null;
        const target = d.target;
        const group = d.item.kind === "move" && d.item.ids && d.item.ids.length > 1 ? d.item.ids : null;
        change((r) => {
          const res = dropItem(r, d.item, target);
          if (!res) return r;
          newId = res.id;
          return res.root;
        }, null, d.item.kind === "move" ? (group ?? d.item.id) : undefined);
        // Several parts moved together stay selected.
        if (newId && !group) select(newId);
      };
      const onUp = () => end(true);
      const onCancel = () => end(false);
      const onEsc = (ev: KeyboardEvent) => {
        if (ev.key === "Escape") {
          ev.stopPropagation();
          end(false);
        }
      };
      window.addEventListener("pointermove", onParentMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("keydown", onEsc, true);
      frameWin?.addEventListener("pointermove", onFrameMove);
      frameWin?.addEventListener("pointerup", onUp);
      frameWin?.addEventListener("pointercancel", onCancel);
    },
    // layerTarget reads only refs and the DOM.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [change, select],
  );

  // ---- Saved sections ------------------------------------------------------------------------------------------------
  const savedItems: SavedItem[] = useMemo(
    () => [
      ...globals.map((g) => ({ id: g.id, name: g.name, label: g.label, kind: "global" as const, node: nodeFromSection({ ...(g.section as StoredSection), id: newNodeId(), globalId: g.id }) })),
      ...globalNodes.map((g) => ({ id: g.id, name: g.name, label: g.label, kind: "global" as const, node: { ...createNode(g.node, { freshIds: true }), globalId: g.id } })),
      ...templates.map((t) => ({ id: t.id, name: t.name, label: t.label, kind: "template" as const, node: t.node })),
    ],
    [globals, globalNodes, templates],
  );
  const setGlobalId = (id: string, globalId: string | null) =>
    change(
      (r) => {
        const next = structuredClone(r);
        const n = findNode(next, id);
        if (n) {
          if (globalId) n.globalId = globalId;
          else delete n.globalId;
        }
        return next;
      },
      null,
    );
  const renameSaved = async (item: SavedItem, name: string) => {
    const res = await renameSavedAction(subAccountId, item.kind, item.id, name);
    if (!res.ok) {
      toast.error(res.error);
      return false;
    }
    if (item.kind === "global") {
      setGlobals((list) => list.map((g) => (g.id === item.id ? { ...g, name } : g)));
      setGlobalNodes((list) => list.map((g) => (g.id === item.id ? { ...g, name } : g)));
    }
    else setTemplates((list) => list.map((t) => (t.id === item.id ? { ...t, name } : t)).sort((a, b) => a.name.localeCompare(b.name)));
    return true;
  };
  const deleteSaved = async (item: SavedItem) => {
    const res = await deleteSavedAction(subAccountId, item.kind, item.id);
    if (!res.ok) {
      toast.error(res.error);
      return false;
    }
    if (item.kind === "template") {
      setTemplates((list) => list.filter((t) => t.id !== item.id));
      toast.success(`Deleted "${item.name}".`);
      return true;
    }
    setGlobals((list) => list.filter((g) => g.id !== item.id));
    setGlobalNodes((list) => list.filter((g) => g.id !== item.id));
    await restamp();
    // This page's copies are its own now (the server did the same to the saved draft).
    change(
      (r) => {
        const next = structuredClone(r);
        const unlink = (nodes: PageNode[]) =>
          nodes.forEach((n) => {
            if (n.globalId === item.id) delete n.globalId;
            if (n.children) unlink(n.children);
          });
        unlink(next);
        return next;
      },
      null,
    );
    toast.success(res.data ? `Deleted "${item.name}". ${res.data === 1 ? "The page" : `${res.data} pages`} using it keep their copy.` : `Deleted "${item.name}".`);
    return true;
  };
  const saveFor = (node: PageNode) => ({
    onTemplate: async (name: string) => {
      const res = await saveTemplateAction(subAccountId, name, node);
      if (!res.ok) {
        toast.error(res.error);
        return false;
      }
      setTemplates((list) => [...list, res.data].sort((a, b) => a.name.localeCompare(b.name)));
      toast.success(`Saved "${res.data.name}". Add it to any page from Saved.`);
      return true;
    },
    onGlobal: async (name: string) => {
      // The page must be saved with this part first: the global section is made from the saved page.
      if (!(await flush())) return false;
      if (!isBlockType(node.type)) {
        const res = await createGlobalNodeAction(subAccountId, pageId, node.id, name);
        if (!res.ok) {
          toast.error(res.error);
          return false;
        }
        await restamp();
        const saved = findNode(latest.current.root, node.id) ?? node;
        setGlobalNodes((list) => [...list, { id: res.data, name, label: nodeLabel(saved), node: saved, pageCount: 1 }]);
        // Inner links went into this one on the server; the copy's own is set here.
        change(
          (r) => {
            const next = structuredClone(r);
            const n = findNode(next, node.id);
            if (n) {
              n.children?.forEach((c) => clearLinks(c));
              n.globalId = res.data;
            }
            return next;
          },
          null,
        );
        toast.success(`"${name}" is a global section now. Add it to other pages from Saved.`);
        return true;
      }
      const res = await createGlobalSectionAction(subAccountId, pageId, node.id, name);
      if (!res.ok) {
        toast.error(res.error);
        return false;
      }
      await restamp();
      const { id: _id, globalId: _g, hideOn: _h, ...section } = sectionFromNode(node) as StoredSection;
      setGlobals((list) => [...list, { id: res.data, name, label: nodeLabel(node), section: section as GlobalSectionItem["section"], pageCount: 1 }]);
      setGlobalId(node.id, res.data);
      toast.success(`"${name}" is a global section now.`);
      return true;
    },
    onDetach: () => setGlobalId(node.id, null),
    inGlobal: (() => {
      const outer = locateNode(root, node.id)?.ancestors.find((a) => a.globalId);
      if (!outer) return null;
      return [...globalNodes, ...globals].find((g) => g.id === outer.globalId)?.name ?? outer.name ?? nodeLabel(outer);
    })(),
  });

  // ---- Inline text on the canvas (headlines, buttons, blocks' text) ----------------------------------------------------
  const editApi = useMemo(
    () => ({
      update: (nodeId: string, path: FieldPath, value: unknown) => {
        const n = findNode(latest.current.root, nodeId);
        if (!n) return;
        change((r) => updateNodeProps(r, nodeId, setIn(n.props, path, value) as Record<string, unknown>, { replace: true }), `${nodeId}:${path.join(".")}`, nodeId);
      },
    }),
    [change],
  );

  const publish = (on: boolean) =>
    startPublish(async () => {
      if (save !== "saved" && !(await flush())) return;
      const res = await publishPageAction(subAccountId, pageId, on);
      if (!res.ok) return void toast.error(res.error);
      setLive({ at: on ? new Date().toISOString() : null, inSync: on });
      toast.success(on ? "Your page is live." : "Page unpublished.");
    });
  const openPreview = (e: React.MouseEvent) => {
    if (save === "saved") return;
    e.preventDefault();
    const tab = window.open("about:blank", "_blank");
    void flush().then(() => {
      if (tab) tab.location.href = `/preview/${subAccountId}/${pageId}`;
    });
  };
  const loadPages = () => {
    if (pages !== null) return;
    void builderPagesAction(subAccountId).then((res) => (res.ok ? setPages(res.data) : toast.error(res.error)));
  };
  useEffect(() => {
    if (rail === "pages") loadPages();
    // loadPages only loads once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rail]);

  const selected = selectedId ? findNode(root, selectedId) : null;
  // On the canvas, the part being edited in place is drawn as the same rich text box as the Inspector's.
  const treeEditor = useMemo(
    () => ({
      editor: {
        richText: (node: PageNode) =>
          node.id === richEdit?.id && richOnCanvas(node) ? (
            <RichTextBox
              canvas
              at={richEdit.at}
              inline={node.type === "heading"}
              label={node.type === "heading" ? "Headline text" : "Paragraph text"}
              swatches={brandColors}
              value={richValue(node)}
              onChange={(html) => {
                const { patch, key } = richPatch(node, html);
                change((r) => updateNodeProps(r, node.id, patch), `${node.id}:desktop:${key}`, node.id);
              }}
              onDone={() => setRichEdit(null)}
            />
          ) : null,
      },
    }),
    [richEdit, brandColors, change],
  );
  const askAi = (id: string) => {
    select(id);
    setRail("ai");
    setRailOpen(true);
    window.dispatchEvent(new CustomEvent("asr:page-ai", { detail: { subAccountId, pageId, nodeId: id } }));
  };
  const canUndo = history.current.past.length > 0;
  const canRedo = history.current.future.length > 0;
  const css = useMemo(() => treeCss(root, { showHidden: true }), [root]);
  // The page's parts, for a button's "Show or hide parts" (docs/FUNNELS.md "Show and hide on click").
  const parts = useMemo(() => {
    const out: PagePart[] = [];
    walkTree(root, (n, _parent, depth) => void out.push({ id: n.id, label: partLabel(n), depth, hidden: !!(n.hidden?.desktop || n.hidden?.tablet || n.hidden?.mobile) }));
    return out;
  }, [root]);

  const theme = content.theme;
  const setTheme = (patch: Partial<PageContent["theme"]>, key: string) => changeContent({ ...latest.current, theme: { ...latest.current.theme, ...patch } }, `theme.${key}`);

  // "Create in place" (forms, calendars, order forms, pop-ups made from the editor; docs/FUNNELS.md): the server changes
  // the saved page, so pending edits are saved first, and the page reloads afterwards.
  const saveFirst = async () => save === "saved" || (await flush());
  const popups = pagePopups(content);
  const blockList = content.sections.map((s) => ({ id: s.id, type: s.type }));
  const placeHref = place ? `/s/${subAccountId}/${place.kind === "funnel" ? "funnels" : "websites"}/${place.id}` : `/s/${subAccountId}/pages`;

  /** The right-click menu of a part, on the canvas and in Layers. */
  const partMenu = (id: string): CanvasMenuItem[] => {
    const group = groupFor(id);
    if (group.length > 1) {
      const count = `${group.length} parts`;
      return [
        { label: `Duplicate ${count}`, shortcut: "Ctrl+D", run: () => duplicate(id) },
        { label: `Paste style onto ${count}`, shortcut: "Ctrl+Alt+V", run: () => pasteStyle(id), disabled: !styleClipboard() },
        { label: `Hide ${count} on ${DEVICE_LABELS[device].toLowerCase()}`, run: () => hideParts(group, true) },
        { label: `Move ${count} up`, shortcut: "Alt+↑", run: () => moveBy(id, -1), disabled: !canNudge(latest.current.root, group, -1) },
        { label: `Move ${count} down`, shortcut: "Alt+↓", run: () => moveBy(id, 1), disabled: !canNudge(latest.current.root, group, 1) },
        { label: "Select only this part", run: () => select(id) },
        { label: `Delete ${count}`, shortcut: "Del", run: () => removeSelected(id), danger: true },
      ];
    }
    const n = findNode(latest.current.root, id);
    const items: CanvasMenuItem[] = [];
    if (n && richOnCanvas(n)) items.push({ label: "Edit text", shortcut: "Enter", run: () => editText(id) });
    items.push(
      { label: "Copy", shortcut: "Ctrl+C", run: () => copySelected() },
      { label: "Paste", shortcut: "Ctrl+V", run: () => paste() },
      { label: "Duplicate", shortcut: "Ctrl+D", run: () => duplicate(id) },
      { label: "Copy style", shortcut: "Ctrl+Alt+C", run: () => copyStyle(id) },
      { label: "Paste style", shortcut: "Ctrl+Alt+V", run: () => pasteStyle(id), disabled: !styleClipboard() },
    );
    const at = locateNode(latest.current.root, id);
    if (at) {
      items.push(
        { label: "Move up", shortcut: "Alt+↑", run: () => moveBy(id, -1), disabled: at.index === 0 },
        { label: "Move down", shortcut: "Alt+↓", run: () => moveBy(id, 1), disabled: at.index === at.siblings.length - 1 },
      );
    }
    const parent = at?.parent;
    if (parent) items.push({ label: "Select the part around it", run: () => select(parent.id) });
    items.push({ label: "Ask AI", run: () => askAi(id) }, { label: "Delete", shortcut: "Del", run: () => removeSelected(id), danger: true });
    return items;
  };

  return (
    <PageEmbedsProvider subAccountId={subAccountId} pageId={pageId} saveFirst={saveFirst} popups={popups} sections={blockList}>
    <div className="fixed inset-0 z-40 flex flex-col bg-canvas text-ink" data-page-builder>
      {/* Top bar */}
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-surface px-2">
        <Link href={placeHref} className="inline-flex size-8 items-center justify-center rounded-md text-muted hover:bg-surface-muted hover:text-ink" aria-label={place ? `Back to ${place.name}` : "Back to pages"}>
          <ArrowLeft className="size-4" />
        </Link>
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1 text-sm">
          {place ? (
            <>
              <Link href={`/s/${subAccountId}/${place.kind === "funnel" ? "funnels" : "websites"}`} className="hidden text-muted hover:text-ink lg:inline">{place.kind === "funnel" ? "Funnels" : "Websites"}</Link>
              <span className="hidden text-muted lg:inline">›</span>
              <Link href={placeHref} className="hidden max-w-40 truncate text-muted hover:text-ink sm:inline">{place.name}</Link>
              <span className="hidden text-muted sm:inline">›</span>
            </>
          ) : (
            <>
              <Link href={`/s/${subAccountId}/pages`} className="hidden text-muted hover:text-ink sm:inline">Pages</Link>
              <span className="hidden text-muted sm:inline">/</span>
            </>
          )}
          <DropdownMenu
            trigger={
              <button type="button" onPointerDown={place ? undefined : loadPages} className="inline-flex min-w-0 items-center gap-1 rounded-md px-1.5 py-1 font-medium hover:bg-surface-muted" aria-label={place?.kind === "funnel" ? "Switch step" : "Switch page"}>
                <span className="truncate">{place?.kind === "funnel" ? place.step : title}</span>
                <ChevronDown className="size-3.5 shrink-0 text-muted" />
              </button>
            }
          >
            {place ? (
              <>
                {place.pages.map((p) => (
                  <DropdownItem key={p.id} asChild>
                    <Link href={`/s/${subAccountId}/pages/${p.id}`}>{p.id === pageId ? <Check /> : <span className="size-4" />} {p.title}</Link>
                  </DropdownItem>
                ))}
                <DropdownSeparator />
                <DropdownItem asChild>
                  <Link href={`/s/${subAccountId}/pages`}><span className="size-4" /> All pages</Link>
                </DropdownItem>
              </>
            ) : pages === null ? (
              <p className="flex items-center gap-2 px-2 py-1.5 text-sm text-muted"><Loader2 className="size-4 animate-spin" /> Loading…</p>
            ) : (
              pages.map((p) => (
                <DropdownItem key={p.id} asChild>
                  <Link href={`/s/${subAccountId}/pages/${p.id}`}>{p.id === pageId ? <Check /> : <span className="size-4" />} {p.title}</Link>
                </DropdownItem>
              ))
            )}
          </DropdownMenu>
        </nav>
        <div className="mx-auto flex items-center gap-1">
          <div role="radiogroup" aria-label="Device" className="hidden rounded-md border border-line p-0.5 sm:flex">
            {DEVICES.map((d) => {
              const Icon = DEVICE_ICONS[d];
              return (
                <button key={d} type="button" role="radio" aria-checked={device === d} title={DEVICE_LABELS[d]} aria-label={DEVICE_LABELS[d]} onClick={() => setDevice(d)} className={cn("inline-flex h-7 w-8 items-center justify-center rounded text-muted hover:text-ink", device === d && "bg-brand-soft text-brand")}>
                  <Icon className="size-4" />
                </button>
              );
            })}
          </div>
          <select aria-label="Zoom" value={String(zoom)} onChange={(e) => setZoom(e.target.value === "fit" ? "fit" : Number(e.target.value))} className="hidden h-8 rounded-md border border-line bg-surface px-1 text-xs md:block">
            <option value="fit">Fit</option>
            <option value="0.5">50%</option>
            <option value="0.75">75%</option>
            <option value="1">100%</option>
            <option value="1.25">125%</option>
          </select>
          <div className="ml-1 hidden items-center sm:flex">
            <IconButton label="Undo" hint="Undo (Ctrl+Z)" disabled={!canUndo} onClick={() => step("undo")}><Undo2 /></IconButton>
            <IconButton label="Redo" hint="Redo (Ctrl+Shift+Z)" disabled={!canRedo} onClick={() => step("redo")}><Redo2 /></IconButton>
          </div>
          <SaveStatus state={save} at={ago(savedAt, now)} />
        </div>
        <div className="flex items-center gap-1">
          <IconButton label={inspectorOpen ? "Hide settings" : "Show settings"} onClick={() => setInspectorOpen((o) => !o)}><PanelRight /></IconButton>
          <Link href={`/s/${subAccountId}/pages/${pageId}/history`} className="hidden h-8 items-center gap-1 rounded-md px-2 text-sm text-muted hover:bg-surface-muted hover:text-ink lg:inline-flex">
            <History className="size-4" /> History
          </Link>
          <a href={`/preview/${subAccountId}/${pageId}`} target="_blank" rel="noreferrer" onClick={openPreview} className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-sm text-muted hover:bg-surface-muted hover:text-ink">
            <Eye className="size-4" /> <span className="hidden md:inline">Preview</span>
          </a>
          <Button size="sm" variant="secondary" onClick={() => void flush()} disabled={save === "saving"} className="hidden sm:inline-flex">
            <Save /> Save
          </Button>
          <Button size="sm" onClick={() => publish(true)} disabled={publishing || (live.at !== null && live.inSync && save === "saved")}>
            {publishing ? <Loader2 className="animate-spin" /> : <Globe />}
            {live.at ? (live.inSync && save === "saved" ? "Live" : "Update live") : "Publish"}
          </Button>
          <DropdownMenu trigger={<Button size="sm" variant="secondary" aria-label="More"><MoreHorizontal /></Button>}>
            <DropdownItem onSelect={() => setDetails(true)}><Settings2 /> Page details & SEO</DropdownItem>
            {live.at ? (
              <DropdownItem asChild>
                <a href={liveUrl} target="_blank" rel="noreferrer"><ExternalLink /> View live page</a>
              </DropdownItem>
            ) : null}
            <DropdownItem asChild><Link href={`/s/${subAccountId}/pages/${pageId}/tracking`}><Code2 /> Tracking code</Link></DropdownItem>
            <DropdownItem asChild><Link href={`/s/${subAccountId}/pages/${pageId}/history`}><History /> Version history</Link></DropdownItem>
            <DropdownItem asChild><Link href={`/s/${subAccountId}/pages/${pageId}/split-test`}><FlaskConical /> A/B test</Link></DropdownItem>
            <DropdownItem
              onSelect={async () => {
                if ((save === "dirty" || save === "saving") && !(await flush())) return;
                const res = await duplicatePageAction(subAccountId, pageId);
                if (!res.ok) return void toast.error(res.error);
                toast.success("Copy made. It's a draft until you publish it.");
                router.push(`/s/${subAccountId}/pages/${res.data}`);
              }}
            >
              <Copy /> Duplicate page
            </DropdownItem>
            <DropdownItem onSelect={() => setManageGlobals(true)}><Layers /> Global sections</DropdownItem>
            <DropdownItem asChild><Link href={classicHref}><PanelLeft /> Classic editor</Link></DropdownItem>
            {live.at ? <DropdownItem onSelect={() => publish(false)}><Globe /> Unpublish</DropdownItem> : null}
            <DropdownSeparator />
            <DropdownItem danger onSelect={() => setConfirmDelete(true)}><Trash2 /> Delete page</DropdownItem>
          </DropdownMenu>
        </div>
      </header>
      {save === "conflict" ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 border-b border-warning/40 bg-warning/10 px-3 py-2 text-sm text-ink">
          <span className="min-w-0 flex-1">
            This page was changed somewhere else since you opened it (another tab, a teammate or the AI). Your latest changes aren&apos;t saved yet.
          </span>
          <Button size="sm" variant="secondary" onClick={reloadLatest}>Load the latest</Button>
          <Button size="sm" onClick={keepMine}>Keep my version</Button>
        </div>
      ) : null}

      <p className="border-b border-line bg-surface-muted px-3 py-1.5 text-xs text-muted sm:hidden" data-testid="builder-phone-note">
        The page builder works best on a computer or tablet. Here you can make small edits, preview and publish.
      </p>
      <div className="relative flex min-h-0 flex-1">
        {/* Left rail */}
        <nav aria-label="Builder panels" className="flex w-14 shrink-0 flex-col items-center gap-1 border-r border-line bg-surface py-2">
          {RAIL_TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              aria-pressed={railOpen && rail === t.key}
              onClick={() => {
                if (rail === t.key) setRailOpen((o) => !o);
                else {
                  setRail(t.key);
                  setRailOpen(true);
                }
              }}
              className={cn("flex w-12 flex-col items-center gap-0.5 rounded-md py-1.5 text-[10px] font-medium text-muted hover:bg-surface-muted hover:text-ink", railOpen && rail === t.key && "bg-brand-soft text-brand")}
            >
              <t.icon className="size-4" />
              {t.label}
            </button>
          ))}
        </nav>
        {railOpen ? (
          <aside className="w-72 shrink-0 overflow-y-auto border-r border-line bg-surface max-sm:absolute max-sm:inset-y-0 max-sm:left-14 max-sm:z-20 max-sm:w-[min(18rem,calc(100vw-3.5rem))] max-sm:shadow-lg" aria-label={RAIL_TABS.find((t) => t.key === rail)?.label}>
            {rail === "add" ? (
              <AddPanel
                onPointerDown={(item: CatalogItem, e) => startDrag({ kind: "new", key: item.key, type: item.template().type, label: item.label }, e, false)}
                onAdd={(item) => insertNear(createFromCatalog(item.key))}
              />
            ) : rail === "layers" ? (
              <LayersPanel
                root={root}
                selectedId={selectedId}
                alsoSelected={alsoIds}
                device={device}
                drop={drag?.layer ?? null}
                onSelect={(id, how) => {
                  if (how === "add") return toggleSelect(id);
                  // A right click on one of several selected parts keeps them all (its menu acts on all of them).
                  if (how === "menu" && groupFor(id).length > 1) return;
                  select(id);
                  canvas.current?.scrollTo(id);
                }}
                onPointerDown={(n, e) => startDrag(moveItem(n), e, false)}
                onHidden={(id, hidden) => change((r) => setNodeHidden(r, id, device, hidden), null, id)}
                onRename={(id, name) => change((r) => renameNode(r, id, name), null)}
                menuFor={partMenu}
              />
            ) : rail === "pages" ? (
              <PagesPanel subAccountId={subAccountId} pageId={pageId} pages={pages} place={place} />
            ) : rail === "saved" ? (
              <SavedPanel
                items={savedItems}
                onPointerDown={(item, e) => startDrag({ kind: "node", node: item.node, label: item.name }, e, false)}
                onAdd={(item) => insertNear(item.node, { keepGlobal: item.kind === "global" })}
                onRename={renameSaved}
                onDelete={deleteSaved}
                onManage={() => setManageGlobals(true)}
              />
            ) : rail === "media" ? (
              <MediaPanel
                onImage={(url) => {
                  if (selected?.type === "picture") return void change((r) => updateNodeProps(r, selected.id, { src: url }), null);
                  const n = createFromCatalog("image");
                  n.props.src = url;
                  insertNear(n);
                }}
                onVideo={(url) => {
                  if (selected?.type === "video_embed") return void change((r) => updateNodeProps(r, selected.id, { url }), null);
                  const n = createFromCatalog("video");
                  n.props.url = url;
                  insertNear(n);
                }}
              />
            ) : rail === "popups" ? (
              <div className="space-y-3 p-3">
                <p className="text-xs text-muted">Forms or messages that open over the page: from a button (its &ldquo;When clicked&rdquo;), after a few seconds, on scroll or when the visitor is about to leave.</p>
                <PopupsPanel popups={popups} onChange={(list) => changeContent(applyPagePopups(latest.current, list) as Tree, "popups")} usedHrefs={sectionHrefs(content.sections)} />
              </div>
            ) : rail === "theme" ? (
              <ThemePanel
                theme={theme}
                brandColors={brandColors}
                onTheme={setTheme}
                customCss={content.customCss ?? ""}
                onCustomCss={(v) => {
                  const { customCss: _old, ...rest } = latest.current;
                  changeContent(v ? { ...rest, customCss: v } : rest, "customCss");
                }}
              />
            ) : (
              <AiPanel
                subAccountId={subAccountId}
                pageId={pageId}
                selected={selected}
                saveFirst={async () => save === "saved" || (await flush())}
                onRewrite={(id, s) => change((r) => updateNodeProps(r, id, nodeFromSection({ ...s, id }).props, { replace: true }), null, id)}
                onNew={(s) => insertNear(nodeFromSection({ ...s, id: newNodeId() }))}
              />
            )}
          </aside>
        ) : null}

        {/* Canvas */}
        <main className="min-w-0 flex-1" aria-label="Page canvas">
          <Canvas
            apiRef={canvas}
            root={root}
            device={device}
            zoom={zoom}
            selectedId={selectedId}
            dragging={drag !== null}
            drop={drag?.indicator ?? null}
            alsoSelected={alsoIds}
            onSelect={(id, at, how) => {
              if (how === "add" && id && richEdit?.id !== id) return toggleSelect(id);
              if (how === "menu" && id && groupFor(id).length > 1) return;
              // A click (not a right click) on the selected paragraph or headline edits it in place.
              if (!(at && id && id === selectedId && !alsoIds.length && editText(id, at))) select(id);
            }}
            canEditText={richOnCanvas}
            onEditText={(id) => editText(id)}
            menuFor={partMenu}
            onStartMove={(id, e) => {
              const n = findNode(latest.current.root, id);
              if (n) startDrag(moveItem(n), e, true);
            }}
            onDuplicate={duplicate}
            onRemove={removeSelected}
            onAskAi={askAi}
            onFrameKey={onKey}
          >
            <EditContext.Provider value={editApi}>
              {siteChrome ? <SiteChromeFrame part="header" chrome={siteChrome} editHref={`/s/${subAccountId}/websites/${siteChrome.websiteId}`} /> : null}
              <PageRenderer content={content} businessName={businessName} forms={forms} calendars={calendars} checkouts={checkouts} reviews={reviews} tree={treeEditor} treeStyle={css} plainFooter={!siteChrome} />
              {siteChrome ? <SiteChromeFrame part="footer" chrome={siteChrome} editHref={`/s/${subAccountId}/websites/${siteChrome.websiteId}`} /> : null}
            </EditContext.Provider>
          </Canvas>
        </main>

        {/* Right panel */}
        {inspectorOpen ? (
          <aside className="hidden w-80 shrink-0 border-l border-line bg-surface md:block" aria-label="Settings">
            {selected && alsoIds.length ? (
              <div className="space-y-2 border-b border-line bg-brand-soft p-3 text-sm" data-multi-select>
                <p className="font-medium text-ink">{alsoIds.length + 1} parts selected</p>
                <p className="text-xs text-muted">
                  Style changes apply to all {alsoIds.length + 1}. Content and Advanced are {nodeLabel(selected)}&apos;s own. Shift+click adds or removes a part; Esc clears the selection.
                </p>
                <div className="flex flex-wrap gap-1.5">
                  <Button size="sm" variant="secondary" onClick={() => duplicate(selected.id)}>
                    Duplicate all
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => hideParts([...alsoIds, selected.id], true)}>
                    Hide on {DEVICE_LABELS[device].toLowerCase()}
                  </Button>
                  <Button size="sm" variant="secondary" disabled={!styleClipboard()} onClick={() => pasteStyle(selected.id)}>
                    Paste style
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => removeSelected(selected.id)}>
                    Delete all
                  </Button>
                </div>
              </div>
            ) : null}
            {selected ? (
              <Inspector
                key={selected.id}
                node={selected}
                path={pathTo(root, selected.id)}
                device={device}
                tab={inspectorTab}
                onTab={setInspectorTab}
                swatches={brandColors}
                onSelect={select}
                onProps={(patch, opts) => {
                  // A Style tab change goes to every selected part (a setting kept outside `style`, like a block's background
                  // preset, only to those that have it); content and other settings are this part's own.
                  const ids = opts.key.startsWith("style.")
                    ? groupFor(selected.id)
                    : opts.group
                      ? groupFor(selected.id).filter((id) => {
                          const n = findNode(root, id);
                          return !!n && (opts.key === "tone" ? isBlockType(n.type) : n.type === "section" || n.type === "row" || n.type === "column");
                        })
                      : [selected.id];
                  change((r) => ids.reduce((t, id) => updateNodeProps(t, id, patch, { device: opts.device }), r), `${ids.join(",")}:${opts.device ?? "desktop"}:${opts.key}`, ids);
                }}
                onClearOverride={(key) => {
                  if (device === "desktop") return;
                  const ids = key.startsWith("style.") ? groupFor(selected.id) : [selected.id];
                  change((r) => ids.reduce((t, id) => clearNodeOverride(t, id, device, key), r), null, ids);
                }}
                onHidden={(d, hidden) => change((r) => setNodeHidden(r, selected.id, d, hidden), null, selected.id)}
                onGate={(on) => change((r) => setNodeGate(r, selected.id, on), null, selected.id)}
                onRename={(name) => change((r) => renameNode(r, selected.id, name), `${selected.id}:name`)}
                onCss={(css) => change((r) => setNodeCss(r, selected.id, css), `${selected.id}:css`, selected.id)}
                saved={saveFor(selected)}
                onAddPanel={selected.type === "tab_group" || selected.type === "accordion" ? () => addPanel(selected.id) : undefined}
                parts={parts}
                blockContent={
                  isBlockType(selected.type) ? (
                    <SectionSettings
                      section={sectionFromNode(selected)}
                      formOptions={formOptions}
                      calendarOptions={calendarOptions}
                      productOptions={productOptions}
                      onChange={(s) => change((r) => setNodeGate(updateNodeProps(r, selected.id, nodeFromSection({ ...s, id: selected.id }).props, { replace: true }), selected.id, s.hideUntilVideoUnlocks === true && s.type !== "vsl_watch"), `${selected.id}:settings`, selected.id)}
                      bookDelay={
                        bookDelay
                          ? {
                              funnelName: bookDelay.funnelName,
                              minutes: bookDelay.minutes,
                              save: async (m) => {
                                const res = await setFunnelBookDelayAction(subAccountId, bookDelay.funnelId, m);
                                if (!res.ok) return res.error;
                                setBookDelay({ ...bookDelay, minutes: res.data });
                                return null;
                              },
                            }
                          : null
                      }
                    />
                  ) : null
                }
              />
            ) : (
              <div className="space-y-3 p-4 text-sm text-muted">
                <p className="font-medium text-ink">Nothing selected</p>
                <p>Click a part of the page to change its text, look and settings. Drag elements in from Add.</p>
                <ul className="list-disc space-y-1 pl-4 text-xs">
                  <li>Ctrl/Cmd+Z undo, Shift+Z redo</li>
                  <li>Ctrl/Cmd+D duplicate, Delete removes</li>
                  <li>Ctrl/Cmd+C / V copy and paste, also between pages</li>
                  <li>↑ / ↓ select the part before or after, ← the part around it, → the first part inside; Shift+↑ / ↓ select more</li>
                  <li>Alt+↑ / ↓ move the selected parts</li>
                  <li>Esc selects the part around it (with several selected: clears the selection)</li>
                  <li>Shift+click selects several parts</li>
                </ul>
              </div>
            )}
          </aside>
        ) : null}
      </div>

      {drag ? (
        <div className="fixed inset-0 z-[60] cursor-grabbing" aria-hidden>
          <div className="pointer-events-none fixed rounded-md bg-[#7c3aed] px-2 py-1 text-xs font-medium text-white shadow-lg" style={{ left: drag.x + 12, top: drag.y + 12 }}>
            {drag.item.label}
            {drag.target ? null : <span className="ml-1 opacity-70">· can&apos;t drop here</span>}
          </div>
        </div>
      ) : null}

      <PageDetailsDialog
        open={details}
        onOpenChange={setDetails}
        subAccountId={subAccountId}
        pageId={pageId}
        title={title}
        slug={slug}
        liveUrl={liveUrl}
        seo={content.seo}
        onSeo={(seo, key) => changeContent({ ...latest.current, seo }, `seo.${key}`)}
      />
      <DeletePageDialog open={confirmDelete} onOpenChange={setConfirmDelete} subAccountId={subAccountId} pageId={pageId} />
      <GlobalSectionsDialog
        subAccountId={subAccountId}
        open={manageGlobals}
        onOpenChange={setManageGlobals}
        onChanged={setGlobals}
        onDeleted={(id) => {
          // Its copies on this page become ordinary sections.
          const strip = (nodes: PageNode[]): PageNode[] => nodes.map((n) => (n.globalId === id ? (({ globalId: _g, ...rest }) => rest)(n) : n.children ? { ...n, children: strip(n.children) } : n));
          const next = strip(latest.current.root);
          const c = { ...latest.current, root: next, sections: sectionsOf(next) };
          latest.current = c;
          setContent(c);
        }}
      />
    </div>
    </PageEmbedsProvider>
  );
}

function IconButton({ label, hint, onClick, disabled, children }: { label: string; hint?: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button type="button" title={hint ?? label} aria-label={label} disabled={disabled} onClick={onClick} className="inline-flex size-8 items-center justify-center rounded-md text-muted hover:bg-surface-muted hover:text-ink disabled:opacity-30 [&_svg]:size-4">
      {children}
    </button>
  );
}

function SaveStatus({ state, at }: { state: SaveState; at: string }) {
  const map = {
    saved: { text: at ? `Saved · ${at}` : "Saved", cls: "text-success", icon: <Check className="size-3.5" /> },
    dirty: { text: "Editing…", cls: "text-muted", icon: null },
    saving: { text: "Saving…", cls: "text-muted", icon: <Loader2 className="size-3.5 animate-spin" /> },
    error: { text: "Not saved", cls: "text-danger", icon: null },
    conflict: { text: "Not saved: changed elsewhere", cls: "text-danger", icon: null },
  }[state];
  return (
    <span role="status" className={cn("ml-2 hidden items-center gap-1 text-xs font-medium whitespace-nowrap sm:inline-flex", map.cls)} data-save-status>
      {map.icon} {map.text}
    </span>
  );
}

function ThemePanel({
  theme,
  brandColors,
  onTheme,
  customCss,
  onCustomCss,
}: {
  theme: PageContent["theme"];
  brandColors: string[];
  onTheme: (patch: Partial<PageContent["theme"]>, key: string) => void;
  customCss: string;
  onCustomCss: (css: string) => void;
}) {
  return (
    <div className="space-y-4 p-3">
      <div className="space-y-1">
        <Label htmlFor="theme-color">Brand colour</Label>
        <div className="flex items-center gap-2">
          <input id="theme-color" type="color" value={theme.primaryColor} onChange={(e) => onTheme({ primaryColor: e.target.value }, "primaryColor")} className="h-8 w-10 cursor-pointer rounded border border-line" />
          <span className="font-mono text-xs text-muted">{theme.primaryColor}</span>
        </div>
        {brandColors.length ? (
          <div className="flex flex-wrap gap-1 pt-1">
            {brandColors.map((c) => (
              <button key={c} type="button" title={c} aria-label={`Use brand colour ${c}`} onClick={() => onTheme({ primaryColor: c }, "primaryColor")} className={cn("size-6 rounded-full border border-line", theme.primaryColor.toLowerCase() === c && "ring-2 ring-ink ring-offset-1")} style={{ background: c }} />
            ))}
          </div>
        ) : null}
      </div>
      <div className="space-y-1">
        <Label htmlFor="theme-style">Page style</Label>
        <Select id="theme-style" value={theme.style} onChange={(e) => onTheme({ style: e.target.value as "light" | "dark" }, "style")}>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </Select>
      </div>
      <div className="space-y-1">
        <Label htmlFor="theme-font">Font</Label>
        <Select id="theme-font" value={theme.font} onChange={(e) => onTheme({ font: e.target.value as "sans" | "serif" }, "font")}>
          <option value="sans">Modern</option>
          <option value="serif">Classic</option>
        </Select>
      </div>
      {(["headingFont", "bodyFont"] as const).map((key) => (
        <div key={key} className="space-y-1">
          <Label htmlFor={`theme-${key}`} hint="Any Google font">{key === "headingFont" ? "Headings font" : "Text font"}</Label>
          <Input
            id={`theme-${key}`}
            list="builder-font-list"
            value={theme[key] ?? ""}
            placeholder={key === "headingFont" ? "e.g. Playfair Display" : "e.g. Poppins"}
            onChange={(e) => {
              const v = e.target.value.replace(/[^A-Za-z0-9 ]/g, "").slice(0, 40);
              onTheme({ [key]: v.trim() ? v : undefined }, key);
            }}
          />
        </div>
      ))}
      <datalist id="builder-font-list">
        {FORM_FONTS.map((f) => (
          <option key={f} value={f} />
        ))}
      </datalist>
      <ThemeTokens tokens={theme.tokens} dark={theme.style === "dark"} onTokens={(tokens, key) => onTheme({ tokens }, `tokens.${key}`)} />
      <CustomCssField value={customCss} onChange={onCustomCss} />
    </div>
  );
}

/**
 * The page's custom CSS (docs/FUNNELS.md "Custom CSS"): saved while it can be used (customCssProblem), else the field
 * says why and the page keeps the last CSS that could. A part's class is on its Advanced tab (n-<id>).
 */
function CustomCssField({ value, onChange }: { value: string; onChange: (css: string) => void }) {
  const [draft, setDraft] = useState(value);
  const [problem, setProblem] = useState<string | null>(null);
  // Undo, redo or a reload changed the saved CSS: show it, unless it's what's being typed.
  const typed = useRef(value);
  useEffect(() => {
    if (value !== typed.current) {
      typed.current = value;
      setDraft(value);
      setProblem(null);
    }
  }, [value]);
  return (
    <div className="space-y-1 border-t border-line pt-3">
      <Label htmlFor="theme-custom-css" hint="This page only">
        Custom CSS
      </Label>
      <Textarea
        id="theme-custom-css"
        rows={8}
        spellCheck={false}
        value={draft}
        placeholder={".n-abc123 h2 { letter-spacing: .02em }\n@media (max-width: 767px) { ... }"}
        className="font-mono text-xs"
        aria-invalid={problem ? true : undefined}
        aria-describedby="theme-custom-css-note"
        onChange={(e) => {
          const v = e.target.value;
          setDraft(v);
          const p = v.trim() ? customCssProblem(v) : null;
          setProblem(p);
          if (p) return;
          const next = v.trim() ? v : "";
          typed.current = next;
          onChange(next);
        }}
      />
      <p id="theme-custom-css-note" className={cn("text-xs", problem ? "text-red-600" : "text-muted")}>
        {problem ?? "Drawn after the page's own styles. A part's class (n-…) is on its Advanced tab. Images and fonts go in their own settings."}
      </p>
    </div>
  );
}

const TOKEN_COLOR_LABELS: Record<(typeof PAGE_TOKEN_COLORS)[number], string> = {
  background: "Background",
  surface: "Cards and boxes",
  text: "Text",
  heading: "Headings",
  muted: "Secondary text",
  border: "Lines and borders",
  accent2: "Button gradient to",
  buttonText: "Button text",
};

/**
 * The page's theme tokens (docs/FUNNELS.md "Funnel theme"): finer colours and corners on top of the brand colour and
 * light / dark. Unset ones keep the page's own look; set_page_look and set_funnel_look change the same values.
 */
function ThemeTokens({ tokens, dark, onTokens }: { tokens: PageTokens | undefined; dark: boolean; onTokens: (tokens: PageTokens | undefined, key: string) => void }) {
  const set = (key: keyof PageTokens, value: string | number | null) => {
    const next: Record<string, unknown> = { ...(tokens ?? {}) };
    if (value === null) delete next[key];
    else next[key] = value;
    onTokens(cleanPageTokens(next) ?? undefined, key);
  };
  const fallback = (key: (typeof PAGE_TOKEN_COLORS)[number]) => (key === "background" || key === "surface" ? (dark ? "#0f172a" : "#ffffff") : key === "buttonText" ? "#ffffff" : dark ? "#f1f5f9" : "#0f172a");
  return (
    <section aria-label="Colours and corners" className="space-y-2 border-t border-line pt-3">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted">Colours and corners</p>
      {PAGE_TOKEN_COLORS.map((key) => {
        const value = tokens?.[key];
        return (
          <div key={key} className="flex items-center gap-2">
            <input id={`token-${key}`} type="color" value={value ?? fallback(key)} onChange={(e) => set(key, e.target.value)} className={cn("h-7 w-9 shrink-0 cursor-pointer rounded border border-line", !value && "opacity-40")} />
            <label htmlFor={`token-${key}`} className="min-w-0 flex-1 truncate text-sm text-ink">{TOKEN_COLOR_LABELS[key]}</label>
            {value ? (
              <button type="button" onClick={() => set(key, null)} className="text-xs text-muted hover:text-ink" aria-label={`Clear ${TOKEN_COLOR_LABELS[key].toLowerCase()}`}>Clear</button>
            ) : (
              <span className="text-xs text-muted">Default</span>
            )}
          </div>
        );
      })}
      {PAGE_TOKEN_SIZES.map((key) => {
        const value = tokens?.[key];
        const label = key === "radius" ? "Card corners" : "Button corners";
        return (
          <div key={key} className="space-y-1">
            <div className="flex items-center justify-between">
              <label htmlFor={`token-${key}`} className="text-sm text-ink">{label}</label>
              {value !== undefined ? (
                <button type="button" onClick={() => set(key, null)} className="text-xs text-muted hover:text-ink" aria-label={`Clear ${label.toLowerCase()}`}>
                  {value >= 40 ? "Pill" : `${value}px`} · Clear
                </button>
              ) : (
                <span className="text-xs text-muted">Default</span>
              )}
            </div>
            <input id={`token-${key}`} type="range" min={0} max={40} step={1} value={value ?? (key === "radius" ? 16 : 40)} onChange={(e) => set(key, Number(e.target.value))} className={cn("w-full", value === undefined && "opacity-40")} />
          </div>
        );
      })}
    </section>
  );
}

function AiPanel({
  subAccountId,
  pageId,
  selected,
  saveFirst,
  onRewrite,
  onNew,
}: {
  subAccountId: string;
  pageId: string;
  selected: PageNode | null;
  saveFirst: () => Promise<boolean>;
  onRewrite: (id: string, s: StoredSection) => void;
  onNew: (s: StoredSection) => void;
}) {
  const [busy, start] = useTransition();
  const [type, setType] = useState<SectionType | "">("");
  const rewritable = selected && isBlockType(selected.type) && AI_SECTION_TYPES.includes(selected.type as SectionType);
  return (
    <div className="space-y-5 p-3" data-builder-ai>
      <p className="text-xs text-muted">Uses your account&apos;s AI connection.</p>
      {rewritable ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const instruction = String(new FormData(e.currentTarget).get("instruction") ?? "");
            const id = selected.id;
            start(async () => {
              if (!(await saveFirst())) return;
              const res = await rewriteSectionAction(subAccountId, pageId, id, instruction);
              if (!res.ok) return void toast.error(res.error);
              onRewrite(id, res.data);
              toast.success("Section rewritten.");
            });
          }}
          className="space-y-2"
        >
          <Label htmlFor="ai-rewrite">Rewrite “{nodeLabel(selected)}”</Label>
          <Textarea id="ai-rewrite" name="instruction" rows={3} required minLength={5} placeholder="e.g. Focus on busy parents, and mention free parking" />
          <div className="flex flex-wrap gap-1">
            {REWRITE_CHIPS.map((c) => (
              <button key={c} type="button" onClick={(e) => { const ta = e.currentTarget.form?.elements.namedItem("instruction") as HTMLTextAreaElement | null; if (ta) ta.value = c; }} className="rounded-full bg-surface-muted px-2 py-0.5 text-[11px] text-muted hover:text-ink">
                {c}
              </button>
            ))}
          </div>
          <Button type="submit" size="sm" disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <Sparkles />} Rewrite</Button>
        </form>
      ) : selected ? (
        <p className="rounded-md bg-surface-muted p-2 text-xs text-muted">Ask the page&apos;s AI assistant to change “{nodeLabel(selected)}”. Ready-made sections can be rewritten here.</p>
      ) : null}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const instruction = String(new FormData(e.currentTarget).get("instruction") ?? "");
          start(async () => {
            if (!(await saveFirst())) return;
            const res = await newSectionAction(subAccountId, pageId, instruction, type || null);
            if (!res.ok) return void toast.error(res.error);
            onNew(res.data);
            toast.success("Section added.");
          });
        }}
        className="space-y-2"
      >
        <Label htmlFor="ai-new">Write a new section</Label>
        <Textarea id="ai-new" name="instruction" rows={3} required minLength={5} placeholder="e.g. Three reasons parents choose us, with icons" />
        <Select aria-label="Section type" value={type} onChange={(e) => setType(e.target.value as SectionType | "")}>
          <option value="">Any type</option>
          {AI_SECTION_TYPES.map((t) => (
            <option key={t} value={t}>{t}</option>
          ))}
        </Select>
        <Button type="submit" size="sm" disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <Sparkles />} Write section</Button>
      </form>
      <div id="builder-ai-slot" data-sub-account-id={subAccountId} data-page-id={pageId} data-node-id={selected?.id ?? ""} />
    </div>
  );
}
