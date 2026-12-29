"use client";

import { Check, ChevronDown, Loader2, Plus, Search } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { cn } from "@/components/ui/cn";
import { inputClass } from "@/components/ui/form";
import { fitTabs, type TabSizes } from "./fit-tabs";

export type NoteTab = { id: string; title: string };

const GAP = 6; // gap-1.5
const SEARCH_FROM = 8; // fewer notes than this are all in view in the menu
const chip = "inline-flex h-9 items-center rounded-lg px-2.5 text-xs font-medium whitespace-nowrap lg:h-7";
const moreChip = "shrink-0 gap-1 border font-semibold tabular-nums";

const sameSizes = (a: TabSizes | null, b: TabSizes) =>
  a !== null && a.available === b.available && a.more === b.more && a.add === b.add && a.tabs.size === b.tabs.size && [...b.tabs].every(([id, w]) => a.tabs.get(id) === w);

/**
 * The notes as tabs (docs/COMM-HUB.md "Team notes"). Only whole tabs show, the open note always among them; when some
 * don't fit, "+N more" beside "+ New" opens a list of every note. Nothing scrolls sideways.
 */
export function NoteTabs({ tabs, selected, onPick, onAdd, busy }: {
  tabs: NoteTab[];
  selected: string | null;
  onPick: (id: string) => void;
  /** Left out for someone who can't add notes. */
  onAdd?: () => void;
  busy?: boolean;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const [sizes, setSizes] = useState<TabSizes | null>(null);

  // Measured before each paint when the notes change, and whenever the strip or a title's width does (a resize, a web
  // font arriving, the phone's notes screen opening).
  const measure = useRef(() => {
    const available = strip.current?.clientWidth ?? 0;
    if (!available || !ruler.current) return; // not on screen
    const wide = (el: Element | null) => (el ? Math.ceil(el.getBoundingClientRect().width) : 0);
    const rulers = [...ruler.current.children] as HTMLElement[];
    const next: TabSizes = {
      available,
      tabs: new Map(rulers.filter((el) => el.dataset.for).map((el) => [el.dataset.for!, wide(el)])),
      more: wide(rulers.at(-1)!),
      add: wide(add.current),
      gap: GAP,
    };
    setSizes((cur) => (sameSizes(cur, next) ? cur : next));
  });
  useLayoutEffect(() => measure.current(), [tabs]);
  useEffect(() => {
    const seen = new ResizeObserver(() => measure.current());
    seen.observe(strip.current!);
    seen.observe(ruler.current!);
    return () => seen.disconnect();
  }, []);

  const measured = sizes !== null && tabs.every((t) => sizes.tabs.has(t.id));
  const shownIds = measured && tabs.length ? fitTabs(tabs.map((t) => t.id), selected, sizes) : tabs.map((t) => t.id);
  const shown = tabs.filter((t) => shownIds.includes(t.id));
  const hidden = tabs.length - shown.length;
  const focusable = shown.some((t) => t.id === selected) ? selected : shown[0]?.id;

  const onArrow = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")];
    const at = all.indexOf(e.target as HTMLElement);
    const to = { ArrowRight: (at + 1) % all.length, ArrowLeft: (at - 1 + all.length) % all.length, Home: 0, End: all.length - 1 }[e.key];
    if (at < 0 || to === undefined) return;
    e.preventDefault();
    all[to]!.focus();
  };

  return (
    <div className="shrink-0 px-4 pb-2.5">
      <div ref={strip} className="relative flex gap-1.5" data-note-tabs={measured ? "ready" : ""}>
        {/* Until it's measured (the server's HTML), tabs that don't fit wrap out of sight, so none is ever cut in half. */}
        <div role="tablist" aria-label="Notes" onKeyDown={onArrow} className={cn("flex min-w-0 gap-1.5", !measured && "h-9 flex-wrap overflow-hidden lg:h-7")}>
          {shown.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={t.id === selected}
              tabIndex={t.id === focusable ? 0 : -1}
              title={t.title}
              onClick={() => onPick(t.id)}
              className={cn(chip, t.id === selected ? "min-w-0 bg-warning/15 text-warning-strong ring-1 ring-warning/30 ring-inset" : "shrink-0 bg-surface-muted text-muted hover:text-ink")}
            >
              <span className="max-w-44 truncate">{t.title}</span>
            </button>
          ))}
        </div>
        {/* Pinned to the right once there's a menu, so neither button moves as you switch notes. */}
        <div className={cn("flex shrink-0 gap-1.5", hidden > 0 && "ml-auto")}>
          {hidden > 0 ? <AllNotes tabs={tabs} selected={selected} hidden={hidden} onPick={onPick} /> : null}
          {onAdd ? (
            <button ref={add} type="button" onClick={onAdd} disabled={busy} aria-label="New note" className={cn(chip, "shrink-0 gap-1 border border-dashed border-line-strong text-muted hover:text-ink")}>
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />} New
            </button>
          ) : null}
        </div>
        {/* Every tab at its full width, only to be measured. The titles are drawn by CSS, so they aren't on the page twice. */}
        <div aria-hidden className="pointer-events-none invisible absolute inset-x-0 top-0 h-0 overflow-hidden">
          <div ref={ruler} className="flex w-max gap-1.5">
            {tabs.map((t) => (
              <span key={t.id} data-for={t.id} className={cn(chip, "shrink-0")}>
                <span data-label={t.title} className="max-w-44 truncate before:content-[attr(data-label)]" />
              </span>
            ))}
            <span className={cn(chip, moreChip)}>
              <span data-label={`+${tabs.length} more`} className="before:content-[attr(data-label)]" />
              <ChevronDown className="size-3.5" />
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

/** "+N more": every note in one list, the open one ticked, with a search box once there are many. */
function AllNotes({ tabs, selected, hidden, onPick }: { tabs: NoteTab[]; selected: string | null; hidden: number; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState<string | null>(null);
  const [room, setRoom] = useState<number>();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const listId = useId();
  const searchable = tabs.length >= SEARCH_FROM;
  const q = query.trim().toLowerCase();
  const found = searchable && q ? tabs.filter((t) => t.title.toLowerCase().includes(q)) : tabs;
  const at = Math.max(0, found.findIndex((t) => t.id === active));
  const current = found[at];
  const optionId = (id: string) => `${listId}-${id}`;

  const show = () => {
    setQuery("");
    setActive(selected);
    setOpen(true);
  };
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };
  const pick = (t: NoteTab | undefined) => {
    if (!t) return;
    close(true);
    onPick(t.id);
  };

  // The card (or the phone's screen) cuts off what runs past it: the menu is never taller than what's left under the tabs.
  useLayoutEffect(() => {
    if (!open) return;
    const card = root.current!.closest("[data-team-notes]");
    if (!card) return;
    const fit = () => setRoom(Math.floor(card.getBoundingClientRect().bottom - button.current!.getBoundingClientRect().bottom - 18));
    fit();
    const seen = new ResizeObserver(fit);
    seen.observe(card);
    return () => seen.disconnect();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    // On a phone the search box waits for a tap: the keyboard would cover the list.
    (window.matchMedia("(pointer: fine)").matches ? (search.current ?? list.current) : list.current)?.focus({ preventScroll: true });
    const outside = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  useEffect(() => {
    if (open && current) document.getElementById(`${listId}-${current.id}`)?.scrollIntoView({ block: "nearest" });
  }, [open, current, listId]);

  const onKeyDown = (e: ReactKeyboardEvent) => {
    const inSearch = e.target === search.current;
    const to = { ArrowDown: Math.min(found.length - 1, at + 1), ArrowUp: Math.max(0, at - 1), ...(inSearch ? {} : { Home: 0, End: found.length - 1 }) }[e.key];
    if (e.key === "Escape") {
      e.stopPropagation();
      close(true);
    } else if (e.key === "Enter" || (e.key === " " && !inSearch)) pick(current);
    else if (to !== undefined) setActive(found[to]?.id ?? null);
    else return;
    e.preventDefault();
  };

  return (
    <div ref={root} onBlur={(e) => open && e.relatedTarget && !root.current?.contains(e.relatedTarget) && close(false)}>
      <button
        ref={button}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={`+${hidden} more: show all ${tabs.length} notes`}
        onClick={() => (open ? close(false) : show())}
        onKeyDown={(e) => {
          if (e.key === "Escape" && open) close(true);
          if (e.key !== "ArrowDown" || open) return;
          e.preventDefault();
          show();
        }}
        className={cn(chip, moreChip, "border-line-strong text-ink hover:bg-surface-muted", open ? "bg-surface-muted" : "bg-surface")}
      >
        +{hidden} more <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      {open ? (
        <div
          data-all-notes
          onKeyDown={onKeyDown}
          style={{ maxHeight: room === undefined ? undefined : Math.min(room, 400) }}
          className="absolute top-full right-0 z-30 mt-1.5 flex w-full max-w-sm flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-lg animate-in"
        >
          <p className="shrink-0 px-3 pt-2.5 pb-1 text-xs font-medium text-muted">All notes ({tabs.length})</p>
          {searchable ? (
            <div className="relative shrink-0 px-2 py-1">
              <Search className="pointer-events-none absolute top-1/2 left-4.5 size-4 -translate-y-1/2 text-muted" aria-hidden />
              <input
                ref={search}
                role="combobox"
                aria-label="Find a note"
                aria-expanded
                aria-controls={listId}
                aria-activedescendant={current ? optionId(current.id) : undefined}
                aria-autocomplete="list"
                autoComplete="off"
                value={query}
                placeholder="Find a note…"
                onChange={(e) => {
                  setQuery(e.target.value);
                  setActive(null);
                }}
                className={cn(inputClass, "h-9 pl-8 lg:h-8")}
              />
            </div>
          ) : null}
          <ul ref={list} id={listId} role="listbox" aria-label="All notes" tabIndex={searchable ? -1 : 0} aria-activedescendant={current ? optionId(current.id) : undefined} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1 outline-none">
            {found.map((t) => (
              <li
                key={t.id}
                id={optionId(t.id)}
                role="option"
                aria-selected={t.id === selected}
                title={t.title}
                onMouseMove={() => t.id !== active && setActive(t.id)}
                onClick={() => pick(t)}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2.5 text-sm select-none lg:py-1.5",
                  t.id === selected ? "bg-warning/15 font-medium text-warning-strong" : cn("text-ink", t.id === current?.id && "bg-surface-muted"),
                  t.id === selected && t.id === current?.id && "ring-1 ring-warning/30 ring-inset",
                )}
              >
                <span className="min-w-0 flex-1 truncate">{t.title}</span>
                {t.id === selected ? <Check className="size-4 shrink-0" aria-hidden /> : null}
              </li>
            ))}
            {found.length ? null : <li role="presentation" className="px-2.5 py-2 text-sm text-muted">No note matches “{query.trim()}”.</li>}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
