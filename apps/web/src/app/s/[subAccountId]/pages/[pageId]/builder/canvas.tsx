"use client";

import { nodeLabel } from "@asr/core/page-tree/catalog";
import { DEVICE_WIDTH, type Device, type PageNode } from "@asr/core/page-tree/types";
import { isLayoutType, locateNode } from "@asr/core/page-tree/walk";
import { ArrowUp, Copy, GripVertical, Sparkles, Trash2, Type } from "lucide-react";
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { accepts, isWithin, type DragItem, type DropTarget } from "./tree-edit";

/** Outline and tag colours: sections green, rows, columns, tabs and accordions blue, elements purple. */
export function kindColor(type: string): string {
  if (type === "section") return "#16a34a";
  if (type === "row" || type === "column" || type === "tab_group" || type === "tab" || type === "accordion" || type === "accordion_item") return "#2563eb";
  return "#7c3aed";
}

export type Box = { x: number; y: number; w: number; h: number };
/** One line of the canvas's right-click menu. */
export type CanvasMenuItem = { label: string; shortcut?: string; run: () => void; disabled?: boolean; danger?: boolean };
/** Screen pixels above a part that its toolbar needs. */
const TOOLBAR_ROOM = 36;
export type DropIndicator = { box: Box; mode: "line-h" | "line-v" | "inside" };
export type CanvasApi = {
  /** The drop under a point of the parent window, or null when the point isn't over the canvas. */
  dropAt: (clientX: number, clientY: number, item: DragItem) => { target: DropTarget; indicator: DropIndicator } | "outside" | null;
  /** The canvas frame's window (for key and pointer events). */
  frameWindow: () => Window | null;
  /** Frame coordinates to the parent window's. */
  toParent: (x: number, y: number) => { x: number; y: number };
  scrollTo: (id: string) => void;
};

const FRAME_DOC = '<!doctype html><html data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body></body></html>';

// Editor-only look inside the frame: empty containers, no text selection while dragging.
const FRAME_CSS = `
html,body{margin:0;background:#fff}
.asr-empty{min-height:72px;margin:4px;border:1.5px dashed #a78bfa;border-radius:8px;display:flex;align-items:center;justify-content:center;padding:8px;text-align:center;color:#7c3aed;font:500 13px/1.3 system-ui,sans-serif;background:rgba(245,243,255,.6)}
.asr-row>.asr-col:has(>.asr-empty){min-width:60px}
[data-builder-dragging] *{user-select:none!important;cursor:grabbing!important}
[data-node-id] a{cursor:default}
.asr-pic img{min-height:48px;background:#f1f5f9}
`;

/** Copies the app's style sheets (and later ones, such as a lazily loaded chunk's) into the frame. */
function mirrorStyles(doc: Document): () => void {
  const copy = (el: Element) => {
    if (el.matches('link[rel="stylesheet"], style')) doc.head.appendChild(el.cloneNode(true));
  };
  document.head.querySelectorAll('link[rel="stylesheet"], style').forEach(copy);
  const own = doc.createElement("style");
  own.textContent = FRAME_CSS;
  doc.head.appendChild(own);
  const htmlClass = document.documentElement.className.replace(/\bdark\b/g, "");
  doc.documentElement.className = htmlClass;
  doc.body.className = document.body.className;
  const observer = new MutationObserver((records) => {
    for (const r of records) r.addedNodes.forEach((n) => n instanceof Element && copy(n));
  });
  observer.observe(document.head, { childList: true });
  return () => observer.disconnect();
}

function boxOf(el: Element, win: Window): Box {
  const r = el.getBoundingClientRect();
  return { x: r.left + win.scrollX, y: r.top + win.scrollY, w: r.width, h: r.height };
}

export function Canvas({
  apiRef,
  root,
  device,
  zoom,
  selectedId,
  alsoSelected = [],
  dragging,
  drop,
  children,
  onSelect,
  onStartMove,
  onDuplicate,
  onRemove,
  onAskAi,
  onFrameKey,
  canEditText,
  onEditText,
  menuFor,
}: {
  apiRef: Ref<CanvasApi>;
  root: PageNode[];
  device: Device;
  /** "fit" or a scale (0.25–1.5). */
  zoom: "fit" | number;
  selectedId: string | null;
  /** Other parts selected with it (Shift / Ctrl / Cmd + click), outlined too. */
  alsoSelected?: readonly string[];
  dragging: boolean;
  drop: DropIndicator | null;
  /** The page (PageRenderer), drawn inside the frame. */
  children: ReactNode;
  /**
   * A click on the page (`at`: where, in the frame's coordinates), or a breadcrumb / toolbar choice. `how`: "add" for
   * Shift / Ctrl / Cmd + click (adds the part to the selection or takes it out), "menu" for a right click.
   */
  onSelect: (id: string | null, at?: { x: number; y: number }, how?: "add" | "menu") => void;
  onStartMove: (id: string, e: PointerEvent) => void;
  onDuplicate: (id: string) => void;
  onRemove: (id: string) => void;
  onAskAi: (id: string) => void;
  onFrameKey: (e: KeyboardEvent) => void;
  /** Whether a part's text is edited as rich text in place (its toolbar's Edit text). */
  canEditText: (node: PageNode) => boolean;
  onEditText: (id: string) => void;
  /** The right-click menu for a part (it's selected first). */
  menuFor: (id: string) => CanvasMenuItem[];
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [mount, setMount] = useState<HTMLElement | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  // The right-click menu: where (the frame's page coordinates) and for which part.
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const [tick, setTick] = useState(0);
  const [avail, setAvail] = useState({ w: 1200, h: 800 });
  const width = DEVICE_WIDTH[device];
  const scale = zoom === "fit" ? Math.min(1, Math.max(0.25, (avail.w - 32) / width)) : zoom;

  // The frame's document: styles mirrored, a mount node for the portal.
  const onLoad = useCallback(() => {
    const doc = frameRef.current?.contentDocument;
    if (!doc || doc.getElementById("asr-builder-root")) return;
    mirrorStyles(doc);
    const el = doc.createElement("div");
    el.id = "asr-builder-root";
    doc.body.style.margin = "0";
    doc.body.style.background = "#f1f5f9";
    doc.body.appendChild(el);
    setMount(el);
  }, []);
  // A strip above the page (editor only) so a selected part's toolbar always fits above it instead of covering its
  // first line (the page's first headline, a Tabs element's names).
  const topRoom = Math.ceil(TOOLBAR_ROOM / scale);
  useEffect(() => {
    if (mount) mount.style.paddingTop = `${topRoom}px`;
  }, [mount, topRoom]);
  useEffect(() => {
    // srcdoc frames may finish loading before React attaches onLoad.
    if (frameRef.current?.contentDocument?.readyState === "complete") onLoad();
  }, [onLoad]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setAvail({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Outlines follow the page as it changes size (images loading, text edits, device switch).
  useEffect(() => {
    const doc = mount?.ownerDocument;
    const win = doc?.defaultView;
    if (!doc || !win) return;
    let frame = 0;
    const bump = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setTick((t) => t + 1));
    };
    const ro = new ResizeObserver(bump);
    ro.observe(doc.body);
    win.addEventListener("resize", bump);
    doc.addEventListener("load", bump, true);
    return () => {
      ro.disconnect();
      win.removeEventListener("resize", bump);
      doc.removeEventListener("load", bump, true);
      cancelAnimationFrame(frame);
    };
  }, [mount]);

  // Pointer and keys inside the frame: hover, select, no navigation, shortcuts.
  const handlers = useRef({ onSelect, onFrameKey, dragging });
  handlers.current = { onSelect, onFrameKey, dragging };
  useEffect(() => {
    const doc = mount?.ownerDocument;
    if (!doc) return;
    const nodeOf = (t: EventTarget | null) => (t instanceof doc.defaultView!.Element ? t.closest<HTMLElement>("[data-node-id]") : null);
    const onMove = (e: PointerEvent) => {
      if (handlers.current.dragging) return;
      if ((e.target as Element | null)?.closest?.("[data-builder-ui]")) return;
      setHoverId(nodeOf(e.target)?.dataset.nodeId ?? null);
    };
    const onLeave = () => setHoverId(null);
    const onClick = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (!t?.closest?.("[data-builder-menu]")) setMenu(null);
      if (t?.closest?.("[data-builder-ui]")) return;
      if (t?.closest?.("a, button[type=submit], form")) e.preventDefault();
      // A tab's name (in the tab bar) selects that tab; the label itself shows its panel. The click the label then
      // passes to its hidden radio isn't a selection.
      if (t?.closest?.("[data-tab-radio]")) return;
      const tabFor = t?.closest?.<HTMLElement>("[data-tab-for]")?.dataset.tabFor;
      const add = e.shiftKey || e.metaKey || e.ctrlKey;
      handlers.current.onSelect(tabFor ?? nodeOf(e.target)?.dataset.nodeId ?? null, { x: e.clientX, y: e.clientY }, add ? "add" : undefined);
    };
    const onContextMenu = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (t?.closest?.("[data-builder-ui]")) return;
      const id = nodeOf(e.target)?.dataset.nodeId;
      if (!id) return;
      e.preventDefault();
      handlers.current.onSelect(id, undefined, "menu");
      const w = doc.defaultView!;
      setMenu({ x: e.clientX + w.scrollX, y: e.clientY + w.scrollY, id });
    };
    // Shift / Ctrl / Cmd + click adds a part to the selection: not a text selection (outside text being edited).
    const onMouseDown = (e: MouseEvent) => {
      if (!(e.shiftKey || e.metaKey || e.ctrlKey)) return;
      const t = e.target as Element | null;
      if (t?.closest?.("[data-builder-ui], [contenteditable=true], input, textarea")) return;
      if (nodeOf(e.target)) e.preventDefault();
    };
    const onSubmit = (e: Event) => e.preventDefault();
    const onKey = (e: KeyboardEvent) => handlers.current.onFrameKey(e);
    doc.addEventListener("pointermove", onMove);
    doc.addEventListener("pointerleave", onLeave);
    doc.addEventListener("click", onClick, true);
    doc.addEventListener("submit", onSubmit, true);
    doc.addEventListener("mousedown", onMouseDown, true);
    doc.addEventListener("keydown", onKey);
    doc.addEventListener("contextmenu", onContextMenu);
    return () => {
      doc.removeEventListener("pointermove", onMove);
      doc.removeEventListener("pointerleave", onLeave);
      doc.removeEventListener("click", onClick, true);
      doc.removeEventListener("submit", onSubmit, true);
      doc.removeEventListener("mousedown", onMouseDown, true);
      doc.removeEventListener("keydown", onKey);
      doc.removeEventListener("contextmenu", onContextMenu);
    };
  }, [mount]);

  // A press outside the frame closes the menu too. (Not the window's blur: focusing the menu inside the frame blurs it.)
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [menu]);

  useEffect(() => {
    const html = mount?.ownerDocument.documentElement;
    if (!html) return;
    if (dragging) html.setAttribute("data-builder-dragging", "");
    else html.removeAttribute("data-builder-dragging");
  }, [dragging, mount]);

  // The selected part is in view: the tabs around it show its panel, the accordion items around it open (closing the
  // others of an accordion that keeps one open).
  useEffect(() => {
    const doc = mount?.ownerDocument;
    if (!doc || !selectedId) return;
    let el: Element | null = doc.querySelector(`[data-node-id="${CSS.escape(selectedId)}"]`);
    while (el) {
      const panel = el.closest<HTMLElement>("[data-node-type=tab],[data-node-type=accordion_item]");
      if (!panel) break;
      if (panel.dataset.nodeType === "tab") {
        const radio = doc.querySelector<HTMLInputElement>(`[data-tab-radio="${CSS.escape(panel.dataset.nodeId ?? "")}"]`);
        if (radio) radio.checked = true;
      } else {
        panel.setAttribute("data-open", "");
        const group = panel.dataset.accGroup;
        if (group) for (const other of Array.from(panel.parentElement?.children ?? [])) if (other !== panel && (other as HTMLElement).dataset.accGroup === group) other.removeAttribute("data-open");
      }
      el = panel.parentElement;
    }
  }, [selectedId, mount, root]);

  const elOf = useCallback((id: string) => mount?.ownerDocument.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`) ?? null, [mount]);

  useImperativeHandle(
    apiRef,
    (): CanvasApi => ({
      frameWindow: () => mount?.ownerDocument.defaultView ?? null,
      toParent: (x, y) => {
        const r = frameRef.current!.getBoundingClientRect();
        return { x: r.left + x * scale, y: r.top + y * scale };
      },
      scrollTo: (id) => elOf(id)?.scrollIntoView({ block: "nearest", behavior: "smooth" }),
      dropAt: (clientX, clientY, item) => {
        const frame = frameRef.current;
        const doc = mount?.ownerDocument;
        const win = doc?.defaultView;
        if (!frame || !doc || !win) return null;
        const r = frame.getBoundingClientRect();
        if (clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom) return "outside";
        const x = (clientX - r.left) / scale;
        const y = (clientY - r.top) / scale;
        // Near the frame's top or bottom edge: scroll it.
        if (y < 48) win.scrollBy(0, -16);
        else if (y > r.height / scale - 48) win.scrollBy(0, 16);
        return dropTargetAt(doc, win, root, x, y, item, elOf);
      },
    }),
    [mount, scale, root, elOf],
  );

  const frameHeight = Math.max(200, (avail.h - 24) / scale);
  const win = mount?.ownerDocument.defaultView ?? null;
  void tick;
  const selectedEl = selectedId ? elOf(selectedId) : null;
  const hoverEl = hoverId && hoverId !== selectedId && !dragging ? elOf(hoverId) : null;
  const selectedNode = selectedId ? locateNode(root, selectedId) : null;
  const hoverNode = hoverId ? locateNode(root, hoverId)?.node : null;

  return (
    <div ref={wrapRef} className="relative h-full overflow-auto bg-surface-muted" data-builder-canvas>
      <div className="mx-auto py-3" style={{ width: width * scale }}>
        <div style={{ width: width * scale, height: frameHeight * scale }} className="overflow-hidden rounded-lg bg-white shadow-sm ring-1 ring-line">
          <iframe
            ref={frameRef}
            title="Page canvas"
            srcDoc={FRAME_DOC}
            onLoad={onLoad}
            style={{ width, height: frameHeight, transform: `scale(${scale})`, transformOrigin: "0 0", border: 0, display: "block" }}
          />
        </div>
      </div>
      {mount && win
        ? createPortal(
            <>
              {children}
              <div data-builder-ui style={{ position: "absolute", left: 0, top: 0, width: 0, height: 0, zIndex: 2147483000, pointerEvents: "none" }}>
                {alsoSelected.map((id) => {
                  const el = dragging ? null : elOf(id);
                  const n = el ? locateNode(root, id)?.node : null;
                  return el && n ? <Outline key={id} ui={1 / scale} box={boxOf(el, win)} color={kindColor(n.type)} /> : null;
                })}
                {hoverEl && hoverNode ? <Outline ui={1 / scale} box={boxOf(hoverEl, win)} color={kindColor(hoverNode.type)} label={nodeLabel(hoverNode)} dashed /> : null}
                {selectedEl && selectedNode && !dragging ? (
                  <>
                    <Outline ui={1 / scale} box={boxOf(selectedEl, win)} color={kindColor(selectedNode.node.type)} />
                    <Toolbar
                      ui={1 / scale}
                      box={boxOf(selectedEl, win)}
                      node={selectedNode.node}
                      count={1 + alsoSelected.filter((id) => id !== selectedNode.node.id && locateNode(root, id)).length}
                      hasParent={selectedNode.parent !== null}
                      onParent={() => onSelect(selectedNode.parent?.id ?? null)}
                      onStartMove={(e) => onStartMove(selectedNode.node.id, e)}
                      onDuplicate={() => onDuplicate(selectedNode.node.id)}
                      onRemove={() => onRemove(selectedNode.node.id)}
                      onAskAi={() => onAskAi(selectedNode.node.id)}
                      onEditText={canEditText(selectedNode.node) ? () => onEditText(selectedNode.node.id) : undefined}
                    />
                  </>
                ) : null}
                {drop ? <DropMark indicator={drop} /> : null}
                {menu && !dragging ? <ContextMenu ui={1 / scale} x={menu.x} y={menu.y} items={menuFor(menu.id)} onClose={() => setMenu(null)} /> : null}
              </div>
            </>,
            mount,
          )
        : null}
    </div>
  );
}

/** `ui`: 1 / the canvas zoom, so outlines, tags and the toolbar keep their size on screen. */
function Outline({ box, color, label, dashed, ui }: { box: Box; color: string; label?: string; dashed?: boolean; ui: number }) {
  return (
    <div style={{ position: "absolute", left: box.x, top: box.y, width: box.w, height: box.h, outline: `${(dashed ? 1.5 : 2) * ui}px ${dashed ? "dashed" : "solid"} ${color}`, outlineOffset: -1, borderRadius: 2 }}>
      {label ? (
        <span style={{ position: "absolute", left: -1, top: box.y < 18 * ui ? 0 : -18 * ui, transform: `scale(${ui})`, transformOrigin: "0 0", background: color, color: "#fff", font: "600 11px/18px system-ui,sans-serif", padding: "0 6px", borderRadius: "3px 3px 0 0", whiteSpace: "nowrap" }}>{label}</span>
      ) : null}
    </div>
  );
}

function Toolbar({
  ui,
  box,
  node,
  hasParent,
  onParent,
  onStartMove,
  onDuplicate,
  onRemove,
  onAskAi,
  onEditText,
  count,
}: {
  ui: number;
  box: Box;
  node: PageNode;
  /** How many parts are selected: with several, Move, Duplicate and Delete act on all of them. */
  count: number;
  hasParent: boolean;
  onParent: () => void;
  onStartMove: (e: PointerEvent) => void;
  onDuplicate: () => void;
  onRemove: () => void;
  onAskAi: () => void;
  onEditText?: () => void;
}) {
  const color = kindColor(node.type);
  const many = count > 1;
  const what = many ? `${count} parts` : null;
  const btn = "inline-flex size-7 items-center justify-center rounded text-white/90 hover:bg-white/20 hover:text-white [&_svg]:size-4";
  // Above the node (the canvas keeps a strip above the page for it), or inside its top edge when there's no room.
  const top = box.y < (TOOLBAR_ROOM - 2) * ui ? box.y + 2 : box.y - 32 * ui;
  return (
    <div
      data-builder-ui
      role="toolbar"
      aria-label={`${what ?? nodeLabel(node)} tools`}
      style={{ position: "absolute", left: Math.max(0, box.x), top, transform: `scale(${ui})`, transformOrigin: "0 0", pointerEvents: "auto", background: color, borderRadius: 6, boxShadow: "0 2px 8px rgba(0,0,0,.2)" }}
      className="flex items-center gap-0.5 px-1 py-0.5 text-white"
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        title={many ? `Drag to move all ${count} parts` : "Drag to move"}
        aria-label={many ? `Move ${what}` : "Move"}
        className={`${btn} cursor-grab touch-none`}
        onPointerDown={(e) => {
          e.preventDefault();
          onStartMove(e.nativeEvent);
        }}
      >
        <GripVertical />
      </button>
      <span className="px-1 text-xs font-semibold whitespace-nowrap">{what ?? nodeLabel(node)}</span>
      {hasParent ? (
        <button type="button" title="Select the part around it" aria-label="Select parent" className={btn} onClick={onParent}>
          <ArrowUp />
        </button>
      ) : null}
      {onEditText && !many ? (
        <button type="button" title="Edit text (Enter)" aria-label="Edit text" className={btn} onClick={onEditText}>
          <Type />
        </button>
      ) : null}
      <button type="button" title={many ? `Duplicate ${what} (Ctrl+D)` : "Duplicate (Ctrl+D)"} aria-label={many ? `Duplicate ${what}` : "Duplicate"} className={btn} onClick={onDuplicate}>
        <Copy />
      </button>
      {many ? null : (
        <button type="button" title="Ask AI" aria-label="Ask AI" className={btn} onClick={onAskAi}>
          <Sparkles />
        </button>
      )}
      <button type="button" title={many ? `Delete ${what} (Delete key)` : "Delete (Delete key)"} aria-label={many ? `Delete ${what}` : "Delete"} className={btn} onClick={onRemove}>
        <Trash2 />
      </button>
    </div>
  );
}

/**
 * A part's right-click menu (the canvas's and Layers'): focused, arrow keys move, Escape closes. It's kept inside its
 * window's visible area (opening upwards or to the left of the pointer when it doesn't fit), so no item needs scrolling.
 */
export function ContextMenu({ ui, x, y, items, onClose }: { ui: number; x: number; y: number; items: CanvasMenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ x, y });
  useLayoutEffect(() => {
    const el = ref.current;
    const win = el?.ownerDocument.defaultView;
    if (!el || !win) return;
    const r = el.getBoundingClientRect();
    const right = win.scrollX + win.innerWidth - 4;
    const bottom = win.scrollY + win.innerHeight - 4;
    setAt({
      x: x + r.width > right ? Math.max(win.scrollX + 4, x - r.width) : x,
      y: y + r.height > bottom ? Math.max(win.scrollY + 4, y - r.height) : y,
    });
    el.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [x, y]);
  const move = (dir: 1 | -1) => {
    const all = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
    const at = all.indexOf(ref.current?.ownerDocument.activeElement as HTMLButtonElement);
    all[(at + dir + all.length) % all.length]?.focus();
  };
  return (
    <div
      ref={ref}
      data-builder-ui
      data-builder-menu
      role="menu"
      aria-label="Part actions"
      style={{ position: "absolute", left: at.x, top: at.y, transform: `scale(${ui})`, transformOrigin: "0 0", pointerEvents: "auto" }}
      className="min-w-52 rounded-md border border-line bg-surface p-1 font-sans text-[13px] leading-5 text-ink shadow-lg"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") onClose();
        else if (e.key === "ArrowDown") move(1);
        else if (e.key === "ArrowUp") move(-1);
        else return;
        e.preventDefault();
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          disabled={item.disabled}
          className={`flex w-full items-center justify-between gap-6 rounded px-2 py-1 text-left hover:bg-surface-muted focus:bg-surface-muted focus:outline-none disabled:opacity-40 ${item.danger ? "text-red-600" : ""}`}
          onClick={() => {
            onClose();
            item.run();
          }}
        >
          <span>{item.label}</span>
          {item.shortcut ? <span className="text-xs text-muted">{item.shortcut}</span> : null}
        </button>
      ))}
    </div>
  );
}

function DropMark({ indicator }: { indicator: DropIndicator }) {
  const { box, mode } = indicator;
  if (mode === "inside") {
    return <div style={{ position: "absolute", left: box.x, top: box.y, width: box.w, height: box.h, background: "rgba(124,58,237,.12)", outline: "2px solid #7c3aed", outlineOffset: -2, borderRadius: 4 }} />;
  }
  const horizontal = mode === "line-h";
  return (
    <div
      style={{
        position: "absolute",
        left: horizontal ? box.x : box.x - 2,
        top: horizontal ? box.y - 2 : box.y,
        width: horizontal ? box.w : 4,
        height: horizontal ? 4 : box.h,
        background: "#7c3aed",
        borderRadius: 2,
        boxShadow: "0 0 0 2px #fff",
      }}
    />
  );
}

/**
 * Where an item dropped at a point of the frame goes: the innermost part under the pointer that takes it (between its
 * children, by their middles), else before or after that part in its parent, climbing until a place takes it.
 */
export function dropTargetAt(
  doc: Document,
  win: Window,
  root: PageNode[],
  x: number,
  y: number,
  item: DragItem,
  elOf: (id: string) => HTMLElement | null,
): { target: DropTarget; indicator: DropIndicator } | null {
  const type = item.kind === "node" ? item.node.type : item.type;
  const moving = item.kind === "move" ? item.id : null;
  // The editor's own overlay (toolbar, outlines) never counts as a place to drop.
  const hit = doc.elementsFromPoint(x, y).find((e) => !e.closest("[data-builder-ui]"));
  let el = hit?.closest<HTMLElement>("[data-node-id]") ?? null;
  // The website's menu (shown above the page, not part of it): the start of the page.
  if (!el && hit?.closest("[data-builder-site=header]")) {
    const first = root[0];
    const firstEl = first ? elOf(first.id) : null;
    const b = firstEl ? boxOf(firstEl, win) : { x: 0, y: 8, w: doc.documentElement.clientWidth, h: 0 };
    return { target: { parentId: null, index: 0 }, indicator: { box: { x: b.x, y: b.y, w: b.w, h: 0 }, mode: "line-h" } };
  }
  // Above the first part (the editor's strip above the page): the start of the page.
  const firstEl = !el && root[0] ? elOf(root[0].id) : null;
  if (firstEl && y < firstEl.getBoundingClientRect().top) {
    const b = boxOf(firstEl, win);
    return { target: { parentId: null, index: 0 }, indicator: { box: { x: b.x, y: b.y, w: b.w, h: 0 }, mode: "line-h" } };
  }
  // Below the last part, on the website's footer, or an empty page: the end of the page.
  if (!el) {
    const last = root.at(-1);
    const lastEl = last ? elOf(last.id) : null;
    const b = lastEl ? boxOf(lastEl, win) : { x: 0, y: 8, w: doc.documentElement.clientWidth, h: 0 };
    return { target: { parentId: null, index: root.length }, indicator: { box: { x: b.x, y: b.y + b.h, w: b.w, h: 0 }, mode: "line-h" } };
  }
  while (el) {
    const id = el.dataset.nodeId!;
    const found = locateNode(root, id);
    if (!found) return null;
    // A part can't go inside itself: treat the dragged part as a plain one (before or after it).
    const insideMoving = moving !== null && isWithin(root, id, moving);
    if (!insideMoving && isLayoutType(found.node.type) && accepts(found.node.type, type)) {
      const kids = found.node.children ?? [];
      // Tabs: the panels are stacked (one shows), so the tab names in the bar mark the places between tabs.
      const tabs = found.node.type === "tab_group";
      const horizontal = found.node.type === "row" || tabs;
      if (!kids.length) return { target: { parentId: id, index: 0 }, indicator: { box: boxOf(el, win), mode: "inside" } };
      let index = kids.length;
      let edge: Box | null = null;
      for (let i = 0; i < kids.length; i++) {
        const kidEl = tabs ? doc.querySelector<HTMLElement>(`[data-tab-for="${CSS.escape(kids[i]!.id)}"]`) : elOf(kids[i]!.id);
        if (!kidEl) continue;
        const b = boxOf(kidEl, win);
        const r = kidEl.getBoundingClientRect();
        if (horizontal ? x < r.left + r.width / 2 : y < r.top + r.height / 2) {
          index = i;
          edge = horizontal ? { x: b.x, y: b.y, w: 0, h: b.h } : { x: b.x, y: b.y, w: b.w, h: 0 };
          break;
        }
        edge = horizontal ? { x: b.x + b.w, y: b.y, w: 0, h: b.h } : { x: b.x, y: b.y + b.h, w: b.w, h: 0 };
      }
      return { target: { parentId: id, index }, indicator: { box: edge ?? boxOf(el, win), mode: edge ? (horizontal ? "line-v" : "line-h") : "inside" } };
    }
    const parentType = found.parent?.type ?? null;
    if (accepts(parentType, type) && !(moving !== null && found.parent && isWithin(root, found.parent.id, moving))) {
      const r = el.getBoundingClientRect();
      const b = boxOf(el, win);
      const horizontal = parentType === "row";
      const before = horizontal ? x < r.left + r.width / 2 : y < r.top + r.height / 2;
      const box: Box = horizontal ? { x: before ? b.x : b.x + b.w, y: b.y, w: 0, h: b.h } : { x: b.x, y: before ? b.y : b.y + b.h, w: b.w, h: 0 };
      return { target: { parentId: found.parent?.id ?? null, index: found.index + (before ? 0 : 1) }, indicator: { box, mode: horizontal ? "line-v" : "line-h" } };
    }
    el = el.parentElement?.closest<HTMLElement>("[data-node-id]") ?? null;
  }
  return null;
}
