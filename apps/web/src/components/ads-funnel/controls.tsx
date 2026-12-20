"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { IntentLink as Link } from "@/components/intent-link";
import { Button, cn } from "@/components/ui";
import { DateField } from "@/components/ui/date-field";

/** The page's address with some query values set (null removes one); every other value is kept. */
export function useHref() {
  const pathname = usePathname();
  const params = useSearchParams();
  return (set: Record<string, string | null>) => {
    const q = new URLSearchParams(params?.toString() ?? "");
    for (const [k, v] of Object.entries(set)) {
      if (v == null) q.delete(k);
      else q.set(k, v);
    }
    const s = q.toString();
    return s ? `${pathname}?${s}` : pathname;
  };
}

const pill = (on: boolean) => cn("rounded-full border px-3 py-1 text-xs font-medium", on ? "border-brand bg-brand-soft text-brand" : "border-line text-muted hover:text-ink");

/** First touch / Last touch: which ad click a lead or sale is counted for (`?touch=`). */
export function AdsTouchToggle({ touch }: { touch: "first" | "last" }) {
  const href = useHref();
  return (
    <div role="group" aria-label="Attribution" className="inline-flex rounded-lg border border-line bg-surface-muted p-0.5 text-xs font-medium print:hidden" data-attribution-toggle="">
      {(
        [
          ["first", "First touch"],
          ["last", "Last touch"],
        ] as const
      ).map(([key, label]) => (
        <Link key={key} href={href({ touch: key === "first" ? null : key })} aria-current={touch === key ? "true" : undefined} className={cn("rounded-md px-2.5 py-1", touch === key ? "bg-surface text-ink shadow-xs" : "text-muted hover:text-ink")}>
          {label}
        </Link>
      ))}
    </div>
  );
}

/** Pick any two days (`?since=&until=`; the preset is dropped). */
export function CustomRange({ since, until, active }: { since: string; until: string; active: boolean }) {
  const href = useHref();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(since);
  const [to, setTo] = useState(until);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from <= to;
  return (
    <span className="relative inline-flex">
      <button type="button" className={pill(active || open)} aria-expanded={open} aria-current={active ? "page" : undefined} onClick={() => setOpen((v) => !v)} data-custom-range="">
        Custom
      </button>
      {open ? (
        <form
          className="absolute left-0 top-full z-20 mt-2 flex w-72 flex-col gap-2 rounded-xl border border-line bg-surface p-3 shadow-lg"
          onSubmit={(e) => {
            e.preventDefault();
            if (!valid) return;
            setOpen(false);
            router.push(href({ range: null, since: from, until: to }));
          }}
        >
          <label className="text-xs font-medium text-muted">
            From
            <DateField value={from} onChange={setFrom} aria-label="From" className="mt-1" />
          </label>
          <label className="text-xs font-medium text-muted">
            To
            <DateField value={to} onChange={setTo} min={from || undefined} aria-label="To" className="mt-1" />
          </label>
          <Button type="submit" size="sm" disabled={!valid} className="mt-1">
            Show these dates
          </Button>
        </form>
      ) : null}
    </span>
  );
}

/** The Meta Ads date presets and Custom, keeping the page's other query values. */
export function AdsRangeNav({ presets, selection, className, label = "Date range" }: { presets: { id: string; label: string }[]; selection: { preset: string; since: string; until: string }; className?: string; label?: string }) {
  const href = useHref();
  return (
    <nav className={cn("flex flex-wrap gap-1.5 print:hidden", className)} aria-label={label}>
      {presets.map((p) => (
        <Link key={p.id} href={href({ range: p.id, since: null, until: null })} aria-current={selection.preset === p.id ? "page" : undefined} className={pill(selection.preset === p.id)}>
          {p.label}
        </Link>
      ))}
      <CustomRange since={selection.since} until={selection.until} active={selection.preset === "custom"} />
    </nav>
  );
}
