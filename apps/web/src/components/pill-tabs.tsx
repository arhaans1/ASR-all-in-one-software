"use client";

import { useLinkStatus } from "next/link";
import { useEffect, useRef, useState } from "react";
import { IntentLink } from "./intent-link";
import { useEdgeFade } from "./ui/edge-fade";
import { cn } from "./ui/cn";

export type PillTab = { href: string; label: string; on: boolean };

/**
 * Tabs that are links to the same page with another `?tab=`. The clicked tab lights up at once (the server view
 * can take a moment), with a small pulse until it has loaded. On a phone the row scrolls sideways with the open tab
 * scrolled into view; `wrap` lets a long row (a dozen tabs) wrap onto a second line on wider screens instead.
 */
export function PillTabs({ tabs, label, wrap = false }: { tabs: PillTab[]; label: string; wrap?: boolean }) {
  const [clicked, setClicked] = useState<string | null>(null);
  const current = tabs.find((t) => t.on)?.href ?? null;
  useEffect(() => setClicked(null), [current]);
  const row = useRef<HTMLElement>(null);
  useEdgeFade(row);
  useEffect(() => {
    const el = row.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (el && row.current && row.current.scrollWidth > row.current.clientWidth) el.scrollIntoView({ block: "nearest", inline: "center" });
  }, [current]);
  return (
    <nav ref={row} className={cn("no-scrollbar inline-flex max-w-full overflow-x-auto rounded-lg bg-surface-muted p-1 text-sm font-medium", wrap && "sm:flex-wrap sm:overflow-visible")} aria-label={label}>
      {tabs.map((t) => {
        const on = clicked ? clicked === t.href : t.on;
        return (
          <IntentLink
            key={t.label}
            href={t.href}
            onClick={() => setClicked(t.href)}
            aria-current={t.on ? "page" : undefined}
            data-warm=""
            className={cn("inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1 whitespace-nowrap transition-colors", on ? "bg-surface text-ink shadow-xs" : "text-muted hover:text-ink")}
          >
            {t.label}
            <Pending />
          </IntentLink>
        );
      })}
    </nav>
  );
}

function Pending() {
  const { pending } = useLinkStatus();
  return pending ? <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-brand" /> : null;
}
