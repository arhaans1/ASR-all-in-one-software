"use client";

import { Clock, X } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useEffect, useState } from "react";

// Recent searches stay in this browser only (docs/COURSES.md "Portal search"), never on the server.
const key = (sub: string) => `asr-recent-search:${sub}`;
const MAX = 8;

function read(sub: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key(sub)) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, MAX) : [];
  } catch {
    return [];
  }
}

/** Remembers a search that found something. */
export function RememberSearch({ sub, q }: { sub: string; q: string }) {
  useEffect(() => {
    if (q.length < 2) return;
    try {
      localStorage.setItem(key(sub), JSON.stringify([q, ...read(sub).filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, MAX)));
    } catch {}
  }, [sub, q]);
  return null;
}

/** The last searches, shown before anything is typed. */
export function RecentSearches({ sub, base }: { sub: string; base: string }) {
  const [items, setItems] = useState<string[] | null>(null);
  useEffect(() => setItems(read(sub)), [sub]);
  if (!items?.length) return null;
  const clear = () => {
    try {
      localStorage.removeItem(key(sub));
    } catch {}
    setItems([]);
  };
  return (
    <section aria-label="Recent searches" data-recent-searches className="rounded-[var(--radius-card,16px)] border border-[var(--border)] bg-[var(--surface)] p-2">
      <div className="flex items-center justify-between px-2 py-1">
        <h2 className="text-lg font-bold tracking-tight text-[var(--text)]">Recent searches</h2>
        <button type="button" onClick={clear} className="inline-flex min-h-11 items-center gap-1 rounded-full px-2 text-[13px] text-[var(--muted)] hover:text-[var(--text)]">
          <X className="size-3.5" aria-hidden="true" /> Clear
        </button>
      </div>
      <ul>
        {items.map((q) => (
          <li key={q}>
            <Link href={`${base}/search?q=${encodeURIComponent(q)}`} className="flex min-h-11 items-center gap-3 rounded-[var(--radius-control,12px)] px-2 text-[15px] text-[var(--text)] hover:bg-[var(--surface-alt)]">
              <Clock className="size-4 shrink-0 text-[var(--muted)]" aria-hidden="true" /> <span className="truncate">{q}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A filter that searches again as soon as it changes. */
export function AutoSelect({ children, ...rest }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...rest} onChange={(e) => e.currentTarget.form?.requestSubmit()}>
      {children}
    </select>
  );
}
