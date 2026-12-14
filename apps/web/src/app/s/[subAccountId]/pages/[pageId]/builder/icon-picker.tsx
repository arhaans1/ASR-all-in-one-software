"use client";

import { ELEMENT_ICONS, iconSvg } from "@asr/core/page-tree/icon-mask";
import { ChevronDown } from "lucide-react";
import { useMemo, useState } from "react";
import { cn } from "@/components/ui/cn";

/** One icon from the set, drawn for the picker (trusted, generated markup). */
function Glyph({ name, className }: { name: string; className?: string }) {
  const svg = iconSvg(name);
  return svg ? <span aria-hidden className={cn("inline-flex size-5 [&>svg]:size-full", className)} dangerouslySetInnerHTML={{ __html: svg }} /> : <span className={cn("inline-block size-5", className)} />;
}

const label = (name: string) => name.replace(/-/g, " ");

/**
 * The icon element's, list markers' and buttons' icon (docs/FUNNELS.md "Icons"): a searchable grid of the whole set.
 * `extra`: choices that aren't icons (a list's Dot, Numbers, None; a button's None), shown first.
 */
export function IconPicker({ id, value, onChange, extra = [], empty }: { id: string; value: string | undefined; onChange: (v: string | null) => void; extra?: [string, string][]; empty?: string }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const shown = useMemo(() => {
    const words = q.trim().toLowerCase().split(/[\s-]+/).filter(Boolean);
    return words.length ? ELEMENT_ICONS.filter((n) => words.every((w) => n.includes(w))) : ELEMENT_ICONS;
  }, [q]);
  const current = extra.find(([v]) => v === value)?.[1];
  return (
    <div className="space-y-1">
      <button
        id={id}
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 rounded-md border border-line bg-surface px-2 py-1.5 text-left text-sm text-ink hover:border-brand"
      >
        {value && !current ? <Glyph name={value} /> : null}
        <span className="flex-1 truncate">{current ?? (value ? label(value) : (empty ?? "Choose an icon"))}</span>
        <ChevronDown className="size-4 text-muted" />
      </button>
      {open ? (
        <div className="rounded-md border border-line bg-surface p-2">
          <input
            type="search"
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={`Search ${ELEMENT_ICONS.length} icons`}
            aria-label="Search icons"
            className="mb-2 w-full rounded-md border border-line bg-surface px-2 py-1 text-sm text-ink outline-none focus:border-brand"
          />
          {extra.length ? (
            <div className="mb-2 flex flex-wrap gap-1">
              {extra.map(([v, text]) => (
                <button key={v} type="button" onClick={() => (onChange(v || null), setOpen(false))} className={cn("rounded-md border px-2 py-0.5 text-xs", value === v ? "border-brand bg-brand-soft text-brand" : "border-line text-ink hover:bg-surface-muted")}>
                  {text}
                </button>
              ))}
            </div>
          ) : null}
          <div role="listbox" aria-label="Icons" className="grid max-h-56 grid-cols-6 gap-1 overflow-y-auto">
            {shown.map((n) => (
              <button
                key={n}
                type="button"
                role="option"
                aria-selected={value === n}
                aria-label={label(n)}
                title={label(n)}
                onClick={() => (onChange(n), setOpen(false))}
                className={cn("flex aspect-square items-center justify-center rounded-md border text-ink", value === n ? "border-brand bg-brand-soft text-brand" : "border-transparent hover:bg-surface-muted")}
              >
                <Glyph name={n} />
              </button>
            ))}
          </div>
          {shown.length ? null : <p className="py-2 text-center text-xs text-muted">No icon by that name.</p>}
        </div>
      ) : null}
    </div>
  );
}
