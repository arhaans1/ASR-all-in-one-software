"use client";

import { Check, ChevronDown, Search } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { inputClass } from "./ui/form";
import { cn } from "./ui/cn";

export type PickerOption = { value: string; label: string; /** Shown above the option when it starts a new group. */ group?: string; hint?: string };

/**
 * A select you can search: a button that opens a search box and a list (combobox pattern). Type to filter by name;
 * arrow keys, Enter and Escape work. Use it where a plain select would be a long list (automations and their emails,
 * templates, broadcasts).
 */
export function SearchPicker({
  id,
  value,
  options,
  onChange,
  placeholder = "Choose…",
  disabled,
  searchLabel = "Search",
}: {
  id: string;
  value: string;
  options: PickerOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  searchLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const listId = useId();
  const current = options.find((o) => o.value === value);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? options.filter((o) => `${o.group ?? ""} ${o.label} ${o.hint ?? ""}`.toLowerCase().includes(q)) : options;
  }, [options, query]);

  useEffect(() => {
    if (!open) return;
    search.current?.focus();
    const close = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const show = () => {
    setQuery("");
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  };
  const pick = (o: PickerOption | undefined) => {
    if (!o) return;
    onChange(o.value);
    setOpen(false);
    root.current?.querySelector("button")?.focus();
  };

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        id={id}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : show())}
        className={cn(inputClass, "flex h-9 items-center justify-between gap-2 text-left")}
      >
        <span className={cn("truncate", !current && "text-subtle")}>{current ? (current.group ? `${current.group}: ${current.label}` : current.label) : placeholder}</span>
        <ChevronDown className="size-4 shrink-0 text-muted" aria-hidden />
      </button>
      {open ? (
        <div className="absolute z-30 mt-1 w-full min-w-64 rounded-lg border border-line bg-surface p-1 shadow-lg">
          <div className="relative p-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden />
            <input
              ref={search}
              role="combobox"
              aria-label={searchLabel}
              aria-expanded
              aria-controls={listId}
              aria-activedescendant={shown[active] ? `${listId}-${active}` : undefined}
              aria-autocomplete="list"
              value={query}
              placeholder="Type to search…"
              className={cn(inputClass, "h-8 pl-8")}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setActive((a) => Math.min(shown.length - 1, a + 1));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setActive((a) => Math.max(0, a - 1));
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  pick(shown[active]);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setOpen(false);
                  root.current?.querySelector("button")?.focus();
                }
              }}
            />
          </div>
          <ul id={listId} role="listbox" aria-label={searchLabel} className="max-h-72 overflow-y-auto py-1">
            {shown.length === 0 ? <li className="px-3 py-2 text-sm text-muted">Nothing matches “{query.trim()}”.</li> : null}
            {shown.map((o, i) => (
              <li key={o.value} role="presentation">
                {o.group && o.group !== shown[i - 1]?.group ? <div className="px-3 pt-2 pb-1 text-xs font-medium text-muted" aria-hidden>{o.group}</div> : null}
                <div
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={o.value === value}
                  aria-label={o.group ? `${o.group}: ${o.label}` : o.label}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => pick(o)}
                  className={cn("flex cursor-pointer items-center gap-2 rounded-md px-3 py-1.5 text-sm", i === active ? "bg-subtle" : "", o.value === value ? "font-medium text-brand" : "text-ink", o.group ? "pl-5" : "")}
                >
                  <span className="min-w-0 flex-1 truncate">{o.label}</span>
                  {o.hint ? <span className="shrink-0 text-xs text-muted">{o.hint}</span> : null}
                  {o.value === value ? <Check className="size-4 shrink-0" aria-hidden /> : null}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
