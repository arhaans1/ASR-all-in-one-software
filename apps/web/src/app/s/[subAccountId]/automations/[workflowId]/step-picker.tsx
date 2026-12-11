"use client";

import { Search } from "lucide-react";
import { useMemo, useState } from "react";
import { Sheet } from "@/components/ui/overlay";
import { cn } from "@/components/ui/cn";
import { TONE, type CatalogGroup } from "./step-catalog";

/**
 * A right-hand pane listing every action (or trigger) by category, with search: GHL's "Add action" panel. Items are
 * menu items named by their exact label, so keyboard and screen-reader users (and the tests) pick them by name.
 */
export function CatalogPicker<K extends string>({
  open,
  onOpenChange,
  title,
  description,
  groups,
  labels,
  allowed,
  current,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  groups: CatalogGroup<K>[];
  labels: Record<K, string>;
  /** Hide items not offered here (e.g. If / else inside a branch). */
  allowed?: (k: K) => boolean;
  current?: K;
  onPick: (k: K) => void;
}) {
  const [q, setQ] = useState("");
  const shown = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return groups
      .map((g) => ({
        ...g,
        items: g.items.filter((i) => {
          if (allowed && !allowed(i.key)) return false;
          const text = `${labels[i.key]} ${i.hint ?? ""} ${g.title}`.toLowerCase();
          return words.every((w) => text.includes(w));
        }),
      }))
      .filter((g) => g.items.length > 0);
  }, [q, groups, labels, allowed]);
  const pick = (k: K) => {
    onPick(k);
    onOpenChange(false);
    setQ("");
  };
  return (
    <Sheet open={open} onOpenChange={(o) => (onOpenChange(o), o ? null : setQ(""))} title={title} description={description} wide>
      <div className="sticky -top-5 z-10 -mx-6 -mt-5 border-b border-line bg-surface px-6 py-3">
        <label className="relative block">
          <span className="sr-only">Search</span>
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <input
            autoFocus
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              const first = shown[0]?.items[0];
              if (e.key === "Enter" && first) {
                e.preventDefault();
                pick(first.key);
              }
            }}
            placeholder="Search"
            className="h-10 w-full rounded-lg border border-line bg-surface pr-3 pl-9 text-sm text-ink outline-none placeholder:text-muted focus:border-brand focus:ring-2 focus:ring-brand/20"
          />
        </label>
      </div>
      <div role="menu" aria-label={title} className="space-y-6 pt-5">
        {shown.length === 0 ? <p className="py-10 text-center text-sm text-muted">Nothing matches “{q}”.</p> : null}
        {shown.map((g) => (
          <section key={g.title} role="group" aria-label={g.title}>
            <h3 className="mb-2 text-xs font-semibold tracking-wide text-muted uppercase">{g.title}</h3>
            <div className="grid gap-2 sm:grid-cols-2">
              {g.items.map((i) => {
                const Icon = i.icon;
                const label = labels[i.key];
                const [name, detail] = splitLabel(label);
                const hint = i.hint ?? detail;
                return (
                  <button
                    key={i.key}
                    type="button"
                    role="menuitem"
                    aria-label={label}
                    aria-current={current === i.key ? "true" : undefined}
                    onClick={() => pick(i.key)}
                    className={cn(
                      "group flex items-start gap-3 rounded-xl border border-line bg-surface p-3 text-left transition-colors hover:border-brand/40 hover:bg-brand/5 focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-brand/20 focus-visible:outline-none",
                      current === i.key && "border-brand/60 bg-brand/5",
                    )}
                  >
                    <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg", TONE[g.tone])} aria-hidden>
                      <Icon className="size-4" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm leading-5 font-medium text-ink">{name}</span>
                      {hint ? <span className="mt-0.5 block text-xs leading-4 text-muted">{hint}</span> : null}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </Sheet>
  );
}

/** "Wait until they reply, book, pay… (or time runs out)" → the name and the part in brackets. */
export function splitLabel(label: string): [string, string | undefined] {
  const m = /^(.*?)\s*\((.+)\)\s*$/.exec(label);
  return m ? [m[1]!, m[2]!.charAt(0).toUpperCase() + m[2]!.slice(1)] : [label, undefined];
}
