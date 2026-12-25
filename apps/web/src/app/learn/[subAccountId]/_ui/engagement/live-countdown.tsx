"use client";

import { Radio } from "lucide-react";
import { useEffect, useState } from "react";
import { eCard, ePrimary } from "./styles";

function parts(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return { d: Math.floor(s / 86400), h: Math.floor((s % 86400) / 3600), m: Math.floor((s % 3600) / 60), s: s % 60 };
}

/**
 * A countdown to the next live session (docs/COMMUNITY.md "Feed widgets"), turning into "Live now · Join" when it
 * starts. Ticks once a second while visible (seconds hidden under reduced motion). Ready to mount; nothing when there's
 * no event.
 */
export function LiveCountdown({ title, startsAt, endsAt, href }: { title: string; startsAt: string; endsAt: string; href: string }) {
  const [now, setNow] = useState<number | null>(null);
  const [calm, setCalm] = useState(false);
  useEffect(() => {
    setCalm(window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    setNow(Date.now());
    const t = window.setInterval(() => {
      if (document.visibilityState === "visible") setNow(Date.now());
    }, 1000);
    return () => window.clearInterval(t);
  }, []);
  const start = new Date(startsAt).getTime();
  const end = new Date(endsAt).getTime();
  if (now !== null && now > end) return null;
  const live = now !== null && now >= start;
  const p = parts(start - (now ?? start));
  const cells: [number, string][] = [
    [p.d, "days"],
    [p.h, "hours"],
    [p.m, "min"],
    ...(calm ? [] : ([[p.s, "sec"]] as [number, string][])),
  ];
  return (
    <section data-live-countdown aria-label={`Next live session: ${title}`} className={`${eCard} flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between`}>
      <div className="min-w-0">
        <p className="flex items-center gap-1.5 text-[13px] font-semibold tracking-wide text-[var(--primary-ink)] uppercase">
          <Radio className="size-3.5" aria-hidden="true" /> {live ? "Live now" : "Next live session"}
        </p>
        <p className="mt-0.5 truncate font-semibold">{title}</p>
      </div>
      {live ? (
        <a href={href} className={ePrimary}>
          Join the live room
        </a>
      ) : (
        <div className="flex items-center gap-3" role="timer" aria-live="off">
          {now === null
            ? null
            : cells.map(([n, label]) => (
                <div key={label} className="min-w-11 text-center">
                  <p className="text-xl leading-none font-bold tabular-nums">{String(n).padStart(2, "0")}</p>
                  <p className="mt-1 text-[13px] text-[var(--muted)]">{label}</p>
                </div>
              ))}
          <a href={href} className="sr-only focus:not-sr-only focus:underline">
            Open the event
          </a>
        </div>
      )}
    </section>
  );
}
