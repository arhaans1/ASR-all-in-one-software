"use client";

import { Search, Sparkles, UserRound } from "lucide-react";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { previewAsAction, previewSearchAction, type PreviewMatch } from "../preview-actions";

/** The menu behind the header's eye: a normal member in one click, a brand-new one, or someone by name. Read only. */
export function PreviewMenu({ sub, path, className, children }: { sub: string; path: "" | "/leaderboard"; className: string; children: ReactNode }) {
  const [shown, setShown] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<{ q: string; list: PreviewMatch[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const query = q.trim();

  useEffect(() => {
    if (query.length < 2) return;
    let stale = false;
    const t = setTimeout(async () => {
      const list = await previewSearchAction(sub, query).catch(() => []);
      if (!stale) setFound({ q: query, list });
    }, 300);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [sub, query]);

  // Closes on Escape and on a click anywhere else, like the header's other menus.
  useEffect(() => {
    if (!shown) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setShown(false);
      button.current?.focus();
    };
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setShown(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [shown]);

  const open = (who: string) =>
    start(async () => {
      setError(null);
      const r = await previewAsAction(sub, who, path);
      if (r?.error) setError(r.error);
    });
  const row = "flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm hover:bg-[var(--surface-alt)] disabled:opacity-60";
  return (
    <div ref={box} className="sm:relative">
      <button ref={button} type="button" aria-label="Preview as member" title="Preview as member" aria-expanded={shown} aria-controls="preview-as-menu" data-preview-as onClick={() => setShown(!shown)} className={className}>
        {children}
      </button>
      {shown ? (
        <div id="preview-as-menu" role="group" aria-label="Preview as member" className="absolute top-[calc(env(safe-area-inset-top)+3.75rem)] right-2 z-50 w-72 max-w-[calc(100vw-16px)] sm:top-12 sm:right-0 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[var(--text)] shadow-xl">
          <p className="px-3 pt-2 text-sm font-semibold">Preview as member</p>
          <p className="px-3 pb-2 text-[13px] text-[var(--muted)]">See this page as a member does. Nothing you do there is saved.</p>
          <button type="button" disabled={pending} onClick={() => open("member")} className={row}>
            <UserRound className="size-4 shrink-0 text-[var(--primary-ink)]" aria-hidden="true" /> A normal member
          </button>
          <button type="button" disabled={pending} onClick={() => open("new")} className={row}>
            <Sparkles className="size-4 shrink-0 text-[var(--primary-ink)]" aria-hidden="true" /> Someone brand new
          </button>
          <div className="relative p-1.5">
            <Search className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true" />
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Find a member"
              aria-label="Find a member"
              maxLength={60}
              className="h-11 w-full rounded-[var(--radius-control,12px)] border border-[var(--border)] bg-[var(--surface)] pr-3 pl-9 text-base outline-none focus:border-[var(--primary)] sm:text-sm"
            />
          </div>
          {query.length >= 2 && found?.q === query ? (
            found.list.length ? (
              <ul className="max-h-64 overflow-y-auto">
                {found.list.map((m) => (
                  <li key={m.contactId}>
                    <button type="button" disabled={pending} onClick={() => open(m.contactId)} className={row}>
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{m.name}</span>
                        {m.email ? <span className="block truncate text-[13px] text-[var(--muted)]">{m.email}</span> : null}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-3 pb-2 text-sm text-[var(--muted)]">Nobody by that name.</p>
            )
          ) : null}
          {error ? (
            <p role="alert" className="px-3 pb-2 text-sm text-[var(--danger)]">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
