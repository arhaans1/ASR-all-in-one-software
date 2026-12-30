"use client";

import { useLinkStatus } from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { IntentLink } from "../intent-link";
import { cn } from "./cn";
import { useEdgeFade } from "./edge-fade";

export type LinkTab = { href: string; label: ReactNode; on: boolean; count?: number | null; key?: string };

/**
 * Page section tabs (an underline row under the page header), each a link. The row scrolls sideways on a phone with
 * no scrollbar, and the open tab is scrolled into view. The clicked tab lights up at once while its page loads.
 * `fit`: a few tabs that nearly fit a phone, set closer and spread over its width there so all of them show.
 */
export function LinkTabs({ tabs, label, className, end, fit }: { tabs: LinkTab[]; label: string; className?: string; end?: ReactNode; fit?: boolean }) {
  const [clicked, setClicked] = useState<string | null>(null);
  const current = tabs.find((t) => t.on)?.href ?? null;
  const row = useRef<HTMLDivElement>(null);
  useEdgeFade(row);
  useEffect(() => setClicked(null), [current]);
  useEffect(() => {
    const el = row.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (el && row.current && row.current.scrollWidth > row.current.clientWidth) el.scrollIntoView({ block: "nearest", inline: "center" });
  }, [current]);
  return (
    <div className={cn("mb-6 flex items-end gap-4 border-b border-line", className)}>
      <div ref={row} className="no-scrollbar -mb-px flex min-w-0 flex-1 overflow-x-auto">
        <nav className={cn("flex text-sm font-medium", fit ? "gap-5 max-sm:min-w-full max-sm:justify-between max-sm:gap-1.5 max-sm:text-[13px]" : "gap-5")} aria-label={label}>
          {tabs.map((t) => {
            const on = clicked ? clicked === t.href : t.on;
            return (
              <IntentLink
                key={t.key ?? t.href}
                href={t.href}
                onClick={() => setClicked(t.href)}
                aria-current={t.on ? "page" : undefined}
                data-warm=""
                className={cn(
                  "inline-flex shrink-0 items-center gap-1.5 border-b-2 pt-1 pb-2.5 whitespace-nowrap transition-colors",
                  on ? "border-brand text-ink" : "border-transparent text-muted hover:border-line-strong hover:text-ink",
                )}
              >
                {t.label}
                {t.count != null ? (
                  <span className={cn("rounded-full px-1.5 text-[11px] leading-4 tabular-nums", on ? "bg-brand-soft text-brand" : "bg-surface-muted text-muted")}>{t.count}</span>
                ) : null}
                <Pending />
              </IntentLink>
            );
          })}
        </nav>
      </div>
      {end ? <div className="flex shrink-0 items-center gap-2 pb-2">{end}</div> : null}
    </div>
  );
}

function Pending() {
  const { pending } = useLinkStatus();
  return pending ? <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-brand" /> : null;
}
